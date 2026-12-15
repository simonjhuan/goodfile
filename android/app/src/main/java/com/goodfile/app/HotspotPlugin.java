package com.goodfile.app;

import android.Manifest;
import android.annotation.SuppressLint;
import android.content.Context;
import android.net.ConnectivityManager;
import android.net.LinkProperties;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.wifi.SoftApConfiguration;
import android.net.wifi.WifiConfiguration;
import android.net.wifi.WifiManager;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;

import androidx.annotation.RequiresApi;

import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.NetworkInterface;
import java.util.Collections;
import java.util.HashSet;
import java.util.Locale;
import java.util.Set;

/**
 * A Wi-Fi network hosted by this phone, for transfers where there is no router.
 *
 * Uses LocalOnlyHotspot: it carries no internet (so it never spends the user's
 * mobile data) and the system picks a random name and password. It lives exactly
 * as long as the reservation we hold.
 */
@CapacitorPlugin(
        name = "Hotspot",
        permissions = {
                // Android 13+ asks for "nearby devices"; older versions gate the same API on location.
                @Permission(alias = HotspotPlugin.NEARBY, strings = { Manifest.permission.NEARBY_WIFI_DEVICES }),
                @Permission(alias = HotspotPlugin.LOCATION, strings = {
                        Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION })
        })
public class HotspotPlugin extends Plugin {
    static final String NEARBY = "nearby";
    static final String LOCATION = "location";

    private static final int IP_POLL_MS = 150;
    private static final int IP_POLL_TRIES = 30;

    // Our address on the hotspot we host. ConnectivityManager only lists networks
    // we have JOINED, so FileServerPlugin cannot find this one by itself.
    private static volatile String activeIp;

    private final Handler main = new Handler(Looper.getMainLooper());
    private WifiManager.LocalOnlyHotspotReservation reservation;
    private JSObject activeInfo;
    private boolean starting;
    private int session; // bumped by every start/stop, so late callbacks can tell they are stale

    static String getActiveIp() {
        return activeIp;
    }

    @PluginMethod
    public void start(PluginCall call) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
            call.reject("Android รุ่นนี้เปิด Hotspot จากในแอปไม่ได้ — เปิดจากการตั้งค่าเครื่องแทน");
            return;
        }
        String alias = permissionAlias();
        if (getPermissionState(alias) != PermissionState.GRANTED) {
            requestPermissionForAlias(alias, call, "onPermission");
            return;
        }
        main.post(() -> begin(call));
    }

    @PermissionCallback
    private void onPermission(PluginCall call) {
        if (call == null) return;
        if (getPermissionState(permissionAlias()) == PermissionState.GRANTED
                && Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            main.post(() -> begin(call));
        } else {
            call.reject(Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU
                    ? "ต้องอนุญาตสิทธิ์อุปกรณ์ใกล้เคียงก่อน จึงจะเปิด Hotspot ได้"
                    : "ต้องอนุญาตสิทธิ์ตำแหน่งที่แน่นอนก่อน จึงจะเปิด Hotspot ได้");
        }
    }

    @PluginMethod
    public void stop(PluginCall call) {
        main.post(() -> {
            shutDown();
            call.resolve();
        });
    }

    @Override
    protected void handleOnDestroy() {
        shutDown();
        super.handleOnDestroy();
    }

    private String permissionAlias() {
        return Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU ? NEARBY : LOCATION;
    }

    @SuppressLint("MissingPermission") // checked in start()/onPermission()
    @RequiresApi(Build.VERSION_CODES.O)
    private void begin(PluginCall call) {
        if (activeInfo != null) {
            call.resolve(activeInfo);
            return;
        }
        if (starting) {
            call.reject("กำลังเปิด Hotspot อยู่");
            return;
        }
        WifiManager wifi = (WifiManager) getContext().getApplicationContext().getSystemService(Context.WIFI_SERVICE);
        if (wifi == null) {
            call.reject("เปิด Hotspot ไม่ได้");
            return;
        }
        starting = true;
        final int mine = ++session;
        final Set<String> before = localAddresses();
        try {
            wifi.startLocalOnlyHotspot(new WifiManager.LocalOnlyHotspotCallback() {
                @Override
                public void onStarted(WifiManager.LocalOnlyHotspotReservation started) {
                    if (mine != session) { // stopped while it was still coming up
                        started.close();
                        call.reject("Hotspot ปิดแล้ว");
                        return;
                    }
                    reservation = started;
                    awaitAddress(call, mine, before, 0);
                }

                @Override
                public void onStopped() {
                    if (mine != session) return;
                    shutDown();
                    JSObject ev = new JSObject();
                    ev.put("event", "stopped");
                    notifyListeners("hotspotChanged", ev);
                }

                @Override
                public void onFailed(int reason) {
                    if (mine == session) shutDown();
                    call.reject(failureMessage(reason));
                }
            }, main);
        } catch (SecurityException e) {
            shutDown();
            // Up to Android 12 the system also insists that the location switch is on.
            call.reject(Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU
                    ? "เปิดตำแหน่ง (GPS) ของเครื่องก่อน แล้วลองใหม่"
                    : "เปิด Hotspot ไม่ได้");
        } catch (RuntimeException e) {
            shutDown();
            call.reject("เปิด Hotspot ไม่ได้");
        }
    }

    // The network is announced slightly before its interface has an address, and a
    // QR built without the right address is useless -- so wait for it.
    @RequiresApi(Build.VERSION_CODES.O)
    private void awaitAddress(PluginCall call, int mine, Set<String> before, int attempt) {
        if (mine != session) {
            call.reject("Hotspot ปิดแล้ว");
            return;
        }
        String ip = findHotspotIp(before, attempt >= IP_POLL_TRIES);
        if (ip == null && attempt < IP_POLL_TRIES) {
            main.postDelayed(() -> awaitAddress(call, mine, before, attempt + 1), IP_POLL_MS);
            return;
        }
        JSObject info = ip == null ? null : describe(reservation, ip);
        if (info == null) {
            shutDown();
            call.reject("เปิด Hotspot ไม่ได้");
            return;
        }
        starting = false;
        activeIp = ip;
        activeInfo = info;
        call.resolve(info);
    }

    private void shutDown() {
        session++;
        starting = false;
        activeIp = null;
        activeInfo = null;
        if (reservation != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            try { reservation.close(); } catch (RuntimeException ignored) {}
        }
        reservation = null;
    }

    @SuppressWarnings("deprecation") // the replacements need API 30/33; minSdk is 24
    @RequiresApi(Build.VERSION_CODES.O)
    private static JSObject describe(WifiManager.LocalOnlyHotspotReservation active, String ip) {
        String ssid = null;
        String pass = null;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            SoftApConfiguration config = active.getSoftApConfiguration();
            ssid = config.getSsid();
            pass = config.getPassphrase();
        } else {
            WifiConfiguration config = active.getWifiConfiguration();
            if (config != null) {
                ssid = config.SSID;
                pass = config.preSharedKey;
            }
        }
        if (ssid == null || ssid.isEmpty()) return null;
        JSObject info = new JSObject();
        info.put("ssid", ssid);
        info.put("pass", pass == null ? "" : pass);
        info.put("ip", ip);
        return info;
    }

    private static String failureMessage(int reason) {
        switch (reason) {
            case WifiManager.LocalOnlyHotspotCallback.ERROR_INCOMPATIBLE_MODE:
                return "ปิด Hotspot หรือการแชร์เน็ตของเครื่องก่อน แล้วลองใหม่";
            case WifiManager.LocalOnlyHotspotCallback.ERROR_TETHERING_DISALLOWED:
                return "เครื่องนี้ไม่อนุญาตให้เปิด Hotspot";
            default:
                return "เปิด Hotspot ไม่ได้";
        }
    }

    /**
     * The address of the network we host. Other interfaces can change while the
     * radio switches over, so "new" is not enough: skip every network we have
     * joined, and look for a Wi-Fi interface first.
     */
    private String findHotspotIp(Set<String> before, boolean lastTry) {
        Set<String> joined = joinedInterfaces();
        String unusualName = null;
        String reused = null;
        for (String entry : localAddresses()) {
            int slash = entry.indexOf('/');
            String name = entry.substring(0, slash);
            String ip = entry.substring(slash + 1);
            if (joined.contains(name)) continue;
            boolean isNew = !before.contains(entry);
            boolean isWifi = name.matches("(ap|wlan|swlan|softap|wifi).*");
            if (isNew && isWifi) return ip;
            if (isNew) unusualName = ip;
            else if (isWifi) reused = ip; // restarted before the old address was torn down
        }
        if (!lastTry) return null;
        return reused != null ? reused : unusualName;
    }

    private Set<String> joinedInterfaces() {
        Set<String> out = new HashSet<>();
        ConnectivityManager cm = getContext().getSystemService(ConnectivityManager.class);
        if (cm == null) return out;
        for (Network net : cm.getAllNetworks()) {
            // Newer Android also lists the network we host, marked as a local network.
            NetworkCapabilities caps = cm.getNetworkCapabilities(net);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.VANILLA_ICE_CREAM && caps != null
                    && caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_LOCAL_NETWORK)) continue;
            LinkProperties lp = cm.getLinkProperties(net);
            if (lp != null && lp.getInterfaceName() != null) out.add(lp.getInterfaceName().toLowerCase(Locale.US));
        }
        return out;
    }

    /** "interface/address" for every private IPv4 that isn't mobile data or a VPN. */
    private static Set<String> localAddresses() {
        Set<String> out = new HashSet<>();
        try {
            for (NetworkInterface ni : Collections.list(NetworkInterface.getNetworkInterfaces())) {
                if (!ni.isUp() || ni.isLoopback() || ni.isPointToPoint()) continue;
                String name = ni.getName() == null ? "" : ni.getName().toLowerCase(Locale.US);
                if (name.matches("(v4-)?(rmnet|ccmni|pdp|clat|tun|ppp|dummy).*")) continue;
                for (InetAddress addr : Collections.list(ni.getInetAddresses())) {
                    if (addr instanceof Inet4Address && addr.isSiteLocalAddress()) {
                        out.add(name + "/" + addr.getHostAddress());
                    }
                }
            }
        } catch (Exception ignored) {
        }
        return out;
    }
}

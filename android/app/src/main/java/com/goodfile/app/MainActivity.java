package com.goodfile.app;

import android.os.Bundle;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(FileServerPlugin.class);
        registerPlugin(DownloaderPlugin.class);
        registerPlugin(NsdPlugin.class);
        registerPlugin(HotspotPlugin.class);
        registerPlugin(OpenFilePlugin.class);
        super.onCreate(savedInstanceState);
    }
}

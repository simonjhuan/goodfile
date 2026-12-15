/* ============================================================
   goodfile — Tap to Connect: platform adapters + sheet UI.
   All detection/handshake logic is in tap-connect.js (window.GFTap);
   this file only wires sensors, the LAN and the screen to it, and hands a
   paired device to the existing one-tap send path (sendDirectTo).

   Sender  (QR screen)   "เคาะเพื่อเชื่อมต่อ"      -> role 'initiator'
   Receiver (Receive tab) "รอการเคาะเพื่อเชื่อมต่อ" -> role 'responder'

   Shown only where the existing plumbing exists (Android app: NSD discovery +
   receive server). Everywhere else the buttons stay hidden and the QR / nearby
   list / manual URL flows are unchanged.
   ============================================================ */
(function(){
  'use strict';
  var T = window.GFTap;
  if(!T) return;

  function $(id){ return document.getElementById(id); }
  function cap(){ return window.Capacitor || null; }
  function plugins(){ var c=cap(); return (c&&c.Plugins)||{}; }
  function isNativeApp(){ var c=cap(); return !!(c&&c.isNativePlatform&&c.isNativePlatform()); }
  function platform(){ var c=cap(); return (c&&c.getPlatform&&c.getPlatform())||'web'; }
  function say(msg){ if(typeof window.toast==='function') window.toast(msg); }
  function perfNow(){ return (window.performance&&performance.now)?performance.now():Date.now(); }
  function devName(){ return typeof window.getDeviceName==='function' ? window.getDeviceName() : 'goodfile'; }
  function diag(ev,data){ try{ if(window.GFDiag) window.GFDiag.log(ev,data||{}); }catch(e){} }

  var debugMode = false;
  (function detectDebug(){
    // Debug panel never shows in a release build: native asks the APK whether
    // it is debuggable; on the web only the local dev server qualifies.
    if(isNativeApp()){
      var FS=plugins().FileServer;
      if(FS&&FS.getBuildInfo) FS.getBuildInfo().then(function(r){ debugMode=!!(r&&r.debug); }).catch(function(){});
    } else if(location.protocol==='http:' && /^(localhost|127\.0\.0\.1)$/.test(location.hostname)){
      debugMode = true;
    }
  })();

  /* ---------- capability checks ---------- */
  // Hidden in this version. To bring it back: set true, and restore RECORD_AUDIO and
  // MODIFY_AUDIO_SETTINGS in AndroidManifest.xml (without them the microphone cannot open).
  var ENABLED = false;
  function hasMic(){ return ENABLED && !!(navigator.mediaDevices&&navigator.mediaDevices.getUserMedia); }
  function canInitiate(){
    var P=plugins();
    return isNativeApp() && platform()==='android' && hasMic()
      && !!(P.FileServer&&P.FileServer.uploadFile) && !!P.Nsd && !!P.CapacitorHttp;
  }
  function canRespond(){
    var P=plugins();
    return isNativeApp() && platform()==='android' && hasMic()
      && !!(P.FileServer&&P.FileServer.setTapRelay);
  }
  function fileReady(){ return !!(window._lastSavedUri && window._lastServerFile); }

  function refresh(){
    var a=$('btn-tap-connect'); if(a) a.style.display = (canInitiate()&&fileReady()) ? '' : 'none';
    var b=$('btn-tap-listen');  if(b) b.style.display = (canRespond()&&window._gfRecvReady) ? '' : 'none';
  }

  /* ---------- sensors ----------
     Audio: raw PCM with the browser's voice processing OFF (noise suppression
     and AGC flatten exactly the transients we look for). Frames go straight to
     the detector and are dropped; nothing is buffered, recorded or sent. */
  function startSensors(motionPermission){
    return function(cb){
      var h={audio:false,motion:false}, stream=null, ctx=null, proc=null, src=null, sink=null, onMotion=null, stopped=false;
      h.stop=function(){
        stopped=true;
        if(onMotion) window.removeEventListener('devicemotion',onMotion);
        try{ if(proc){ proc.onaudioprocess=null; proc.disconnect(); } }catch(e){}
        try{ if(src) src.disconnect(); }catch(e){}
        try{ if(sink) sink.disconnect(); }catch(e){}
        if(stream) stream.getTracks().forEach(function(t){ try{t.stop();}catch(e){} });
        if(ctx&&ctx.close) ctx.close().catch(function(){});
      };
      var motionP = Promise.resolve(false);
      if(cb.wantMotion && 'DeviceMotionEvent' in window){
        motionP = Promise.resolve(motionPermission).then(function(state){
          if(state && state!=='granted') return false;
          return new Promise(function(res){
            var first=true, timer=setTimeout(function(){ res(false); },500);
            onMotion=function(e){
              var a=e.accelerationIncludingGravity||e.acceleration;
              if(!a||a.x==null) return;
              if(first){ first=false; clearTimeout(timer); res(true); }
              if(!stopped) cb.onMotion(perfNow(),a.x||0,a.y||0,a.z||0);
            };
            window.addEventListener('devicemotion',onMotion);
          });
        }).catch(function(){ return false; });
      }
      var audioP = navigator.mediaDevices.getUserMedia({audio:{echoCancellation:false,noiseSuppression:false,autoGainControl:false,channelCount:1}})
        .then(function(s){
          stream=s;
          if(stopped){ h.stop(); return true; }
          var AC=window.AudioContext||window.webkitAudioContext;
          ctx=new AC();
          if(ctx.resume) ctx.resume().catch(function(){});
          src=ctx.createMediaStreamSource(s);
          proc=ctx.createScriptProcessor(1024,1,1);
          sink=ctx.createGain(); sink.gain.value=0;     // processor must reach the destination to run; silent
          var rate=ctx.sampleRate;
          proc.onaudioprocess=function(e){
            if(stopped) return;
            var data=e.inputBuffer.getChannelData(0);
            cb.onAudioFrame(data, perfNow()-data.length/rate*1000, rate);
          };
          src.connect(proc); proc.connect(sink); sink.connect(ctx.destination);
          return true;
        });
      return Promise.all([
        audioP.then(function(v){return {ok:v};},function(err){return {ok:false,err:err};}),
        motionP
      ]).then(function(r){
        h.audio=!!r[0].ok; h.motion=!!r[1];
        // The listener needs to hear. The tapped phone can fall back to motion.
        if(!h.audio && (!cb.wantMotion || !h.motion)){ h.stop(); throw (r[0].err||new Error('no microphone')); }
        return h;
      });
    };
  }

  /* ---------- LAN adapters (reuse existing NSD + native HTTP) ---------- */
  var discovery = {
    list: function(){
      var m=window._nearby||{}, out=[];
      Object.keys(m).forEach(function(k){
        var d=m[k], base=((d.url||'').match(/^(https?:\/\/[^\/?#]+)/)||[])[1];
        if(base) out.push({id:k,name:d.name||k,base:base,ip:d.ip||'',deviceId:d.deviceId||''});
      });
      return out;
    }
  };
  function transport(url, body){
    var H=plugins().CapacitorHttp;
    if(!H) return Promise.reject(new Error('no http'));
    return H.request({url:url,method:'POST',headers:{'Content-Type':'application/json'},data:body,connectTimeout:2500,readTimeout:5000})
      .then(function(r){ return {status:r.status, body:r.data}; });
  }

  /* ---------- sheet UI ---------- */
  var css = ''
    + '.tc-back{position:fixed;inset:0;background:rgba(0,0,0,.55);z-index:9000;display:none}'
    + '.tc-back.on{display:block}'
    + '.tc-sheet{position:fixed;left:0;right:0;bottom:0;z-index:9001;background:var(--bg2,#111827);border-top:1px solid var(--card-bd,rgba(255,255,255,.1));color:var(--t1,#fff);'
    + 'border-radius:22px 22px 0 0;padding:20px 16px calc(20px + env(safe-area-inset-bottom));transform:translateY(105%);'
    + 'transition:transform .25s ease;max-height:88vh;overflow:auto;box-shadow:0 -10px 40px rgba(0,0,0,.4)}'
    + '.tc-sheet.on{transform:none}'
    + '.tc-pulse{width:88px;height:88px;margin:4px auto 14px;border-radius:50%;display:flex;align-items:center;justify-content:center;'
    + 'font-size:40px;background:rgba(0,230,118,.12);border:2px solid rgba(0,230,118,.45)}'
    + '.tc-pulse.live{animation:tcP 1.4s ease-out infinite}'
    + '@keyframes tcP{0%{box-shadow:0 0 0 0 rgba(0,230,118,.45)}100%{box-shadow:0 0 0 22px rgba(0,230,118,0)}}'
    + '@media (prefers-reduced-motion:reduce){.tc-pulse.live{animation:none}}'
    + '.tc-t{font-size:19px;font-weight:800;text-align:center;margin-bottom:8px}'
    + '.tc-l{font-size:14px;color:var(--t2,#cfd3da);text-align:center;line-height:1.6}'
    + '.tc-note{font-size:11px;color:var(--t3,#8b919c);text-align:center;margin-top:12px;line-height:1.5}'
    + '.tc-acts{display:flex;flex-direction:column;gap:8px;margin-top:16px}'
    + '.tc-dev{display:flex;align-items:center;gap:10px;padding:12px;border-radius:14px;border:1px solid var(--card-bd2,#333);margin-top:8px;cursor:pointer}'
    + '.tc-dbg{margin-top:14px;padding:10px;border-radius:12px;background:rgba(255,255,255,.05);font:11px/1.5 "DM Mono",monospace;color:var(--t2,#ccc);word-break:break-all}'
    + '.tc-bar{height:8px;border-radius:4px;background:rgba(255,255,255,.1);position:relative;overflow:hidden;margin:4px 0}'
    + '.tc-bar i{position:absolute;left:0;top:0;bottom:0;background:var(--green,#00e676)}'
    + '.tc-bar b{position:absolute;top:0;bottom:0;width:2px;background:#ff5252}';

  var built=false, els={};
  function build(){
    if(built) return; built=true;
    var st=document.createElement('style'); st.textContent=css; document.head.appendChild(st);
    var back=document.createElement('div'); back.className='tc-back'; back.id='tc-back';
    var sh=document.createElement('div'); sh.className='tc-sheet'; sh.id='tc-sheet';
    sh.setAttribute('role','dialog'); sh.setAttribute('aria-modal','true'); sh.setAttribute('aria-labelledby','tc-title');
    sh.innerHTML='<div class="tc-pulse" id="tc-ic">👆</div>'
      +'<div class="tc-t" id="tc-title" aria-live="polite"></div>'
      +'<div class="tc-l" id="tc-l1"></div>'
      +'<div class="tc-l" id="tc-l2"></div>'
      +'<div id="tc-devs"></div>'
      +'<div class="tc-acts">'
      +  '<button class="btn btn-green" id="tc-retry" type="button" style="display:none">ลองอีกครั้ง</button>'
      +  '<button class="btn btn-ghost" id="tc-qr" type="button" style="display:none">ใช้ QR แทน</button>'
      +  '<button class="btn btn-ghost" id="tc-cancel" type="button">ยกเลิก</button>'
      +'</div>'
      +'<div class="tc-note">ประมวลผลเสียงในเครื่องเท่านั้น ไม่บันทึกและไม่ส่งออก</div>'
      +'<div class="tc-dbg" id="tc-dbg" style="display:none"></div>';
    document.body.appendChild(back); document.body.appendChild(sh);
    ['tc-ic','tc-title','tc-l1','tc-l2','tc-devs','tc-retry','tc-qr','tc-cancel','tc-dbg'].forEach(function(id){ els[id]=$(id); });
    back.addEventListener('click',close);
    els['tc-cancel'].addEventListener('click',close);
    els['tc-qr'].addEventListener('click',close);
    els['tc-retry'].addEventListener('click',function(){ begin(current.role); });
  }
  function show(){ build(); $('tc-back').classList.add('on'); $('tc-sheet').classList.add('on'); }
  function hide(){ var b=$('tc-back'),s=$('tc-sheet'); if(b)b.classList.remove('on'); if(s)s.classList.remove('on'); }
  function view(o){
    els['tc-ic'].textContent=o.ic||'👆';
    els['tc-ic'].classList.toggle('live',!!o.live);
    els['tc-title'].textContent=o.title||'';
    els['tc-l1'].textContent=o.l1||'';
    els['tc-l2'].textContent=o.l2||'';
    els['tc-retry'].style.display=o.retry?'':'none';
    els['tc-qr'].style.display=o.fallback?'':'none';
    els['tc-cancel'].textContent=o.done?'ปิดหน้านี้':'ยกเลิก';
    if(!o.keepDevs) els['tc-devs'].innerHTML='';
  }

  /* ---------- session ---------- */
  var current={role:null,svc:null,relayOff:null,closeTimer:null};
  var dbg={level:0,thr:0,floor:0,onsets:[],taps:[],pattern:null,state:'',hs:[],t0:0};

  function fallbackHint(role){
    return role==='initiator' ? 'ยังส่งได้ด้วย QR หรือรายชื่อเครื่องใกล้เคียงด้านล่าง' : 'ยังรับได้ด้วย QR หรือรหัส 4 ตัว';
  }

  function onState(role,e){
    dbg.state=e.state+(e.reason?(':'+e.reason):'');
    diag('tap.state',{role:role,state:e.state,reason:e.reason||''});
    switch(e.state){
      case 'starting':
        view({ic:'🎙️',title:'กำลังเปิดไมโครโฟน…'}); break;
      case 'listening':
        if(role==='initiator') view({ic:'👆',live:true,title:'เคาะเพื่อเชื่อมต่อ',l1:'นำมือถืออีกเครื่องมาไว้ใกล้ ๆ',l2:'เคาะมือถือ 2 ครั้ง'});
        else view({ic:'👂',live:true,title:'รอการเคาะเพื่อเชื่อมต่อ',l1:'นำมือถืออีกเครื่องมาไว้ใกล้ ๆ',l2:'ให้อีกเครื่องเคาะมือถือ 2 ครั้ง'});
        break;
      case 'detected':
        if(role==='initiator') view({ic:'📡',live:true,title:'กำลังค้นหาอุปกรณ์...',l1:'ทั้งสองเครื่องต้องอยู่ Wi-Fi เดียวกัน'});
        else view({ic:'👂',live:true,title:'ตรวจพบการเคาะ',l1:'รออีกเครื่องยืนยัน…'});
        break;
      case 'discovering':
        view({ic:'📡',live:true,title:'กำลังค้นหาอุปกรณ์...',l1:'ทั้งสองเครื่องต้องอยู่ Wi-Fi เดียวกัน'}); break;
      case 'handshaking':
        view({ic:'📲',live:true,title:'พบอุปกรณ์',l1:(e.device&&e.device.name)||'',l2:'กำลังยืนยัน…'}); break;
      case 'connected':
        if(role==='initiator'){
          view({ic:'✅',title:'เชื่อมต่อแล้ว ✓',l1:(e.device&&e.device.name)||'',done:true});
          sendTo(e.device);
        } else {
          view({ic:'✅',title:'เชื่อมต่อแล้ว — รอรับไฟล์',done:true});
          current.closeTimer=setTimeout(close,2500);
        }
        break;
      case 'choose':
        view({ic:'📲',title:'พบหลายเครื่อง — เลือกเครื่องที่ต้องการ',keepDevs:true});
        renderChoices(e.devices||[]);
        break;
      case 'timeout':
        view({ic:'🤔',title:'ไม่พบอุปกรณ์ ลองเคาะอีกครั้ง',
          l1: role==='initiator' ? 'ให้อีกเครื่องเปิดหน้ารับไฟล์ แล้วกด “รอการเคาะ”' : 'ให้อีกเครื่องกด “เคาะเพื่อเชื่อมต่อ” แล้วเคาะ 2 ครั้ง',
          l2: fallbackHint(role), retry:true, fallback:true});
        break;
      case 'failed':
        view({ic:'⚠️',
          title: e.reason==='permission' ? 'ไม่ได้รับอนุญาตให้ใช้ไมโครโฟน — ใช้ QR แทนได้' : 'เครื่องนี้ตรวจจับการเคาะไม่ได้ — ใช้ QR แทนได้',
          l1: fallbackHint(role), fallback:true, retry:e.reason==='permission'});
        break;
    }
    renderDebug();
  }

  function renderChoices(devs){
    var box=els['tc-devs']; box.innerHTML='';
    devs.forEach(function(d){
      var row=document.createElement('div'); row.className='tc-dev';
      var nm=document.createElement('div'); nm.style.flex='1'; nm.textContent=(d.name||'—')+(d.ip?(' · '+d.ip):'');
      var go=document.createElement('span'); go.textContent='ส่ง ›'; go.style.color='var(--green,#00e676)';
      row.appendChild(document.createTextNode('📲 ')); row.appendChild(nm); row.appendChild(go);
      row.addEventListener('click',function(){ sendTo(d); });
      box.appendChild(row);
    });
  }

  // Hand over to the existing one-tap push; nothing about the transfer changes.
  function sendTo(dev){
    if(!dev||!dev.uploadUrl) return;
    diag('tap.paired',{ip:dev.ip||'',errMs:dev.errMs||0});
    setTimeout(function(){
      close();
      if(typeof window.sendDirectTo==='function') window.sendDirectTo({name:dev.name,url:dev.uploadUrl,ip:dev.ip,deviceId:dev.deviceId});
      else say('ส่งตรงไม่ได้ — ใช้ QR แทน');
    },700);
  }

  function begin(role){
    stopSession();
    current.role=role;
    dbg={level:0,thr:0,floor:0,onsets:[],taps:[],pattern:null,state:'',hs:[],t0:perfNow()};
    show();
    if(els['tc-dbg']) els['tc-dbg'].style.display=debugMode?'':'none';

    // iOS 13+ only grants motion from inside the tap handler, so ask now
    // (before any await). Android/others resolve immediately.
    var motionPerm='granted';
    if(role==='initiator' && window.DeviceMotionEvent && typeof DeviceMotionEvent.requestPermission==='function'){
      try{ motionPerm=DeviceMotionEvent.requestPermission(); }catch(e){ motionPerm='denied'; }
    }

    var responder=null;
    if(role==='responder') responder=startResponder();
    if(role==='initiator' && typeof window.nearbyStartForSend==='function'){
      try{ window.nearbyStartForSend(); }catch(e){}   // fresh NSD scan for role=recv devices
    }

    var svc=new T.TapPairingService({
      now:perfNow,
      sensors:{start:startSensors(motionPerm)},
      discovery:discovery, transport:transport, responder:responder,
      onEvent:function(e){
        if(current.svc!==svc) return;
        if(e.type==='state') onState(role,e);
        else if(e.type==='level'){ dbg.level=e.level; dbg.thr=e.threshold; dbg.floor=e.floor||0; renderDebugLevel(); }
        else if(e.type==='onset'){ dbg.onsets.push(e.source+'@'+Math.round(e.t-dbg.t0)); dbg.onsets=dbg.onsets.slice(-8); renderDebug(); }
        else if(e.type==='tap'){ dbg.taps.push(Math.round(e.t-dbg.t0)+'('+e.source+')'); dbg.taps=dbg.taps.slice(-6); renderDebug(); }
        else if(e.type==='pattern'){ dbg.pattern=e.pattern; renderDebug(); }
        else if(e.type==='handshake'){ var h=e.ev; if(h.type!=='candidates'&&h.type!=='hello'){ dbg.hs.push(h.type+(h.reason?(':'+h.reason):'')+(h.device?(' '+(h.device.ip||h.device.base||'')):'')); dbg.hs=dbg.hs.slice(-6); renderDebug(); } else if(h.type==='candidates'){ dbg.cands=h.count; } }
      }
    });
    if(responder) responder.d.onEvent=function(e){
      dbg.hs.push(e.type+(e.reason?(':'+e.reason):'')); dbg.hs=dbg.hs.slice(-6); renderDebug();
      if(e.type==='paired') svc.markPaired({});
    };
    current.svc=svc;
    svc.start(role);
  }

  function startResponder(){
    var FS=plugins().FileServer;
    var responder=new T.TapResponder({
      now:perfNow, deviceName:devName(), deviceId:'',
      issueUploadToken:function(tok,ttl){ return FS.setTapToken({token:tok,ttlMs:ttl}); }
    });
    var handle=null, alive=true;
    if(!FS||!FS.setTapRelay) return responder;   // dev-server debug session: detector only
    FS.setTapRelay({enabled:true}).catch(function(){});
    handle=FS.addListener('tapRequest',function(ev){
      if(!alive||!ev) return;
      responder.handle(ev.path,ev.body).then(function(r){
        return FS.tapRespond({id:ev.id,status:r.status,body:JSON.stringify(r.body)});
      }).catch(function(){ FS.tapRespond({id:ev.id,status:500,body:'{"ok":false}'}).catch(function(){}); });
    });
    current.relayOff=function(){
      alive=false;
      FS.setTapRelay({enabled:false}).catch(function(){});
      Promise.resolve(handle).then(function(h){ if(h&&h.remove) h.remove(); }).catch(function(){});
    };
    return responder;
  }

  function stopSession(){
    if(current.closeTimer){ clearTimeout(current.closeTimer); current.closeTimer=null; }
    var svc=current.svc; current.svc=null;
    if(svc) svc.cancel(true);
    if(current.relayOff){ current.relayOff(); current.relayOff=null; }
  }
  function close(){ stopSession(); hide(); }

  /* ---------- debug panel (debuggable builds / local dev server only) ---------- */
  function renderDebugLevel(){
    if(!debugMode) return;
    var bar=$('tc-dbg-bar'); if(!bar) return;
    var scale=Math.max(0.05,dbg.thr*2.5);
    bar.firstChild.style.width=Math.min(100,dbg.level/scale*100)+'%';
    bar.lastChild.style.left=Math.min(100,dbg.thr/scale*100)+'%';
    var n=$('tc-dbg-lv'); if(n) n.textContent='level '+dbg.level.toFixed(3)+' · floor '+dbg.floor.toFixed(4)+' · thr '+dbg.thr.toFixed(3);
  }
  function renderDebug(){
    if(!debugMode||!els['tc-dbg']) return;
    var p=dbg.pattern;
    els['tc-dbg'].innerHTML='<div>DEBUG · state <b>'+esc(dbg.state)+'</b> · candidates '+(dbg.cands||0)+'</div>'
      +'<div class="tc-bar" id="tc-dbg-bar"><i></i><b></b></div><div id="tc-dbg-lv"></div>'
      +'<div>peaks: '+esc(dbg.onsets.join('  '))+'</div>'
      +'<div>taps(ms): '+esc(dbg.taps.join('  '))+'</div>'
      +'<div>pattern: '+(p?esc(p.count+' taps · '+p.intervals.join('/')+' ms'):'—')+'</div>'
      +'<div>handshake: '+esc(dbg.hs.join(' → ')||'—')+'</div>';
    renderDebugLevel();
  }
  function esc(s){ return String(s).replace(/[&<>"]/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c];}); }

  /* ---------- wiring ---------- */
  function onTapConnect(){
    if(!canInitiate()){ say('ส่งตรงไม่ได้ — ใช้ QR แทน'); return; }
    if(!fileReady()){ say('เลือกไฟล์ก่อน'); return; }
    begin('initiator');
  }
  function onTapListen(){
    if(!canRespond()||!window._gfRecvReady){ say('ฟีเจอร์นี้ใช้ได้เฉพาะแอป Android'); return; }
    begin('responder');
  }
  function init(){
    var a=$('btn-tap-connect'); if(a) a.addEventListener('click',onTapConnect);
    var b=$('btn-tap-listen');  if(b) b.addEventListener('click',onTapListen);
    // The mic must not outlive the screen: stop when the app goes to background.
    document.addEventListener('visibilitychange',function(){ if(document.hidden && current.svc) close(); });
    refresh();
  }
  if(document.readyState==='loading') document.addEventListener('DOMContentLoaded',init); else init();

  window.GFTapUI = {
    refresh: refresh,
    close: close,
    // Local dev server only: run a detector session without the native pieces
    // (discovery will simply find nothing) to tune thresholds in a browser.
    debugStart: function(role){ if(debugMode) begin(role||'initiator'); }
  };
})();

/*
 * goodfile to goodfile, no QR.
 *
 * While the app is open it announces itself on the Wi-Fi. The other phone picks a file, taps this
 * phone's name, and this one asks before anything is transferred. The announcement carries no
 * token: the upload token is handed out only after the user accepts.
 */
(function(){
  'use strict';
  var PORT=8081, STALLED_MS=60000;
  function $(id){return document.getElementById(id);}
  function plugins(){return (window.Capacitor&&window.Capacitor.Plugins)||{};}
  function isAndroid(){return !!(window.Capacitor&&window.Capacitor.getPlatform&&window.Capacitor.getPlatform()==='android');}
  function enabled(){try{return localStorage.getItem('gf_ready')!=='off';}catch(e){return true;}}
  function say(m){if(window.toast)window.toast(m);}

  /* ---------- being visible ---------- */
  function port(){return window._recvPort||PORT;} // differs when another app holds 8081
  // Port that answers "may I send you a file?", put in every announcement; 0 = don't ask us.
  window.gfAskPort=function(){return isAndroid()&&enabled()&&window._recvSrvUp?port():0;};

  function sync(){
    var P=plugins(),FS=P.FileServer;
    if(!isAndroid()||!FS||!FS.setOffers||!P.Nsd)return;
    var on=enabled()&&!document.hidden;
    FS.setOffers({enabled:on}).catch(function(){});
    if(!on){if(window._nsdRole==='ready')window.nsdUnregister();return;}
    if(window._recvSrvUp){announce();return;}
    window._recvSrvUp=true;
    FS.startReceiveServer({port:PORT}).then(function(r){window._recvPort=r&&r.port;announce();}).catch(function(){window._recvSrvUp=false;});
  }
  // While sending, or on the Receive screen, that announcement is already up.
  function announce(){if(!window._nsdRole&&enabled()&&!document.hidden)window.nsdRegister(port(),'','','ready');}

  /* ---------- receiving ---------- */
  var cur=null; // the offer on screen: {id,count,got,files,accepted,done,seen}
  function build(){
    if($('of-sheet'))return;
    var st=document.createElement('style');
    st.textContent='.of-back{position:fixed;inset:0;background:rgba(0,0,0,.6);z-index:9100;display:none;align-items:flex-end;justify-content:center}.of-back.on{display:flex}'
      +'.of-sheet{width:100%;max-width:520px;background:var(--bg2);color:var(--t1);border-top:1px solid var(--card-bd);border-radius:22px 22px 0 0;padding:24px 18px calc(22px + var(--sb,0px));text-align:center}'
      +'.of-ic{font-size:44px;line-height:1.2}.of-t{font-size:18px;font-weight:700;margin-top:8px;overflow-wrap:anywhere}.of-s{font-size:13px;color:var(--t3);margin-top:6px;overflow-wrap:anywhere;line-height:1.6}'
      +'.of-track{height:6px;border-radius:6px;background:var(--card-bd);overflow:hidden;margin-top:16px;display:none}.of-fill{height:100%;width:0;background:var(--green)}'
      +'.of-btns{display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-top:20px}';
    document.head.appendChild(st);
    var back=document.createElement('div');back.className='of-back';back.id='of-sheet';
    back.innerHTML='<div class="of-sheet" role="dialog" aria-modal="true" aria-labelledby="of-t"><div class="of-ic">📲</div><div class="of-t" id="of-t"></div><div class="of-s" id="of-s"></div>'
      +'<div class="of-track" id="of-track"><div class="of-fill" id="of-fill"></div></div>'
      +'<div class="of-btns"><button class="btn btn-ghost" id="of-no" type="button"></button><button class="btn btn-green" id="of-yes" type="button"></button></div></div>';
    document.body.appendChild(back);
    $('of-no').addEventListener('click',function(){
      if(cur&&cur.accepted&&!cur.done){show(false);return;} // hidden; comes back when finished
      if(cur&&!cur.accepted)answer(false);
      close();
    });
    $('of-yes').addEventListener('click',function(){
      if(!cur)return;
      if(!cur.accepted){answer(true);return;}
      var files=cur.files;
      close();
      if(files.length>1){if(window.go)window.go('recv');}
      else if(files[0]&&window.recvOpenFile)window.recvOpenFile(files[0].path,files[0].name);
    });
  }
  function show(on){var s=$('of-sheet');if(s)s.classList.toggle('on',on);}
  function close(){cur=null;show(false);}
  function buttons(no,yes){
    $('of-no').textContent=no;
    var y=$('of-yes');y.textContent=yes||'';y.style.display=yes?'':'none';
    $('of-no').parentNode.style.gridTemplateColumns=yes?'1fr 1fr':'1fr';
  }
  function onOffer(o){
    if(!o||!o.id)return;
    if(cur&&cur.accepted&&!cur.done&&Date.now()-cur.seen<STALLED_MS){
      plugins().FileServer.answerOffer({id:o.id,accept:false}).catch(function(){});
      return; // still receiving the previous one
    }
    build();
    cur={id:o.id,count:Math.max(1,+o.count||1),got:0,files:[],accepted:false,done:false,seen:Date.now()};
    // Names come from the other device: text only, never HTML.
    $('of-t').textContent=(o.device||'Android')+' ต้องการส่งไฟล์ให้คุณ';
    $('of-s').textContent=(o.name||'')+(o.size>0&&window.fmt?' · '+window.fmt(+o.size):'')+(o.ip?' · '+o.ip:'');
    $('of-track').style.display='none';$('of-fill').style.width='0';
    buttons('ไม่รับไฟล์นี้','รับไฟล์');
    show(true);
    try{if(navigator.vibrate)navigator.vibrate([60,60,60]);}catch(e){}
  }
  function answer(yes){
    var c=cur;if(!c)return;
    if(yes){
      c.accepted=true;c.seen=Date.now();
      $('of-t').textContent='กำลังรับไฟล์…';$('of-track').style.display='block';
      buttons('ซ่อนไว้ก่อน','');
    }
    plugins().FileServer.answerOffer({id:c.id,accept:yes}).catch(function(){
      if(cur===c)close();
      if(yes)say('❌ อีกเครื่องยกเลิกการส่งแล้ว');
    });
  }
  function onClosed(o){if(cur&&o&&o.id===cur.id&&!cur.accepted){close();say('❌ อีกเครื่องยกเลิกการส่งแล้ว');}}
  function mine(e){if(!cur||!cur.accepted||cur.done||!e||e.offer!==cur.id)return false;cur.seen=Date.now();return true;}
  function fill(done){$('of-fill').style.width=Math.min(100,done/cur.count*100)+'%';}
  function onProgress(p){if(mine(p)&&p.total>0)fill(cur.got+p.received/p.total);}
  function onReceived(f){
    if(!mine(f))return;
    cur.got++;cur.files.push({name:f.fileName,path:f.path});
    fill(cur.got);
    if(cur.got<cur.count){$('of-s').textContent=cur.got+' / '+cur.count;return;}
    cur.done=true;
    $('of-t').textContent='รับไฟล์สำเร็จ ✓';
    $('of-s').textContent=cur.count>1?'จำนวนไฟล์: '+cur.count:f.fileName;
    buttons('ปิดหน้าต่างนี้',cur.count>1?'ดูไฟล์ที่รับมา':'📂 เปิดไฟล์');
    show(true);
    if(window.playReceiveBell)window.playReceiveBell();
  }
  function onFailed(f){
    if(!mine(f))return;
    cur.done=true;
    $('of-t').textContent='รับไฟล์ไม่สำเร็จ';$('of-s').textContent='การเชื่อมต่อหลุดระหว่างทาง ให้อีกเครื่องส่งใหม่';
    $('of-track').style.display='none';buttons('ปิดหน้าต่างนี้','');
    show(true);
  }

  /* ---------- sending ---------- */
  // Asks the other phone. Resolves with the upload URL once its user accepts.
  window.gfAskToSend=function(dev,files){
    var H=plugins().CapacitorHttp,base=((dev.url||'').match(/^https?:\/\/[^\/?#]+/)||[])[0];
    if(!H||!base)return Promise.reject(new Error('unreachable'));
    var size=0;files.forEach(function(f){size+=Math.max(0,+f.size||0);});
    return H.request({url:base+'/api/offer',method:'POST',connectTimeout:8000,readTimeout:45000,
      headers:{'Content-Type':'application/json','X-Goodfile':'1'},
      data:{device:window.getDeviceName?window.getDeviceName():'Android',
        name:(files[0].name||'file')+(files.length>1?' +'+(files.length-1):''),size:size,count:files.length}
    }).then(function(r){
      var d=r.data;if(typeof d==='string'){try{d=JSON.parse(d);}catch(e){d={};}}
      if(r.status===200&&d&&d.accept&&d.token)return base+'/upload?t='+encodeURIComponent(d.token);
      var why={200:'declined',404:'off',429:'busy'}[r.status]||'';
      var e=new Error(why||'HTTP '+r.status);e.offer=why;throw e;
    });
  };

  function init(){
    var FS=plugins().FileServer;
    if(!isAndroid()||!FS||!FS.setOffers)return;
    FS.addListener('sendOffer',onOffer);
    FS.addListener('offerClosed',onClosed);
    FS.addListener('receiveProgress',onProgress);
    FS.addListener('fileReceived',onReceived);
    FS.addListener('receiveFailed',onFailed);
    if(window.bindReceiveListener)window.bindReceiveListener(FS);
    document.addEventListener('visibilitychange',function(){
      sync();
      // Searching keeps the Wi-Fi radio busy: only while the send screen is in front.
      if(document.hidden)plugins().Nsd.stopDiscovery().catch(function(){});
      else if(window.srvURL&&$('s-qr').classList.contains('on'))window.nearbyStartForSend();
    });
    var hint=$('nearby-empty');if(hint)hint.style.display='';
    var row=$('ready-row'),box=$('set-ready');
    if(row&&box){
      row.style.display='';box.checked=enabled();
      box.addEventListener('change',function(){try{localStorage.setItem('gf_ready',box.checked?'on':'off');}catch(e){}sync();});
    }
    // The browser string hides or pads the model name on newer phones; ask Android.
    (FS.getBuildInfo?FS.getBuildInfo():Promise.resolve()).then(function(b){if(b&&b.model)window._gfModel=b.model;}).catch(function(){}).then(sync);
  }
  window.gfReadySync=sync;
  if(document.readyState==='complete')setTimeout(init,600);
  else window.addEventListener('load',function(){setTimeout(init,600);});
})();

// Shared helpers for the Stage 1 forms. No third-party code except Cloudflare Turnstile.
(function(){
  var C = window.SC_CONFIG || {};
  var ready = !!(C.FUNCTIONS_URL && C.TURNSTILE_SITE_KEY);

  function $(s,r){return (r||document).querySelector(s)}
  function esc(t){var d=document.createElement('div');d.textContent=t;return d.innerHTML}

  // Fill the shared header/footer/phone bits from config
  document.querySelectorAll('[data-phone]').forEach(function(a){a.textContent=C.OFFICE_PHONE_DISPLAY;a.href='tel:'+C.OFFICE_PHONE_TEL});
  document.querySelectorAll('[data-email]').forEach(function(a){if(C.OFFICE_EMAIL){a.textContent=C.OFFICE_EMAIL;a.href='mailto:'+C.OFFICE_EMAIL}});
  document.querySelectorAll('[data-hours]').forEach(function(e){e.textContent=C.OFFICE_HOURS});

  // Turnstile
  var tsToken='';
  function loadTurnstile(){
    if(!ready) return;
    window.__scTsLoaded=function(){
      window.turnstile.render('#turnstile',{sitekey:C.TURNSTILE_SITE_KEY,callback:function(t){tsToken=t},'expired-callback':function(){tsToken=''},'error-callback':function(){tsToken=''}});
    };
    var s=document.createElement('script');
    s.src='https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit&onload=__scTsLoaded';
    s.async=true;s.defer=true;document.head.appendChild(s);
  }

  function setBusy(btn,busy,label){btn.disabled=busy;btn.textContent=busy?'Sending…':label}

  async function post(fn,payload){
    payload.turnstile=tsToken;
    var r=await fetch(C.FUNCTIONS_URL.replace(/\/$/,'')+'/'+fn,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(payload)});
    var data={};try{data=await r.json()}catch(e){}
    tsToken='';if(window.turnstile)try{window.turnstile.reset()}catch(e){}
    if(!r.ok||data.error) throw new Error(data.error||'Something went wrong. Please call the office.');
    return data;
  }

  // Repeating blocks (occupants, pets, vehicles). template = element id of a <template>.
  function repeater(listId,tplId,max,addBtnId){
    var list=$('#'+listId),tpl=$('#'+tplId),add=$('#'+addBtnId);
    function count(){return list.children.length}
    function addOne(){
      if(count()>=max) return;
      var n=tpl.content.firstElementChild.cloneNode(true);
      n.querySelector('[data-remove]').addEventListener('click',function(){n.remove();add.hidden=false});
      list.appendChild(n);
      if(count()>=max) add.hidden=true;
    }
    add.addEventListener('click',addOne);
    return {addOne:addOne,read:function(){
      return Array.prototype.map.call(list.children,function(el){
        var o={};el.querySelectorAll('[data-k]').forEach(function(i){o[i.getAttribute('data-k')]=i.value});return o;
      });
    }};
  }

  window.SC={C:C,ready:ready,$:$,esc:esc,loadTurnstile:loadTurnstile,post:post,setBusy:setBusy,repeater:repeater};

  document.addEventListener('DOMContentLoaded',function(){
    if(!ready){
      var n=$('#notready'); if(n) n.hidden=false;
      var b=$('#submit'); if(b) b.disabled=true;
    }
  });
})();

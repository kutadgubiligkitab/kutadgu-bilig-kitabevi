/*
  admin-new-upload.js: upload progress and retry for pictures on the new admin page only.
  It wraps KutadguCoverImage.postR2CoverUpload and hands it a fetch stand-in that sends the same request
  (same address, headers, key and body) with XMLHttpRequest, so progress can be shown. A request that gets no
  answer (weak connection) or a busy-server answer is repeated up to 3 times with the same key.
  The shared cover code and the previous admin page are not changed.
*/
(function(){
"use strict";

const api=window.KutadguCoverImage;
if(!api||typeof api.postR2CoverUpload!=="function"||api.postR2CoverUpload.__knWrapped)return;
const original=api.postR2CoverUpload;

const state={waits:[2000,5000,10000],timeoutMs:120000};
let box=null,skipWait=null;

function ensureBox(){
  if(box&&box.isConnected)return box;
  const footer=document.querySelector("#bookForm .admin-book-form-footer");
  if(!footer)return null;
  box=document.createElement("div");
  box.id="knUpload";box.className="kn-upload";box.hidden=true;box.setAttribute("role","status");
  const text=document.createElement("p");text.className="kn-upload-text";
  const bar=document.createElement("div");bar.className="kn-upload-bar";
  const fill=document.createElement("i");bar.appendChild(fill);
  const now=document.createElement("button");now.type="button";now.id="knUploadRetry";now.className="kn-btn";now.hidden=true;now.textContent="ھازىرلا قايتا سىناش";
  now.addEventListener("click",()=>{if(skipWait)skipWait()});
  box.appendChild(text);box.appendChild(bar);box.appendChild(now);
  const actions=footer.querySelector(".kn-save-actions");
  footer.insertBefore(box,actions||null);
  return box;
}
function show(msg,pct,retryBtn){
  const b=ensureBox();
  if(!b)return;
  b.hidden=false;
  b.querySelector(".kn-upload-text").textContent=msg;
  const bar=b.querySelector(".kn-upload-bar");
  bar.hidden=pct==null;
  if(pct!=null)b.querySelector("i").style.width=Math.max(0,Math.min(100,pct))+"%";
  b.querySelector("#knUploadRetry").hidden=!retryBtn;
}
function hide(){if(box)box.hidden=true}

function wait(ms){
  return new Promise(resolve=>{
    let done=false;
    const finish=()=>{if(done)return;done=true;clearTimeout(t);window.removeEventListener("online",finish);skipWait=null;resolve()};
    const t=setTimeout(finish,ms);
    window.addEventListener("online",finish);
    skipWait=finish;
  });
}

function sendOnce(url,init){
  return new Promise(resolve=>{
    const xhr=new XMLHttpRequest();
    xhr.open(init.method||"POST",url,true);
    xhr.timeout=state.timeoutMs;
    const h=init.headers||{};
    Object.keys(h).forEach(k=>xhr.setRequestHeader(k,h[k]));
    xhr.upload.onprogress=e=>{
      if(e.lengthComputable&&e.total>0)show("رەسىم يوللىنىۋاتىدۇ "+Math.round(e.loaded/e.total*100)+"%",e.loaded/e.total*100,false);
    };
    const end=status=>{
      let parsed=null;
      try{parsed=xhr.responseText?JSON.parse(xhr.responseText):null}catch(e){parsed=null}
      resolve({status,ok:status>=200&&status<300,json:()=>Promise.resolve(parsed)});
    };
    xhr.onload=()=>end(xhr.status);
    xhr.onerror=()=>resolve(null);
    xhr.ontimeout=()=>resolve(null);
    xhr.onabort=()=>resolve(null);
    show("رەسىم يوللىنىۋاتىدۇ 0%",0,false);
    try{xhr.send(init.body)}catch(e){resolve(null)}
  });
}
const RETRY_STATUS={429:1,502:1,503:1,504:1};

async function progressFetch(url,init){
  const headers=(init&&init.headers)||{};
  // delivery copies of the picture are optional extras: send them the plain way, without the bar
  if(headers["x-kutadgu-source-key"])return window.fetch(url,init);
  const max=1+state.waits.length;
  for(let attempt=0;attempt<max;attempt++){
    const res=await sendOnce(url,init);
    if(res&&!RETRY_STATUS[res.status]){hide();return res}
    if(attempt===max-1){
      hide();
      if(res)return res;
      throw new Error("تور ئاجىز، رەسىم يوللانمىدى. كىتاب ئۇچۇرى ساقلانغان، تور ياخشىلانغاندا قايتا ساقلاڭ.");
    }
    const secs=Math.round(state.waits[attempt]/1000);
    show("تور ئاجىز. "+secs+" سېكۇنتتىن كېيىن قايتا سىنايمىز ("+(attempt+1)+"/"+state.waits.length+")",null,true);
    await wait(state.waits[attempt]);
  }
}

function wrapped(opts){
  const o=Object.assign({},opts||{});
  if(!o.fetchImpl)o.fetchImpl=progressFetch;
  return original.call(api,o).finally(()=>{if(!skipWait)hide()});
}
wrapped.__knWrapped=true;
api.postR2CoverUpload=wrapped;
window.KnUpload=state;
})();

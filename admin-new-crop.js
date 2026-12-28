/*
  admin-new-crop.js: the document-scan screen for book covers and inner pages. Loaded only when a photo is chosen.
  Step 1: the four corners of the book or page (found by itself, dragged by hand if wrong).
  Step 2: the flattened picture, with shadows removed, in one of four looks.
  KnCrop.open(file, {title, kind, onRetake}) resolves to:
    {file}             the scanned picture (JPEG) to use
    {file, plain:true} the original picture, used as it is (also «بىكار قىلىش»)
    {retake:true}      the person wants to take another photo
    null               left with the back button: nothing is added
  kind is "cover" (starts in «رەڭلىك») or "inner" (starts in «كۈلرەڭ»).
  Nothing leaves the phone here. Uploading stays in the existing save code.
*/
(function(){
"use strict";
const Core=window.KutadguCropCore;
if(!Core)return;

const WORK_EDGE=3200;      // working copy of the photo, long side
const DETECT_EDGE=320;     // copy used for finding the corners
const OUT_EDGE=2400;       // longest side of the finished picture
const PREVIEW_EDGE=1000;   // the looks are shown on a copy this size
const PAD=14;              // room around the picture, so a handle on its very edge can still be taken

const $=(s,r)=>(r||document).querySelector(s);
const ICON_BACK='<svg class="ks-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg>';
const ICON_COMPARE='<svg class="ks-icon" viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="4" width="16" height="16" rx="2"/><path d="M12 4v16M15 8h2M15 12h2M15 16h2"/></svg>';
const FAILED="كېسىش مەغلۇپ بولدى.";

let root=null;
let state=null;

function ensureRoot(){
  if(root)return root;
  root=document.createElement("div");
  root.id="knCrop";
  root.hidden=true;
  root.innerHTML=`
  <div class="ks-top"><button type="button" class="ks-back" id="knCropBack" aria-label="قايتىش">${ICON_BACK}</button><h2 id="knCropTitle">رەسىمنى كېسىش</h2></div>
  <div class="ks-stage" id="knCropStage">
    <figure class="ks-pane" id="knScanBefore" hidden><canvas id="knScanOrig"></canvas><figcaption>ئەسلى رەسىم</figcaption></figure>
    <figure class="ks-pane">
      <div class="ks-wrap" id="knCropWrap">
        <canvas id="knCropCanvas"></canvas>
        <svg id="knCropSvg" class="ks-svg"></svg>
        <canvas id="knCropLoupe" class="ks-loupe" width="104" height="104" hidden></canvas>
      </div>
      <figcaption id="knScanCaption" hidden></figcaption>
    </figure>
    <button type="button" class="ks-compare" id="knScanCompare" aria-label="ئەسلى رەسىم" aria-pressed="false" hidden>${ICON_COMPARE}</button>
    <div class="ks-busy" id="knCropBusy" hidden><i class="ks-spin"></i><span>رەسىم تەييارلىنىۋاتىدۇ...</span></div>
  </div>
  <p class="ks-hint" id="knCropHint"></p>
  <div class="ks-bar">
    <div class="ks-modes" id="knScanModes" role="group" hidden>
      <button type="button" class="ks-mode" data-mode="color">رەڭلىك</button>
      <button type="button" class="ks-mode" data-mode="gray">كۈلرەڭ</button>
      <button type="button" class="ks-mode" data-mode="bw">قارا-ئاق</button>
      <button type="button" class="ks-mode" data-mode="original">ئەسلى رەسىم</button>
    </div>
    <div class="ks-row">
      <button type="button" class="ks-btn" id="knCropRotate">90° ئايلاندۇرۇش</button>
      <button type="button" class="ks-btn" id="knCropRetake">قايتا تارتىش</button>
      <button type="button" class="ks-btn" id="knCropAuto">ئاپتوماتىك</button>
    </div>
    <div class="ks-pair">
      <button type="button" class="ks-btn ks-primary" id="knCropGo">كېسىپ توغرىلاش</button>
      <button type="button" class="ks-btn" id="knCropPlain">كېسىشسىز ئىشلىتىش</button>
    </div>
    <button type="button" class="ks-btn ks-cancel" id="knCropCancel">بىكار قىلىش</button>
  </div>`;
  document.body.appendChild(root);
  $("#knCropBack").addEventListener("click",()=>finish(null));
  // leaving the scan step keeps the picture exactly as it was chosen
  $("#knCropCancel").addEventListener("click",usePlain);
  $("#knCropPlain").addEventListener("click",usePlain);
  // the camera is opened from inside this tap, because the phone only allows that right after a touch
  $("#knCropRetake").addEventListener("click",()=>{if(state&&typeof state.onRetake==="function"){try{state.onRetake()}catch(e){}}finish({retake:true})});
  $("#knCropRotate").addEventListener("click",()=>{if(state&&state.work)state.stage==="edit"?rotateEdit():rotateResult()});
  $("#knCropAuto").addEventListener("click",()=>{if(!state||!state.work)return;if(state.stage==="edit"){autoDetect();state.lastGood=copy(state.quad);draw()}else backToEdit()});
  $("#knCropGo").addEventListener("click",()=>{if(state&&state.work)state.stage==="edit"?crop():accept()});
  $("#knScanModes").addEventListener("click",e=>{const b=e.target.closest("[data-mode]");if(b&&state&&state.stage==="result")showMode(b.dataset.mode)});
  $("#knScanCompare").addEventListener("click",()=>{if(state){state.compare=!state.compare;layout()}});
  window.addEventListener("resize",()=>{if(state&&!root.hidden)layout()});
  document.addEventListener("keydown",e=>{
    const dlg=document.getElementById("knDialog");
    if(e.key==="Escape"&&state&&!root.hidden&&!(dlg&&!dlg.hidden))finish(null);
  });
  return root;
}

const copy=quad=>quad.map(p=>p.slice());
const tick=()=>new Promise(r=>setTimeout(r,30)); // lets the screen paint before the heavy work
function busy(on){$("#knCropBusy").hidden=!on}
function show(on){
  ensureRoot();
  root.hidden=!on;
  document.body.classList.toggle("kn-crop-open",on);
}
function finish(result){
  if(!state)return;
  const s=state;state=null;
  show(false);
  ["#knCropCanvas","#knScanOrig"].forEach(sel=>{const c=$(sel);if(c){c.width=1;c.height=1}});
  s.resolve(result);
}

function newCanvas(w,h){const c=document.createElement("canvas");c.width=w;c.height=h;return c}
function toCanvas(img){
  const c=newCanvas(img.width,img.height);
  c.getContext("2d").putImageData(new ImageData(img.data,img.width,img.height),0,0);
  return c;
}
const pixels=c=>c.getContext("2d").getImageData(0,0,c.width,c.height);
function scaled(src,edge){
  const k=Math.min(1,edge/Math.max(src.width,src.height));
  const c=newCanvas(Math.max(8,Math.round(src.width*k)),Math.max(8,Math.round(src.height*k)));
  c.getContext("2d").drawImage(src,0,0,c.width,c.height);
  return c;
}
function canvasToBlob(canvas,type,q){
  return new Promise((resolve,reject)=>canvas.toBlob(b=>b?resolve(b):reject(new Error("toBlob")),type,q));
}
function loadImage(file){
  return new Promise((resolve,reject)=>{
    const url=URL.createObjectURL(file);
    const img=new Image(); // shows a phone photo the right way up (EXIF)
    img.onload=()=>{resolve({img,url})};
    img.onerror=()=>{URL.revokeObjectURL(url);reject(new Error("decode"))};
    img.src=url;
  });
}
async function makeWorkCanvas(file){
  const {img,url}=await loadImage(file);
  try{
    const w=img.naturalWidth,h=img.naturalHeight;
    if(!w||!h)throw new Error("size");
    const k=Math.min(1,WORK_EDGE/Math.max(w,h));
    const c=newCanvas(Math.max(1,Math.round(w*k)),Math.max(1,Math.round(h*k)));
    const x=c.getContext("2d");
    x.fillStyle="#fff";x.fillRect(0,0,c.width,c.height); // see-through parts stay white, not black
    x.drawImage(img,0,0,c.width,c.height);
    return c;
  }finally{URL.revokeObjectURL(url)}
}

/* ---------- the corners ---------- */

function autoDetect(){
  const r=Core.detectQuad(pixels(scaled(state.work,DETECT_EDGE)));
  state.quad=copy(r.corners);
  $("#knCropHint").textContent=r.found
    ?"ئاپتوماتىك تېپىلدى. تۆت بۇلۇڭنى بارمىقىڭىز بىلەن سۆرەپ توغرىلاڭ."
    :"ئاپتوماتىك تاپالمىدى. تۆت بۇلۇڭنى ئۆزىڭىز كىتابنىڭ بۇلۇڭىغا ئېلىپ بېرىڭ.";
  root.dataset.found=r.found?"1":"0";
}

function fit(canvas,src,maxW,maxH){
  const k=Math.min(maxW/src.width,maxH/src.height);
  const w=Math.max(40,Math.floor(src.width*k)),h=Math.max(40,Math.floor(src.height*k));
  const dpr=window.devicePixelRatio>1?2:1;
  canvas.width=w*dpr;canvas.height=h*dpr;
  canvas.style.width=w+"px";canvas.style.height=h+"px";
  return {w,h};
}
function layout(){
  if(!state||!state.work)return;
  const stage=$("#knCropStage"),result=state.stage==="result";
  const wide=result&&stage.clientWidth>=700; // room for the original and the result side by side
  const before=$("#knScanBefore"),caption=$("#knScanCaption"),compare=$("#knScanCompare");
  if(!result||wide)state.compare=false;
  before.hidden=!wide;
  compare.hidden=!result||wide;
  compare.setAttribute("aria-pressed",String(!!state.compare));
  caption.hidden=!(wide||state.compare);
  caption.textContent=state.compare?"ئەسلى رەسىم":"نەتىجە";
  const maxW=wide?(stage.clientWidth-3*PAD)/2:stage.clientWidth-2*PAD;
  const maxH=stage.clientHeight-2*PAD-(wide||state.compare?24:0);
  const view=fit($("#knCropCanvas"),shownPicture(),maxW,maxH);
  const wrap=$("#knCropWrap"),svg=$("#knCropSvg");
  wrap.style.width=view.w+"px";wrap.style.height=view.h+"px";
  svg.style.left=svg.style.top=-PAD+"px";
  svg.setAttribute("viewBox",[-PAD,-PAD,view.w+2*PAD,view.h+2*PAD].join(" "));
  svg.setAttribute("width",view.w+2*PAD);svg.setAttribute("height",view.h+2*PAD);
  state.view=view;
  if(wide){
    const orig=$("#knScanOrig");
    fit(orig,state.work,maxW,maxH);
    orig.getContext("2d").drawImage(state.work,0,0,orig.width,orig.height);
  }
  draw();
}
function shownPicture(){
  return state.stage==="edit"||state.compare||!state.result?state.work:state.result;
}
function draw(){
  const cv=$("#knCropCanvas"),svg=$("#knCropSvg");
  cv.getContext("2d").drawImage(shownPicture(),0,0,cv.width,cv.height);
  if(state.stage!=="edit"){svg.innerHTML="";svg.style.display="none";return}
  svg.style.display="";
  const {w,h}=state.view;
  const P=state.quad.map(p=>[p[0]*w,p[1]*h]);
  let html=`<path d="M0 0H${w}V${h}H0Z M${P.map((p,i)=>(i?"L":"")+p[0]+" "+p[1]).join(" ")}Z" fill="rgba(20,12,6,.45)" fill-rule="evenodd"/>
   <polygon points="${P.map(p=>p.join(",")).join(" ")}" fill="none" stroke="#f0cf9a" stroke-width="1.5"/>`;
  // small handles to look at, with a larger unseen circle around each for the finger
  for(let i=0;i<4;i++){
    const a=P[i],b=P[(i+1)%4],x=(a[0]+b[0])/2,y=(a[1]+b[1])/2;
    html+=`<rect x="${x-5}" y="${y-5}" width="10" height="10" rx="3" fill="#fffdf8" stroke="#5b3f2c" stroke-width="1.5" pointer-events="none"/><rect data-edge="${i}" x="${x-16}" y="${y-16}" width="32" height="32" fill="transparent" class="ks-h"/>`;
  }
  for(let i=0;i<4;i++){
    const [x,y]=P[i];
    html+=`<circle cx="${x}" cy="${y}" r="8" fill="rgba(255,253,248,.9)" stroke="#5b3f2c" stroke-width="2" pointer-events="none"/><circle cx="${x}" cy="${y}" r="2" fill="#5b3f2c" pointer-events="none"/><circle data-corner="${i}" cx="${x}" cy="${y}" r="22" fill="transparent" class="ks-h"/>`;
  }
  svg.innerHTML=html;
}

/* dragging: corners move one by one, edge handles move two corners together */
let drag=null;
function svgPoint(e){
  const r=$("#knCropSvg").getBoundingClientRect();
  return [(e.clientX-r.left),(e.clientY-r.top)];
}
function onDown(e){
  if(!state||state.stage!=="edit")return;
  const t=e.target;
  const corner=t.getAttribute&&t.getAttribute("data-corner");
  const edge=t.getAttribute&&t.getAttribute("data-edge");
  if(corner===null&&edge===null)return;
  e.preventDefault();
  try{$("#knCropSvg").setPointerCapture(e.pointerId)}catch(err){}
  const idx=corner!==null?[Number(corner)]:[Number(edge),(Number(edge)+1)%4];
  drag={idx,start:svgPoint(e),orig:copy(state.quad),pid:e.pointerId};
  showLoupe(idx.length===1?idx[0]:null);
}
function onMove(e){
  if(!drag||!state)return;
  e.preventDefault();
  const {w,h}=state.view;
  const p=svgPoint(e);
  let dx=(p[0]-drag.start[0])/w,dy=(p[1]-drag.start[1])/h;
  // keep every moved corner inside the picture
  drag.idx.forEach(i=>{
    const o=drag.orig[i];
    dx=Math.max(-o[0],Math.min(1-o[0],dx));
    dy=Math.max(-o[1],Math.min(1-o[1],dy));
  });
  const next=copy(drag.orig);
  drag.idx.forEach(i=>{next[i]=[drag.orig[i][0]+dx,drag.orig[i][1]+dy]});
  state.quad=next;
  draw();
  if(drag.idx.length===1)showLoupe(drag.idx[0]);
}
function onUp(){
  if(!drag||!state)return;
  drag=null;
  hideLoupe();
  // a folded or collapsed shape is not accepted: go back to the last good one
  const {w,h}=state.view;
  const px=state.quad.map(p=>[p[0]*w,p[1]*h]);
  if(!Core.quadIsValid(px,w*h*0.02))state.quad=copy(state.lastGood);
  else state.lastGood=copy(state.quad);
  draw();
}
function showLoupe(i){
  const lp=$("#knCropLoupe");
  if(i===null||i===undefined){hideLoupe();return}
  const {w,h}=state.view;
  const q=state.quad[i];
  const ctx=lp.getContext("2d");
  const zoom=3,size=lp.width;
  const sw=state.work.width/w*(size/zoom),sh=state.work.height/h*(size/zoom);
  ctx.save();
  ctx.clearRect(0,0,size,size);
  ctx.beginPath();ctx.arc(size/2,size/2,size/2-2,0,Math.PI*2);ctx.clip();
  ctx.drawImage(state.work,q[0]*state.work.width-sw/2,q[1]*state.work.height-sh/2,sw,sh,0,0,size,size);
  ctx.restore();
  ctx.strokeStyle="#fffdf8";ctx.lineWidth=2;ctx.beginPath();ctx.arc(size/2,size/2,size/2-2,0,Math.PI*2);ctx.stroke();
  ctx.strokeStyle="#e5533a";ctx.lineWidth=1.5;
  ctx.beginPath();ctx.moveTo(size/2-10,size/2);ctx.lineTo(size/2+10,size/2);ctx.moveTo(size/2,size/2-10);ctx.lineTo(size/2,size/2+10);ctx.stroke();
  // the loupe sits on the side of the picture away from the finger
  lp.style.left=(q[0]*w<w/2?w-size-6:6)+"px";
  lp.style.top="6px";
  lp.hidden=false;
}
function hideLoupe(){const lp=$("#knCropLoupe");if(lp)lp.hidden=true}

function rotateCanvas(src){
  const c=newCanvas(src.height,src.width);
  const x=c.getContext("2d");
  x.translate(c.width,0);x.rotate(Math.PI/2);x.drawImage(src,0,0);
  return c;
}
function rotateEdit(){
  state.work=rotateCanvas(state.work);
  // (x,y) -> (1-y, x), then back into clockwise order from the top-left
  state.quad=Core.orderCorners(state.quad.map(p=>[1-p[1],p[0]]));
  state.lastGood=copy(state.quad);
  layout();
}
function rotateResult(){
  state.flat=rotateCanvas(state.flat);
  makePreview();
  showMode(state.mode);
}

/* ---------- the flattened picture and its looks ---------- */

function setStage(stage){
  const result=stage==="result";
  state.stage=stage;
  $("#knCropTitle").textContent=result?"نەتىجە":state.title;
  $("#knCropGo").textContent=result?"بۇ رەسىمنى ئىشلىتىش":"كېسىپ توغرىلاش";
  $("#knCropAuto").textContent=result?"قايتا كېسىش":"ئاپتوماتىك";
  $("#knCropPlain").hidden=result;
  $("#knScanModes").hidden=!result;
}
function makePreview(){
  state.preview=pixels(scaled(state.flat,PREVIEW_EDGE));
  state.looks={};
}
function showMode(mode){
  state.mode=mode;
  try{
    if(!state.looks[mode])state.looks[mode]=toCanvas(Core.enhance(state.preview,mode));
  }catch(e){
    // the look cannot be made here: keep the flattened picture with its own colours
    state.mode="original";
    state.looks.original=toCanvas(state.preview);
    $("#knCropHint").textContent=FAILED;
  }
  state.result=state.looks[state.mode];
  state.compare=false;
  Array.from(root.querySelectorAll("[data-mode]")).forEach(b=>b.setAttribute("aria-pressed",String(b.dataset.mode===state.mode)));
  layout();
}
async function crop(){
  const s=state,btn=$("#knCropGo");
  btn.disabled=true;
  busy(true);
  await tick();
  if(state!==s){btn.disabled=false;return}
  try{
    const w=s.work;
    const out=Core.warpQuad(pixels(w),s.quad.map(p=>[p[0]*w.width,p[1]*w.height]),OUT_EDGE);
    if(!out)throw new Error("warp");
    s.flat=toCanvas(out);
    setStage("result");
    $("#knCropHint").textContent=out.width+" × "+out.height+" · ئەگەر توغرا بولمىسا «قايتا كېسىش» نى بېسىڭ.";
    makePreview();
    showMode(s.kind==="inner"?"gray":"color");
  }catch(e){
    $("#knCropHint").textContent="كېسىش مەغلۇپ بولدى. بۇلۇڭلارنى ئۆزگەرتىپ قايتا سىناڭ.";
  }finally{
    btn.disabled=false;
    busy(false);
  }
}
function backToEdit(){
  state.result=null;state.flat=null;state.preview=null;state.looks={};
  setStage("edit");
  $("#knCropHint").textContent="تۆت بۇلۇڭنى بارمىقىڭىز بىلەن سۆرەپ توغرىلاڭ.";
  layout();
}
async function accept(){
  const s=state,btn=$("#knCropGo");
  btn.disabled=true;
  busy(true);
  await tick();
  try{
    if(state!==s)return;
    const done=s.mode==="original"?s.flat:toCanvas(Core.enhance(pixels(s.flat),s.mode));
    const blob=await canvasToBlob(done,"image/jpeg",0.93);
    if(state!==s)return; // «بىكار قىلىش» while it was being made
    const base=String(s.name||"photo").replace(/\.[^.]+$/,"").replace(/[^A-Za-z0-9_-]+/g,"-").slice(0,40)||"photo";
    finish({file:new File([blob],base+"-crop.jpg",{type:"image/jpeg",lastModified:Date.now()})});
  }catch(e){
    // never block the upload: the picture goes on as it was chosen
    if(state===s)finish({file:s.original,plain:true,failed:true});
  }finally{
    btn.disabled=false;
    busy(false);
  }
}
function usePlain(){
  if(!state)return;
  finish({file:state.original,plain:true});
}

async function open(file,opts){
  ensureRoot();
  if(state)finish(null);
  const o=opts||{};
  return new Promise(async resolve=>{
    const s=state={resolve,onRetake:o.onRetake,original:file,name:file&&file.name,title:o.title||"رەسىمنى كېسىش",kind:o.kind==="inner"?"inner":"cover",
      stage:"edit",compare:false,quad:Core.insetQuad(),lastGood:Core.insetQuad(),looks:{}};
    // reset the controls of the screen
    setStage("edit");
    $("#knCropRetake").hidden=typeof s.onRetake!=="function";
    $("#knScanBefore").hidden=true;$("#knScanCompare").hidden=true;$("#knScanCaption").hidden=true;
    $("#knCropSvg").innerHTML="";
    $("#knCropGo").disabled=false;
    $("#knCropHint").textContent="";
    busy(true);
    show(true);
    const svg=$("#knCropSvg");
    svg.onpointerdown=onDown;svg.onpointermove=onMove;svg.onpointerup=onUp;svg.onpointercancel=onUp;
    try{
      const work=await makeWorkCanvas(file);
      if(state!==s)return; // left while the photo was still being read
      s.work=work;
      autoDetect();
    }catch(e){
      // a picture the phone cannot read or handle here is used as it is; the normal save code deals with it
      if(state===s)finish({file,plain:true,failed:true});
      return;
    }
    s.lastGood=copy(s.quad);
    busy(false);
    layout();
  });
}

window.KnCrop={open};
})();

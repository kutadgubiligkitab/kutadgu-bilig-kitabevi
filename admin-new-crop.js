/*
  admin-new-crop.js: the scanner-style crop screen of the new admin. Loaded only when a photo is chosen.
  KnCrop.open(file, {title}) resolves to:
    {file}            a straightened, cropped picture (JPEG) to use
    {file, plain:true} the original picture, used as it is
    {retake:true}     the person wants to take another photo
    null              cancelled
  Nothing leaves the phone here. Uploading stays in the existing save code.
*/
(function(){
"use strict";
const Core=window.KutadguCropCore;
if(!Core)return;

const WORK_EDGE=3000;      // working copy of the photo, long side
const DETECT_EDGE=320;     // copy used for finding the corners
const OUT_EDGE=1600;       // longest side of the finished picture
const HANDLE_R=22;

const $=(s,r)=>(r||document).querySelector(s);
const ICON_BACK='<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg>';

let root=null;
let state=null;

function ensureRoot(){
  if(root)return root;
  root=document.createElement("div");
  root.id="knCrop";
  root.className="kn-crop";
  root.hidden=true;
  root.innerHTML=`
  <header class="kn-top"><button type="button" class="kn-icon-btn kn-back" id="knCropBack" aria-label="قايتىش">${ICON_BACK}</button><h2 id="knCropTitle">رەسىمنى كېسىش</h2></header>
  <div class="kn-crop-stage" id="knCropStage">
    <div class="kn-crop-wrap" id="knCropWrap">
      <canvas id="knCropCanvas"></canvas>
      <svg id="knCropSvg" class="kn-crop-svg"></svg>
      <canvas id="knCropLoupe" class="kn-crop-loupe" width="104" height="104" hidden></canvas>
    </div>
    <div class="kn-crop-busy" id="knCropBusy" hidden>رەسىم تەييارلىنىۋاتىدۇ...</div>
  </div>
  <p class="kn-hint kn-crop-hint" id="knCropHint"></p>
  <div class="kn-crop-bar">
    <div class="kn-crop-row">
      <button type="button" class="kn-btn" id="knCropRotate">90° ئايلاندۇرۇش</button>
      <button type="button" class="kn-btn" id="knCropRetake">قايتا تارتىش</button>
      <button type="button" class="kn-btn" id="knCropAuto">ئاپتوماتىك</button>
    </div>
    <div class="kn-crop-pair">
      <button type="button" class="kn-btn kn-btn-primary" id="knCropGo">كېسىپ توغرىلاش</button>
      <button type="button" class="kn-btn" id="knCropPlain">كېسىشسىز ئىشلىتىش</button>
    </div>
    <button type="button" class="kn-btn kn-btn-block" id="knCropCancel">بىكار قىلىش</button>
  </div>`;
  document.body.appendChild(root);
  $("#knCropBack").addEventListener("click",()=>finish(null));
  $("#knCropCancel").addEventListener("click",()=>finish(null));
  // the camera is opened from inside this tap, because the phone only allows that right after a touch
  $("#knCropRetake").addEventListener("click",()=>{if(state&&typeof state.onRetake==="function"){try{state.onRetake()}catch(e){}}finish({retake:true})});
  $("#knCropPlain").addEventListener("click",usePlain);
  $("#knCropRotate").addEventListener("click",()=>state&&state.stage==="edit"?rotateEdit():rotateResult());
  $("#knCropAuto").addEventListener("click",()=>{if(state&&state.stage==="edit"){autoDetect();draw()}});
  $("#knCropGo").addEventListener("click",()=>state&&state.stage==="edit"?crop():accept());
  window.addEventListener("resize",()=>{if(state&&!root.hidden)layout()});
  document.addEventListener("keydown",e=>{
    const dlg=document.getElementById("knDialog");
    if(e.key==="Escape"&&state&&!root.hidden&&!(dlg&&!dlg.hidden))finish(null);
  });
  return root;
}

function show(on){
  ensureRoot();
  root.hidden=!on;
  document.body.classList.toggle("kn-crop-open",on);
}
function finish(result){
  if(!state)return;
  const s=state;state=null;
  show(false);
  const c=$("#knCropCanvas");if(c){c.width=1;c.height=1}
  s.resolve(result);
}

function canvasToBlob(canvas,type,q){
  return new Promise((resolve,reject)=>canvas.toBlob(b=>b?resolve(b):reject(new Error("toBlob")),type,q));
}
function loadImage(file){
  return new Promise((resolve,reject)=>{
    const url=URL.createObjectURL(file);
    const img=new Image();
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
    const c=document.createElement("canvas");
    c.width=Math.max(1,Math.round(w*k));c.height=Math.max(1,Math.round(h*k));
    c.getContext("2d").drawImage(img,0,0,c.width,c.height);
    return c;
  }finally{URL.revokeObjectURL(url)}
}

/* ---------- editing ---------- */

function autoDetect(){
  const w=state.work;
  const k=Math.min(1,DETECT_EDGE/Math.max(w.width,w.height));
  const sm=document.createElement("canvas");
  sm.width=Math.max(8,Math.round(w.width*k));sm.height=Math.max(8,Math.round(w.height*k));
  sm.getContext("2d").drawImage(w,0,0,sm.width,sm.height);
  const id=sm.getContext("2d").getImageData(0,0,sm.width,sm.height);
  const r=Core.detectQuad(id);
  state.quad=r.corners.map(p=>[p[0],p[1]]);
  state.found=r.found;
  $("#knCropHint").textContent=r.found
    ?"ئاپتوماتىك تېپىلدى. تۆت بۇلۇڭنى بارمىقىڭىز بىلەن سۆرەپ توغرىلاڭ."
    :"ئاپتوماتىك تاپالمىدى. تۆت بۇلۇڭنى ئۆزىڭىز كىتابنىڭ بۇلۇڭىغا ئېلىپ بېرىڭ.";
  root.dataset.found=r.found?"1":"0";
}

function layout(){
  const stage=$("#knCropStage");
  const src=state.stage==="edit"?state.work:state.result;
  const maxW=stage.clientWidth-8,maxH=stage.clientHeight-8;
  const k=Math.min(maxW/src.width,maxH/src.height);
  const w=Math.max(40,Math.floor(src.width*k)),h=Math.max(40,Math.floor(src.height*k));
  const wrap=$("#knCropWrap"),cv=$("#knCropCanvas"),svg=$("#knCropSvg");
  wrap.style.width=w+"px";wrap.style.height=h+"px";
  cv.width=w*(window.devicePixelRatio>1?2:1);cv.height=h*(window.devicePixelRatio>1?2:1);
  cv.style.width=w+"px";cv.style.height=h+"px";
  svg.setAttribute("viewBox","0 0 "+w+" "+h);
  svg.setAttribute("width",w);svg.setAttribute("height",h);
  state.view={w,h};
  draw();
}

function draw(){
  const cv=$("#knCropCanvas"),svg=$("#knCropSvg");
  const src=state.stage==="edit"?state.work:state.result;
  const ctx=cv.getContext("2d");
  ctx.drawImage(src,0,0,cv.width,cv.height);
  if(state.stage!=="edit"){svg.innerHTML="";return}
  const {w,h}=state.view;
  const P=state.quad.map(p=>[p[0]*w,p[1]*h]);
  const poly=P.map(p=>p.join(",")).join(" ");
  let html=`<path d="M0 0H${w}V${h}H0Z M${P.map((p,i)=>(i?"L":"")+p[0]+" "+p[1]).join(" ")}Z" fill="rgba(20,12,6,.45)" fill-rule="evenodd"/>
   <polygon points="${poly}" fill="none" stroke="#f0cf9a" stroke-width="2.5"/>`;
  for(let i=0;i<4;i++){
    const a=P[i],b=P[(i+1)%4];
    html+=`<rect data-edge="${i}" x="${(a[0]+b[0])/2-14}" y="${(a[1]+b[1])/2-14}" width="28" height="28" rx="8" fill="rgba(255,253,248,.92)" stroke="#5b3f2c" stroke-width="3" class="kn-crop-h"/>`;
  }
  for(let i=0;i<4;i++){
    html+=`<circle data-corner="${i}" cx="${P[i][0]}" cy="${P[i][1]}" r="${HANDLE_R}" fill="rgba(255,253,248,.92)" stroke="#5b3f2c" stroke-width="4" class="kn-crop-h"/><circle cx="${P[i][0]}" cy="${P[i][1]}" r="4" fill="#5b3f2c" pointer-events="none"/>`;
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
  const p=svgPoint(e);
  drag={idx,start:p,orig:state.quad.map(q=>q.slice()),pid:e.pointerId};
  showLoupe(idx.length===1?idx[0]:null);
}
function onMove(e){
  if(!drag)return;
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
  const next=drag.orig.map(q=>q.slice());
  drag.idx.forEach(i=>{next[i]=[drag.orig[i][0]+dx,drag.orig[i][1]+dy]});
  state.quad=next;
  draw();
  if(drag.idx.length===1)showLoupe(drag.idx[0]);
}
function onUp(){
  if(!drag)return;
  drag=null;
  hideLoupe();
  // a folded or collapsed shape is not accepted: go back to the last good one
  const {w,h}=state.view;
  const px=state.quad.map(p=>[p[0]*w,p[1]*h]);
  if(!Core.quadIsValid(px,w*h*0.02)){
    state.quad=state.lastGood.map(q=>q.slice());
  }else state.lastGood=state.quad.map(q=>q.slice());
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
  ctx.strokeStyle="#fffdf8";ctx.lineWidth=3;ctx.beginPath();ctx.arc(size/2,size/2,size/2-2,0,Math.PI*2);ctx.stroke();
  ctx.strokeStyle="#e5533a";ctx.lineWidth=1.5;
  ctx.beginPath();ctx.moveTo(size/2-10,size/2);ctx.lineTo(size/2+10,size/2);ctx.moveTo(size/2,size/2-10);ctx.lineTo(size/2,size/2+10);ctx.stroke();
  // the loupe sits on the side of the picture away from the finger
  lp.style.left=(q[0]*w<w/2?w-size-6:6)+"px";
  lp.style.top="6px";
  lp.hidden=false;
}
function hideLoupe(){const lp=$("#knCropLoupe");if(lp)lp.hidden=true}

function rotateCanvas(src){
  const c=document.createElement("canvas");
  c.width=src.height;c.height=src.width;
  const x=c.getContext("2d");
  x.translate(c.width,0);x.rotate(Math.PI/2);x.drawImage(src,0,0);
  return c;
}
function rotateEdit(){
  state.work=rotateCanvas(state.work);
  // (x,y) -> (1-y, x), then back into clockwise order from the top-left
  const rotated=state.quad.map(p=>[1-p[1],p[0]]);
  state.quad=Core.orderCorners(rotated);
  state.lastGood=state.quad.map(q=>q.slice());
  layout();
}
function rotateResult(){
  state.result=rotateCanvas(state.result);
  layout();
}

async function crop(){
  const btn=$("#knCropGo");
  btn.disabled=true;
  $("#knCropBusy").hidden=false;
  await new Promise(r=>setTimeout(r,30));
  try{
    const w=state.work;
    const ctx=w.getContext("2d");
    const img=ctx.getImageData(0,0,w.width,w.height);
    const q=state.quad.map(p=>[p[0]*w.width,p[1]*w.height]);
    const out=Core.warpQuad(img,q,OUT_EDGE);
    if(!out)throw new Error("warp");
    const c=document.createElement("canvas");
    c.width=out.width;c.height=out.height;
    c.getContext("2d").putImageData(new ImageData(out.data,out.width,out.height),0,0);
    state.result=c;
    state.stage="result";
    $("#knCropTitle").textContent="نەتىجە";
    $("#knCropHint").textContent=out.width+" × "+out.height+" · ئەگەر توغرا بولمىسا «قايتا كېسىش» نى بېسىڭ.";
    $("#knCropGo").textContent="بۇ رەسىمنى ئىشلىتىش";
    $("#knCropAuto").textContent="قايتا كېسىش";
    $("#knCropPlain").hidden=true;
    $("#knCropAuto").onclick=backToEdit;
    layout();
  }catch(e){
    $("#knCropHint").textContent="كېسىش مەغلۇپ بولدى. بۇلۇڭلارنى ئۆزگەرتىپ قايتا سىناڭ.";
  }finally{
    btn.disabled=false;
    $("#knCropBusy").hidden=true;
  }
}
function backToEdit(){
  state.stage="edit";
  $("#knCropTitle").textContent=state.title;
  $("#knCropGo").textContent="كېسىپ توغرىلاش";
  $("#knCropAuto").textContent="ئاپتوماتىك";
  $("#knCropAuto").onclick=null;
  $("#knCropPlain").hidden=false;
  $("#knCropHint").textContent="تۆت بۇلۇڭنى بارمىقىڭىز بىلەن سۆرەپ توغرىلاڭ.";
  layout();
}
async function accept(){
  const btn=$("#knCropGo");
  btn.disabled=true;
  try{
    const blob=await canvasToBlob(state.result,"image/jpeg",0.93);
    const base=String(state.name||"photo").replace(/\.[^.]+$/,"").replace(/[^A-Za-z0-9_-]+/g,"-").slice(0,40)||"photo";
    const file=new File([blob],base+"-crop.jpg",{type:"image/jpeg",lastModified:Date.now()});
    finish({file});
  }catch(e){
    $("#knCropHint").textContent="رەسىم ساقلانمىدى. قايتا سىناڭ.";
  }finally{btn.disabled=false}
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
    state={resolve,onRetake:o.onRetake,original:file,name:file&&file.name,title:o.title||"رەسىمنى كېسىش",stage:"edit",quad:Core.insetQuad(),lastGood:Core.insetQuad(),found:false};
    // reset the controls of the screen
    $("#knCropTitle").textContent=state.title;
    $("#knCropGo").textContent="كېسىپ توغرىلاش";
    $("#knCropAuto").textContent="ئاپتوماتىك";
    $("#knCropAuto").onclick=null;
    $("#knCropPlain").hidden=false;
    $("#knCropHint").textContent="";
    $("#knCropBusy").hidden=false;
    show(true);
    const svg=$("#knCropSvg");
    svg.onpointerdown=onDown;svg.onpointermove=onMove;svg.onpointerup=onUp;svg.onpointercancel=onUp;
    try{
      state.work=await makeWorkCanvas(file);
    }catch(e){
      // a picture the phone cannot decode here is used as it is; the normal save code deals with it
      finish({file,plain:true,failed:true});
      return;
    }
    autoDetect();
    state.lastGood=state.quad.map(q=>q.slice());
    $("#knCropBusy").hidden=true;
    layout();
  });
}

window.KnCrop={open};
})();

/*
  admin-new-photo.js: connects the photo buttons of the new-book form to the scanner-style crop screen.
  The crop code (admin-new-crop-core.js, admin-new-crop.js) is downloaded only when a photo is chosen
  or a photo button is touched, so the admin opens as fast as before.
  A cropped picture is put back into the same file box the old code reads, so saving and uploading
  (including the R2 path) are untouched.
*/
(function(){
"use strict";
const $=s=>document.querySelector(s);
if(typeof DataTransfer==="undefined")return;

let loading=null;
function loadScript(src){
  return new Promise((resolve,reject)=>{
    const s=document.createElement("script");
    s.src=src;s.async=false;
    s.onload=resolve;s.onerror=()=>reject(new Error("load "+src));
    document.head.appendChild(s);
  });
}
function loadCrop(){
  if(window.KnCrop)return Promise.resolve(window.KnCrop);
  if(!loading){
    loading=loadScript("admin-new-crop-core.js?v=1").then(()=>loadScript("admin-new-crop.js?v=1")).then(()=>window.KnCrop).catch(e=>{loading=null;throw e});
  }
  return loading;
}

function isImage(file){
  return !!file&&(/^image\//.test(file.type||"")||/\.(jpe?g|png|webp|heic|heif)$/i.test(file.name||""));
}
function putFiles(input,files){
  const dt=new DataTransfer();
  files.forEach(f=>dt.items.add(f));
  input.files=dt.files;
  input.dataset.knCropped="1";
  input.dispatchEvent(new Event("change",{bubbles:true}));
}

async function cropOne(file,title,camera){
  let KnCrop;
  try{KnCrop=await loadCrop()}catch(e){return {file,plain:true,failed:true}}
  return KnCrop.open(file,{title,onRetake:camera?()=>camera.click():null});
}

function bindCover(){
  const input=$("#bookCover");
  if(!input)return;
  const camera=$("#knCoverCamera");
  input.addEventListener("change",async e=>{
    if(input.dataset.knCropped==="1"){input.dataset.knCropped="";return}
    const file=input.files&&input.files[0];
    if(!isImage(file))return;
    e.stopImmediatePropagation();
    const res=await cropOne(file,"مۇقاۋىنى كېسىش",camera);
    if(!res||res.retake){input.value="";return}
    putFiles(input,[res.file]);
  },true);
}

function bindGallery(){
  const input=$("#bookGallery");
  if(!input)return;
  const camera=$("#knGalleryCamera");
  input.addEventListener("change",async e=>{
    if(input.dataset.knCropped==="1"){input.dataset.knCropped="";return}
    const files=Array.from(input.files||[]);
    if(!files.length||!files.every(isImage))return;
    e.stopImmediatePropagation();
    input.value="";
    const out=[];
    for(let i=0;i<files.length;i++){
      const title=files.length>1?"ئىچكى بەت "+(i+1)+" / "+files.length:"ئىچكى بەتنى كېسىش";
      const res=await cropOne(files[i],title,camera);
      if(res&&res.file)out.push(res.file);
      if(res&&res.retake)break;
    }
    if(out.length)putFiles(input,out);
  },true);
}

// Camera buttons: open the phone camera directly, then continue like a chosen photo.
function makeCamera(id,target,multiple){
  const input=document.createElement("input");
  input.type="file";input.accept="image/*";input.setAttribute("capture","environment");
  input.id=id;input.className="kn-file-hidden";input.tabIndex=-1;
  input.addEventListener("change",()=>{
    const f=input.files&&input.files[0];
    if(f){
      const dest=$(target);
      if(dest){
        const dt=new DataTransfer();
        dt.items.add(f);
        dest.files=dt.files;
        dest.dispatchEvent(new Event("change",{bubbles:true}));
      }
    }
    input.value="";
  });
  return input;
}
function addButtons(){
  const side=document.querySelector(".kn-coverside");
  if(!side||$("#knCoverCamBtn"))return;
  const row=document.createElement("div");
  row.className="kn-photo-row";
  row.innerHTML='<button type="button" class="kn-btn kn-btn-primary" id="knCoverCamBtn">مۇقاۋا تارتىش</button><button type="button" class="kn-btn kn-btn-primary" id="knGalleryCamBtn">ئىچكى بەت تارتىش</button>';
  side.insertBefore(row,side.firstChild);
  const c1=makeCamera("knCoverCamera","#bookCover"),c2=makeCamera("knGalleryCamera","#bookGallery");
  side.appendChild(c1);side.appendChild(c2);
  $("#knCoverCamBtn").addEventListener("click",()=>c1.click());
  $("#knGalleryCamBtn").addEventListener("click",()=>c2.click());
  ["#knCoverCamBtn","#knGalleryCamBtn","#bookCoverPickBtn","#bookGalleryPickBtn"].forEach(sel=>{
    const b=$(sel);
    if(b)b.addEventListener("pointerdown",()=>{loadCrop().catch(()=>{})},{passive:true});
  });
  // the inner-page button only makes sense when the gallery part of the form exists
  const block=document.querySelector('[data-book-col="gallery_images"]');
  const sync=()=>{const g=$("#knGalleryCamBtn");if(g)g.hidden=!!(block&&block.hidden)};
  sync();
  if(block)new MutationObserver(sync).observe(block,{attributes:true,attributeFilter:["hidden"]});
}

function init(){addButtons();bindCover();bindGallery()}
window.KnPhoto={loadCrop};
if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",init);else init();
})();

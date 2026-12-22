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

/* A photo used without cropping is made smaller on the phone first (long side 1600), so drafts and uploads stay light. */
async function shrink(file){
  try{
    if(!file||typeof createImageBitmap!=="function"||/heic|heif/i.test((file.type||"")+file.name))return file;
    if(file.size<1500000&&!/^image\/(jpeg|webp|png)$/.test(file.type||""))return file;
    const bmp=await createImageBitmap(file);
    const long=Math.max(bmp.width,bmp.height);
    if(long<=1600&&file.size<1500000){if(bmp.close)bmp.close();return file}
    const k=Math.min(1,1600/long);
    const c=document.createElement("canvas");
    c.width=Math.max(1,Math.round(bmp.width*k));c.height=Math.max(1,Math.round(bmp.height*k));
    c.getContext("2d").drawImage(bmp,0,0,c.width,c.height);
    if(bmp.close)bmp.close();
    const blob=await new Promise(r=>c.toBlob(r,"image/jpeg",0.92));
    if(!blob||blob.size>=file.size)return file;
    const base=String(file.name||"photo").replace(/\.[^.]+$/,"");
    return new File([blob],base+"-small.jpg",{type:"image/jpeg",lastModified:Date.now()});
  }catch(e){return file}
}

async function cropOne(file,title,camera){
  let KnCrop;
  try{KnCrop=await loadCrop()}catch(e){return {file:await shrink(file),plain:true,failed:true}}
  const res=await KnCrop.open(file,{title,onRetake:camera?()=>camera.click():null});
  if(res&&res.plain&&res.file)res.file=await shrink(res.file);
  return res;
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
window.KnPhoto={loadCrop,cropOne};
if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",init);else init();
})();

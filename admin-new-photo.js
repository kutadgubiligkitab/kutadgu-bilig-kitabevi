/*
  admin-new-photo.js: connects the photo buttons of the new-book form to the document-scan screen.
  The scan code (admin-new-crop.css, admin-new-crop-core.js, admin-new-crop.js) is downloaded only when a
  photo is chosen or a photo button is touched, so the admin opens as fast as before.
  A scanned picture is put back into the same file box the old code reads, so saving and uploading
  (including the R2 path) are untouched. A picture used without scanning is passed on exactly as chosen.
  The set editor and the staff page (book-staff.html) use the same step through window.KnPhoto.
  Up to four inner pages can be chosen at once; they are shown in order under the photo buttons.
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
function loadStyle(href){
  return new Promise((resolve,reject)=>{
    const l=document.createElement("link");
    l.rel="stylesheet";l.href=href;
    l.onload=resolve;l.onerror=()=>{l.remove();reject(new Error("load "+href))};
    document.head.appendChild(l);
  });
}
function loadCrop(){
  if(window.KnCrop)return Promise.resolve(window.KnCrop);
  if(!loading){
    loading=loadStyle("admin-new-crop.css?v=1").then(()=>loadScript("admin-new-crop-core.js?v=2")).then(()=>loadScript("admin-new-crop.js?v=4"))
      .then(()=>{if(!window.KnCrop)throw new Error("no scan screen");return window.KnCrop}).catch(e=>{loading=null;throw e});
  }
  return loading;
}

// a small turning ring while the scan code arrives, with its own «بىكار قىلىش»
function waiting(onCancel){
  const box=document.createElement("div");
  box.id="knScanWait";
  box.style.cssText="position:fixed;inset:0;z-index:50001;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:14px;background:rgba(18,13,9,.5)";
  const ring=document.createElement("i");
  ring.style.cssText="width:24px;height:24px;border-radius:50%;border:2px solid rgba(246,236,208,.3);border-top-color:#f6ecd0";
  const cancel=document.createElement("button");
  cancel.type="button";cancel.textContent="بىكار قىلىش";
  cancel.style.cssText="min-height:36px;width:auto;padding:0 18px;border:1px solid rgba(246,236,208,.5);border-radius:10px;background:transparent;color:#f6ecd0;font:inherit;font-size:13.5px";
  cancel.addEventListener("click",onCancel);
  box.append(ring,cancel);
  document.body.appendChild(box);
  if(ring.animate)ring.animate([{transform:"rotate(0deg)"},{transform:"rotate(360deg)"}],{duration:800,iterations:Infinity});
  return box;
}
// the scan step failed: say so shortly; the original picture goes on
function failedNote(){
  const note=document.createElement("div");
  note.className="kn-scan-note";note.setAttribute("role","status");note.textContent="كېسىش مەغلۇپ بولدى.";
  note.style.cssText="position:fixed;z-index:50002;left:50%;bottom:calc(80px + env(safe-area-inset-bottom));transform:translateX(-50%);padding:7px 14px;border-radius:999px;background:#2b2019;color:#f6ecd0;font-size:13px;white-space:nowrap";
  document.body.appendChild(note);
  setTimeout(()=>note.remove(),5000);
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

/* When the scan screen cannot open, a big photo is made smaller first (long side 1600). */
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

// kind: "cover" or "inner"
async function cropOne(file,title,camera,kind){
  let KnCrop=window.KnCrop;
  if(!KnCrop){
    const left={};
    let stop;
    const cancelled=new Promise(resolve=>{stop=()=>resolve(left)});
    const ring=waiting(stop);
    try{KnCrop=await Promise.race([loadCrop(),cancelled])}
    catch(e){failedNote();return {file:await shrink(file),plain:true,failed:true}}
    finally{ring.remove()}
    if(KnCrop===left)return {file,plain:true}; // «بىكار قىلىش»: the picture as chosen
  }
  let res;
  try{res=await KnCrop.open(file,{title,kind,onRetake:camera?()=>camera.click():null})}
  catch(e){res={file,plain:true,failed:true}}
  if(res&&res.failed&&res.file){failedNote();res.file=await shrink(res.file)}
  return res;
}

// the barcode is looked for in the pictures as chosen; the answer is used after cropping
function barcode(files){
  return window.KnIsbn&&window.KnIsbn.scanImages?window.KnIsbn.scanImages(files):()=>{};
}

/* ---------- inner pages: pick several, see them, remove them ---------- */

const MAX_INNER=(window.KutadguGallery&&window.KutadguGallery.MAX_GALLERY_IMAGES)||4;
const STATE_TEXT={waiting:"كۈتۈۋاتىدۇ",uploading:"يوللىنىۋاتىدۇ",done:"يوللاندى"};
let inner=[];
const freeSlots=()=>Math.max(0,MAX_INNER-inner.length);
const bridge=()=>window.__kutadguAdminTest||{};

function renderStrip(saving){
  const strip=$("#knInnerStrip"),cancel=$("#knInnerCancel"),pick=$("#knGalleryPickBtn");
  if(!strip)return;
  const hidden=!!($('[data-book-col="gallery_images"]')&&$('[data-book-col="gallery_images"]').hidden);
  strip.innerHTML="";
  inner.forEach((item,i)=>{
    const fig=document.createElement("figure");
    fig.className="kn-inner-fig";
    const img=document.createElement("img");
    img.src=item.preview;img.alt="ئىچكى بەت "+(i+1);
    const x=document.createElement("button");
    x.type="button";x.textContent="×";x.disabled=saving;
    x.setAttribute("aria-label","ئىچكى بەت "+(i+1)+" نى ئۆچۈرۈش");
    x.addEventListener("click",()=>{if(bridge().removeGalleryDraft)bridge().removeGalleryDraft(i)});
    const caption=document.createElement("figcaption");
    caption.textContent=(i+1)+(STATE_TEXT[item.state]?" · "+STATE_TEXT[item.state]:"");
    fig.append(img,x,caption);
    strip.appendChild(fig);
  });
  strip.hidden=hidden||!inner.length;
  if(cancel)cancel.hidden=hidden||saving||!inner.some(item=>item.isNew);
  if(pick){
    pick.hidden=hidden||!freeSlots();
    pick.textContent="ئىچكى بەت تاللاش ("+freeSlots()+" گىچە)";
  }
  const cam=$("#knGalleryCamBtn");
  if(cam)cam.hidden=hidden||!freeSlots();
}
document.addEventListener("kutadgu:gallery-draft",e=>{
  inner=(e.detail&&e.detail.items)||[];
  renderStrip(!!(e.detail&&e.detail.busy));
});

function bindCover(){
  const input=$("#bookCover");
  if(!input)return;
  const camera=$("#knCoverCamera");
  input.addEventListener("change",async e=>{
    if(input.dataset.knCropped==="1"){input.dataset.knCropped="";return}
    const file=input.files&&input.files[0];
    if(!isImage(file))return;
    e.stopImmediatePropagation();
    const useIsbn=barcode([file]);
    const res=await cropOne(file,"مۇقاۋىنى كېسىش",camera,"cover");
    if(!res||res.retake){input.value="";return}
    putFiles(input,[res.file]);
    useIsbn();
  },true);
}

function bindGallery(){
  const input=$("#bookGallery");
  if(!input)return;
  const camera=$("#knGalleryCamera");
  input.addEventListener("change",async e=>{
    if(input.dataset.knCropped==="1"){input.dataset.knCropped="";return}
    let files=Array.from(input.files||[]);
    if(!files.length||!files.every(isImage))return;
    e.stopImmediatePropagation();
    input.value="";
    const left=freeSlots();
    if(!left){alert("ئەڭ كۆپ "+MAX_INNER+" دانە قوشۇمچە رەسىم قوشقىلى بولىدۇ.");return}
    if(files.length>left){
      alert("ئەڭ كۆپ "+MAX_INNER+" دانە قوشۇمچە رەسىم. پەقەت "+left+" دانىسى ئېلىنىدۇ.");
      files=files.slice(0,left);
    }
    const useIsbn=barcode(files);
    let out=[];
    for(let i=0;i<files.length;i++){
      const title=files.length>1?"ئىچكى بەت "+(i+1)+" / "+files.length:"ئىچكى بەتنى كېسىش";
      const res=await cropOne(files[i],title,camera,"inner");
      if(!res){out=[];break} // the back button drops the whole selection
      if(res.retake)break;
      if(res.file)out.push(res.file);
    }
    if(!out.length)return;
    putFiles(input,out);
    useIsbn();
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
  row.innerHTML='<button type="button" class="kn-btn kn-btn-primary" id="knCoverCamBtn">مۇقاۋا تارتىش</button><button type="button" class="kn-btn kn-btn-primary" id="knGalleryCamBtn">ئىچكى بەت تارتىش</button><button type="button" class="kn-btn" id="knGalleryPickBtn">ئىچكى بەت تاللاش ('+MAX_INNER+' گىچە)</button>';
  side.insertBefore(row,side.firstChild);
  /* «change the cover» joins the row, so the four photo buttons form two even columns */
  const change=$("#bookCoverPickBtn");
  if(change)row.insertBefore(change,row.children[1]);
  const strip=document.createElement("div");
  strip.id="knInnerStrip";strip.className="kn-inner-strip";strip.hidden=true;
  const cancel=document.createElement("button");
  cancel.type="button";cancel.id="knInnerCancel";cancel.className="kn-btn";cancel.textContent="بىكار قىلىش";cancel.hidden=true;
  cancel.setAttribute("aria-label","يېڭى تاللانغان ئىچكى بەتلەرنى بىكار قىلىش");
  cancel.addEventListener("click",()=>{if(bridge().clearNewGalleryDraft)bridge().clearNewGalleryDraft()});
  row.after(strip,cancel);
  $("#knGalleryPickBtn").addEventListener("click",()=>{const g=$("#bookGallery");if(g){g.value="";g.click()}});
  const c1=makeCamera("knCoverCamera","#bookCover"),c2=makeCamera("knGalleryCamera","#bookGallery");
  side.appendChild(c1);side.appendChild(c2);
  $("#knCoverCamBtn").addEventListener("click",()=>c1.click());
  $("#knGalleryCamBtn").addEventListener("click",()=>c2.click());
  ["#knCoverCamBtn","#knGalleryCamBtn","#knGalleryPickBtn","#bookCoverPickBtn","#bookGalleryPickBtn"].forEach(sel=>{
    const b=$(sel);
    if(b)b.addEventListener("pointerdown",()=>{loadCrop().catch(()=>{})},{passive:true});
  });
  // the inner-page button only makes sense when the gallery part of the form exists
  const block=document.querySelector('[data-book-col="gallery_images"]');
  const sync=()=>renderStrip(false);
  sync();
  if(block)new MutationObserver(sync).observe(block,{attributes:true,attributeFilter:["hidden"]});
}

function init(){addButtons();bindCover();bindGallery()}
window.KnPhoto={loadCrop,cropOne};
if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",init);else init();
})();

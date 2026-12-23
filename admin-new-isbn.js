/*
  admin-new-isbn.js: ISBN helper for the new-book form on the new admin page.
   - "scan barcode" button: take a photo of the barcode with the phone camera; the decoder (zbar, EAN-13) is
     downloaded only on the first scan. The number goes into the ISBN field; nothing is saved by this.
   - a warning (never a block) when the number looks wrong (check digit / prefix) or when a book with the same
     ISBN already exists. Sets can share an ISBN, so this only informs.
   - a chosen cover or inner page picture is also searched for the barcode (scanImages); the button accepts a
     PDF too (its last and first 3 pages). A number already in the field is never replaced without asking.
  Photos and PDFs are read on the device and are not sent anywhere. Saving is not touched.
*/
(function(){
"use strict";

const $=s=>document.querySelector(s);
const WASM_URL="/zbar.wasm?v=1";
const LIB_URL="/kutadgu-zbar.js?v=1";

let libPromise=null;
function loadLib(){
  if(window.zbarWasm)return Promise.resolve(window.zbarWasm);
  if(libPromise)return libPromise;
  libPromise=new Promise((resolve,reject)=>{
    const s=document.createElement("script");
    s.src=LIB_URL;
    s.onload=()=>{
      try{window.zbarWasm.setModuleArgs({locateFile:()=>WASM_URL})}catch(e){}
      resolve(window.zbarWasm);
    };
    s.onerror=()=>{libPromise=null;reject(new Error("load"))};
    document.head.appendChild(s);
  });
  return libPromise;
}

function digitsOf(v){return String(v==null?"":v).replace(/[\u0660-\u0669]/g,d=>String(d.charCodeAt(0)-0x660)).replace(/[\u06f0-\u06f9]/g,d=>String(d.charCodeAt(0)-0x6f0)).replace(/[^0-9Xx]/g,"").toUpperCase()}
function ean13Ok(d){
  if(!/^\d{13}$/.test(d))return false;
  let s=0;
  for(let i=0;i<12;i++)s+=(+d[i])*(i%2?3:1);
  return (10-s%10)%10===+d[12];
}
function isbn10Ok(d){
  if(!/^\d{9}[\dX]$/.test(d))return false;
  let s=0;
  for(let i=0;i<10;i++)s+=(d[i]==="X"?10:+d[i])*(10-i);
  return s%11===0;
}
function isbn10to13(d){
  const core="978"+d.slice(0,9);
  let s=0;
  for(let i=0;i<12;i++)s+=(+core[i])*(i%2?3:1);
  return core+((10-s%10)%10);
}
// the 13-digit form used to compare with the catalog
function canonical(v){
  const d=digitsOf(v);
  if(d.length===13)return d;
  if(d.length===10&&isbn10Ok(d))return isbn10to13(d);
  return "";
}

/* ---------- decode a photo ---------- */

async function scanBitmap(zbar,bmp,longSide,rotate){
  const k=Math.min(1,longSide/Math.max(bmp.width,bmp.height));
  let w=Math.max(1,Math.round(bmp.width*k)),h=Math.max(1,Math.round(bmp.height*k));
  const c=document.createElement("canvas");
  if(rotate){c.width=h;c.height=w}else{c.width=w;c.height=h}
  const g=c.getContext("2d",{willReadFrequently:true});
  if(rotate){g.translate(h,0);g.rotate(Math.PI/2)}
  g.drawImage(bmp,0,0,w,h);
  const img=g.getImageData(0,0,c.width,c.height);
  const res=await zbar.scanImageData(img);
  return (res||[]).map(s=>{try{return {type:s.typeName,text:s.decode()}}catch(e){return null}}).filter(Boolean);
}
function pickIsbn(symbols){
  const cands=symbols.map(s=>digitsOf(s.text)).filter(d=>d.length===13||d.length===10);
  const good=cands.find(d=>d.length===13&&/^97[89]/.test(d));
  return good||cands.find(d=>d.length===13)||cands.find(d=>d.length===10&&isbn10Ok(d))||"";
}
const PDFJS="/vendor/pdfjs/";
const isPdf=f=>!!f&&(f.type==="application/pdf"||/\.pdf$/i.test(f.name||""));
// the back cover of a scanned book is at the end of the file, the imprint page at the start
async function decodePdf(file){
  const lib=await import(PDFJS+"pdf.min.mjs");
  lib.GlobalWorkerOptions.workerSrc=PDFJS+"pdf.worker.min.mjs";
  const doc=await lib.getDocument({data:new Uint8Array(await file.arrayBuffer()),isEvalSupported:false,
    cMapUrl:PDFJS+"cmaps/",cMapPacked:true,standardFontDataUrl:PDFJS+"standard_fonts/"}).promise;
  try{
    const n=doc.numPages;
    const pages=[...new Set([n,n-1,n-2,1,2,3].filter(p=>p>=1&&p<=n))];
    for(const number of pages){
      const page=await doc.getPage(number);
      const base=page.getViewport({scale:1});
      const viewport=page.getViewport({scale:2400/Math.max(base.width,base.height)});
      const canvas=document.createElement("canvas");
      canvas.width=Math.round(viewport.width);canvas.height=Math.round(viewport.height);
      await page.render({canvasContext:canvas.getContext("2d"),viewport}).promise;
      const found=await decodePicture(canvas);
      canvas.width=canvas.height=0;
      if(isIsbnCode(found))return found;
    }
    return "";
  }finally{try{await doc.destroy()}catch(e){}}
}
function isIsbnCode(d){return /^97[89]/.test(d)&&ean13Ok(d)}
function decodeFile(file){return isPdf(file)?decodePdf(file):decodePicture(file)}
async function decodePicture(file){
  const zbar=await loadLib();
  const bmp=await createImageBitmap(file);
  try{
    const tries=[[1600,false],[1000,false],[2400,false],[1600,true],[1000,true]];
    for(const [side,rot] of tries){
      const found=pickIsbn(await scanBitmap(zbar,bmp,side,rot));
      if(found)return found;
    }
    return "";
  }finally{if(bmp.close)bmp.close()}
}

/* ---------- note under the field ---------- */

let seq=0;
function note(){return document.getElementById("knIsbnNote")}
function setNote(text,kind){
  const n=note();
  if(!n)return;
  n.textContent=text||"";
  n.hidden=!text;
  n.setAttribute("data-kind",kind||"");
}
async function duplicateRows(isbn13){
  const bridge=window.__kutadguAdminTest;
  if(!bridge||typeof bridge.findCreateConflicts!=="function")return [];
  const form=$("#bookForm");
  const editing=form&&form.getAttribute("data-save-mode")==="edit";
  const idEl=$("#bookId");
  try{
    const rows=await bridge.findCreateConflicts({isbn:isbn13,excludeId:editing&&idEl?idEl.value:""});
    return (rows||[]).filter(r=>!r.reasons||r.reasons.includes("isbn"));
  }catch(e){return []}
}
function dupText(rows){
  const names=rows.slice(0,3).map(r=>"«"+String(r.title||"").trim()+"»").join("، ");
  const more=rows.length>3?" ۋە يەنە "+(rows.length-3)+" كىتاب":"";
  return "دىققەت: بۇ ISBN بىلەن كىتاب بار: "+names+more+". بۇ كىتاب ئاللىقاچان قوشۇلغان بولۇشى مۇمكىن. (كۆپ توملۇق كىتابلار ئوخشاش ISBN ئىشلىتىشى مۇمكىن، بۇ پەقەت ئەسكەرتىش.)";
}
// one check of the field value: shape warning, then duplicate warning
async function check(opts){
  const el=$("#bookIsbn");
  if(!el)return {};
  const my=++seq;
  const raw=el.value;
  const d=digitsOf(raw);
  if(!d){setNote("");return {}}
  if(d.length===13&&!ean13Ok(d)){
    setNote("ISBN نومۇرى خاتا بولۇشى مۇمكىن: تەكشۈرۈش سانى توغرا كەلمىدى. قايتا تەكشۈرۈڭ.","warn");
    return {bad:true};
  }
  if(d.length===10&&!isbn10Ok(d)){
    setNote("ISBN نومۇرى خاتا بولۇشى مۇمكىن: تەكشۈرۈش سانى توغرا كەلمىدى. قايتا تەكشۈرۈڭ.","warn");
    return {bad:true};
  }
  const c=canonical(raw);
  if(!c){setNote("");return {}}
  const rows=await duplicateRows(c);
  if(my!==seq)return {};
  let out={rows};
  if(rows.length){setNote(dupText(rows),"warn")}
  else if(c.length===13&&!/^97[89]/.test(c)){setNote("بۇ نومۇر 978 ياكى 979 بىلەن باشلانمايدۇ. ISBN ئەمەس بولۇشى مۇمكىن.","warn")}
  else setNote("");
  return out;
}

/* ---------- scan button ---------- */

function setField(value){
  const el=$("#bookIsbn");
  if(!el)return;
  el.value=value;
  el.dispatchEvent(new Event("input",{bubbles:true}));
  el.dispatchEvent(new Event("change",{bubbles:true}));
}
/* ---------- barcode in a chosen cover or page picture ---------- */

let formEpoch=0; // moves on when the form is closed or cleared, so a late answer is dropped
async function readImages(files){
  for(const file of files){
    try{const code=await decodeFile(file);if(isIsbnCode(code))return code}catch(e){}
  }
  return "";
}
async function askReplace(code,typed){
  const ui=window.KnUi;
  if(!ui||!ui.openDialog)return false;
  return ui.openDialog({title:"ISBN نى ئالماشتۇرامسىز؟",text:"رەسىمدىن "+code+" ئوقۇلدى.\nھازىرقى نومۇر: "+typed,
    actions:[{label:"ھەئە، ئالماشتۇرۇش",value:true,kind:"primary"},{label:"ياق، ئۆزگەرتمەڭ",value:false}],cancelValue:false});
}
async function useCode(code){
  const el=$("#bookIsbn");
  if(!el)return;
  const typed=el.value.trim(),my=formEpoch;
  if(!code){
    if(!typed)setNote("رەسىمدىن ISBN باركودى تېپىلمىدى. نومۇرنى قولدا يېزىڭ.","warn");
    return;
  }
  if(typed){
    if(canonical(typed)===code||digitsOf(typed)===code)return;
    if(!await askReplace(code,typed)||my!==formEpoch||el.value.trim()!==typed)return;
  }
  setField(code);
  const r=await check();
  if(my===formEpoch&&!(r&&r.bad)&&!note().textContent)setNote("ISBN رەسىمدىكى باركودتىن ئوقۇلدى: "+code,"ok");
}
// Reading starts at once, on the picture as chosen (cropping may cut the barcode off).
// The answer is used when the returned function is called, after the crop screen has closed.
function scanImages(files){
  if(!$("#bookIsbn"))return async()=>{};
  const my=formEpoch,job=readImages(files);
  return async()=>{
    if(my!==formEpoch)return;
    const code=await job;
    if(my===formEpoch)await useCode(code);
  };
}

async function onPhoto(file,btn){
  if(!file)return;
  btn.disabled=true;
  setNote("بارکود ئوقۇلۇۋاتىدۇ...","info");
  try{
    const isbn=await decodeFile(file);
    if(!isbn){
      setNote(isPdf(file)?"PDF نىڭ باش-ئاخىرقى بەتلىرىدىن ISBN باركودى تېپىلمىدى. نومۇرنى قولدا يېزىڭ.":"بارکود تېپىلمىدى. بارکودنى بىر ئاز يېقىنراق، يورۇقراق ۋە توغرا ئېلىپ قايتا سىناڭ، ياكى نومۇرنى قولدا يېزىڭ.","warn");
      return;
    }
    const value=isbn.length===10?isbn10to13(isbn):isbn;
    setField(value);
    const r=await check();
    if(r&&r.rows&&r.rows.length&&window.KnUi&&window.KnUi.openDialog){
      await window.KnUi.openDialog({title:"بۇ ISBN بىلەن كىتاب بار",text:dupText(r.rows),actions:[{label:"چۈشەندىم",value:"ok",kind:"primary"}],cancelValue:"ok"});
    }else if(!(r&&r.bad)&&!note().textContent){
      setNote("ISBN تولدۇرۇلدى: "+value,"ok");
    }
  }catch(e){
    setNote("بارکودنى ئوقۇش بولمىدى. نومۇرنى قولدا يېزىڭ ياكى قايتا سىناڭ.","warn");
  }finally{btn.disabled=false}
}
const CAM_SVG='<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 8h3l1.6-2.2h6.8L17 8h3a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1z"/><circle cx="12" cy="13.2" r="3.6"/></svg>';
let photoMode=false;
const onComputer=()=>!!(window.matchMedia&&window.matchMedia("(pointer: fine)").matches);
function addScan(){
  const input=$("#bookIsbn");
  if(!input||document.getElementById("knIsbnScan"))return;
  const label=input.closest("label")||input.parentElement;
  // the camera icon sits inside the right edge of the field (one scan button only)
  const wrap=document.createElement("span");
  wrap.className="kn-isbn-wrap";
  input.parentNode.insertBefore(wrap,input);
  wrap.appendChild(input);
  const btn=document.createElement("button");
  btn.type="button";btn.id="knIsbnScan";btn.className="kn-isbn-cam";
  btn.setAttribute("aria-label","ISBN بارکودىنى سايىلەش");
  btn.innerHTML=CAM_SVG;
  wrap.appendChild(btn);
  const cam=document.createElement("input");
  cam.type="file";cam.accept="image/*,application/pdf";cam.setAttribute("capture","environment");cam.hidden=true;cam.id="knIsbnCamera";
  wrap.appendChild(cam);
  const row=document.createElement("div");
  row.className="kn-isbn-tools";
  const n=document.createElement("p");
  n.id="knIsbnNote";n.className="kn-hint kn-isbn-note";n.hidden=true;n.setAttribute("role","status");
  row.appendChild(n);
  label.insertAdjacentElement("afterend",row);
  function openPhoto(){cam.value="";cam.click()}
  function openLive(){
    const S=window.KutadguBarcodeScan;
    if(!S||photoMode){openPhoto();return}
    S.open({
      title:"ISBN بارکودىنى سايىلەش",
      photoLabel:onComputer()?"رەسىم ياكى PDF دىن ئوقۇش":undefined,
      onPhoto:openPhoto,
      onAccept:async isbn=>{
        setField(isbn);
        const r=await check();
        if(r&&r.rows&&r.rows.length&&window.KnUi&&window.KnUi.openDialog){
          await window.KnUi.openDialog({title:"بۇ ISBN بىلەن كىتاب بار",text:dupText(r.rows),actions:[{label:"چۈشەندىم",value:"ok",kind:"primary"}],cancelValue:"ok"});
        }else if(!(r&&r.bad)&&!note().textContent){setNote("ISBN تولدۇرۇلدى: "+isbn,"ok")}
      },
      onError:reason=>{
        photoMode=true;
        setNote(onComputer()?"كامېرا ئېچىلمىدى. كامېرا سىنبەلگىسىنى يەنە بىر بېسىپ رەسىم ياكى PDF تاللاڭ.":reason==="denied"?"كامېرا ئىجازىتى يوق. تېلېفون تەڭشىكىدىن ئىجازەت بېرىڭ، ياكى كامېرا سىنبەلگىسىنى بېسىپ سۈرەت ئېلىڭ.":"جانلىق كامېرا ئېچىلمىدى. كامېرا سىنبەلگىسىنى بېسىپ بارکودنىڭ سۈرىتىنى ئېلىڭ.","warn");
      }
    });
  }
  btn.addEventListener("pointerdown",()=>{loadLib().catch(()=>{})},{passive:true});
  btn.addEventListener("click",openLive);
  cam.addEventListener("change",()=>onPhoto(cam.files&&cam.files[0],btn));
  input.addEventListener("change",()=>{check()});
  input.addEventListener("input",()=>{setNote("")});
  const form=$("#bookForm");
  if(form)form.addEventListener("reset",()=>{formEpoch++;setNote("")});
  const modal=$("#bookModal");
  if(modal)new MutationObserver(()=>{seq++;formEpoch++;setNote("")}).observe(modal,{attributes:true,attributeFilter:["hidden"]});
}

window.KnIsbn={canonical,ean13Ok,isbn10Ok,check,decodeFile,readImages,askReplace,scanImages};

function init(){addScan()}
if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",init);else init();
})();

/*
  admin-new-isbn.js: ISBN helper for the new-book form on the new admin page.
   - "scan barcode" button: take a photo of the barcode with the phone camera; the decoder (zbar, EAN-13) is
     downloaded only on the first scan. The number goes into the ISBN field; nothing is saved by this.
   - a warning (never a block) when the number looks wrong (check digit / prefix) or when a book with the same
     ISBN already exists. Sets can share an ISBN, so this only informs.
  The photo is read on the phone and is not sent anywhere. Saving is not touched.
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
async function decodeFile(file){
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
async function onPhoto(file,btn){
  if(!file)return;
  btn.disabled=true;
  setNote("بارکود ئوقۇلۇۋاتىدۇ...","info");
  try{
    const isbn=await decodeFile(file);
    if(!isbn){
      setNote("بارکود تېپىلمىدى. بارکودنى بىر ئاز يېقىنراق، يورۇقراق ۋە توغرا ئېلىپ قايتا سىناڭ، ياكى نومۇرنى قولدا يېزىڭ.","warn");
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
function addScan(){
  const input=$("#bookIsbn");
  if(!input||document.getElementById("knIsbnScan"))return;
  const label=input.closest("label")||input.parentElement;
  const row=document.createElement("div");
  row.className="kn-isbn-tools";
  const btn=document.createElement("button");
  btn.type="button";btn.id="knIsbnScan";btn.className="kn-btn kn-isbn-scan";
  btn.textContent="ISBN بارکودىنى سايىلەش";
  const cam=document.createElement("input");
  cam.type="file";cam.accept="image/*";cam.setAttribute("capture","environment");cam.hidden=true;cam.id="knIsbnCamera";
  const n=document.createElement("p");
  n.id="knIsbnNote";n.className="kn-hint kn-isbn-note";n.hidden=true;n.setAttribute("role","status");
  row.appendChild(btn);row.appendChild(cam);row.appendChild(n);
  label.insertAdjacentElement("afterend",row);
  // get the decoder ready while the camera opens
  btn.addEventListener("pointerdown",()=>{loadLib().catch(()=>{})},{passive:true});
  btn.addEventListener("click",()=>{cam.value="";cam.click()});
  cam.addEventListener("change",()=>onPhoto(cam.files&&cam.files[0],btn));
  input.addEventListener("change",()=>{check()});
  input.addEventListener("input",()=>{setNote("")});
  const form=$("#bookForm");
  if(form)form.addEventListener("reset",()=>setNote(""));
  const modal=$("#bookModal");
  if(modal)new MutationObserver(()=>{seq++;setNote("")}).observe(modal,{attributes:true,attributeFilter:["hidden"]});
}

window.KnIsbn={canonical,ean13Ok,isbn10Ok,check,decodeFile};

function init(){addScan()}
if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",init);else init();
})();

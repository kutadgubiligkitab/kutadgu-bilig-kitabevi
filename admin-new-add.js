/*
  admin-new-add.js: helpers for adding books quickly from a phone on the new admin page.
   1. Number fields accept Uyghur/Arabic digits and a comma; the value is cleaned before the existing save code reads it.
   2. The new-book form is kept as a draft on this phone (text in localStorage, photos in IndexedDB) and offered
      back after a reload, a lock or a lost connection. Nothing is sent anywhere.
  The save code is not touched: the draft only fills the same fields a person would fill.
*/
(function(){
"use strict";

const $=s=>document.querySelector(s);
const TEXT_KEY="kutadgu-admin-draft-v1";
const DB_NAME="kutadgu-admin-drafts";
const STORE="files";
const DRAFT_DAYS=14;
const SAVE_DELAY=800;

/* ---------- 1. number fields ---------- */

function latinDigits(v){
  return String(v==null?"":v)
    .replace(/[\u0660-\u0669]/g,d=>String(d.charCodeAt(0)-0x660))
    .replace(/[\u06f0-\u06f9]/g,d=>String(d.charCodeAt(0)-0x6f0));
}
function cleanDecimal(v){
  let s=latinDigits(v).replace(/[\u066b\u060c,]/g,".").replace(/[^0-9.]/g,"");
  const i=s.indexOf(".");
  if(i>=0)s=s.slice(0,i+1)+s.slice(i+1).replace(/\./g,"");
  return s;
}
function cleanInteger(v){return latinDigits(v).replace(/[^0-9]/g,"")}

const NUMBER_FIELDS={bookPrice:cleanDecimal,bookPublishYear:cleanInteger,bookPages:cleanInteger,bookStock:cleanInteger};

function normalizeField(el){
  const fn=NUMBER_FIELDS[el.id];
  if(!fn)return;
  const next=fn(el.value);
  if(next!==el.value)el.value=next;
}
function bindNumberFields(){
  const form=$("#bookForm");
  if(!form)return;
  form.addEventListener("input",e=>{if(e.target&&NUMBER_FIELDS[e.target.id])normalizeField(e.target)});
  form.addEventListener("submit",()=>{Object.keys(NUMBER_FIELDS).forEach(id=>{const el=document.getElementById(id);if(el)normalizeField(el)})},true);
}

/* ---------- 2. drafts ---------- */

const SKIP_IDS=new Set(["bookId","bookCover","bookGallery"]);
function formControls(){
  const form=$("#bookForm");
  if(!form)return [];
  return Array.from(form.querySelectorAll("input,select,textarea")).filter(el=>el.id&&!SKIP_IDS.has(el.id)&&el.type!=="file"&&el.type!=="hidden"&&!el.closest("#bookReadingHost"));
}
function extrasValues(id){
  const box=document.getElementById(id);
  return box?Array.from(box.querySelectorAll("input")).map(i=>i.value):[];
}
function isCreateOpen(){
  const modal=$("#bookModal"),form=$("#bookForm");
  return !!(modal&&!modal.hidden&&form&&form.getAttribute("data-save-mode")==="create");
}
function pickedFiles(){
  const cover=$("#bookCover");
  // the gallery pictures live in the old code's list (the file box is emptied after each pick)
  const bridge=window.__kutadguAdminTest;
  let gallery=[];
  try{gallery=bridge&&typeof bridge.galleryDraftFiles==="function"?bridge.galleryDraftFiles():[]}catch(e){gallery=[]}
  return {cover:cover&&cover.files&&cover.files[0]||null,gallery};
}
function hasContent(fields,files){
  const v=id=>String(fields[id]||"").trim();
  return !!(v("bookTitle")||v("bookAuthor")||v("bookIsbn")||v("bookDescription")||files.cover||files.gallery.length);
}
function snapshotFields(){
  const fields={};
  formControls().forEach(el=>{fields[el.id]=el.type==="checkbox"?!!el.checked:el.value});
  return {fields,authors:extrasValues("bookAuthorExtras"),translators:extrasValues("bookTranslatorExtras")};
}

// IndexedDB for the photos (the text is small enough for localStorage and is written at once).
function openDb(){
  return new Promise((resolve,reject)=>{
    if(!window.indexedDB){reject(new Error("no-idb"));return}
    const req=indexedDB.open(DB_NAME,1);
    req.onupgradeneeded=()=>{req.result.createObjectStore(STORE)};
    req.onsuccess=()=>resolve(req.result);
    req.onerror=()=>reject(req.error);
  });
}
async function idbPut(value){
  const db=await openDb();
  return new Promise((resolve,reject)=>{
    const tx=db.transaction(STORE,"readwrite");
    tx.objectStore(STORE).put(value,"new-book");
    tx.oncomplete=()=>{db.close();resolve()};
    tx.onerror=()=>{db.close();reject(tx.error)};
  });
}
async function idbGet(){
  const db=await openDb();
  return new Promise((resolve,reject)=>{
    const tx=db.transaction(STORE,"readonly");
    const r=tx.objectStore(STORE).get("new-book");
    r.onsuccess=()=>{db.close();resolve(r.result||null)};
    r.onerror=()=>{db.close();reject(r.error)};
  });
}
async function idbClear(){
  try{
    const db=await openDb();
    await new Promise(resolve=>{
      const tx=db.transaction(STORE,"readwrite");
      tx.objectStore(STORE).delete("new-book");
      tx.oncomplete=()=>{db.close();resolve()};
      tx.onerror=()=>{db.close();resolve()};
    });
  }catch(e){}
}

function readText(){
  try{
    const raw=JSON.parse(localStorage.getItem(TEXT_KEY)||"null");
    if(!raw||typeof raw!=="object")return null;
    if(Date.now()-Number(raw.savedAt||0)>DRAFT_DAYS*864e5){clearDraft();return null}
    return raw;
  }catch(e){return null}
}

let timer=0;
let writing=Promise.resolve();
let suspended=false; // true while a draft is being restored or the form is being reset by the app

function flush(){
  clearTimeout(timer);timer=0;
  if(suspended||!isCreateOpen())return;
  const snap=snapshotFields();
  const files=pickedFiles();
  if(!hasContent(snap.fields,files)){
    // nothing worth keeping: drop an older draft so an emptied form does not offer it again
    try{localStorage.removeItem(TEXT_KEY)}catch(e){}
    writing=writing.then(idbClear);
    return;
  }
  const meta={savedAt:Date.now(),photos:(files.cover?1:0)+files.gallery.length,hasCover:!!files.cover,gallery:files.gallery.length,...snap};
  try{localStorage.setItem(TEXT_KEY,JSON.stringify(meta))}catch(e){}
  if(files.cover||files.gallery.length){
    const rec={cover:files.cover,gallery:files.gallery};
    writing=writing.then(()=>idbPut(rec)).catch(()=>{});
  }else writing=writing.then(idbClear);
}
function schedule(){
  if(suspended||!isCreateOpen())return;
  clearTimeout(timer);
  timer=setTimeout(flush,SAVE_DELAY);
}
function clearDraft(){
  clearTimeout(timer);timer=0;
  try{localStorage.removeItem(TEXT_KEY)}catch(e){}
  writing=writing.then(idbClear);
}

function setControl(el,value){
  if(el.type==="checkbox"){
    el.checked=!!value;
    el.dispatchEvent(new Event("change",{bubbles:true}));
    return;
  }
  el.value=value==null?"":String(value);
  el.dispatchEvent(new Event("input",{bubbles:true}));
  el.dispatchEvent(new Event("change",{bubbles:true}));
}
function setFiles(input,files){
  if(!input||!files.length||typeof DataTransfer==="undefined")return;
  try{
    const dt=new DataTransfer();
    files.forEach(f=>dt.items.add(f));
    input.files=dt.files;
    input.dispatchEvent(new Event("change",{bubbles:true}));
  }catch(e){}
}
function fillExtras(boxId,addId,values){
  const box=document.getElementById(boxId),add=document.getElementById(addId);
  if(!box||!add||!values||!values.length)return;
  values.forEach(()=>add.click());
  const inputs=box.querySelectorAll("input");
  values.forEach((v,i)=>{if(inputs[i]){inputs[i].value=v;inputs[i].dispatchEvent(new Event("input",{bubbles:true}))}});
}

async function restore(text){
  suspended=true;
  try{
    const byId=new Map(formControls().map(el=>[el.id,el]));
    Object.entries(text.fields||{}).forEach(([id,val])=>{const el=byId.get(id);if(el)setControl(el,val)});
    fillExtras("bookAuthorExtras","bookAuthorAdd",text.authors);
    fillExtras("bookTranslatorExtras","bookTranslatorAdd",text.translators);
    if(text.photos){
      try{
        const rec=await idbGet();
        if(rec){
          if(rec.cover)setFiles($("#bookCover"),[rec.cover]);
          if(rec.gallery&&rec.gallery.length)setFiles($("#bookGallery"),rec.gallery);
        }
      }catch(e){}
    }
  }finally{suspended=false}
  schedule();
}

function whenText(ts){
  const d=new Date(ts);
  if(isNaN(d))return "";
  const sameDay=new Date().toDateString()===d.toDateString();
  const hm=d.toLocaleTimeString("tr-TR",{hour:"2-digit",minute:"2-digit"});
  return sameDay?"بۈگۈن "+hm:d.toLocaleDateString("tr-TR")+" "+hm;
}

let offering=false;
async function offerDraft(){
  if(offering)return;
  const text=readText();
  if(!text)return;
  const f=text.fields||{};
  if(!hasContent(f,{cover:text.hasCover,gallery:{length:text.gallery||0}}))return;
  const ui=window.KnUi;
  if(!ui)return;
  // the person already started typing: never overwrite it
  if(hasContent(snapshotFields().fields,pickedFiles()))return;
  offering=true;
  try{
    const title=String(f.bookTitle||"").trim();
    const lines=[];
    if(title)lines.push("«"+title+"»");
    lines.push(whenText(text.savedAt)+" ساقلانغان"+(text.photos?" · "+text.photos+" رەسىم":""));
    lines.push("بەت قايتا ئېچىلغاچقا ياكى تور ئۈزۈلگەچكە ساقلانمىغان. بۇ ئۇچۇر پەقەت مۇشۇ تېلېفوندا "+DRAFT_DAYS+" كۈن تۇرىدۇ.");
    const pick=await ui.openDialog({
      title:"ساقلانمىغان كىتاب بار",
      text:lines.join("\n"),
      actions:[{label:"داۋاملاشتۇرۇش",value:"restore",kind:"primary"},{label:"ئۆچۈرۈۋېتىش",value:"discard"}],
      cancelValue:"later"
    });
    if(!isCreateOpen())return;
    if(pick==="restore")await restore(text);
    else if(pick==="discard")clearDraft();
  }finally{offering=false}
}

function bindDraft(){
  const form=$("#bookForm"),modal=$("#bookModal");
  if(!form||!modal)return;
  form.addEventListener("input",schedule);
  form.addEventListener("change",schedule);
  document.addEventListener("visibilitychange",()=>{if(document.visibilityState==="hidden")flush()});
  window.addEventListener("pagehide",flush);
  document.addEventListener("kutadgu:admin-book-saved",e=>{
    if(e.detail&&e.detail.mode==="create")clearDraft();
  });
  let wasOpen=false;
  new MutationObserver(()=>{
    const open=isCreateOpen();
    if(open&&!wasOpen)setTimeout(offerDraft,60);
    if(!open&&wasOpen){clearTimeout(timer);timer=0}
    wasOpen=open;
  }).observe(modal,{attributes:true,attributeFilter:["hidden"]});
  const cancel=document.getElementById("cancelBookEdit");
  void cancel;
}

window.KnDraft={flush,clear:clearDraft,offer:offerDraft,normalize:{cleanDecimal,cleanInteger}};

function init(){bindNumberFields();bindDraft()}
if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",init);else init();
})();

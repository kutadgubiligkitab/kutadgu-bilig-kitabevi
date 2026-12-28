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
    input.dataset.knCropped="1"; // these pictures have been through the scan step already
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

/* ---------- 3. save and add next ---------- */

const KEEP_IDS=["bookPublisher","bookSource","bookSize","bookCoverType","bookInteriorPrintType","bookLanguage"];
let nextArmed=false;
let nextCount=0;
let chaining=false;
let nextKept=null;
let lastTitle="";

function fieldLabel(el){
  const lab=el.closest("label");
  const sp=lab&&lab.querySelector("span");
  return sp?sp.textContent.trim():"";
}
function shownValue(el){
  if(!el)return "";
  if(el.tagName==="SELECT"){
    if(!el.value)return "";
    const o=el.options[el.selectedIndex];
    return o?o.textContent.trim():"";
  }
  return String(el.value||"").trim();
}
function readKept(){
  const out={};
  KEEP_IDS.forEach(id=>{const el=document.getElementById(id);if(el&&el.value)out[id]=el.value});
  return out;
}
function removeBand(){const b=document.getElementById("knCarry");if(b)b.remove()}
function renderBand(){
  removeBand();
  const form=$("#bookForm");
  if(!form||!nextKept)return;
  const chips=KEEP_IDS.map(id=>{
    const el=document.getElementById(id);
    const v=shownValue(el);
    if(!v||!nextKept[id])return "";
    const c=document.createElement("button");
    c.type="button";c.className="kn-carry-chip";c.setAttribute("data-carry",id);
    const k=document.createElement("small");k.textContent=fieldLabel(el);
    const t=document.createElement("span");t.textContent=v;
    c.appendChild(k);c.appendChild(t);
    return c;
  }).filter(Boolean);
  const band=document.createElement("div");
  band.id="knCarry";band.className="kn-carry";
  const head=document.createElement("p");head.className="kn-carry-head";
  head.textContent=(lastTitle?"«"+lastTitle+"» ساقلاندى. ":"ساقلاندى. ")+"ئالدىنقى كىتابتىن ئېلىنغان ئۇچۇرلار:";
  band.appendChild(head);
  if(chips.length){
    const row=document.createElement("div");row.className="kn-carry-chips";
    chips.forEach(c=>row.appendChild(c));
    band.appendChild(row);
  }
  const acts=document.createElement("div");acts.className="kn-carry-actions";
  const change=document.createElement("button");change.type="button";change.id="knCarryChange";change.className="kn-btn";change.textContent="ئۆزگەرتىش";
  const clear=document.createElement("button");clear.type="button";clear.id="knCarryClear";clear.className="kn-btn";clear.textContent="ھەممىنى تازىلاش";
  acts.appendChild(change);acts.appendChild(clear);
  band.appendChild(acts);
  form.insertBefore(band,form.firstChild);
  change.addEventListener("click",()=>{
    const first=chips.length?document.getElementById(chips[0].getAttribute("data-carry")):document.getElementById("bookPublisher");
    if(first){try{first.scrollIntoView({block:"center"})}catch(e){}first.focus()}
  });
  clear.addEventListener("click",()=>{
    suspended=true;
    try{KEEP_IDS.forEach(id=>{const el=document.getElementById(id);if(el&&nextKept[id])setControl(el,"")})}
    finally{suspended=false}
    nextKept=null;
    removeBand();
  });
  band.addEventListener("click",e=>{
    const c=e.target.closest("[data-carry]");
    if(!c)return;
    const el=document.getElementById(c.getAttribute("data-carry"));
    if(el){try{el.scrollIntoView({block:"center"})}catch(err){}el.focus()}
  });
}
function startNext(){
  const open=document.getElementById("newBookBtn");
  if(!open||!nextKept)return;
  chaining=true;
  open.click();
  suspended=true;
  try{
    Object.entries(nextKept).forEach(([id,v])=>{const el=document.getElementById(id);if(el)setControl(el,v)});
  }finally{suspended=false}
  const h=document.getElementById("bookModalTitle");
  if(h)h.textContent="يېڭى كىتاب · "+(nextCount+1)+"-كىتاب";
  renderBand();
  const t=document.getElementById("bookTitle");
  if(t)try{t.focus({preventScroll:true})}catch(e){}
  // start the next book at the top of the form
  const m=$("#bookModal");
  [m,m&&m.querySelector(".kn-editor-card"),m&&m.querySelector(".kn-form"),document.scrollingElement].forEach(x=>{if(x)x.scrollTop=0});
  window.scrollTo(0,0);
  setTimeout(()=>{chaining=false},150);
}
function bindSaveNext(){
  const form=$("#bookForm"),btn=document.getElementById("knSaveNext");
  if(!form||!btn)return;
  btn.addEventListener("click",()=>{
    nextArmed=true;
    nextKept=readKept();
    const t=document.getElementById("bookTitle");
    lastTitle=t?String(t.value||"").trim():"";
    if(typeof form.requestSubmit==="function")form.requestSubmit();
    else{const s=document.getElementById("bookSaveBtn");if(s)s.click()}
  });
  const plain=document.getElementById("bookSaveBtn");
  if(plain)plain.addEventListener("click",()=>{nextArmed=false},true);
  const cancel=document.getElementById("cancelBookEdit");
  if(cancel)cancel.addEventListener("click",()=>{nextArmed=false;nextCount=0;nextKept=null;removeBand()},true);
  document.addEventListener("kutadgu:admin-book-saved",e=>{
    const d=e.detail||{};
    if(d.mode!=="create"){nextArmed=false;return}
    if(!nextArmed)return;
    nextArmed=false;
    nextCount+=1;
    startNext();
  });
  const modal=$("#bookModal");
  if(modal)new MutationObserver(()=>{
    if(modal.hidden&&!chaining){nextCount=0;nextKept=null;removeBand()}
  }).observe(modal,{attributes:true,attributeFilter:["hidden"]});
}

window.KnDraft={flush,clear:clearDraft,offer:offerDraft,normalize:{cleanDecimal,cleanInteger}};

function init(){bindNumberFields();bindDraft();bindSaveNext()}
if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",init);else init();
})();

/*
  admin-new-sets.js: multi-volume books on the new admin page.
   - the new-book form has one switch; switched on, the screen takes a whole set at once
   - the «يۈرۈشلۈك» tab is a list of sets; a set opens on the same screen
   - one save stores all volumes and the set together (admin_save_book_set); pressing again cannot add them twice
  The rules (shared fields, titles, what is sent) are in admin-new-sets-core.js.
*/
(function(){
"use strict";

const Core=window.KnSetCore;
if(!Core)return;

const $=s=>document.querySelector(s);
const DB_NAME="kutadgu-admin-drafts",STORE="files",DRAFT_KEY="new-set",DRAFT_DAYS=14;
const SAVE_TIMEOUT=90000;
const MAX_INNER=4;

const db=()=>window.__kutadguAdminDb||null;
const bridge=()=>window.__kutadguAdminTest||{};
const ui=()=>window.KnUi;
const esc=v=>String(v??"").replace(/[&<>"']/g,m=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[m]));
const money=n=>Number(n||0).toLocaleString("tr-TR")+" ₺";
const safeUrl=u=>!!(window.KutadguSafeUrl&&window.KutadguSafeUrl.isSafeCoverUrl&&window.KutadguSafeUrl.isSafeCoverUrl(u));

function uuid(){
  if(window.crypto&&window.crypto.randomUUID)return window.crypto.randomUUID();
  const b=window.crypto.getRandomValues(new Uint8Array(16));
  b[6]=(b[6]&15)|64;b[8]=(b[8]&63)|128;
  const h=Array.from(b,x=>x.toString(16).padStart(2,"0")).join("");
  return h.slice(0,8)+"-"+h.slice(8,12)+"-"+h.slice(12,16)+"-"+h.slice(16,20)+"-"+h.slice(20);
}

/* ---------- state ---------- */

let state=null;       // the open form
let sets=[];          // the set list
let keySeq=0;
let busy=false;
let stoppable=false;
let openSeq=0;

function newVolume(extra){
  return Object.assign({key:"v"+(++keySeq),bookId:null,attached:false,over:{},customTitle:"",titleTemplate:"",labelTemplate:"",
    fixedTitle:"",fixedLabel:"",price:"",pages:"",stock:"",isbn:"",cover:null,gallery:[],galleryChanged:false,original:null,open:false},extra||{});
}
function newState(){
  return {requestId:uuid(),groupId:null,revision:null,original:null,visible:true,soldWhole:false,shared:Core.emptyShared(),
    volumes:[newVolume(),newVolume()],touched:false,dropped:[]};
}
const isEdit=()=>!!(state&&state.groupId);
const viewUrl=img=>img.file?(img.preview||(img.preview=URL.createObjectURL(img.file))):(safeUrl(img.url)?img.url:"");
function release(img){
  if(!img)return;
  if(img.preview){URL.revokeObjectURL(img.preview);img.preview=""}
}

/* ---------- categories come from the book form's own list ---------- */

function categoryOptions(){
  const sel=$("#bookSource");
  const list=sel?Array.from(sel.options).filter(o=>o.value).map(o=>[o.value,o.textContent.trim()]):[];
  if(state){
    const used=[state.shared.source].concat(state.volumes.map(v=>v.over.source),state.volumes.map(v=>v.original&&v.original.values.source));
    used.forEach(s=>{if(s&&!list.some(x=>x[0]===s))list.push([s,(state.categoryNames&&state.categoryNames[s])||s])});
  }
  return list;
}
function categoryOf(source){
  const hit=categoryOptions().find(x=>x[0]===source);
  return hit?hit[1].replace(/\s*\(يوشۇرۇن\)\s*$/,""):source;
}

/* ---------- screen ---------- */

const SIZES=[["A4","A4"],["A5","A5"],["B5","B5"],["other","باشقا"]];
const COVERS=[["hardcover","قاتتىق مۇقاۋىلىق"],["paperback","يۇمشاق مۇقاۋىلىق"],["other","باشقا"]];
const PRINTS=[["color","رەڭلىك"],["bw","رەڭسىز"]];
const options=(list,value,first)=>`<option value="${esc(first[0])}">${esc(first[1])}</option>`
  +list.map(([v,t])=>`<option value="${esc(v)}"${v===value?" selected":""}>${esc(t)}</option>`).join("");

let modal=null;
function buildModal(){
  if(modal)return modal;
  modal=document.createElement("div");
  modal.id="knSetModal";
  modal.className="admin-modal kn-editor kn-set";
  modal.hidden=true;
  modal.innerHTML=`<div class="kn-editor-card" role="dialog" aria-labelledby="knSetTitleText">
    <header class="kn-top">
      <button id="knSetBack" type="button" class="kn-icon-btn kn-back" aria-label="قايتىش"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg></button>
      <h2 id="knSetTitleText"></h2>
    </header>
    <form id="knSetForm" class="kn-form" novalidate>
      <div class="kn-editor-body">
        <div class="kn-card kn-switches" id="knSetSwitchCard">
          <label class="kn-switch"><span>بۇ كىتاب قىسىملىق</span><input id="knSetOn" type="checkbox" checked></label>
        </div>
        <div id="knSetBody" class="kn-two"></div>
      </div>
      <div class="kn-save">
        <p class="kn-set-total" id="knSetTotal"></p>
        <p class="kn-hint" id="knSetStatus" role="status" aria-live="polite" hidden></p>
        <div class="kn-save-actions">
          <button class="kn-btn" id="knSetCancel" type="button">بىكار قىلىش</button>
          <button class="kn-btn kn-btn-primary" id="knSetSave" type="submit">ساقلاش</button>
        </div>
      </div>
    </form>
  </div>`;
  document.body.appendChild(modal);
  $("#knSetForm").addEventListener("submit",e=>{e.preventDefault();save()});
  $("#knSetForm").addEventListener("keydown",e=>{if(e.key==="Enter"&&e.target.tagName==="INPUT")e.preventDefault()});
  $("#knSetBack").addEventListener("click",()=>leave(false));
  $("#knSetCancel").addEventListener("click",()=>leave(true));
  $("#knSetOn").addEventListener("change",()=>{if(!$("#knSetOn").checked)toSingle()});
  bindBody();
  return modal;
}

// an English message from the server or the browser is not shown to the owner as it is
function plain(error){
  const m=String(error&&error.message||error||"");
  if(/[\u0600-\u06FF]/.test(m))return m;
  console.warn("admin sets:",m);
  return "نامەلۇم خاتالىق. بەتنى يېڭىلاپ قايتا سىناڭ.";
}
function setStatus(text){
  const el=$("#knSetStatus");
  if(!el)return;
  el.textContent=text||"";
  el.hidden=!text;
}

function namesHtml(kind,label,list){
  const rows=(list.length?list:[""]).map((n,i)=>`<label class="kn-field"><span${i?' class="kn-sr"':""}>${label}</span><input data-names="${kind}" data-i="${i}" value="${esc(n)}" autocomplete="off"></label>`).join("");
  const more=kind==="authors"?"يەنە بىر ئاپتور قوشۇش":"تەرجىمان قوشۇش";
  return `<div data-names-box="${kind}">${rows}${(list[0]||"").trim()?`<button type="button" class="kn-btn kn-btn-quiet" data-add-name="${kind}">+ ${more}</button>`:""}</div>`;
}

function sharedHtml(){
  const s=state.shared;
  return `<div class="kn-card" id="knSetShared">
      <h2>ھەممە قىسىمغا ئورتاق ئۇچۇر</h2>
      <label class="kn-field"><span>كىتاب نامى</span><input id="knSetName" data-shared="title" value="${esc(s.title)}" autocomplete="off"></label>
      <p class="kn-hint" id="knSetNamePreview"></p>
      ${namesHtml("authors","ئاپتور",s.authors)}
      ${namesHtml("translators","تەرجىمان",s.translators)}
      <label class="kn-field"><span>نەشرىيات</span><input data-shared="publisher" value="${esc(s.publisher)}" autocomplete="off"></label>
      <label class="kn-field"><span>تۈرى</span><select data-shared="source">${options(categoryOptions(),s.source,["","تۈر تاللاڭ"])}</select></label>
      <div class="kn-g2 kn-short">
        <label class="kn-field"><span>ئۆلچىمى</span><select data-shared="book_size">${options(SIZES,s.book_size,["","تاللانمىغان"])}</select></label>
        <label class="kn-field"><span>مۇقاۋا تۈرى</span><select data-shared="cover_type">${options(COVERS,s.cover_type,["","تاللانمىغان"])}</select></label>
        <label class="kn-field"><span>ئىچكى بېسىلىشى</span><select data-shared="interior_print_type">${options(PRINTS,s.interior_print_type,["","تاللانمىغان"])}</select></label>
        <label class="kn-field"><span>نەشر يىلى</span><input data-shared="publish_year" data-number="int" inputmode="numeric" dir="ltr" maxlength="4" value="${esc(s.publish_year)}"></label>
      </div>
      <label class="kn-field"><span>كىتاب ھەققىدە</span><textarea data-shared="description" rows="4" maxlength="5000">${esc(s.description)}</textarea></label>
    </div>
    <div class="kn-card kn-switches">
      <label class="kn-switch"><span>تور بەتتە كۆرۈنسۇن</span><input id="knSetVisible" type="checkbox"${state.visible?" checked":""}></label>
      <label class="kn-switch"><span>ئايرىم سېتىلمايدۇ</span><input id="knSetWhole" type="checkbox"${state.soldWhole?" checked":""}></label>
      <label class="kn-switch"><span>تەۋسىيە قىلىنغان</span><input data-shared="is_recommended" type="checkbox"${s.is_recommended?" checked":""}></label>
      <label class="kn-switch"><span>يېڭى كەلگەن</span><input data-shared="is_new" type="checkbox"${s.is_new?" checked":""}></label>
    </div>`;
}

/* a field of one volume that differs from the shared value; empty means "as the others" */
function overHtml(v){
  const has=k=>Object.prototype.hasOwnProperty.call(v.over,k);
  const text=(key,label,extra)=>{
    const value=has(key)?(Array.isArray(v.over[key])?v.over[key].join("\n"):v.over[key]):"";
    const empty=has(key)&&!String(value).trim()?"(بۇ قىسىمدا يوق)":"ئورتاق ئۇچۇر بويىچە";
    if(extra==="area")return `<label class="kn-field"><span>${label}</span><textarea data-over="${key}" rows="3" placeholder="${empty}">${esc(value)}</textarea></label>`;
    if(extra==="names")return `<label class="kn-field"><span>${label}</span><textarea data-over="${key}" rows="2" placeholder="${empty}">${esc(value)}</textarea></label>`;
    return `<label class="kn-field"><span>${label}</span><input data-over="${key}" value="${esc(value)}" placeholder="${empty}" autocomplete="off"${extra==="int"?' data-number="int" inputmode="numeric" dir="ltr" maxlength="4"':""}></label>`;
  };
  const pick=(key,label,list)=>{
    const value=has(key)?v.over[key]:"__shared";
    const blank=has(key)&&v.over[key]===""?`<option value="" selected>تاللانمىغان</option>`:"";
    return `<label class="kn-field"><span>${label}</span><select data-over="${key}"><option value="__shared">ئورتاق ئۇچۇر بويىچە</option>${blank}${list.map(([val,t])=>`<option value="${esc(val)}"${val===value?" selected":""}>${esc(t)}</option>`).join("")}</select></label>`;
  };
  return `<details class="kn-more kn-over"${v.open?" open":""}>
    <summary>بۇ قىسىمغىلا ئوخشىمايدىغان ئۇچۇر</summary>
    <label class="kn-field"><span>بۇ قىسىمنىڭ نامى</span><input data-vol="customTitle" value="${esc(v.customTitle)}" autocomplete="off"></label>
    ${text("authors","ئاپتور (ھەر قۇرغا بىر ئىسىم)","names")}
    ${text("translators","تەرجىمان (ھەر قۇرغا بىر ئىسىم)","names")}
    ${text("publisher","نەشرىيات")}
    ${pick("source","تۈرى",categoryOptions())}
    <div class="kn-g2 kn-short">
      ${pick("book_size","ئۆلچىمى",SIZES)}
      ${pick("cover_type","مۇقاۋا تۈرى",COVERS)}
      ${pick("interior_print_type","ئىچكى بېسىلىشى",PRINTS)}
      ${text("publish_year","نەشر يىلى","int")}
    </div>
    ${text("description","كىتاب ھەققىدە","area")}
    ${Object.keys(v.over).length?'<button type="button" class="kn-btn kn-btn-quiet" data-act="follow">ھەممىسىنى ئورتاق ئۇچۇرغا قايتۇرۇش</button>':""}
  </details>`;
}

function thumb(img,cls){
  const url=img&&viewUrl(img);
  return url?`<img class="${cls}" src="${esc(url)}" alt="">`:`<span class="${cls} kn-cover-empty" aria-hidden="true"></span>`;
}

function volumeHtml(v,i){
  const n=i+1,title=Core.volumeTitle(v,state.shared.title,n);
  const head=`<div class="kn-vol-head">
      <button type="button" class="kn-drag" aria-label="سۆرەپ تەرتىپلەش"><i></i><i></i><i></i></button>
      <div class="kn-vol-name"><b>${n}-قىسىم</b><small data-title-preview>${esc(title)}</small></div>
      <button type="button" class="kn-mini" data-act="up" aria-label="ئۈستىگە"${i?"":" disabled"}>↑</button>
      <button type="button" class="kn-mini" data-act="down" aria-label="ئاستىغا"${i<state.volumes.length-1?"":" disabled"}>↓</button>
      <button type="button" class="kn-mini" data-act="remove" aria-label="چىقىرىۋېتىش">×</button>
    </div>`;
  if(v.attached){
    return `<div class="kn-card kn-vol" data-key="${v.key}">${head}
      <div class="kn-vol-attached">${thumb(v.cover,"kn-cover")}<div><b>${esc(v.fixedTitle)}</b>
      <small>${esc(money(Core.money(v.price)))} · بار كىتاب، ئۇچۇرى ئۆزگەرمەيدۇ</small></div></div></div>`;
  }
  const inner=v.gallery.map((g,j)=>`<span class="kn-inner">${thumb(g,"kn-inner-img")}<button type="button" data-act="drop-inner" data-j="${j}" aria-label="رەسىمنى ئۆچۈرۈش">×</button><small class="kn-inner-state">${esc(UPLOAD_TEXT[g.state]||"")}</small></span>`).join("");
  return `<div class="kn-card kn-vol" data-key="${v.key}">${head}
    <div class="kn-coverbox">
      ${thumb(v.cover,"kn-cover kn-cover-lg")}
      <div class="kn-coverside">
        <button type="button" class="kn-btn kn-btn-primary" data-act="cover-camera">مۇقاۋا تارتىش</button>
        <button type="button" class="kn-btn" data-act="cover-pick">رەسىم تاللاش</button>
      </div>
    </div>
    <div class="kn-g2 kn-short kn-vol-nums">
      <label class="kn-field"><span>باھاسى (₺)</span><input data-vol="price" data-number="dec" inputmode="decimal" dir="ltr" value="${esc(v.price)}" autocomplete="off"></label>
      <label class="kn-field"><span>ئامباردا (دانە)</span><input data-vol="stock" data-number="int" inputmode="numeric" dir="ltr" value="${esc(v.stock)}" autocomplete="off"></label>
      <label class="kn-field"><span>بەت سانى</span><input data-vol="pages" data-number="int" inputmode="numeric" dir="ltr" maxlength="5" value="${esc(v.pages)}" autocomplete="off"></label>
    </div>
    <label class="kn-field"><span>ISBN</span><span class="kn-isbn-wrap"><input data-vol="isbn" inputmode="numeric" dir="ltr" value="${esc(v.isbn)}" autocomplete="off" autocorrect="off" autocapitalize="off" placeholder="978..."><button type="button" class="kn-isbn-cam" data-act="scan" aria-label="ISBN بارکودىنى سايىلەش">${CAM_SVG}</button></span></label>
    <p class="kn-hint kn-isbn-note" data-isbn-note role="status"${v.note?"":" hidden"}>${esc(v.note||"")}</p>
    <div class="kn-inner-row">
      ${inner}
      ${v.gallery.length<MAX_INNER?`<button type="button" class="kn-btn" data-act="inner-camera">ئىچكى بەت تارتىش</button><button type="button" class="kn-btn" data-act="inner-pick">ئىچكى بەت تاللاش (${MAX_INNER-v.gallery.length} گىچە)</button>`:""}
      ${v.gallery.some(g=>g.file&&!g.url)?`<button type="button" class="kn-btn" data-act="clear-inner">بىكار قىلىش</button>`:""}
    </div>
    ${overHtml(v)}
  </div>`;
}
const CAM_SVG='<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 8h3l1.6-2.2h6.8L17 8h3a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1z"/><circle cx="12" cy="13.2" r="3.6"/></svg>';

function render(){
  const body=$("#knSetBody");
  if(!state){body.innerHTML="";return}
  $("#knSetTitleText").textContent=isEdit()?"يۈرۈشلۈكنى تەھرىرلەش":"يېڭى كىتاب";
  $("#knSetSwitchCard").hidden=isEdit();
  $("#knSetOn").checked=true;
  body.innerHTML=`<div class="kn-col">${sharedHtml()}</div><div class="kn-col" id="knSetVolCol"></div>`;
  suggestNames(body.querySelectorAll("#knSetShared input"));
  renderVolumes();
}
// The same "pick an existing name" lists as the single-book editor, on the shared author, translator and publisher.
function suggestNames(inputs){
  const S=window.KutadguBookEntrySuggest;
  if(!S||!S.attachCombobox)return;
  Array.from(inputs).forEach(input=>{
    const field={authors:"author",translators:"translator"}[input.dataset.names]||(input.dataset.shared==="publisher"?"publisher":"");
    if(field)S.attachCombobox(input,()=>S.uniqueValuesFromRows(window.__kutadguSuggestionRows||[],field));
  });
}
function renderVolumes(){
  const col=$("#knSetVolCol");
  if(!col||!state)return;
  col.innerHTML=state.volumes.map(volumeHtml).join("")
    +`<button type="button" class="kn-btn kn-btn-primary kn-btn-block kn-add" id="knSetAdd" data-act="add">+ قىسىم قوشۇش</button>
      <button type="button" class="kn-btn kn-btn-block" id="knSetAttach" data-act="attach">بار كىتابنى قىسىم قىلىپ قوشۇش</button>`;
  refreshText();
}
// texts that follow what is typed, without redrawing the fields
function refreshText(){
  if(!state)return;
  state.volumes.forEach((v,i)=>{
    const el=document.querySelector(`#knSetBody [data-key="${v.key}"] [data-title-preview]`);
    if(el)el.textContent=Core.volumeTitle(v,state.shared.title,i+1);
  });
  const prev=$("#knSetNamePreview");
  if(prev){
    const first=state.volumes[0];
    prev.textContent=state.shared.title.trim()&&first?"تور بەتتە: "+Core.volumeTitle(first,state.shared.title,1):"";
  }
  $("#knSetTotal").innerHTML=`<span>${state.volumes.length} قىسىم · يۈرۈشلۈك باھاسى (ئاپتوماتىك)</span><b>${esc(money(Core.totalPrice(state.volumes)))}</b>`;
}

/* ---------- typing ---------- */

const byKey=el=>{
  const card=el&&el.closest("[data-key]");
  return card&&state?state.volumes.find(v=>v.key===card.getAttribute("data-key")):null;
};
function changed(){
  if(!state)return;
  state.touched=true;
  refreshText();
  scheduleDraft();
}

function onInput(e){
  const el=e.target;
  if(!state||!el)return;
  if(el.dataset.number){
    const fn=window.KnDraft&&window.KnDraft.normalize;
    if(fn){
      const next=(el.dataset.number==="dec"?fn.cleanDecimal:fn.cleanInteger)(el.value);
      if(next!==el.value)el.value=next;
    }
  }
  const v=byKey(el);
  if(el.id==="knSetVisible")state.visible=el.checked;
  else if(el.id==="knSetWhole")state.soldWhole=el.checked;
  else if(el.dataset.shared){
    const key=el.dataset.shared;
    state.shared[key]=el.type==="checkbox"?el.checked:el.value;
    // a switch for all volumes is for all volumes
    if(el.type==="checkbox")state.volumes.forEach(x=>{delete x.over[key]});
  }else if(el.dataset.names){
    const kind=el.dataset.names;
    const box=el.closest("[data-names-box]");
    state.shared[kind]=Array.from(box.querySelectorAll("input")).map(i=>i.value);
    if(!box.querySelector("[data-add-name]")&&el.value.trim()){
      box.insertAdjacentHTML("beforeend",`<button type="button" class="kn-btn kn-btn-quiet" data-add-name="${kind}">+ ${kind==="authors"?"يەنە بىر ئاپتور قوشۇش":"تەرجىمان قوشۇش"}</button>`);
    }
  }else if(v&&el.dataset.vol){
    v[el.dataset.vol]=el.value;
    if(el.dataset.vol==="isbn"){v.note="";const n=el.closest("[data-key]").querySelector("[data-isbn-note]");if(n)n.hidden=true}
  }else if(v&&el.dataset.over){
    const key=el.dataset.over;
    if(el.tagName==="SELECT"){
      if(el.value==="__shared")delete v.over[key];else v.over[key]=el.value;
    }else if(!el.value.trim())delete v.over[key];
    else v.over[key]=key==="authors"||key==="translators"?el.value.split("\n"):el.value;
  }else return;
  changed();
}

/* ---------- photos and barcode ---------- */

function chooser(accept,camera,multiple,done){
  const input=document.createElement("input");
  input.type="file";input.accept=accept;input.multiple=!!multiple;
  if(camera)input.setAttribute("capture","environment");
  input.className="kn-file-hidden kn-set-file";
  modal.appendChild(input);
  input.addEventListener("change",()=>{
    const files=Array.from(input.files||[]);
    input.remove();
    if(files.length)done(files);
  });
  input.addEventListener("cancel",()=>input.remove());
  input.click();
}

// null: «بىكار قىلىش»; {retake:true}; or {file}
async function cropped(file,title,retake,kind){
  if(!window.KnPhoto||!window.KnPhoto.cropOne)return {file};
  return window.KnPhoto.cropOne(file,title,{click:retake},kind);
}
// the ISBN barcode of the pictures as chosen; an entered number is only replaced after a yes
function volumeBarcode(key,files){
  const mine=state,tools=window.KnIsbn;
  if(!tools||!tools.readImages)return async()=>{};
  const job=tools.readImages(files);
  const current=()=>state===mine&&mine.volumes.find(x=>x.key===key);
  return async()=>{
    const code=await job;
    let v=current();
    if(!v)return;
    const typed=Core.isbnDigits(v.isbn);
    if(!code){if(!typed)showNote(v,"رەسىمدىن ISBN باركودى تېپىلمىدى. نومۇرنى قولدا يېزىڭ.");return}
    if(typed){
      if(typed===code||tools.canonical(typed)===code)return;
      if(!await tools.askReplace(code,v.isbn))return;
      v=current();
      if(!v||Core.isbnDigits(v.isbn)!==typed)return;
    }
    await takeIsbn(key,code);
    if(!v.note)showNote(v,"ISBN رەسىمدىكى باركودتىن ئوقۇلدى: "+code);
  };
}
function setCover(v,file){
  if(v.cover){release(v.cover);if(v.cover.key)state.dropped.push(v.cover.key)}
  v.cover={file,url:"",changed:true};
}
function pickCover(key,camera){
  const mine=state;
  chooser("image/*",camera,false,async files=>{
    const useIsbn=volumeBarcode(key,[files[0]]);
    const res=await cropped(files[0],"مۇقاۋىنى كېسىش",()=>pickCover(key,true),"cover");
    const v=state===mine&&mine.volumes.find(x=>x.key===key);
    if(!res||!res.file||!v)return;
    setCover(v,res.file);
    changed();renderVolumes();
    useIsbn();
  });
}
function pickInner(key,camera){
  const mine=state;
  chooser("image/*",camera,!camera,async files=>{
    let v=state===mine&&mine.volumes.find(x=>x.key===key);
    if(!v)return;
    const left=MAX_INNER-v.gallery.length;
    if(left<=0)return;
    if(files.length>left){
      ui().showMessage("ئەڭ كۆپ "+MAX_INNER+" دانە قوشۇمچە رەسىم. پەقەت "+left+" دانىسى ئېلىنىدۇ.");
      files=files.slice(0,left);
    }
    const useIsbn=volumeBarcode(key,files);
    let chosen=[];
    for(let i=0;i<files.length;i++){
      const title=files.length>1?"ئىچكى بەت "+(i+1)+" / "+files.length:"ئىچكى بەتنى كېسىش";
      const res=await cropped(files[i],title,()=>pickInner(key,true),"inner");
      if(!res){chosen=[];break} // the back button drops the whole selection
      if(res.retake)break;
      if(res.file)chosen.push(res.file);
    }
    v=state===mine&&mine.volumes.find(x=>x.key===key);
    if(!v||!chosen.length)return;
    chosen.slice(0,MAX_INNER-v.gallery.length).forEach(file=>v.gallery.push({file,url:""}));
    v.galleryChanged=true;
    changed();renderVolumes();
    useIsbn();
  });
}

function showNote(v,text){
  v.note=text||"";
  const n=document.querySelector(`#knSetBody [data-key="${v.key}"] [data-isbn-note]`);
  if(n){n.textContent=v.note;n.hidden=!v.note}
}
async function checkIsbn(v){
  const tools=window.KnIsbn,raw=Core.isbnDigits(v.isbn);
  if(!tools||!raw)return showNote(v,"");
  if((raw.length===13&&!tools.ean13Ok(raw))||(raw.length===10&&!tools.isbn10Ok(raw))){
    return showNote(v,"ISBN نومۇرى خاتا بولۇشى مۇمكىن: تەكشۈرۈش سانى توغرا كەلمىدى. قايتا تەكشۈرۈڭ.");
  }
  const code=tools.canonical(raw);
  if(!code||typeof bridge().findCreateConflicts!=="function")return showNote(v,"");
  try{
    const rows=(await bridge().findCreateConflicts({isbn:code,excludeId:v.bookId||""})).filter(r=>!r.reasons||r.reasons.includes("isbn"));
    const own=new Set(state?state.volumes.map(x=>String(x.bookId||"")):[]);
    const other=rows.filter(r=>!own.has(String(r.id)));
    showNote(v,other.length?"دىققەت: بۇ ISBN بىلەن كىتاب بار: «"+String(other[0].title||"").trim()+"». (كۆپ توملۇق كىتابلار ئوخشاش ISBN ئىشلىتىشى مۇمكىن.)":"");
  }catch(e){showNote(v,"")}
}
function takeIsbn(key,code){
  const v=state&&state.volumes.find(x=>x.key===key);
  if(!v)return;
  v.isbn=code;
  const input=document.querySelector(`#knSetBody [data-key="${key}"] [data-vol="isbn"]`);
  if(input)input.value=code;
  changed();
  return checkIsbn(v);
}
function scanPhoto(key){
  chooser("image/*,application/pdf",true,false,async files=>{
    const v=state&&state.volumes.find(x=>x.key===key);
    if(!v)return;
    showNote(v,"بارکود ئوقۇلۇۋاتىدۇ...");
    let code="";
    try{code=await window.KnIsbn.decodeFile(files[0])}catch(e){}
    if(code){showNote(v,"");takeIsbn(key,window.KnIsbn.canonical(code)||code)}
    else showNote(v,"بارکود تېپىلمىدى. قايتا سىناڭ ياكى نومۇرنى قولدا يېزىڭ.");
  });
}
let liveScanFailed=false;
function scan(key){
  const S=window.KutadguBarcodeScan;
  if(!S||liveScanFailed)return scanPhoto(key);
  S.open({title:"ISBN بارکودىنى سايىلەش",onPhoto:()=>scanPhoto(key),onAccept:code=>takeIsbn(key,code),
    onError:()=>{
      liveScanFailed=true;
      const v=state&&state.volumes.find(x=>x.key===key);
      if(v)showNote(v,"جانلىق كامېرا ئېچىلمىدى. كامېرا سىنبەلگىسىنى بېسىپ بارکودنىڭ سۈرىتىنى ئېلىڭ.");
    }});
}

/* ---------- volumes: add, remove, order ---------- */

function newMember(){
  const v=newVolume();
  if(isEdit()){
    v.titleTemplate=Core.setTemplate(state.volumes);
  }
  return v;
}
function addVolume(){
  if(state.volumes.length>=100)return;
  const v=newMember();
  state.volumes.push(v);
  changed();renderVolumes();
  const card=document.querySelector(`#knSetBody [data-key="${v.key}"]`);
  if(card)card.scrollIntoView({block:"start",behavior:"smooth"});
}
const hasData=v=>v.attached||!!(v.original||v.cover||v.price||v.stock||v.pages||v.isbn||v.customTitle||v.gallery.length||Object.keys(v.over).length);

async function removeVolume(v){
  const mine=state;
  if(hasData(v)){
    const saved=mine.original&&mine.original.memberIds.includes(Number(v.bookId));
    const ok=await ui().openDialog({
      title:saved?"بۇ قىسىمنى يۈرۈشلۈكتىن چىقىرامسىز؟":"بۇ قىسىمنى ئۆچۈرەمسىز؟",
      text:saved?"كىتاب ئۆچمەيدۇ، يالغۇز كىتاب بولۇپ قالىدۇ. «ساقلاش» نى باسقاندا كۈچكە ئىگە بولىدۇ.":"",
      actions:[{label:saved?"چىقىرىش":"ئۆچۈرۈش",value:true,kind:"danger"},{label:"بىكار قىلىش",value:false}],cancelValue:false});
    if(!ok||state!==mine)return;
  }
  const i=mine.volumes.indexOf(v);
  if(i<0)return;
  mine.volumes.splice(i,1);
  [v.cover].concat(v.gallery).forEach(img=>{if(img){release(img);if(img.key)mine.dropped.push(img.key)}});
  changed();renderVolumes();
}
function move(v,step){
  const i=state.volumes.indexOf(v),j=i+step;
  if(i<0||j<0||j>=state.volumes.length)return;
  state.volumes.splice(i,1);state.volumes.splice(j,0,v);
  changed();renderVolumes();
}

/* dragging with the handle; pointer events work with a finger on iPhone */
function startDrag(e,handle){
  const card=handle.closest("[data-key]"),col=$("#knSetVolCol");
  if(!card||!col)return;
  e.preventDefault();
  card.classList.add("is-dragging");
  const cards=()=>Array.from(col.querySelectorAll(".kn-vol"));
  const move=ev=>{
    ev.preventDefault();
    if(ev.clientY<90)modal.scrollTop-=14;
    else if(ev.clientY>window.innerHeight-120)modal.scrollTop+=14;
    const others=cards().filter(c=>c!==card);
    const next=others.find(c=>{const r=c.getBoundingClientRect();return ev.clientY<r.top+r.height/2});
    const target=next||$("#knSetAdd");
    if(card.nextElementSibling!==target)col.insertBefore(card,target);
  };
  const end=()=>{
    window.removeEventListener("pointermove",move);
    window.removeEventListener("pointerup",end);
    window.removeEventListener("pointercancel",end);
    if(!state)return;
    const order=cards().map(c=>c.getAttribute("data-key"));
    const before=state.volumes.map(v=>v.key).join();
    state.volumes.sort((a,b)=>order.indexOf(a.key)-order.indexOf(b.key));
    if(state.volumes.map(v=>v.key).join()!==before)changed();
    renderVolumes();
  };
  window.addEventListener("pointermove",move,{passive:false});
  window.addEventListener("pointerup",end);
  window.addEventListener("pointercancel",end);
}

function bindBody(){
  const body=$("#knSetBody");
  body.addEventListener("input",onInput);
  body.addEventListener("change",e=>{
    onInput(e);
    const v=byKey(e.target);
    if(v&&e.target.dataset.vol==="isbn")checkIsbn(v);
  });
  body.addEventListener("toggle",e=>{const v=byKey(e.target);if(v)v.open=e.target.open},true);
  body.addEventListener("pointerdown",e=>{
    const handle=e.target.closest(".kn-drag");
    if(handle)startDrag(e,handle);
    else if(e.target.closest('[data-act^="cover-"],[data-act^="inner-"]')&&window.KnPhoto)window.KnPhoto.loadCrop().catch(()=>{});
  });
  body.addEventListener("click",e=>{
    const add=e.target.closest("[data-add-name]");
    if(add&&state){
      const kind=add.dataset.addName;
      if(state.shared[kind].length>=8)return;
      state.shared[kind]=state.shared[kind].concat("");
      add.insertAdjacentHTML("beforebegin",`<label class="kn-field"><span class="kn-sr">${kind==="authors"?"ئاپتور":"تەرجىمان"}</span><input data-names="${kind}" data-i="${state.shared[kind].length-1}" autocomplete="off"></label>`);
      const extra=add.previousElementSibling.querySelector("input");
      suggestNames([extra]);
      extra.focus();
      return;
    }
    const btn=e.target.closest("[data-act]");
    if(!btn||!state||busy)return;
    const act=btn.dataset.act,v=byKey(btn);
    if(act==="add")addVolume();
    else if(act==="attach")attachSheet();
    else if(!v)return;
    else if(act==="up")move(v,-1);
    else if(act==="down")move(v,1);
    else if(act==="remove")removeVolume(v);
    else if(act==="cover-camera")pickCover(v.key,true);
    else if(act==="cover-pick")pickCover(v.key,false);
    else if(act==="inner-camera")pickInner(v.key,true);
    else if(act==="inner-pick")pickInner(v.key,false);
    else if(act==="scan")scan(v.key);
    else if(act==="follow"){v.over={};changed();renderVolumes()}
    else if(act==="clear-inner"){
      v.gallery.filter(img=>img.file&&!img.url).forEach(release);
      v.gallery=v.gallery.filter(img=>!(img.file&&!img.url));
      v.galleryChanged=true;changed();renderVolumes();
    }
    else if(act==="drop-inner"){
      const [img]=v.gallery.splice(Number(btn.dataset.j),1);
      release(img);if(img&&img.key)state.dropped.push(img.key);
      v.galleryChanged=true;changed();renderVolumes();
    }
  });
}

/* ---------- attach a book that already exists ---------- */

function attachSheet(){
  const client=db();
  if(!client)return;
  const mine=state;
  const box=document.createElement("div");
  box.className="kn-sheetbox";box.id="knSetPick";
  box.innerHTML=`<div class="kn-sheetbox-card" role="dialog" aria-label="بار كىتابنى تاللاش">
    <h3>بار كىتابنى تاللاش</h3>
    <label class="kn-field"><span>كىتاب نامى</span><input id="knSetPickQuery" type="search" autocomplete="off"></label>
    <p id="knSetPickCount" class="pick-count" role="status"></p>
    <div id="knSetPickList" class="kn-list"></div>
    <div class="kn-dialog-actions"><button type="button" class="kn-btn" id="knSetPickClose">بىكار قىلىش</button></div></div>`;
  document.body.appendChild(box);
  const close=()=>box.remove();
  box.addEventListener("click",e=>{if(e.target===box||e.target.id==="knSetPickClose")close()});
  const list=box.querySelector("#knSetPickList");
  const query=box.querySelector("#knSetPickQuery");
  const count=box.querySelector("#knSetPickCount");
  let timer=0,seq=0,rows=[];
  const search=async()=>{
    const q=query.value.trim().replace(/[%_\\]/g," ").trim(),my=++seq;
    if(q.length<2){count.textContent="";list.innerHTML='<div class="kn-empty">كەم دېگەندە 2 ھەرپ يېزىڭ.</div>';return}
    await loadSets().catch(()=>{});
    // the database's spelling rules first (letter forms, one typo); the plain title pattern when they cannot be asked
    let ids=[];
    try{const near=await client.rpc("search_admin_books",{p_q:q});ids=near&&near.data&&Array.isArray(near.data.ids)?near.data.ids:[]}catch(e){ids=[]}
    if(my!==seq)return;
    // every match, read a thousand at a time (the most the database gives at once)
    const all=[];let failed=false;
    for(let from=0;;from+=1000){
      const cols=client.from("books").select("id,title,author,price,stock,image_url,isbn,submission_status");
      const res=await(ids.length?cols.in("id",ids):cols.ilike("title","%"+q+"%")).order("id",{ascending:true}).range(from,from+999);
      if(my!==seq)return;
      if(res.error){failed=true;break}
      all.push(...(res.data||[]));
      if((res.data||[]).length<1000)break;
    }
    const taken=new Set(sets.flatMap(s=>(s.book_ids||[]).map(String)).concat(mine.volumes.map(v=>String(v.bookId||""))));
    const free=all.filter(b=>!taken.has(String(b.id))&&(b.submission_status||"approved")!=="pending"&&b.submission_status!=="rejected");
    const core=window.KutadguReadingAdminCore;
    rows=core?core.sortPicks(window.KutadguSearchRank,free,q):free;
    count.textContent=failed?"":rows.length?rows.length+" كىتاب تېپىلدى":all.length?"":"تېپىلمىدى";
    list.scrollTop=0;
    list.innerHTML=failed?'<div class="kn-empty">ئىزدىيەلمىدى. قايتا سىناڭ.</div>':rows.length
      ?rows.map(b=>`<button type="button" class="kn-row kn-row-btn" data-pick="${esc(b.id)}">${safeUrl(b.image_url)?`<img class="kn-cover" src="${esc(b.image_url)}" alt="">`:'<span class="kn-cover kn-cover-empty"></span>'}<span class="kn-row-text"><b>${esc(b.title)}</b><small>${esc(b.author||"")}</small></span><span class="kn-row-num"><b>${esc(money(b.price))}</b></span></button>`).join("")
      :all.length?'<div class="kn-empty">قوشقىلى بولىدىغان كىتاب تېپىلمىدى.</div>':"";
  };
  query.addEventListener("input",()=>{clearTimeout(timer);timer=setTimeout(search,350)});
  list.addEventListener("click",e=>{
    const hit=e.target.closest("[data-pick]");
    const book=hit&&rows.find(b=>String(b.id)===hit.dataset.pick);
    if(!book||state!==mine)return;
    const v=newVolume({bookId:book.id,attached:true,fixedTitle:book.title,price:String(book.price??""),stock:String(book.stock??""),cover:{url:book.image_url,changed:false}});
    // an empty card still waiting to be filled is replaced
    const empty=mine.volumes.findIndex(x=>!hasData(x));
    if(empty>=0)mine.volumes[empty]=v;else mine.volumes.push(v);
    close();changed();renderVolumes();
  });
  setTimeout(()=>query.focus(),0);
}

/* ---------- open a saved set ---------- */

async function fetchSet(id){
  const client=db();
  if(!client)throw new Error("ساندان ئۇلانمىدى.");
  const got=await client.rpc("admin_get_book_volume_group",{p_group_id:Number(id)});
  if(got.error||!got.data)throw got.error||new Error("يۈرۈشلۈك تېپىلمىدى.");
  const group=got.data;
  const members=(group.members||[]).slice().sort((a,b)=>a.position-b.position);
  const ids=members.map(m=>Number(m.book_id));
  const [books,credits]=await Promise.all([
    client.from("books").select("*").in("id",ids),
    client.from("book_credits").select("book_id,role,position,catalog_identities(display_name)").in("book_id",ids)
  ]);
  if(books.error)throw books.error;
  if(credits.error)throw credits.error;
  const rows=members.map(m=>(books.data||[]).find(b=>Number(b.id)===Number(m.book_id)));
  if(rows.some(r=>!r))throw new Error("يۈرۈشلۈكتىكى بىر كىتاب ئوقۇلمىدى.");
  const values=rows.map(book=>Core.bookValues(book,(credits.data||[]).filter(c=>Number(c.book_id)===Number(book.id)).map(c=>{
    const ident=Array.isArray(c.catalog_identities)?c.catalog_identities[0]:c.catalog_identities;
    return {role:c.role,position:c.position,name:ident&&ident.display_name};
  })));
  const split=Core.splitShared(values,group.title);
  const volumes=members.map((m,i)=>{
    const b=rows[i],position=i+1;
    const gallery=(Array.isArray(b.gallery_images)?b.gallery_images:[]).map(url=>({url}));
    const template=Core.titleTemplate(b.title,group.title,position);
    return newVolume({bookId:b.id,over:split.overs[i],
      titleTemplate:template,customTitle:template?"":b.title,
      labelTemplate:Core.labelTemplate(m.volume_label,position),fixedLabel:m.volume_label,
      price:b.price==null?"":String(Number(b.price)),pages:b.pages==null?"":String(b.pages),stock:b.stock==null?"":String(b.stock),isbn:b.isbn||"",
      cover:{url:b.image_url||"",changed:false},gallery,
      original:{title:b.title,price:b.price==null?null:Number(b.price),stock:b.stock==null?null:Number(b.stock),pages:b.pages==null?null:Number(b.pages),isbn:b.isbn||"",values:values[i]}});
  });
  const names={};
  rows.forEach(b=>{if(b.source)names[b.source]=b.category||b.source});
  return {requestId:uuid(),groupId:group.id,revision:group.revision,visible:!!group.is_public,soldWhole:!!group.sold_as_set_only,shared:split.shared,volumes,touched:false,dropped:[],categoryNames:names,
    original:{isPublic:!!group.is_public,soldWhole:!!group.sold_as_set_only,memberIds:ids,labels:members.map(m=>m.volume_label),
      group:{title:String(group.title||"").trim(),author:Core.cleanNames(split.shared.authors).join("، "),source:split.shared.source,description:split.shared.description}}};
}

async function openSet(id){
  if(busy)return;
  const my=++openSeq;
  buildModal();
  state=null;
  setStatus("يۈكلىنىۋاتىدۇ...");
  $("#knSetTitleText").textContent="يۈرۈشلۈكنى تەھرىرلەش";
  $("#knSetSwitchCard").hidden=true;
  $("#knSetBody").innerHTML="";$("#knSetTotal").textContent="";
  modal.hidden=false;modal.scrollTop=0;
  try{
    const next=await fetchSet(id);
    if(my!==openSeq)return;
    state=next;setStatus("");render();
  }catch(error){
    if(my!==openSeq)return;
    modal.hidden=true;
    ui().showMessage("يۈرۈشلۈك ئېچىلمىدى: "+plain(error));
  }
}

/* ---------- save ---------- */

async function digestHex(file){
  const bytes=await crypto.subtle.digest("SHA-256",await file.arrayBuffer());
  return Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,"0")).join("");
}
async function visualHash(file){
  const bmp=await createImageBitmap(file);
  try{
    const c=document.createElement("canvas");c.width=9;c.height=8;
    const g=c.getContext("2d",{alpha:false});g.drawImage(bmp,0,0,9,8);
    const d=g.getImageData(0,0,9,8).data;
    const gray=(x,y)=>{const i=(y*9+x)*4;return d[i]*0.299+d[i+1]*0.587+d[i+2]*0.114};
    let bits="",hex="";
    for(let y=0;y<8;y++)for(let x=0;x<8;x++)bits+=gray(x,y)>gray(x+1,y)?"1":"0";
    for(let i=0;i<64;i+=4)hex+=parseInt(bits.slice(i,i+4),2).toString(16);
    return hex;
  }finally{if(bmp.close)bmp.close()}
}
function withTimeout(promise){
  return new Promise((resolve,reject)=>{
    const t=setTimeout(()=>reject(new Error("timeout")),SAVE_TIMEOUT);
    promise.then(v=>{clearTimeout(t);resolve(v)},e=>{clearTimeout(t);reject(e)});
  });
}

async function uploadAll(form){
  const upload=window.kutadguUploadSeriesPartCover;
  const jobs=[];
  form.volumes.forEach((v,i)=>{
    if(v.attached)return;
    if(v.cover&&v.cover.file&&!v.cover.url)jobs.push({img:v.cover,position:i+1,cover:true});
    v.gallery.forEach(g=>{if(g.file&&!g.url)jobs.push({img:g,position:i+1})});
  });
  if(jobs.length&&typeof upload!=="function")throw new Error("رەسىم يوللاش تەييار ئەمەس. بەتنى قايتا ئېچىڭ.");
  // the same photo on two volumes is caught before anything is sent
  const seen=new Map();
  for(const job of jobs){
    if(!job.cover)continue;
    job.img.sha=job.img.sha||await digestHex(job.img.file);
    if(seen.has(job.img.sha))throw new Error(seen.get(job.img.sha)+"-قىسىم بىلەن "+job.position+"-قىسىمنىڭ مۇقاۋا رەسىمى ئوخشاش.");
    seen.set(job.img.sha,job.position);
    try{job.img.dhash=await visualHash(job.img.file)}catch(e){job.img.dhash=""}
  }
  let n=0;
  jobs.forEach(job=>{job.img.state="waiting"});
  showUploadStates();
  for(const job of jobs){
    if(form.stopUpload)throw new Error("upload_stopped");
    setStatus("رەسىم يوللىنىۋاتىدۇ "+(++n)+" / "+jobs.length);
    job.img.state="uploading";showUploadStates();
    const done=await withTimeout(upload(form.requestId,job.position,job.img.file));
    job.img.url=done.url;job.img.key=done.key;
    job.img.state="done";showUploadStates();
  }
  if(form.stopUpload)throw new Error("upload_stopped");
}

const UPLOAD_TEXT={waiting:"كۈتۈۋاتىدۇ",uploading:"يوللىنىۋاتىدۇ",done:"يوللاندى"};
function showUploadStates(){
  if(!state)return;
  state.volumes.forEach(v=>{
    const card=document.querySelector(`#knSetBody .kn-vol[data-key="${v.key}"]`);
    if(card)card.querySelectorAll(".kn-inner-state").forEach((el,j)=>{el.textContent=UPLOAD_TEXT[v.gallery[j]&&v.gallery[j].state]||""});
  });
}
function clearUploadStates(form){
  form.volumes.forEach(v=>v.gallery.forEach(g=>{delete g.state}));
  showUploadStates();
}
// «بىكار قىلىش» while the pictures upload: the save stops before the set is written
async function askStopUpload(){
  const form=state;
  const ok=await ui().openDialog({title:"راستتىنلا توختىتامسىز؟",text:"يۈرۈشلۈك ساقلانمايدۇ.",
    actions:[{label:"ھەئە، توختىتىش",value:true,kind:"danger"},{label:"ياق، داۋاملاشتۇرۇش",value:false}],cancelValue:false});
  if(!ok||state!==form||!busy)return;
  if(!stoppable){ui().showMessage("يۈرۈشلۈك يېزىلىۋاتىدۇ، ئەمدى توختىتىلمايدۇ.");return}
  form.stopUpload=true;
  setStatus("توختىتىلىۋاتىدۇ...");
}

function lockForm(on){
  busy=on;
  stoppable=false;
  ["#knSetSave","#knSetCancel","#knSetBack","#knSetOn"].forEach(s=>{const el=$(s);if(el)el.disabled=on});
  const body=$("#knSetBody");if(body)body.classList.toggle("is-busy",on);
}
function focusProblem(text){
  const n=/^(\d+)-قىسىم/.exec(text);
  const card=n&&document.querySelectorAll("#knSetBody .kn-vol")[Number(n[1])-1];
  (card||$("#knSetShared")).scrollIntoView({block:"start"});
}

async function save(){
  if(busy||!state)return;
  const form=state,client=db();
  const problem=Core.problem(form);
  if(problem){setStatus(problem);focusProblem(problem);return}
  if(!client){setStatus("ساندان ئۇلانمىدى.");return}
  if(!Core.buildPayload(form,categoryOf)){
    ui().showMessage("ئۆزگىرىش يوق.");
    close();return;
  }
  lockForm(true);
  stoppable=true;
  form.stopUpload=false;
  const cancelButton=$("#knSetCancel");
  if(cancelButton)cancelButton.disabled=false;
  try{
    if(!form.groupId&&!form.askedSameName){
      await loadSets().catch(()=>{});
      const twin=sets.find(s=>String(s.title||"").trim()===form.shared.title.trim());
      if(twin){
        const go=await ui().openDialog({title:"بۇ نامدا يۈرۈشلۈك بار",text:"«"+twin.title+"» ئاللىقاچان تىزىملىكتە بار. يەنە بىرنى قوشامسىز؟",
          actions:[{label:"ھەئە، قوش",value:true,kind:"primary"},{label:"بىكار قىلىش",value:false}],cancelValue:false});
        if(!go)return;
      }
      form.askedSameName=true;
    }
    await uploadAll(form);
    stoppable=false;
    if(cancelButton)cancelButton.disabled=true;
    setStatus("ساقلىنىۋاتىدۇ...");
    const payload=Core.buildPayload(form,categoryOf);
    await putDraft();
    const res=await withTimeout(Promise.resolve(client.rpc("admin_save_book_set",{p_request_id:form.requestId,p_payload:payload})));
    if(res.error)throw res.error;
    await finished(form,res.data);
  }catch(error){
    if(String(error&&error.message)==="upload_stopped")setStatus("توختىتىلدى. يۈرۈشلۈك ساقلانمىدى.");
    else if(String(error&&error.message||"").includes("idempotency_payload_mismatch"))await alreadySaved(form);
    else if(Core.refused(error)){const text=Core.saveError(error);setStatus(text);focusProblem(text)}
    else if(String(error&&error.message)==="timeout"||/fetch|network|load failed|abort/i.test(String(error&&error.message||error))){
      setStatus("تور ئۈزۈلدى. «ساقلاش» نى قايتا بېسىڭ، ئىككى قېتىم قوشۇلۇپ قالمايدۇ.");
    }else setStatus(plain(error));
  }finally{clearUploadStates(form);lockForm(false)}
}

// an earlier try was stored although its answer never arrived: show what is stored
async function alreadySaved(form){
  try{
    const res=await db().rpc("admin_get_book_volume_series_request",{p_request_id:form.requestId});
    if(res.error||!res.data)throw res.error||new Error("not found");
    if(!form.groupId)await clearDraft();
    busy=false;
    await openSet(res.data.id);
    ui().showMessage("بۇ يۈرۈشلۈك ئالدىنقى قېتىمدا ساقلىنىپ بولغان. ھازىرقى ھالىتىنى تەكشۈرۈپ، ئۆزگەرتىش بولسا قايتا ساقلاڭ.");
    refreshLists();
  }catch(e){setStatus("ساقلاش نەتىجىسى ئېنىق ئەمەس. بىر ئازدىن كېيىن قايتا بېسىڭ.")}
}

async function finished(form,data){
  if(!form.original)await clearDraft();
  form.dropped.forEach(key=>{if(window.kutadguDiscardUnusedSeriesCover)window.kutadguDiscardUnusedSeriesCover(key).catch(()=>{})});
  const count=(data&&data.members||[]).length;
  const hidden=data&&data.is_public===false;
  close();
  refreshLists();
  // names typed for this set are offered next time without reloading the page
  const b=bridge();
  if(b.clearAdminSuggestionState&&b.loadAdminSuggestionRows){b.clearAdminSuggestionState();Promise.resolve(b.loadAdminSuggestionRows()).catch(()=>{})}
  document.dispatchEvent(new CustomEvent("kutadgu:admin-set-saved",{detail:{id:data&&data.id,bookIds:data&&data.created_book_ids||[]}}));
  ui().showMessage("«"+form.shared.title.trim()+"» ساقلاندى: "+count+" قىسىم"+(hidden?" (تور بەتتە يوشۇرۇن).":"."));
}

function refreshLists(){
  loadSets().then(renderList).catch(()=>{});
  if(typeof bridge().reloadBooks==="function")Promise.resolve(bridge().reloadBooks()).catch(()=>{});
}

/* ---------- leaving ---------- */

function close(){
  openSeq++;
  if(modal)modal.hidden=true;
  if(state)state.volumes.forEach(v=>[v.cover].concat(v.gallery).forEach(release));
  state=null;
  const pick=$("#knSetPick");if(pick)pick.remove();
}
const dirty=()=>!!(state&&state.touched);

// discard=true: the cancel button; false: the back arrow keeps a new set as a draft
async function leave(discard){
  if(busy){if(discard&&stoppable&&state)await askStopUpload();return}
  if(!state){close();return}
  const form=state;
  if(!dirty()){close();return}
  if(form.groupId){
    const ok=await ui().openDialog({title:"ئۆزگىرىشلەر ساقلانمىدى",text:"ساقلىماي چىقامسىز؟",
      actions:[{label:"ساقلىماي چىقىش",value:true,kind:"danger"},{label:"داۋاملاشتۇرۇش",value:false}],cancelValue:false});
    if(!ok||state!==form)return;
  }else if(discard){
    const ok=await ui().openDialog({title:"بۇ يۈرۈشلۈكنى ئۆچۈرەمسىز؟",text:"تولدۇرغان ئۇچۇر ۋە رەسىملەر ئۆچىدۇ.",
      actions:[{label:"ئۆچۈرۈش",value:true,kind:"danger"},{label:"بىكار قىلىش",value:false}],cancelValue:false});
    if(!ok||state!==form)return;
    await clearDraft();
  }else{
    await putDraft();
    close();return;
  }
  const keys=form.dropped.slice();
  form.volumes.forEach(v=>[v.cover].concat(v.gallery).forEach(img=>{if(img&&img.key)keys.push(img.key)}));
  keys.forEach(key=>{if(window.kutadguDiscardUnusedSeriesCover)window.kutadguDiscardUnusedSeriesCover(key).catch(()=>{})});
  close();
}

/* ---------- the new set is kept on the phone until it is saved ---------- */

function idb(mode,run){
  return new Promise(resolve=>{
    if(!window.indexedDB)return resolve(null);
    const req=indexedDB.open(DB_NAME,1);
    req.onupgradeneeded=()=>{req.result.createObjectStore(STORE)};
    req.onerror=()=>resolve(null);
    req.onsuccess=()=>{
      try{
        const tx=req.result.transaction(STORE,mode);
        const out=run(tx.objectStore(STORE));
        tx.oncomplete=()=>{req.result.close();resolve(out&&out.result)};
        tx.onerror=tx.onabort=()=>{req.result.close();resolve(null)};
      }catch(e){resolve(null)}
    };
  });
}
let draftTimer=0;
function draftRecord(){
  const img=x=>x?{file:x.file||null,url:x.url||"",key:x.key||"",changed:x.changed!==false,sha:x.sha||"",dhash:x.dhash||""}:null;
  return {savedAt:Date.now(),requestId:state.requestId,visible:state.visible,soldWhole:state.soldWhole,shared:state.shared,
    volumes:state.volumes.map(v=>Object.assign({},v,{cover:img(v.cover),gallery:v.gallery.map(img),note:""}))};
}
function putDraft(){
  clearTimeout(draftTimer);draftTimer=0;
  if(!state||state.groupId||!state.touched)return Promise.resolve();
  const record=draftRecord();
  return idb("readwrite",store=>store.put(record,DRAFT_KEY));
}
function scheduleDraft(){
  if(!state||state.groupId)return;
  clearTimeout(draftTimer);
  draftTimer=setTimeout(putDraft,700);
}
function clearDraft(){
  clearTimeout(draftTimer);draftTimer=0;
  return idb("readwrite",store=>store.delete(DRAFT_KEY));
}
async function getDraft(){
  const rec=await idb("readonly",store=>store.get(DRAFT_KEY));
  if(!rec||!rec.shared||!Array.isArray(rec.volumes))return null;
  if(Date.now()-Number(rec.savedAt||0)>DRAFT_DAYS*864e5){await clearDraft();return null}
  return rec;
}

async function offerDraft(){
  const rec=await getDraft(),form=state;
  if(!rec||!form||form.groupId||form.touched)return false;
  const title=String(rec.shared.title||"").trim();
  const pick=await ui().openDialog({title:"ساقلانمىغان يۈرۈشلۈك بار",
    text:(title?"«"+title+"»\n":"")+rec.volumes.length+" قىسىم. بۇ ئۇچۇر پەقەت مۇشۇ تېلېفوندا "+DRAFT_DAYS+" كۈن تۇرىدۇ.",
    actions:[{label:"داۋاملاشتۇرۇش",value:"restore",kind:"primary"},{label:"ئۆچۈرۈۋېتىش",value:"discard"}],cancelValue:"later"});
  if(state!==form)return false;
  if(pick==="discard"){await clearDraft();return false}
  if(pick!=="restore")return false;
  form.requestId=rec.requestId;form.visible=rec.visible;form.soldWhole=!!rec.soldWhole;
  form.shared=Object.assign(Core.emptyShared(),rec.shared);
  form.volumes=rec.volumes.map(v=>newVolume(Object.assign({},v,{key:"v"+(++keySeq)})));
  form.touched=true;
  render();
  return true;
}

/* ---------- from the new-book form to the set screen and back ---------- */

const val=id=>{const el=document.getElementById(id);return el?String(el.value||""):""};
const checked=id=>{const el=document.getElementById(id);return !!(el&&el.checked)};
const extras=id=>{const box=document.getElementById(id);return box?Array.from(box.querySelectorAll("input")).map(i=>i.value):[]};

function readSingle(){
  const cover=$("#bookCover");
  let gallery=[];
  try{gallery=bridge().galleryDraftFiles()||[]}catch(e){}
  return {title:val("bookTitle"),authors:[val("bookAuthor")].concat(extras("bookAuthorExtras")),translators:[val("bookTranslator")].concat(extras("bookTranslatorExtras")),
    publisher:val("bookPublisher"),source:val("bookSource"),publish_year:val("bookPublishYear"),cover_type:val("bookCoverType"),book_size:val("bookSize"),
    interior_print_type:val("bookInteriorPrintType"),description:val("bookDescription"),visible:checked("bookIsActive"),
    is_recommended:checked("bookIsRecommended"),is_new:checked("bookIsNew"),isbn:val("bookIsbn"),price:val("bookPrice"),stock:val("bookStock"),pages:val("bookPages"),
    cover:cover&&cover.files&&cover.files[0]||null,gallery};
}

// fromForm: the switch on the new-book form; otherwise the button on the set list, which starts empty
async function toSet(fromForm){
  const single=fromForm?readSingle():null;
  buildModal();
  const my=++openSeq;
  state=newState();
  const form=state;
  const filled=!!single&&!!(single.title.trim()||single.authors.join("").trim()||single.description.trim()||single.cover||single.gallery.length||single.isbn||single.price);
  if(single){
    Object.keys(form.shared).forEach(k=>{if(single[k]!==undefined)form.shared[k]=Array.isArray(single[k])?single[k].filter(n=>n.trim()):single[k]});
    form.visible=single.visible;
    const first=form.volumes[0];
    Object.assign(first,{isbn:single.isbn,price:single.price,stock:single.stock,pages:single.pages});
    if(single.cover)first.cover={file:single.cover,url:"",changed:true};
    first.gallery=single.gallery.slice(0,MAX_INNER).map(file=>({file,url:""}));
  }
  render();setStatus("");
  modal.hidden=false;modal.scrollTop=0;
  if(fromForm){
    if(window.KnDraft)window.KnDraft.flush();
    const off=$("#closeBookModal");if(off)off.click();
  }
  // a set left unfinished is offered before anything can replace it
  const restored=my===openSeq&&await offerDraft();
  if(!restored&&filled&&state===form){
    // what was typed for one book is now the first volume of this set
    if(window.KnDraft)window.KnDraft.clear();
    form.touched=true;scheduleDraft();
  }
}

function setFiles(input,files){
  if(!input||!files.length||typeof DataTransfer==="undefined")return;
  const dt=new DataTransfer();
  files.forEach(f=>dt.items.add(f));
  input.files=dt.files;
  input.dataset.knCropped="1";
  input.dispatchEvent(new Event("change",{bubbles:true}));
}
function fillSingle(form){
  const s=form.shared,v=form.volumes[0];
  const set=(id,value)=>{
    const el=document.getElementById(id);
    if(!el)return;
    if(el.type==="checkbox")el.checked=!!value;else el.value=value==null?"":value;
    el.dispatchEvent(new Event("input",{bubbles:true}));
    el.dispatchEvent(new Event("change",{bubbles:true}));
  };
  const names=(id,boxId,addId,list)=>{
    const clean=Core.cleanNames(list);
    set(id,clean[0]||"");
    const add=document.getElementById(addId);
    clean.slice(1).forEach(()=>add&&add.click());
    document.querySelectorAll("#"+boxId+" input").forEach((el,i)=>{el.value=clean[i+1]||"";el.dispatchEvent(new Event("input",{bubbles:true}))});
  };
  set("bookTitle",s.title);
  names("bookAuthor","bookAuthorExtras","bookAuthorAdd",s.authors);
  names("bookTranslator","bookTranslatorExtras","bookTranslatorAdd",s.translators);
  [["bookPublisher",s.publisher],["bookSource",s.source],["bookPublishYear",s.publish_year],["bookCoverType",s.cover_type],["bookSize",s.book_size],
   ["bookInteriorPrintType",s.interior_print_type],["bookDescription",s.description],["bookIsActive",form.visible],["bookIsRecommended",s.is_recommended],["bookIsNew",s.is_new],
   ["bookIsbn",v.isbn],["bookPrice",v.price],["bookStock",v.stock],["bookPages",v.pages]].forEach(([id,x])=>set(id,x));
  if(v.cover&&v.cover.file)setFiles($("#bookCover"),[v.cover.file]);
  if(v.gallery.length)setFiles($("#bookGallery"),v.gallery.map(g=>g.file).filter(Boolean));
}

async function toSingle(){
  const form=state;
  if(!form||form.groupId||busy)return;
  if(form.volumes.slice(1).some(hasData)){
    const ok=await ui().openDialog({title:"ئادەتتىكى كىتابقا قايتامسىز؟",text:"2-قىسىم ۋە ئۇنىڭدىن كېيىنكى قىسىملارغا يازغانلىرىڭىز ئۆچىدۇ.",
      actions:[{label:"ھەئە",value:true,kind:"danger"},{label:"بىكار قىلىش",value:false}],cancelValue:false});
    if(!ok){$("#knSetOn").checked=true;return}
    if(state!==form)return;
  }
  await clearDraft();
  const open=document.getElementById("newBookBtn");
  if(open)open.click();
  if(form.touched||form.volumes[0].cover)fillSingle(form);
  close();
}

function addSwitch(){
  const form=$("#bookForm");
  if(!form||$("#knSingleSet"))return;
  const card=document.createElement("div");
  card.className="kn-card kn-switches";card.id="knSingleSet";
  card.innerHTML='<label class="kn-switch"><span>بۇ كىتاب قىسىملىق</span><input id="knSingleSetOn" type="checkbox"></label>';
  const note=document.createElement("div");
  note.className="kn-card";note.id="knInSet";note.hidden=true;
  note.innerHTML='<p class="kn-hint"></p><button type="button" class="kn-btn kn-btn-block">يۈرۈشلۈكنى ئېچىش</button>';
  const body=form.querySelector(".kn-editor-body");
  body.insertBefore(note,body.firstChild);
  body.insertBefore(card,body.firstChild);
  const box=card.querySelector("input");
  box.addEventListener("change",e=>{
    e.stopPropagation();
    if(box.checked){box.checked=false;toSet(true)}
  });
  card.addEventListener("input",e=>e.stopPropagation());
  const modalEl=$("#bookModal");
  let seq=0;
  const sync=async()=>{
    const my=++seq;
    const create=form.getAttribute("data-save-mode")==="create";
    card.hidden=!create;
    note.hidden=true;
    const id=val("bookId");
    if(create||!id||modalEl.hidden||!db())return;
    try{await loadSets()}catch(e){return}
    const set=sets.find(s=>(s.book_ids||[]).some(b=>String(b)===id));
    if(my!==seq||!set)return;
    note.querySelector("p").textContent="بۇ كىتاب «"+set.title+"» يۈرۈشلۈكىنىڭ "+(set.book_ids.map(String).indexOf(id)+1)+"-قىسمى.";
    note.querySelector("button").onclick=()=>{const c=$("#closeBookModal");if(c)c.click();openSet(set.id)};
    note.hidden=false;
  };
  new MutationObserver(sync).observe(modalEl,{attributes:true,attributeFilter:["hidden"]});
  new MutationObserver(sync).observe(form,{attributes:true,attributeFilter:["data-save-mode"]});
  sync();
}

/* ---------- the set list ---------- */

let listQuery="",listNote="";
async function loadSets(){
  const client=db();
  if(!client)throw new Error("no-db");
  const res=await client.rpc("admin_list_book_sets");
  if(res.error)throw res.error;
  sets=Array.isArray(res.data)?res.data:[];
  return sets;
}
function renderList(){
  const host=$("#knSetList");
  if(!host)return;
  const q=listQuery.trim().toLowerCase();
  const rows=sets.filter(s=>!q||(String(s.title)+" "+String(s.author)).toLowerCase().includes(q));
  host.innerHTML=rows.length?rows.map(s=>`<button type="button" class="kn-row kn-row-btn${s.is_public?"":" is-hidden"}" data-set="${esc(s.id)}">
      ${safeUrl(s.image_url)?`<img class="kn-cover" src="${esc(s.image_url)}" alt="" loading="lazy">`:'<span class="kn-cover kn-cover-empty"></span>'}
      <span class="kn-row-text"><b>${esc(s.title)}</b><small>${esc([s.member_count+" قىسىم",s.author,s.is_public?"":"يوشۇرۇن"].filter(Boolean).join(" · "))}</small></span>
      <span class="kn-row-num"><b>${esc(money(s.price))}</b></span></button>`).join("")
    :`<div class="kn-empty">${esc(listNote||(q?"ماس يۈرۈشلۈك تېپىلمىدى.":"يۈرۈشلۈك يوق."))}</div>`;
  $("#knSetCount").textContent=sets.length?"جەمئىي "+sets.length+" يۈرۈشلۈك":"";
}
function buildList(){
  const pane=document.querySelector('[data-kn-pane="volume-groups"]');
  if(!pane)return;
  pane.innerHTML=`<button type="button" class="kn-btn kn-btn-primary kn-btn-block kn-add" id="knSetNew">يېڭى يۈرۈشلۈك قوشۇش</button>
    <div class="kn-search"><input id="knSetSearch" type="search" placeholder="نامى ياكى ئاپتورى" aria-label="يۈرۈشلۈك ئىزدەش"></div>
    <p class="kn-summary" id="knSetCount"></p>
    <div id="knSetList" class="kn-list" aria-live="polite"></div>`;
  $("#knSetNew").addEventListener("click",()=>toSet(false));
  $("#knSetSearch").addEventListener("input",e=>{listQuery=e.target.value;renderList()});
  $("#knSetList").addEventListener("click",e=>{const row=e.target.closest("[data-set]");if(row)openSet(row.dataset.set)});
  let showing=false;
  const refresh=()=>{
    const now=!pane.hidden;
    if(now&&!showing){
      listNote="يۈكلىنىۋاتىدۇ...";renderList();
      loadSets().then(()=>{listNote="";renderList()}).catch(()=>{listNote="يۈرۈشلۈك تىزىملىكى ئوقۇلمىدى. بەتكۈچنى قايتا ئېچىڭ.";renderList()});
    }
    showing=now;
  };
  new MutationObserver(refresh).observe(pane,{attributes:true,attributeFilter:["hidden"]});
  refresh();
}

// nothing of a set stays on the screen behind the lock or after signing out
function watchLock(){
  const panel=$("#dashboardPanel");
  if(!panel)return;
  let parked=false;
  new MutationObserver(()=>{
    if(panel.hidden){
      const pick=$("#knSetPick");if(pick)pick.remove();
      const login=$("#loginPanel");
      if(login&&!login.hidden){putDraft();parked=false;close()}
      else if(modal&&!modal.hidden){parked=true;modal.hidden=true;putDraft()}
      sets=[];renderList();
    }else if(parked){parked=false;if(modal&&state)modal.hidden=false}
  }).observe(panel,{attributes:true,attributeFilter:["hidden"]});
  document.addEventListener("visibilitychange",()=>{if(document.visibilityState==="hidden")putDraft()});
  window.addEventListener("pagehide",()=>{putDraft()});
}

window.KnSets={open:openSet,start:()=>toSet(false),get state(){return state}};

function init(){buildList();addSwitch();watchLock()}
if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",init);else init();
})();

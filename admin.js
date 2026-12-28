(function(){
"use strict";
const Write=window.KutadguAdminWrite||{};
const Quality=window.KutadguAdminQuality||{};
const Prod=window.KutadguAdminProductivity||{};
const Price=window.KutadguAdminBulkPrice||{};
const Orig=window.KutadguAdminOriginalPrice||{};
const Hist=window.KutadguAdminPriceHistory||{};
const Safe=window.KutadguSafeUrl||{};
const Bib=window.KutadguBibliography||{};
const ImportCovers=window.KutadguAdminImportCovers||{};
const CoverRepair=window.KutadguAdminCoverRepair||{};
const ImportIntake=window.KutadguAdminImportIntake||{};
const Mfa=window.KutadguAdminMfa||{};
const Idle=window.KutadguAdminIdle||{};
const Stock=window.KutadguStock||{};
const SaveGuard=window.KutadguAdminSaveGuard||{};
const cfg=window.KUTADGU_SUPABASE_CONFIG||{};
const STATIC=[...(window.KITAP_CATALOG||[])];
const $=s=>document.querySelector(s);
const PAGE_SIZE=40;
const IMPORT_BATCH=80;
const OPTIONAL_BOOK_COLS=["isbn","publisher","href","stock","stock_status","cover_sha256","cover_dhash","pages","translator","language","publish_date","publish_year","cover_type","book_size","dimensions","legacy_id","gallery_images","original_price","is_color_print","interior_print_type"];
const BOOK_DESCRIPTION_LIMIT=5000;
const BOOK_DESCRIPTION_MEMBER_LIMIT=10000;
const BOOK_DESCRIPTION_TOO_LONG="كىتاب ھەققىدە 5,000 ھەرپتىن ئېشىپ كەتمىسۇن.";
const BOOK_DESCRIPTION_MEMBER_TOO_LONG="كىتاب ھەققىدە 10,000 ھەرپتىن ئېشىپ كەتمىسۇن.";
const BOOK_DESCRIPTION_MEMBERSHIP_UNKNOWN="يۈرۈشلۈك ئەزالىقى تەكشۈرۈلمىدى. چۈشەندۈرۈش ساقلىمىدى.";
const BOOK_DESCRIPTION_HELP_ORDINARY="قىسقىچە چۈشەندۈرۈش. ئەڭ كۆپ 5,000 ھەرپ.";
const BOOK_DESCRIPTION_HELP_MEMBER="قىسقىچە چۈشەندۈرۈش. ئەڭ كۆپ 10,000 ھەرپ.";
const BOOK_DESCRIPTION_HELP_PENDING="يۈرۈشلۈك ئەزالىقى تەكشۈرۈلۈۋاتىدۇ.";
const BOOK_DESCRIPTION_HELP_FAILED="يۈرۈشلۈك ئەزالىقى تەكشۈرۈلمىدى.";
let bookDescriptionLookupGeneration=0;
let bookDescriptionLimitState={bookId:"",status:"create",limit:BOOK_DESCRIPTION_LIMIT,member:false,generation:0,inflight:null};
let bookEditorEpoch=0;
let bookDescriptionValidation=null;
function formatBookDescriptionCount(length){
  return String(length).replace(/\B(?=(\d{3})+(?!\d))/g,",");
}
function bookDescriptionError(reason){
  if(reason==="member")return BOOK_DESCRIPTION_MEMBER_TOO_LONG;
  if(reason==="lookup")return BOOK_DESCRIPTION_MEMBERSHIP_UNKNOWN;
  return BOOK_DESCRIPTION_TOO_LONG;
}
function syncBookDescriptionCount(){
  const field=$("#bookDescription");
  const count=$("#bookDescriptionCount");
  const help=$("#bookDescriptionHelp");
  const length=String(field&&field.value||"").length;
  const state=bookDescriptionLimitState;
  const known=state.status==="create"||state.status==="ready";
  if(count){
    count.textContent=known
      ?formatBookDescriptionCount(length)+" / "+formatBookDescriptionCount(state.limit)
      :formatBookDescriptionCount(length);
  }
  if(!help)return;
  if(state.status==="pending")help.textContent=BOOK_DESCRIPTION_HELP_PENDING;
  else if(state.status==="failed")help.textContent=BOOK_DESCRIPTION_HELP_FAILED;
  else if(state.member)help.textContent=BOOK_DESCRIPTION_HELP_MEMBER;
  else help.textContent=BOOK_DESCRIPTION_HELP_ORDINARY;
}
function resetBookDescriptionLimitForCreate(){
  bookDescriptionLookupGeneration++;
  bookDescriptionLimitState={bookId:"",status:"create",limit:BOOK_DESCRIPTION_LIMIT,member:false,generation:bookDescriptionLookupGeneration,inflight:null};
  syncBookDescriptionCount();
}
function applyBookDescriptionMembership(generation,bookId,result){
  if(generation!==bookDescriptionLookupGeneration)return;
  if(!result||!result.ok){
    bookDescriptionLimitState={bookId,status:"failed",limit:null,member:false,generation,inflight:null};
  }else{
    bookDescriptionLimitState={bookId,status:"ready",limit:result.limit,member:!!result.member,generation,inflight:null};
  }
  syncBookDescriptionCount();
}
function beginBookDescriptionMembership(bookId){
  const generation=++bookDescriptionLookupGeneration;
  const id=String(bookId);
  const task=lookupBookVolumeMembership(bookId).then(result=>{
    applyBookDescriptionMembership(generation,id,result);
  }).catch(()=>{
    applyBookDescriptionMembership(generation,id,{ok:false});
  });
  bookDescriptionLimitState={bookId:id,status:"pending",limit:null,member:false,generation,inflight:task};
  syncBookDescriptionCount();
  return task;
}
async function currentBookDescriptionMembership(){
  if(!editing)return bookDescriptionLimitState;
  const id=String(editing.id);
  const epoch=bookEditorEpoch;
  let state=bookDescriptionLimitState;
  if(String(state.bookId)!==id||state.status==="create"||state.status==="failed"){
    beginBookDescriptionMembership(editing.id);
    state=bookDescriptionLimitState;
  }
  const generation=state.generation;
  const inflight=state.inflight;
  if(inflight){
    try{await inflight}catch(err){}
  }
  if(bookEditorEpoch!==epoch||!editing||String(editing.id)!==id||bookDescriptionLimitState.generation!==generation){
    return {bookId:id,status:"stale",limit:null,member:false,generation,inflight:null,stale:true};
  }
  return bookDescriptionLimitState;
}
function membershipPreviewRows(data){
  return Array.isArray(data)?data:null;
}
async function lookupBookVolumeMembership(bookId){
  const id=Number(bookId);
  if(!db||typeof db.rpc!=="function"||!Number.isInteger(id)||id<1)return {ok:false};
  let result;
  try{
    result=await db.rpc("admin_preview_book_volume_members",{p_book_id:id,p_isbn:null});
  }catch(err){
    return {ok:false};
  }
  if(!result||result.error)return {ok:false};
  const rows=membershipPreviewRows(result.data);
  if(!rows)return {ok:false};
  const match=rows.filter(row=>row&&String(row.book_id)===String(id));
  if(!match.length)return {ok:false};
  const member=match.some(row=>row.group_id!=null&&String(row.group_id)!==""&&Number(row.group_id)>0);
  return {ok:true,member,limit:member?BOOK_DESCRIPTION_MEMBER_LIMIT:BOOK_DESCRIPTION_LIMIT};
}
function storedBookDescription(){
  if(!editing||editing.description==null)return "";
  return String(editing.description);
}
function bookEditorIdentity(){
  return editing&&editing.id!=null?String(editing.id):"";
}
async function bookDescriptionSavePlan(raw){
  const text=String(raw==null?"":raw);
  const editorId=bookEditorIdentity();
  const epoch=bookEditorEpoch;
  const unchanged=!!(editorId&&text===storedBookDescription());
  if(unchanged&&text.length>BOOK_DESCRIPTION_LIMIT)return {ok:true,keepStored:true,text};
  if(!editorId||text.length<=BOOK_DESCRIPTION_LIMIT){
    if(text.length>BOOK_DESCRIPTION_LIMIT)return {ok:false,reason:"ordinary"};
    return {ok:true,keepStored:false,text};
  }
  const membership=await currentBookDescriptionMembership();
  if(bookEditorEpoch!==epoch||bookEditorIdentity()!==editorId||membership.stale||String(membership.bookId)!==editorId){
    return {ok:false,reason:"stale"};
  }
  if(membership.status!=="ready")return {ok:false,reason:"lookup"};
  if(text.length>membership.limit)return {ok:false,reason:membership.member?"member":"ordinary"};
  return {ok:true,keepStored:false,text};
}
function setEditingBookForTest(book,membership){
  editing=book;
  if(!membership)return bookDescriptionLimitState;
  bookDescriptionLookupGeneration++;
  bookDescriptionLimitState={
    bookId:String(membership.bookId!=null?membership.bookId:(book&&book.id)||""),
    status:membership.status||"ready",
    limit:membership.limit==null?null:membership.limit,
    member:!!membership.member,
    generation:bookDescriptionLookupGeneration,
    inflight:membership.inflight||null
  };
  syncBookDescriptionCount();
  return bookDescriptionLimitState;
}
const OPTIONAL_COL_ALIASES={
  isbn:["isbn","barcode","باركود"],
  publisher:["publisher","نەشرىيات"],
  href:["href","url","link"],
  stock:["stock","ئامبار"],
  stock_status:["stock_status"],
  pages:["pages","بەت","بەت_سانى"],
  translator:["translator","تەرجىمان","تەرجىمانى"],
  language:["language"],
  publish_date:["publish_date"],
  publish_year:["publish_year","year","نەشر_يىلى"],
  cover_type:["cover_type","مۇقاۋا_تۈرى"],
  book_size:["book_size","كىتاب_ئۆلچىمى"],
  dimensions:["dimensions"],
  legacy_id:["legacy_id","legacyid","static_id"],
  gallery_images:["gallery_images","gallery"]
};
const LIVE_OPTIONAL_BOOK_COLS={isbn:true,publisher:true,href:false,stock:false,stock_status:false,cover_sha256:false,cover_dhash:false,pages:true,translator:true,language:false,publish_date:false,publish_year:true,cover_type:true,book_size:true,dimensions:false,legacy_id:false,gallery_images:false,original_price:true,is_color_print:false,interior_print_type:false};

let db=null,user=null,books=[],editing=null,members=[],orders=[];
let creditSaveMode="create";
let creditEditor=null;
let profileById=new Map();
let memberDirectoryGeneration=0;
let memberDirectoryCommitted=null;
let memberDirectoryFailed=null;
let memberStats=null;
let adminOrders=[];
let adminOrderTotal=0;
let adminOrderPage=0;
let adminOrderDetail=null;
let adminOrdersRequest=0;
let adminOrderSearchTimer=0;
const ADMIN_ORDER_PAGE_SIZE=40;
const MEMBER_PAGE_SIZE=20;
const ADMIN_ORDER_SELECT="id,order_no,user_id,status,stock_committed,items,total,total_qty,customer_name,customer_phone,customer_city,customer_address,delivery_method,customer_note,created_at,updated_at";
const ORDER_STATUSES=["prepared","confirmed","processing","shipped","completed","cancelled"];
const ORDER_STATUS_SET=new Set(ORDER_STATUSES);
const ORDER_STATUS_LABELS={prepared:"تەييارلاندى",confirmed:"جەزملەشتۈرۈلدى",processing:"تەييارلىنىۋاتىدۇ",shipped:"كارگوغا بېرىلدى",completed:"تاماملاندى",cancelled:"بىكار قىلىندى"};
let isbnColumn=true,migrationWarned=false;
// «بالىلار كىتابى» (Stage 176): shown only when the column is there.
let kidsColumn=false;
let generatedAlwaysId=false;
const presentBookCols=new Set();
let listTotal=0,listPage=0,listRequest=0;
let selectedIds=new Set();
let searchTimer=null;
let importRows=[];
let importRunning=false;
let coverRepairDraft=null;
let coverRepairLookupGen=0;
let lastImportMissingQueue=[];
let xlsxLoading=null;
let galleryDraft=[];
let saveInFlight=false;
let saveStoppable=false;
let saveAttempt=0;
function releaseBookDescriptionValidation(token){
  if(bookDescriptionValidation!==token)return false;
  bookDescriptionValidation=null;
  if(saveInFlight)return true;
  const submit=$("#bookForm button[type='submit']");
  if(submit){
    submit.disabled=false;
    restoreBookSaveBtnLabel();
  }
  return true;
}
function abandonBookEditor(){
  bookEditorEpoch++;
  bookDescriptionValidation=null;
  if(saveInFlight){
    saveAttempt++;
    saveInFlight=false;
  }
  const submit=$("#bookForm button[type='submit']");
  if(submit){
    submit.disabled=false;
    restoreBookSaveBtnLabel();
  }
}
function clearGalleryStates(){
  galleryDraft.forEach(item=>{delete item.state});
  renderGalleryDraft();
}
// «بىكار قىلىش» during a save: possible only while the pictures are still on their way
function askStopSave(){
  const attempt=saveAttempt;
  const stop=()=>{
    if(attempt!==saveAttempt||!saveInFlight)return;
    if(!saveStoppable){alert("كىتاب يېزىلىۋاتىدۇ، ئەمدى توختىتىلمايدۇ.");return}
    // the running save sees a newer attempt and ends; what was typed stays on the screen
    saveAttempt++;
    saveInFlight=false;
    const submit=$("#bookForm button[type='submit']");
    if(submit){submit.disabled=false;restoreBookSaveBtnLabel()}
    clearGalleryStates();
    setSaveStatus("توختىتىلدى. كىتاب ساقلانمىدى.");
  };
  const ui=window.KutadguAdminNew;
  if(!ui||!ui.openDialog){if(confirm("راستتىنلا توختىتامسىز؟"))stop();return}
  ui.openDialog({title:"راستتىنلا توختىتامسىز؟",text:"كىتاب ساقلانمايدۇ.",
    actions:[{label:"ھەئە، توختىتىش",value:true,kind:"danger"},{label:"ياق، داۋاملاشتۇرۇش",value:false}],cancelValue:false})
    .then(ok=>{if(ok)stop()});
}
function closeBookModal(){
  if(saveInFlight){if(saveStoppable)askStopSave();return}
  if(originalCorrectInFlight||originalResetInFlight||priceRollbackInFlight)return;
  abandonBookEditor();
  modal(false);
}
let coverFormEpoch=0;
let coverPreviewObjectUrl="";
let quickSaveInFlight=false;
let bulkInFlight=false;
let bulkPriceInFlight=false;
let bulkResetInFlight=false;
let originalCorrectInFlight=false;
let originalCorrectDraft=null;
let originalResetInFlight=false;
let originalResetDraft=null;
let priceHistoryInFlight=false;
let priceRollbackInFlight=false;
let priceHistoryDraft=null;
let priceHistoryRows=[];
let priceHistoryOffset=0;
let priceHistoryHasMore=false;
let priceRollbackDraft=null;
let bulkResetPreview=null;
let bulkResetPreviewPage=0;
let bulkPricePreview=null;
let bulkPricePreviewPage=0;
let createConflictAck=false;
let previewBooksMaster=[];
let quickEditReturnFocus=null;
let bulkConfirmResolver=null;
let mfaCtl=null;
let mfaGateCtl=null;
let idleLockCtl=null;
let routeGen=0;

const listFilters={
  q:"",
  source:"",
  active:"",
  recommended:"",
  isNew:"",
  kids:"",
  quality:"",
  problem:"",
  sort:"created_at.desc"
};

// Quick chips only write these same listFilters keys; applyListFilters() remains the query path.
const STATUS_CHIP_PRESETS={
  all:{recommended:"",isNew:""},
  recommended:{recommended:"yes",isNew:""},
  new:{recommended:"",isNew:"yes"},
  unmarked:{recommended:"no",isNew:"no"}
};

function matchedStatusChip(){
  const rec=listFilters.recommended||"";
  const neu=listFilters.isNew||"";
  if(rec===""&&neu==="")return "all";
  if(rec==="yes"&&neu==="")return "recommended";
  if(rec===""&&neu==="yes")return "new";
  if(rec==="no"&&neu==="no")return "unmarked";
  return "";
}

function syncStatusFilterUi(){
  const active=matchedStatusChip();
  document.querySelectorAll("[data-status-filter]").forEach(btn=>{
    const on=active!==""&&btn.dataset.statusFilter===active;
    btn.classList.toggle("is-active",on);
    btn.setAttribute("aria-pressed",on?"true":"false");
  });
  const recSel=$("#adminFilterRecommended");
  const newSel=$("#adminFilterNew");
  if(recSel)recSel.value=listFilters.recommended||"";
  if(newSel)newSel.value=listFilters.isNew||"";
}

function applyStatusChip(which){
  const preset=STATUS_CHIP_PRESETS[which];
  if(!preset)return;
  listFilters.recommended=preset.recommended;
  listFilters.isNew=preset.isNew;
  listPage=0;
  syncStatusFilterUi();
  refreshBookList();
}

function statusBadgesHtml(book){
  const bits=[];
  if(book.is_recommended===true)bits.push('<span class="admin-status-badge admin-status-badge-recommended">⭐ تەۋسىيەلىك</span>');
  if(book.is_new===true)bits.push('<span class="admin-status-badge admin-status-badge-new">🆕 يېڭى كەلگەن</span>');
  if(!bits.length)return "";
  return `<div class="admin-status-badges">${bits.join("")}</div>`;
}

function configured(){
  return !!(String(cfg.url||"").trim() && String(cfg.anonKey||cfg.publishableKey||"").trim());
}
// The owner reads Uyghur: an English message from the server or the browser is not shown as it is.
function uyError(error){
  const msg=String(error&&error.message||error||"");
  if(/[\u0600-\u06FF]/.test(msg))return msg;
  if(msg)console.warn("admin:",msg);
  if(/failed to fetch|network|load failed|timeout|abort/i.test(msg))return "تور ئۇلىنىشى ئۈزۈلدى. قايتا سىناڭ.";
  return "نامەلۇم خاتالىق. بەتنى يېڭىلاپ قايتا سىناڭ.";
}
function status(el,msg,type=""){
  if(!el)return;
  el.textContent=msg;
  el.className=`admin-status ${type}`.trim();
}
function esc(v){return String(v??"").replace(/[&<>"']/g,m=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[m]))}
function money(n){return n!==null&&n!==undefined&&n!==""?`${Number(n).toLocaleString("tr-TR")} ₺`:"—"}
function applyFieldDirections(){
  document.querySelectorAll("input,textarea").forEach(field=>{
    if(field.matches('input[type="checkbox"],input[type="radio"],input[type="file"],input[type="button"],input[type="submit"]'))return;
    if(field.id==="adminSearch"){
      field.dir="rtl";
      field.style.textAlign="start";
      return;
    }
    const type=String(field.type||"").toLowerCase();
    field.dir=["email","tel","url","number","password","date","time","datetime-local"].includes(type)||field.id==="bookIsbn"?"ltr":"auto";
    field.style.textAlign="start";
  });
}
function idForNew(){return `book-${Date.now().toString(36)}`}
function categoryOptions(){
  const directory=window.KutadguBookCategories;
  if(directory&&directory.authoritative&&directory.authoritative())return directory.selectionPairs();
  const map=new Map();
  (window.KUTADGU_APP_CONFIG?.catalogCategories||[]).forEach(item=>{if(item?.source&&!map.has(item.source))map.set(item.source,item.label||item.source)});
  STATIC.forEach(b=>{if(b.source&&!map.has(b.source))map.set(b.source,b.category||b.source)});
  return [...map.entries()].sort((a,b)=>a[1].localeCompare(b[1],"ug"));
}
function categoryPairs(preserveSource){
  const directory=window.KutadguBookCategories;
  if(directory&&directory.authoritative&&directory.authoritative())return directory.selectionPairs({includeSource:preserveSource||""});
  return categoryOptions();
}
function selectedCategoryLabel(select){
  const option=select&&select.selectedOptions&&select.selectedOptions[0];
  return String(option&&option.textContent||"").replace(/\s*\(يوشۇرۇن\)\s*$/,"").trim();
}
function sourceCategory(source){
  const controls=["#bookSource","#quickSource","#bulkValueSelect"];
  for(let i=0;i<controls.length;i++){
    const el=$(controls[i]);
    if(!el||el.value!==source)continue;
    const label=selectedCategoryLabel(el);
    if(label&&label!=="تۈر تاللاڭ")return label;
  }
  const directory=window.KutadguBookCategories;
  if(directory&&directory.authoritative&&directory.authoritative()){
    const pair=directory.selectionPairs({includeSource:source}).find(x=>x[0]===source);
    if(pair&&pair[1])return pair[1];
  }
  return categoryOptions().find(x=>x[0]===source)?.[1]||source;
}
function resolveCategory(value){
  const raw=String(value||"").trim();
  if(!raw)return null;
  const opts=categoryOptions();
  const bySource=opts.find(([source])=>source===raw||source.replace(/\.html$/,"")===raw.replace(/\.html$/,""));
  if(bySource)return {source:bySource[0],category:bySource[1]};
  const byLabel=opts.find(([,label])=>label===raw);
  if(byLabel)return {source:byLabel[0],category:byLabel[1]};
  return null;
}
function renderSourceOptions(explicit){
  const override=explicit&&typeof explicit==="object"?explicit:null;
  const bookPreserve=override&&Object.prototype.hasOwnProperty.call(override,"book")?override.book:($("#bookSource")?$("#bookSource").value:"");
  const quickPreserve=override&&Object.prototype.hasOwnProperty.call(override,"quick")?override.quick:($("#quickSource")?$("#quickSource").value:"");
  const filterPreserve=override&&Object.prototype.hasOwnProperty.call(override,"filter")?override.filter:($("#adminFilterSource")?$("#adminFilterSource").value:"");
  const htmlFor=(preserve,label)=>'<option value="">تۈر تاللاڭ</option>'+(window.KutadguBookCategories&&window.KutadguBookCategories.authoritative&&window.KutadguBookCategories.authoritative()?window.KutadguBookCategories.selectionPairs({includeSource:preserve||"",includeLabel:label||""}):categoryPairs(preserve)).map(([source,cat])=>`<option value="${esc(source)}">${esc(cat)}${preserve&&preserve===source&&window.KutadguBookCategories&&window.KutadguBookCategories.authoritative&&window.KutadguBookCategories.authoritative()&&!window.KutadguBookCategories.visible().some(row=>row.source===source)?" (يوشۇرۇن)":""}</option>`).join("");
  const sel=$("#bookSource");if(sel){sel.innerHTML=htmlFor(bookPreserve,override&&override.bookLabel);if(bookPreserve)sel.value=bookPreserve;}
  const quick=$("#quickSource");if(quick){quick.innerHTML=htmlFor(quickPreserve,override&&override.quickLabel);if(quickPreserve)quick.value=quickPreserve;}
  const filter=$("#adminFilterSource");
  if(filter){filter.innerHTML='<option value="">بارلىق تۈرلەر</option>'+categoryPairs(filterPreserve).map(([source,cat])=>`<option value="${esc(source)}">${esc(cat)}</option>`).join("");if(filterPreserve)filter.value=filterPreserve;}
}
function show(id){
  ["setupPanel","loginPanel","mfaGatePanel","idleLockPanel","dashboardPanel"].forEach(x=>{
    const el=$("#"+x);
    if(el)el.hidden=x!==id;
  });
}
const ADMIN_SECTIONS=["overview","books","categories","volume-groups","submissions","reviews","feedback","storefront","import-covers","insights","customers","orders","system","reading","community","quotes","authors","forum"];
const DEFAULT_ADMIN_SECTION="books";
let applyingAdminSection=false;
function parseAdminSectionHash(hash){
  const raw=String(hash==null?"":hash).replace(/^#/,"").trim().toLowerCase();
  return ADMIN_SECTIONS.includes(raw)?raw:DEFAULT_ADMIN_SECTION;
}
function dashboardAuthorized(){
  if(persistedIdleLocked())return false;
  const lock=$("#idleLockPanel");
  if(lock&&!lock.hidden)return false;
  const panel=$("#dashboardPanel");
  return !!(panel&&!panel.hidden);
}
function showAdminSection(sectionId,opts){
  const options=opts||{};
  const id=ADMIN_SECTIONS.includes(sectionId)?sectionId:DEFAULT_ADMIN_SECTION;
  document.querySelectorAll("[data-admin-section-panel]").forEach(el=>{
    el.hidden=el.getAttribute("data-admin-section-panel")!==id;
  });
  document.querySelectorAll("[data-admin-section]").forEach(btn=>{
    const active=btn.getAttribute("data-admin-section")===id;
    btn.classList.toggle("is-active",active);
    if(active)btn.setAttribute("aria-current","page");
    else btn.removeAttribute("aria-current");
  });
  const select=$("#adminSectionSelect");
  if(select&&select.value!==id)select.value=id;
  if(!options.skipLoad){
    if(id==="orders")loadAdminOrders();
    if(id==="submissions")loadPendingSubmissions();
    if(id==="reviews"&&window.KutadguAdminReviews&&typeof window.KutadguAdminReviews.load==="function")window.KutadguAdminReviews.load();
    if(id==="reviews"&&window.KutadguAdminContentReports&&typeof window.KutadguAdminContentReports.load==="function")window.KutadguAdminContentReports.load();
    if(id==="feedback"&&window.KutadguAdminFeedback&&typeof window.KutadguAdminFeedback.load==="function")window.KutadguAdminFeedback.load();
    if(id==="categories"&&window.KutadguAdminBookCategories){
      window.KutadguAdminBookCategories.init(db);
      window.KutadguAdminBookCategories.load();
    }
    if(id==="volume-groups"&&window.KutadguAdminVolumeGroups&&typeof window.KutadguAdminVolumeGroups.load==="function")window.KutadguAdminVolumeGroups.load();
    if(id==="reading"&&window.KutadguAdminReading&&typeof window.KutadguAdminReading.load==="function")window.KutadguAdminReading.load();
    if(id==="community"&&window.KutadguAdminCommunity)window.KutadguAdminCommunity.loadReports();
    if(id==="forum"&&window.KutadguAdminCommunity)window.KutadguAdminCommunity.loadForum();
    if(id==="quotes"&&window.KutadguAdminCommunity)window.KutadguAdminCommunity.loadQuotes();
    if(id==="authors"&&window.KutadguAdminAuthors)window.KutadguAdminAuthors.load();
    if(id==="system")loadBookStaffAccounts();
  }
  if(options.updateHash===false||!dashboardAuthorized())return;
  const next="#"+id;
  if((location.hash||"")===next)return;
  applyingAdminSection=true;
  if(options.replace&&history.replaceState)history.replaceState(null,"",next);
  else location.hash=id;
  applyingAdminSection=false;
}
function onAdminHashChange(){
  if(applyingAdminSection||!dashboardAuthorized())return;
  showAdminSection(parseAdminSectionHash(location.hash),{updateHash:false});
}
function applyDashboardSectionFromLocation(opts){
  if(!dashboardAuthorized())return;
  showAdminSection(parseAdminSectionHash(location.hash),opts||{replace:true});
}
function bindAdminNavigation(){
  if(window.__kutadguAdminNavBound)return;
  window.__kutadguAdminNavBound=true;
  document.querySelectorAll("[data-admin-section]").forEach(btn=>{
    btn.addEventListener("click",()=>{
      if(!dashboardAuthorized())return;
      showAdminSection(btn.getAttribute("data-admin-section"));
    });
  });
  $("#adminSectionSelect")&&$("#adminSectionSelect").addEventListener("change",()=>{
    if(!dashboardAuthorized())return;
    showAdminSection($("#adminSectionSelect").value);
  });
  window.addEventListener("hashchange",onAdminHashChange);
}
function modal(open){
  if(!open){
    const editor=creditEditorState();
    if(editor)editor.openCreate();
    creditSaveMode="create";
    applyPendingEditChrome(false);
    closeOriginalPriceCorrectModal();
    closePriceRollbackModal();
    closePriceHistoryModal();
    releaseCoverSelection();
    setSaveStatus("");
  }
  $("#bookModal").hidden=!open;
}
function normalizeIsbn(value){
  return Quality.normalizeIsbn?Quality.normalizeIsbn(value):String(value??"").trim().replace(/[\s-]+/g,"").replace(/[^0-9Xx]/g,"").toUpperCase();
}
function formatIsbn(value){
  return Quality.formatIsbn?Quality.formatIsbn(value):normalizeIsbn(value);
}
function isbnLooksValid(value){
  const n=normalizeIsbn(value);
  if(!n)return true;
  return n.length===10||n.length===13;
}
function searchSafe(term){
  return String(term||"").replace(/[%_*(),]/g," ").replace(/\s+/g," ").trim().slice(0,80);
}
function postgrestIlike(column,term){
  const like=`%${String(term).replace(/\\/g," ").replace(/"/g,"")}%`;
  return `${column}.ilike."${like}"`;
}
function applyBooksSchema(){
  const spec=window.KUTADGU_BOOKS_SCHEMA||{};
  const optional={...LIVE_OPTIONAL_BOOK_COLS,...(spec.optionalColumns||{})};
  presentBookCols.clear();
  OPTIONAL_BOOK_COLS.forEach(col=>{if(optional[col]!==false)presentBookCols.add(col)});
  isbnColumn=presentBookCols.has("isbn");
  generatedAlwaysId=spec.identityId==null?true:spec.identityId===true;
  document.querySelectorAll("[data-book-col]").forEach(el=>{
    const col=el.getAttribute("data-book-col");
    el.hidden=!presentBookCols.has(col);
  });
  const search=$("#adminSearch");
  if(search){
    search.placeholder="ئاپتور، تەرجىمە قىلغۇچى، نەشرىيات ياكى كىتاب نامى";
    search.setAttribute("dir","rtl");
    search.dir="rtl";
  }
  if(!isbnColumn)warnMigrationOnce();
}
function stockLib(){
  return window.KutadguStock||Stock||{};
}
function isMissingStockColumnError(error){
  const msg=String(error&&error.message||"");
  const code=String(error&&error.code||"");
  const mentionsStock=/\bstock\b/i.test(msg);
  return mentionsStock&&(code==="42703"||code==="PGRST204"||/does not exist/i.test(msg)||/schema cache/i.test(msg));
}
function disableStockColumn(){
  const spec=window.KUTADGU_BOOKS_SCHEMA||{optionalColumns:{}};
  spec.optionalColumns=spec.optionalColumns||{};
  spec.optionalColumns.stock=false;
  spec.optionalColumns.stock_status=false;
  window.KUTADGU_BOOKS_SCHEMA=spec;
  applyBooksSchema();
  renderUnconfiguredStock(null);
}
function enableStockColumn(){
  const spec=window.KUTADGU_BOOKS_SCHEMA||{optionalColumns:{}};
  spec.optionalColumns=spec.optionalColumns||{};
  spec.optionalColumns.stock=true;
  window.KUTADGU_BOOKS_SCHEMA=spec;
  applyBooksSchema();
}
function isMissingStockStatusColumnError(error){
  const msg=String(error&&error.message||"");
  const code=String(error&&error.code||"");
  const mentions=/stock_status/i.test(msg);
  return mentions&&(code==="42703"||code==="PGRST204"||/does not exist/i.test(msg)||/schema cache/i.test(msg));
}
function disableStockStatusColumn(){
  const spec=window.KUTADGU_BOOKS_SCHEMA||{optionalColumns:{}};
  spec.optionalColumns=spec.optionalColumns||{};
  spec.optionalColumns.stock_status=false;
  window.KUTADGU_BOOKS_SCHEMA=spec;
  applyBooksSchema();
}
function enableStockStatusColumn(){
  const spec=window.KUTADGU_BOOKS_SCHEMA||{optionalColumns:{}};
  spec.optionalColumns=spec.optionalColumns||{};
  spec.optionalColumns.stock_status=true;
  window.KUTADGU_BOOKS_SCHEMA=spec;
  applyBooksSchema();
}
function derivedStockText(raw){
  const lib=stockLib();
  const derived=lib.deriveStockStatus?lib.deriveStockStatus(raw):null;
  const label=derived&&derived.ok?derived.label:"تەڭشەلمىگەن";
  return `ئامبار ھالىتى: ${label}`;
}
function setStockInputValue(el,raw){
  if(!el)return;
  const lib=stockLib();
  el.value=lib.formatStockInputValue?lib.formatStockInputValue(raw):(raw==null||raw===""?"":String(raw));
}
function setStockStatusSelect(el,raw){
  if(!el)return;
  const lib=stockLib();
  el.value=lib.formatStockStatusInputValue?lib.formatStockStatusInputValue(raw):"";
}
function readStockStatusSelect(el){
  const lib=stockLib();
  const parsed=lib.parseManualStockStatus?lib.parseManualStockStatus(el?el.value:""):{ok:true,value:null};
  if(!parsed.ok)return parsed;
  return {ok:true,value:parsed.value};
}
function syncDerivedStockStatus(){
  const bookOut=$("#bookStockDerivedStatus");
  if(bookOut)bookOut.textContent=derivedStockText($("#bookStock")?$("#bookStock").value:"");
  const quickOut=$("#quickStockDerivedStatus");
  if(quickOut)quickOut.textContent=derivedStockText($("#quickStock")?$("#quickStock").value:"");
}
function adminStockMetaHtml(book){
  if(!presentBookCols.has("stock"))return "";
  const lib=stockLib();
  const derived=lib.deriveStockStatus?lib.deriveStockStatus(book&&book.stock):null;
  const qty=derived&&derived.ok&&derived.qty!=null?String(derived.qty):"—";
  let label=derived&&derived.ok?derived.label:"تەڭشەلمىگەن";
  if(lib.storefrontStockInfo){
    const shown=lib.storefrontStockInfo(book,{stockEnforcement:true});
    if(shown&&shown.label)label=shown.label;
  }
  return ` · ئامبار ${esc(qty)} · ${esc(label)}`;
}
function renderUnconfiguredStock(count){
  const el=$("#adminUnconfiguredStock");
  if(!el)return;
  if(!presentBookCols.has("stock")||count==null){
    el.hidden=true;
    el.textContent="";
    return;
  }
  const lib=stockLib();
  el.hidden=false;
  el.textContent=lib.unconfiguredStockLabel?lib.unconfiguredStockLabel(count):`ئامبار سانى تەڭشەلمىگەن: ${count}`;
}
function disableBibColumns(cols){
  (cols||[]).forEach(col=>presentBookCols.delete(col));
  const spec=window.KUTADGU_BOOKS_SCHEMA;
  if(spec&&Bib.disableOptionalColumns)window.KUTADGU_BOOKS_SCHEMA=Bib.disableOptionalColumns(spec,cols);
  applyBooksSchema();
}
// the number as typed, then its other form (10 or 13 digits) when it has one
function isbnForms(value){
  const n=normalizeIsbn(value);
  const forms=Bib.isbnForms?Bib.isbnForms(n):[];
  return forms.length?forms:(n?[n]:[]);
}
function isbnMatchKey(value){
  return (Bib.isbnMatchKey&&Bib.isbnMatchKey(normalizeIsbn(value)))||normalizeIsbn(value);
}
// The database's spelling rules (letter forms, a missing ئ, one typo): the ids they match, or null when it cannot be asked.
async function bookSearchIds(term){
  const t=searchSafe(term);
  if(!t||!db||typeof db.rpc!=="function")return null;
  try{
    const res=await db.rpc("search_admin_books",{p_q:t});
    const data=res&&!res.error&&res.data;
    if(!data||!Array.isArray(data.ids))return null;
    return {ids:data.ids.map(String).filter(id=>/^[1-9]\d*$/.test(id)),near:data.near===true};
  }catch(e){return null}
}
function searchOrFilter(term,includeIsbn,extraIds){
  const t=searchSafe(term);
  if(!t)return "";
  const cols=Bib.adminSearchColumns?Bib.adminSearchColumns(presentBookCols):["title","author"];
  const parts=cols.map(col=>postgrestIlike(col,t));
  if(includeIsbn&&presentBookCols.has("isbn")){
    parts.push(postgrestIlike("isbn",t));
    const digits=normalizeIsbn(t);
    if(digits&&digits!==t)parts.push(postgrestIlike("isbn",digits));
    if(digits)parts.push(`isbn.eq.${digits}`);
    isbnForms(t).slice(1).forEach(form=>parts.push(postgrestIlike("isbn",form)));
  }
  if(extraIds&&extraIds.length)parts.push(`id.in.(${extraIds.join(",")})`);
  return parts.join(",");
}
function isCanonicalBookId(value){
  return Write.isCanonicalBookId?Write.isCanonicalBookId(value):/^\d+$/.test(String(value||"").trim());
}
function canonicalBookId(value){
  return Write.canonicalBookId?Write.canonicalBookId(value):(isCanonicalBookId(value)?String(value).trim():"");
}
function writeBookRow(row,opts={}){
  const omitId=!!opts.omitId||(generatedAlwaysId&&opts.mode!=="update");
  const out={};
  Object.keys(row||{}).forEach(key=>{
    if(key==="cover_file"||key==="coverStatus"||key==="coverMatchFile"||key==="insertedId")return;
    if(OPTIONAL_BOOK_COLS.includes(key)&&!presentBookCols.has(key))return;
    if(omitId&&key==="id")return;
    if(opts.mode==="update"&&(key==="id"||key==="created_at"||key==="legacy_id"||key==="updated_at"))return;
    out[key]=row[key];
  });
  if(!presentBookCols.has("stock_status"))delete out.stock_status;
  if(opts.mode==="update"&&Write.stripIdentityFields){
    const stripped=Write.stripIdentityFields(out);
    if(!presentBookCols.has("stock_status"))delete stripped.stock_status;
    return stripped;
  }
  return out;
}
function generatedIdError(error){
  const msg=String(error?.message||error||"");
  return error?.code==="428C9"||/GENERATED ALWAYS/i.test(msg)||/identity column/i.test(msg);
}
function ignoredImportColumns(objects){
  const keys=new Set();
  (objects||[]).forEach(row=>Object.keys(row||{}).forEach(k=>{if(k&&k!=="_row")keys.add(k)}));
  return OPTIONAL_BOOK_COLS.filter(col=>{
    if(presentBookCols.has(col))return false;
    return (OPTIONAL_COL_ALIASES[col]||[col]).some(alias=>keys.has(alias));
  });
}
function nonEmptyIgnoredValues(raw){
  return OPTIONAL_BOOK_COLS.filter(col=>{
    if(presentBookCols.has(col))return false;
    const value=headerAlias(raw,OPTIONAL_COL_ALIASES[col]||[col]);
    return String(value??"").trim()!=="";
  });
}

function parseCsvText(text){
  const src=String(text||"").replace(/^\uFEFF/,"");
  const rows=[];
  let row=[],field="",i=0,inQuotes=false;
  const pushField=()=>{row.push(field);field=""};
  const pushRow=()=>{if(row.length>1||(row.length===1&&row[0]!==""))rows.push(row);row=[]};
  while(i<src.length){
    const ch=src[i];
    if(inQuotes){
      if(ch==='"'){
        if(src[i+1]==='"'){field+='"';i+=2;continue}
        inQuotes=false;i++;continue;
      }
      field+=ch;i++;continue;
    }
    if(ch==='"'){inQuotes=true;i++;continue}
    if(ch===","){pushField();i++;continue}
    if(ch==="\n"){pushField();pushRow();i++;continue}
    if(ch==="\r"){i++;continue}
    field+=ch;i++;
  }
  pushField();pushRow();
  return rows;
}
function rowsToObjects(rows){
  if(!rows.length)return [];
  const headers=rows[0].map(h=>String(h||"").trim().toLowerCase().replace(/\s+/g,"_"));
  return rows.slice(1).map((cells,idx)=>{
    const obj={_row:idx+2};
    headers.forEach((key,i)=>{if(key)obj[key]=cells[i]==null?"":String(cells[i])});
    return obj;
  });
}
function headerPresent(row,names){
  return (names||[]).some(name=>Object.prototype.hasOwnProperty.call(row||{},name));
}
function mapCanonicalImportField(raw,aliases,normalize,field){
  if(!headerPresent(raw,aliases))return {present:false};
  const rawVal=headerAlias(raw,aliases);
  const n=normalize?normalize(rawVal):null;
  if(String(rawVal??"").trim()&&!n){
    return {present:true,value:null,warning:`${field} ئىناۋەتسىز — كىرگۈزۈلمەيدۇ`};
  }
  return {present:true,value:n};
}
function headerAlias(row,names){
  for(const name of names){
    if(row[name]!=null&&String(row[name]).trim()!=="")return row[name];
  }
  for(const name of names){
    if(Object.prototype.hasOwnProperty.call(row,name))return row[name]??"";
  }
  return "";
}
function parseBoolCell(raw,field){
  const v=String(raw??"").trim();
  if(v==="")return {ok:true,value:null,empty:true};
  const n=v.toLowerCase();
  if(["true","1","yes","y","on","ھەئە","ھە","راست"].includes(n))return {ok:true,value:true,empty:false};
  if(["false","0","no","n","off","ياق","خاتا"].includes(n))return {ok:true,value:false,empty:false};
  return {ok:false,error:`${field} ئۈچۈن «${v}» ئىناۋەتسىز لوگىكىلىق قىممەت`};
}
function parseNumberCell(raw,field,{allowEmpty=true,integer=false}={}){
  const v=String(raw??"").trim();
  if(v==="")return allowEmpty?{ok:true,value:null,empty:true}:{ok:false,error:`${field} بوش`};
  const n=Number(v.replace(",", "."));
  if(!Number.isFinite(n))return {ok:false,error:`${field} سان ئەمەس`};
  if(integer&&!Number.isInteger(n))return {ok:false,error:`${field} پۈتۈن سان بولسۇن`};
  if(n<0)return {ok:false,error:`${field} مەنپىي بولماسلىقى كېرەك`};
  return {ok:true,value:n,empty:false};
}

function mapImportRow(raw){
  const title=String(headerAlias(raw,["title","book_title","كىتاب"])).trim();
  const author=String(headerAlias(raw,["author","ئاپتور"])).trim();
  const isbn=formatIsbn(headerAlias(raw,["isbn","barcode","باركود"]));
  const publisher=String(headerAlias(raw,["publisher","نەشرىيات"])).trim();
  const description=String(headerAlias(raw,["description","desc"])).trim();
  const cover=String(headerAlias(raw,["cover_url","image_url","image","cover"])).trim();
  const cover_file=String(headerAlias(raw,["cover_file","coverfile","cover_filename","مۇقاۋا_ھۆججىتى"])).trim();
  const translator=String(headerAlias(raw,["translator","تەرجىمان","تەرجىمانى"])).trim();
  const language=String(headerAlias(raw,["language"])).trim();
  const publishYearRaw=String(headerAlias(raw,["publish_year","year","نەشر_يىلى"])).trim();
  const ignoredStockStatus=String(headerAlias(raw,["stock_status"])).trim();
  const sourceRaw=String(headerAlias(raw,["source","category_source"])).trim();
  const categoryRaw=String(headerAlias(raw,["category","تۈر"])).trim();
  const errors=[],warnings=[];
  if(!title)errors.push("كىتاب ئىسمى بوش");
  if(/^EXAMPLE(_|$)/i.test(title)||/^example[_ ]/i.test(title))errors.push("ئۆرنەك قۇر (EXAMPLE) كىرگۈزۈلمەيدۇ");
  const cat=resolveCategory(sourceRaw||categoryRaw);
  if(!cat)errors.push("تۈر نامەلۇم ياكى بوش — category ياكى source تولدۇرۇڭ");
  const price=parseNumberCell(headerAlias(raw,["price","باھا"]), "price");
  if(!price.ok)errors.push(price.error);
  const stock=parseNumberCell(headerAlias(raw,["stock","ئامبار"]),"stock",{integer:true});
  if(!stock.ok)errors.push(stock.error);
  const pages=Bib.parsePages?Bib.parsePages(headerAlias(raw,["pages","بەت","بەت_سانى"])):parseNumberCell(headerAlias(raw,["pages"]),"pages",{integer:true});
  if(!pages.ok)errors.push(pages.error);
  const year=Bib.parsePublishYear?Bib.parsePublishYear(publishYearRaw):{ok:true,value:publishYearRaw||null,empty:!publishYearRaw};
  if(!year.ok)errors.push(year.error);
  const sales=parseNumberCell(headerAlias(raw,["sales_count","sold_count"]),"sales_count",{integer:true});
  if(!sales.ok)errors.push(sales.error);
  const rec=parseBoolCell(headerAlias(raw,["is_recommended","recommended"]),"is_recommended");
  if(!rec.ok)errors.push(rec.error);
  const neu=parseBoolCell(headerAlias(raw,["is_new","new"]),"is_new");
  if(!neu.ok)errors.push(neu.error);
  const act=parseBoolCell(headerAlias(raw,["is_active","active"]),"is_active");
  if(!act.ok)errors.push(act.error);
  if(isbn&&!isbnLooksValid(isbn))errors.push("ISBN 10 ياكى 13 خانىلىق بولسۇن");
  const coverMap=mapCanonicalImportField(raw,OPTIONAL_COL_ALIASES.cover_type,Bib.normalizeCoverType,"cover_type");
  const sizeMap=mapCanonicalImportField(raw,OPTIONAL_COL_ALIASES.book_size,Bib.normalizeBookSize,"book_size");
  if(coverMap.warning)warnings.push(coverMap.warning);
  if(sizeMap.warning)warnings.push(sizeMap.warning);
  if(ignoredStockStatus)warnings.push("stock_status ئىمپورت قىلىنمايدۇ؛ ئامبار ھالىتى پەقەت stock دىن ھاسىل قىلىنىدۇ");
  if(headerAlias(raw,["is_bestseller","bestseller"]))warnings.push("is_bestseller ئىمپورت قىلىنمايدۇ؛ كۆپ سېتىلغان sales_count بويىچە ئاپتوماتىك");
  const suppliedId=String(headerAlias(raw,["id","book_id"])).trim();
  if(suppliedId)warnings.push("id ستونى ئىمپورت قىلىنمايدۇ؛ ساندان identity id ھاسىل قىلىدۇ");
  const legacy_id=String(headerAlias(raw,["legacy_id","legacyid","static_id"])).trim();
  if(legacy_id&&!presentBookCols.has("legacy_id")){
    errors.push("كونا نومۇر ستونى سانداندا يوق — باشقۇرغۇچىغا ئېيتىڭ");
  }
  nonEmptyIgnoredValues(raw).forEach(col=>warnings.push(`${col} بۇ ساندان لايىھەسىدە يوق — كىرگۈزۈلمەيدۇ`));
  const mapped={
    row:raw._row,
    title,
    author,
    isbn,
    isbnKey:isbnMatchKey(isbn),
    publisher,
    description,
    image_url:cover,
    cover_file,
    translator,
    language,
    publish_year:year.empty?null:year.value,
    source:cat?.source||"",
    category:cat?.category||"",
    price:price.value,
    stock:stock.empty?null:stock.value,
    pages:pages.empty?null:pages.value,
    sales_count:sales.empty?0:sales.value,
    is_recommended:rec.empty?false:rec.value,
    is_new:neu.empty?false:neu.value,
    is_active:act.empty?true:act.value,
    legacy_id,
    errors,
    warnings,
    status:errors.length?"error":"ok"
  };
  if(coverMap.present)mapped.cover_type=coverMap.value;
  if(sizeMap.present)mapped.book_size=sizeMap.value;
  return mapped;
}

async function checkAdmin(u){
  const {data,error}=await db.from("admin_users").select("user_id").eq("user_id",u.id).maybeSingle();
  if(error)return false;
  return !!data;
}

function parseMaintenanceFlag(value){
  return value===true||value==="true"||value==="t"||value===1||value==="1";
}

function renderMaintenanceCard(on,opts={}){
  const card=$("#maintenanceCard");
  const btn=$("#maintenanceToggleBtn");
  const el=$("#maintenanceStatus");
  if(!card||!btn||!el)return;
  card.classList.remove("is-active","is-inactive","is-missing");
  if(opts.missing){
    card.classList.add("is-missing");
    btn.disabled=true;
    btn.textContent="ئاسراشنى باشلاش";
    status(el,"ئاسراش جەدۋىلى تېخى قوشۇلمىغان. SITE_MAINTENANCE_MODE.sql نى قولدا ئىجرا قىلغاندىن كېيىن بۇ يەردىن باشقۇرغىلى بولىدۇ.","warn");
    return;
  }
  if(opts.error){
    card.classList.add("is-inactive");
    btn.disabled=true;
    status(el,"ئاسراش ھالىتى ئوقۇلمىدى. تور بەت قۇلۇپلانمايدۇ.","warn");
    return;
  }
  btn.disabled=false;
  if(on){
    card.classList.add("is-active");
    btn.textContent="ئاسراشنى توختىتىش";
    status(el,"ئاسراش ھازىر ئوچۇق. ئادەتتىكى زىيارەتچى ۋە ئەزالار كاتالوگنى كۆرەلمەيدۇ. پەقەت باشقۇرغۇچى تور بەتنى نورمال كۆرەلەيدۇ.","warn");
  }else{
    card.classList.add("is-inactive");
    btn.textContent="ئاسراشنى باشلاش";
    status(el,"ئاسراش ھازىر يېپىق. تور بەت نورمال ئوچۇق.","ok");
  }
}

async function loadMaintenanceCard(){
  if(!db)return;
  try{
    const {data,error}=await db.from("store_settings").select("key,value").eq("key","maintenance_mode").maybeSingle();
    if(error){
      const msg=String(error.message||error.code||"");
      const missing=/store_settings|does not exist|42P01|PGRST/i.test(msg)||error.code==="42P01"||error.code==="PGRST205";
      renderMaintenanceCard(false,{missing,error:true});
      return;
    }
    renderMaintenanceCard(parseMaintenanceFlag(data&&data.value));
  }catch(err){
    renderMaintenanceCard(false,{error:true});
  }
}

async function toggleMaintenanceMode(){
  if(!db||!user)return;
  const btn=$("#maintenanceToggleBtn");
  const el=$("#maintenanceStatus");
  const currentlyOn=$("#maintenanceCard")&&$("#maintenanceCard").classList.contains("is-active");
  const next=!currentlyOn;
  const ok=confirm(next
    ?"ئاسراشتىن كېيىن ئادەتتىكى زىيارەتچى كاتالوگنى كۆرەلمەيدۇ. داۋاملاشتۇرامسىز؟"
    :"ئاسراشنى توختىتىپ تور بەتنى نورمال ئېچىۋېتەمسىز؟");
  if(!ok)return;
  if(btn)btn.disabled=true;
  status(el,"ئاسراش ھالىتى يېزىلىۋاتىدۇ...");
  try{
    const {error}=await db.from("store_settings").update({
      value:next,
      updated_at:new Date().toISOString(),
      updated_by:user.id
    }).eq("key","maintenance_mode");
    if(error)throw error;
    await loadMaintenanceCard();
  }catch(err){
    status(el,"ئاسراش ھالىتى يېزىلمىدى: "+uyError(err),"error");
    if(btn)btn.disabled=false;
  }
}

function isMissingAnnounceTable(error){
  const msg=String((error&& (error.message||error.code))||"");
  return /store_announcements|store_announcement_settings|does not exist|42P01|PGRST/i.test(msg)||(error&& (error.code==="42P01"||error.code==="PGRST205"));
}

function clampAnnounceInterval(value){
  const n=Math.round(Number(value));
  if(!Number.isFinite(n))return 5;
  return Math.min(60,Math.max(2,n));
}

function toDatetimeLocal(iso){
  if(!iso)return "";
  const d=new Date(iso);
  if(Number.isNaN(d.getTime()))return "";
  const pad=n=>String(n).padStart(2,"0");
  return `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function fromDatetimeLocal(value){
  const raw=String(value||"").trim();
  if(!raw)return null;
  const d=new Date(raw);
  if(Number.isNaN(d.getTime()))return null;
  return d.toISOString();
}

function resetAnnounceForm(){
  $("#announceEditId")&&($("#announceEditId").value="");
  $("#announceMessage")&&($("#announceMessage").value="");
  $("#announceEnabled")&&($("#announceEnabled").checked=true);
  $("#announceSort")&&($("#announceSort").value="0");
  $("#announceStart")&&($("#announceStart").value="");
  $("#announceEnd")&&($("#announceEnd").value="");
}

function fillAnnounceForm(row){
  if(!row)return resetAnnounceForm();
  $("#announceEditId").value=row.id||"";
  $("#announceMessage").value=row.message||"";
  $("#announceEnabled").checked=row.enabled!==false;
  $("#announceSort").value=Number.isFinite(Number(row.sort_order))?row.sort_order:0;
  $("#announceStart").value=toDatetimeLocal(row.starts_at);
  $("#announceEnd").value=toDatetimeLocal(row.ends_at);
}

function renderAnnounceMissing(){
  const card=$("#announcementCard");
  if(card)card.classList.add("is-missing");
  const list=$("#announcementList");
  if(list)list.innerHTML="";
  ["announceSaveBtn","announceResetBtn","announceIntervalSave"].forEach(id=>{
    const el=$(`#${id}`);
    if(el)el.disabled=true;
  });
  status($("#announcementStatus"),"ئېلان جەدۋىلى تېخى ساندانغا قوشۇلمىغان. SITE_ANNOUNCEMENT_BAR.sql نى قولدا ئىجرا قىلىڭ. تور بەت بۇنىڭ بىلەن بۇزۇلمايدۇ.","warn");
}

let announceRows=[];

function renderAnnounceList(){
  const list=$("#announcementList");
  if(!list)return;
  list.innerHTML="";
  if(!announceRows.length){
    const empty=document.createElement("p");
    empty.className="admin-help";
    empty.textContent="ھازىرچە ئېلان يوق. يېڭى ئېلان قوشۇڭ.";
    list.appendChild(empty);
    return;
  }
  announceRows.forEach((row,idx)=>{
    const item=document.createElement("div");
    item.className="admin-announce-row";
    const body=document.createElement("div");
    const title=document.createElement("div");
    title.className="admin-announce-message";
    title.textContent=row.message||"";
    const meta=document.createElement("div");
    meta.className="admin-book-meta";
    meta.textContent=(row.enabled===false?"يېپىق":"ئوچۇق")+" · تەرتىپ "+(row.sort_order??0);
    body.append(title,meta);
    const actions=document.createElement("div");
    actions.className="admin-book-actions";
    const mk=(label,cls,fn)=>{
      const b=document.createElement("button");
      b.type="button";
      b.className=cls||"";
      b.textContent=label;
      b.addEventListener("click",fn);
      return b;
    };
    actions.append(
      mk("↑","",()=>reorderAnnounce(idx,-1)),
      mk("↓","",()=>reorderAnnounce(idx,1)),
      mk("تەھرىرلەش","",()=>fillAnnounceForm(row)),
      mk(row.enabled===false?"قوزغىتىش":"توختىتىش","",()=>toggleAnnounceEnabled(row)),
      mk("ئۆچۈرۈش","admin-danger",()=>deleteAnnounce(row))
    );
    item.append(body,actions);
    list.appendChild(item);
  });
}

async function loadAnnouncementCard(){
  if(!db)return;
  const card=$("#announcementCard");
  if(card)card.classList.remove("is-missing");
  try{
    const [listRes,setRes]=await Promise.all([
      db.from("store_announcements").select("id,message,enabled,sort_order,starts_at,ends_at,created_at").order("sort_order",{ascending:true}).order("created_at",{ascending:true}),
      db.from("store_announcement_settings").select("id,rotation_interval_seconds").eq("id",1).maybeSingle()
    ]);
    if(listRes.error){
      if(isMissingAnnounceTable(listRes.error))return renderAnnounceMissing();
      throw listRes.error;
    }
    if(setRes.error && isMissingAnnounceTable(setRes.error))return renderAnnounceMissing();
    if(setRes.error)throw setRes.error;
    ["announceSaveBtn","announceResetBtn","announceIntervalSave"].forEach(id=>{
      const el=$(`#${id}`);
      if(el)el.disabled=false;
    });
    announceRows=Array.isArray(listRes.data)?listRes.data:[];
    const interval=clampAnnounceInterval(setRes.data&&setRes.data.rotation_interval_seconds);
    if($("#announceInterval"))$("#announceInterval").value=String(interval);
    renderAnnounceList();
    status($("#announcementStatus"),"ئېلان سانى: "+announceRows.length+" · ئايلىنىش: "+interval+" سېكۇنت","ok");
  }catch(err){
    if(isMissingAnnounceTable(err))return renderAnnounceMissing();
    status($("#announcementStatus"),"ئېلانلار ئوقۇلمىدى: "+uyError(err),"error");
  }
}

async function saveAnnounceInterval(e){
  e&&e.preventDefault();
  if(!db||!user)return;
  const seconds=clampAnnounceInterval($("#announceInterval")&&$("#announceInterval").value);
  if($("#announceInterval"))$("#announceInterval").value=String(seconds);
  try{
    const {error}=await db.from("store_announcement_settings").update({
      rotation_interval_seconds:seconds,
      updated_at:new Date().toISOString(),
      updated_by:user.id
    }).eq("id",1);
    if(error)throw error;
    status($("#announcementStatus"),"ئايلىنىش ئارىلىقى "+seconds+" سېكۇنت قىلىپ ساقلاندى.","ok");
  }catch(err){
    if(isMissingAnnounceTable(err))return renderAnnounceMissing();
    status($("#announcementStatus"),"ئارىلىق ساقلانمىدى: "+uyError(err),"error");
  }
}

async function saveAnnounce(e){
  e&&e.preventDefault();
  if(!db||!user)return;
  const message=String($("#announceMessage")&&$("#announceMessage").value||"").trim();
  if(!message){
    status($("#announcementStatus"),"ئېلان تېكىستى بوش بولماسلىقى كېرەك.","error");
    return;
  }
  const payload={
    message,
    enabled:!!($("#announceEnabled")&&$("#announceEnabled").checked),
    sort_order:Number($("#announceSort")&&$("#announceSort").value)||0,
    starts_at:fromDatetimeLocal($("#announceStart")&&$("#announceStart").value),
    ends_at:fromDatetimeLocal($("#announceEnd")&&$("#announceEnd").value),
    updated_at:new Date().toISOString(),
    updated_by:user.id
  };
  const id=String($("#announceEditId")&&$("#announceEditId").value||"").trim();
  try{
    let error;
    if(id){
      ({error}=await db.from("store_announcements").update(payload).eq("id",id));
    }else{
      ({error}=await db.from("store_announcements").insert(payload));
    }
    if(error)throw error;
    resetAnnounceForm();
    await loadAnnouncementCard();
    status($("#announcementStatus"),id?"ئېلان يېڭىلاندى.":"يېڭى ئېلان قوشۇلدى.","ok");
  }catch(err){
    if(isMissingAnnounceTable(err))return renderAnnounceMissing();
    status($("#announcementStatus"),"ئېلان ساقلانمىدى: "+uyError(err),"error");
  }
}

async function toggleAnnounceEnabled(row){
  if(!db||!user||!row)return;
  try{
    const {error}=await db.from("store_announcements").update({
      enabled:row.enabled===false,
      updated_at:new Date().toISOString(),
      updated_by:user.id
    }).eq("id",row.id);
    if(error)throw error;
    await loadAnnouncementCard();
  }catch(err){
    status($("#announcementStatus"),"ھالەت ئۆزگەرتىلمىدى: "+uyError(err),"error");
  }
}

async function deleteAnnounce(row){
  if(!db||!row)return;
  if(!confirm("بۇ ئېلاننى ئۆچۈرەمسىز؟"))return;
  try{
    const {error}=await db.from("store_announcements").delete().eq("id",row.id);
    if(error)throw error;
    if($("#announceEditId")&&$("#announceEditId").value===row.id)resetAnnounceForm();
    await loadAnnouncementCard();
    status($("#announcementStatus"),"ئېلان ئۆچۈرۈلدى.","ok");
  }catch(err){
    status($("#announcementStatus"),"ئېلان ئۆچۈرۈلمىدى: "+uyError(err),"error");
  }
}

async function reorderAnnounce(idx,dir){
  const other=idx+dir;
  if(other<0||other>=announceRows.length)return;
  const a=announceRows[idx];
  const b=announceRows[other];
  const aOrder=Number(a.sort_order)||0;
  const bOrder=Number(b.sort_order)||0;
  const nextA=aOrder===bOrder?aOrder+dir:bOrder;
  const nextB=aOrder===bOrder?bOrder:aOrder;
  try{
    const u1=await db.from("store_announcements").update({sort_order:nextA,updated_at:new Date().toISOString(),updated_by:user.id}).eq("id",a.id);
    if(u1.error)throw u1.error;
    const u2=await db.from("store_announcements").update({sort_order:nextB,updated_at:new Date().toISOString(),updated_by:user.id}).eq("id",b.id);
    if(u2.error)throw u2.error;
    await loadAnnouncementCard();
  }catch(err){
    status($("#announcementStatus"),"تەرتىپ ئۆزگەرتىلمىدى: "+uyError(err),"error");
  }
}

function bindAnnouncementAdmin(){
  $("#announcementForm")&&$("#announcementForm").addEventListener("submit",saveAnnounce);
  $("#announcementSettingsForm")&&$("#announcementSettingsForm").addEventListener("submit",saveAnnounceInterval);
  $("#announceResetBtn")&&($("#announceResetBtn").onclick=resetAnnounceForm);
}

let heroAdminUi=null;
function bindHeroAdminUi(){
  window.KutadguAdminAppBanner?.bind({getDb:()=>db});
  window.KutadguAdminMinVersion?.bind({getDb:()=>db,getUser:()=>user});
  const Hero=window.KutadguAdminHero;
  if(!Hero||typeof Hero.bindHeroAdmin!=="function")return;
  heroAdminUi=Hero.bindHeroAdmin({
    getDb:()=>db,
    getUser:()=>user,
    getCfg:()=>cfg,
    searchSafe,
    postgrestIlike,
    status,
    Idle
  });
}
async function loadHeroAdminCard(){
  await window.KutadguAdminAppBanner?.load();
  await window.KutadguAdminMinVersion?.load();
  if(heroAdminUi&&typeof heroAdminUi.reloadAll==="function")await heroAdminUi.reloadAll();
}

function idleApi(){
  return window.KutadguAdminIdle||Idle;
}
function idleStorageKey(){
  const api=idleApi();
  return (api&&api.STORAGE_KEY)||"kutadgu-admin-idle-v1";
}
function persistedIdleLocked(){
  try{
    const api=idleApi();
    if(api&&typeof api.readState==="function"){
      const snap=api.readState();
      if(snap&&snap.locked)return true;
    }
    const raw=localStorage.getItem(idleStorageKey());
    if(!raw)return false;
    const parsed=JSON.parse(raw);
    return !!(parsed&&parsed.locked);
  }catch(err){
    return false;
  }
}
function adminShouldHoldIdleLock(){
  const api=idleApi();
  const restoring=!!(typeof user!=="undefined"&&user&&!window.__kutadguSkipAdminAuth);
  if(api&&typeof api.shouldLock==="function"){
    const snap=typeof api.readState==="function"?api.readState():null;
    const at=typeof api.now==="function"?api.now():Date.now();
    return api.shouldLock(snap,at,isIdleBusy(),{restoringSession:restoring});
  }
  return persistedIdleLocked();
}
function idleElapsedBeforeRestore(){
  const api=idleApi();
  if(!api||typeof api.shouldLock!=="function"||typeof api.readState!=="function")return false;
  const snap=api.readState();
  if(!snap||snap.status!=="ok")return false;
  const at=typeof api.now==="function"?api.now():Date.now();
  return api.shouldLock(snap,at,false);
}
function isIdleBusy(){
  return !!(saveInFlight||importRunning||quickSaveInFlight||bulkInFlight||bulkPriceInFlight||bulkResetInFlight||originalCorrectInFlight||originalResetInFlight||priceHistoryInFlight||priceRollbackInFlight);
}
function bindIdleLock(){
  const api=idleApi();
  if(idleLockCtl||typeof api.attachLock!=="function")return;
  idleLockCtl=api.attachLock({
    $:$,
    Mfa:Mfa,
    getDb:()=>db,
    onUnlock:()=>routeSession(),
    onLogout:()=>logout()
  });
}
function showIdleLock(){
  bindIdleLock();
  $("#adminLogout").hidden=true;
  show("idleLockPanel");
  const otp=$("#idleLockOtp");
  if(otp)otp.focus();
}
function mfaGateOtpLabel(){
  const otp=$("#mfaGateOtp");
  return otp&&typeof otp.closest==="function"?otp.closest("label"):null;
}
function clearMfaInspectionBlock(){
  const form=$("#mfaGateForm");
  if(form&&form.dataset)delete form.dataset.inspectBlocked;
  const label=mfaGateOtpLabel();
  if(label)label.hidden=false;
  const otp=$("#mfaGateOtp");
  if(otp)otp.hidden=false;
  const submit=$("#mfaGateSubmit");
  if(submit)submit.textContent=submit.dataset.defaultLabel||submit.textContent;
}
function showMfaGate(){
  clearMfaInspectionBlock();
  clearPendingSubmissionPrivate();
  $("#adminLogout").hidden=true;
  show("mfaGatePanel");
  const otp=$("#mfaGateOtp");
  if(otp)otp.focus();
}
function showMfaInspectionBlock(){
  bindMfaGate();
  const form=$("#mfaGateForm");
  if(form&&form.dataset)form.dataset.inspectBlocked="1";
  const statusEl=$("#mfaGateStatus");
  if(statusEl){
    statusEl.textContent=(Mfa.mfaGateMessage&&Mfa.mfaGateMessage("network"))||"تور ياكى مۇلازىمېتېر ۋاقتىنچە ئىشلىمىدى. سەل تۇرۇپ قايتا سىناڭ.";
    statusEl.className="admin-status warn";
  }
  const label=mfaGateOtpLabel();
  if(label)label.hidden=true;
  const otp=$("#mfaGateOtp");
  if(otp)otp.hidden=true;
  const submit=$("#mfaGateSubmit");
  if(submit){
    if(!submit.dataset.defaultLabel)submit.dataset.defaultLabel=submit.textContent;
    submit.textContent="قايتا سىناش";
  }
  $("#adminLogout").hidden=true;
  show("mfaGatePanel");
}
function enforceAdminIdleLock(){
  clearPendingSubmissionPrivate();
  const api=idleApi();
  try{
    if(api&&typeof api.markLocked==="function")api.markLocked();
  }catch(err){}
  showIdleLock();
}
function adminIdleSurfaceActive(){
  const dash=$("#dashboardPanel");
  const lock=$("#idleLockPanel");
  return !!(dash&&!dash.hidden)||!!(lock&&!lock.hidden);
}
function tickAdminIdle(){
  const api=idleApi();
  if(typeof api.shouldLock!=="function"&&!persistedIdleLocked())return;
  if(isIdleBusy()&&!persistedIdleLocked()&&typeof api.noteActivity==="function")api.noteActivity({force:true});
  if(!adminIdleSurfaceActive()&&!persistedIdleLocked())return;
  if(adminShouldHoldIdleLock()){
    enforceAdminIdleLock();
  }
}
function onAdminActivity(e){
  const api=idleApi();
  if(!api.activityFromEvent||!api.activityFromEvent(e))return;
  if(persistedIdleLocked())return;
  if(api.lockPanelContains&&api.lockPanelContains(e.target))return;
  const lock=$("#idleLockPanel");
  if(lock&&!lock.hidden)return;
  const login=$("#loginPanel");
  if(login&&!login.hidden)return;
  const setup=$("#setupPanel");
  if(setup&&!setup.hidden)return;
  if(adminShouldHoldIdleLock()){
    enforceAdminIdleLock();
    return;
  }
  if(typeof api.noteActivity==="function")api.noteActivity();
}
function onAdminIdleStorage(e){
  const api=idleApi();
  if(!e||e.key!==idleStorageKey())return;
  if(api.isAuthStorageKey&&api.isAuthStorageKey(e.key))return;
  tickAdminIdle();
  const lock=$("#idleLockPanel");
  if(lock&&!lock.hidden&&!adminShouldHoldIdleLock()){
    routeSession();
  }
}
function onAdminForeground(){
  if(typeof document!=="undefined"&&document.visibilityState&&document.visibilityState!=="visible")return;
  if(persistedIdleLocked()||idleElapsedBeforeRestore()||adminShouldHoldIdleLock())enforceAdminIdleLock();
}
function startAdminIdleWatch(){
  const api=idleApi();
  const events=api.ACTIVITY_EVENTS||["pointerdown","keydown","touchstart"];
  events.forEach(type=>{
    document.addEventListener(type,onAdminActivity,{passive:true});
  });
  window.addEventListener("storage",onAdminIdleStorage);
  document.addEventListener("visibilitychange",onAdminForeground);
  window.addEventListener("pageshow",onAdminForeground);
  setInterval(tickAdminIdle,1000);
}

async function routeSession(){
  const gen=++routeGen;
  const idle=idleApi();
  if(idle.setRestoreGuard)idle.setRestoreGuard(true);
  try{
  bindMfaGate();
  bindIdleLock();
  if(persistedIdleLocked()||idleElapsedBeforeRestore()){
    enforceAdminIdleLock();
    return;
  }
  if(window.__kutadguSkipAdminAuth){
    if(!window.__kutadguAdminAalTest)return;
    user=user||{id:"preview-admin"};
    if(adminShouldHoldIdleLock()){
      enforceAdminIdleLock();
      return;
    }
    const inspect=typeof Mfa.inspectAccess==="function"?await Mfa.inspectAccess(()=>db):{decision:{blocked:true,gate:false,surface:"blocked"}};
    if(gen!==routeGen)return;
    if(adminShouldHoldIdleLock()){
      enforceAdminIdleLock();
      return;
    }
    if(inspect.decision&&inspect.decision.blocked){
      showMfaInspectionBlock();
      return;
    }
    if(inspect.decision&&inspect.decision.gate){
      showMfaGate();
      return;
    }
    if(adminShouldHoldIdleLock()){
      enforceAdminIdleLock();
      return;
    }
    await openAuthorizedDashboard();
    return;
  }
  let ready;
  if(typeof Mfa.ensurePrimarySessionReady==="function"){
    ready=await Mfa.ensurePrimarySessionReady(()=>db);
  }
  if(!ready||ready.skipped){
    const {data,error}=await db.auth.getSession();
    if(error){
      ready={ok:false,reason:"session_error",error};
    }else if(!data||!data.session){
      ready={ok:false,reason:"no_session"};
    }else{
      ready={ok:true,session:data.session,user:data.session.user};
    }
  }
  if(gen!==routeGen)return;
  if(!ready||!ready.ok){
    if(adminShouldHoldIdleLock()){
      enforceAdminIdleLock();
      return;
    }
    if(ready&&ready.reason==="network"&&user)return;
    abandonAnalyticsContext();
    user=null;
    clearAdminSuggestionState();
    clearPendingSubmissionPrivate();
    clearMemberPrivate();
    show("loginPanel");
    $("#adminLogout").hidden=true;
    if(ready&&ready.reason==="network"){
      status($("#loginStatus"),(Mfa.mfaGateMessage&&Mfa.mfaGateMessage("network"))||"تور ياكى مۇلازىمېتېر ۋاقتىنچە ئىشلىمىدى. سەل تۇرۇپ قايتا سىناڭ.","error");
    }else if(ready&&ready.reason&&ready.reason!=="no_session"){
      const sessionCategory=ready.reason==="refresh_rejected"?"tab_conflict":"session";
      status($("#loginStatus"),(Mfa.mfaGateMessage&&Mfa.mfaGateMessage(sessionCategory))||(sessionCategory==="tab_conflict"?"باشقا كۆزنەكلەرنى تاقاپ، قايتا كىرىڭ":"كىرىش ۋاقتى توشتى. قايتا كىرىڭ."),"error");
    }
    return;
  }
  const session=ready.session;
  if(!session){
    abandonAnalyticsContext();
    user=null;
    clearAdminSuggestionState();
    clearPendingSubmissionPrivate();
    clearMemberPrivate();
    show("loginPanel");
    $("#adminLogout").hidden=true;
    return;
  }
  if(user&&session.user&&user.id!==session.user.id){
    abandonAnalyticsContext();
    clearPendingSubmissionPrivate();
  }
  const ok=await checkAdmin(session.user);
  if(!ok){
    abandonAnalyticsContext();
    user=null;
    clearAdminSuggestionState();
    clearPendingSubmissionPrivate();
    clearMemberPrivate();
    show("loginPanel");
    $("#adminLogout").hidden=true;
    status($("#loginStatus"),"بۇ ھېسابات باشقۇرغۇچى ھېسابى ئەمەس.","error");
    return;
  }
  if(gen!==routeGen)return;
  user=session.user;
  if(adminShouldHoldIdleLock()){
    enforceAdminIdleLock();
    return;
  }
  const inspect=typeof Mfa.inspectAccess==="function"?await Mfa.inspectAccess(()=>db):{decision:{blocked:true,gate:false,surface:"blocked"}};
  if(gen!==routeGen)return;
  if(adminShouldHoldIdleLock()){
    enforceAdminIdleLock();
    return;
  }
  if(inspect.decision&&inspect.decision.blocked){
    showMfaInspectionBlock();
    return;
  }
  if(inspect.decision&&inspect.decision.gate){
    showMfaGate();
    return;
  }
  await detectOptionalGalleryColumn();
  await detectOptionalStockColumn();
  await detectOptionalStockStatusColumn();
  await detectOptionalCoverSha256Column();
  await detectOptionalColorPrintColumn();
  await detectOptionalInteriorPrintTypeColumn();
  await detectOptionalKidsColumn();
  if(gen!==routeGen)return;
  if(adminShouldHoldIdleLock()){
    enforceAdminIdleLock();
    return;
  }
  await openAuthorizedDashboard();
  }finally{
    if(idle.setRestoreGuard)idle.setRestoreGuard(false);
  }
}

async function openAuthorizedDashboard(){
  if(adminShouldHoldIdleLock()){
    enforceAdminIdleLock();
    return;
  }
  $("#adminLogout").hidden=false;
  show("dashboardPanel");
  applyDashboardSectionFromLocation({replace:true});
  if(window.__kutadguSkipAdminAuth){
    bindMfaCard();
    if(mfaCtl&&typeof mfaCtl.refresh==="function")await mfaCtl.refresh();
    return;
  }
  await Promise.all([loadBooks(),loadMembers(),loadAnalytics(),loadAnalyticsActivity(),loadStats(),loadMaintenanceCard(),loadAnnouncementCard(),loadHeroAdminCard(),loadMfaCard(),loadAdminSuggestionRows()]);
}

function columnList(){
  return "*";
}
function applyListFilters(query,found){
  if(listFilters.source)query=query.eq("source",listFilters.source);
  if(listFilters.active==="yes")query=query.eq("is_active",true);
  if(listFilters.active==="no")query=query.eq("is_active",false);
  if(listFilters.recommended==="yes")query=query.eq("is_recommended",true);
  if(listFilters.recommended==="no")query=query.eq("is_recommended",false);
  if(listFilters.isNew==="yes")query=query.eq("is_new",true);
  if(listFilters.isNew==="no")query=query.eq("is_new",false);
  if(kidsColumn&&listFilters.kids==="yes")query=query.eq("is_kids",true);
  if(kidsColumn&&listFilters.kids==="no")query=query.eq("is_kids",false);
  if(listFilters.quality){
    if(Quality.applyQualityFilter)query=Quality.applyQualityFilter(query,listFilters.quality);
  }
  if(listFilters.problem){
    if(Prod.applyProblemFilter)query=Prod.applyProblemFilter(query,listFilters.problem);
  }
  const term=searchSafe(listFilters.q);
  if(term){
    query=query.or(searchOrFilter(listFilters.q,isbnColumn,found&&found.ids));
  }
  const [col,dir]=String(listFilters.sort||"created_at.desc").split(".");
  const allowed={created_at:1,title:1,author:1,price:1,sales_count:1};
  const column=allowed[col]?col:"created_at";
  query=query.order(column,{ascending:dir==="asc",nullsFirst:false}).order("id",{ascending:true});
  return query;
}
function warnMigrationOnce(){
  if(migrationWarned)return;
  migrationWarned=true;
  status($("#adminStatus"),"ISBN ستونى تېخى سانداندا يوق. STAGE4_ADMIN_SCALABILITY.sql نى Supabase SQL Editor دا ئىجرا قىلىڭ. باشقا باشقۇرغۇچى ئىقتىدارلىرى داۋاملىشىدۇ.","warn");
}

function applySaveAbort(query,signal){
  if(SaveGuard.applyAbort)return SaveGuard.applyAbort(query,signal);
  if(signal&&query&&typeof query.abortSignal==="function")return query.abortSignal(signal);
  return query;
}
async function loadStats(opts){
  if(!db)return {ok:false};
  const signal=opts&&opts.signal;
  try{
    const [all,active,rec]=await Promise.all([
      applySaveAbort(db.from("books").select("id",{count:"exact",head:true}),signal),
      applySaveAbort(db.from("books").select("id",{count:"exact",head:true}).eq("is_active",true),signal),
      applySaveAbort(db.from("books").select("id",{count:"exact",head:true}).eq("is_recommended",true),signal)
    ]);
    if(!all.error)$("#statAll").textContent=all.count??0;
    if(!active.error)$("#statActive").textContent=active.count??0;
    if(!rec.error)$("#statRecommended").textContent=rec.count??0;
    if(presentBookCols.has("stock")){
      const scale=window.KutadguAdminImportScale;
      if(scale&&typeof scale.fetchStockSumRpc==="function"){
        const sum=await scale.fetchStockSumRpc(db);
        $("#statStock").textContent=sum.ok?String(sum.total):"—";
      }else{
        $("#statStock").textContent="—";
      }
      const unconf=await applySaveAbort(db.from("books").select("id",{count:"exact",head:true}).eq("is_active",true).is("stock",null),signal);
      if(unconf.error&&isMissingStockColumnError(unconf.error)){
        disableStockColumn();
      }else if(!unconf.error){
        renderUnconfiguredStock(unconf.count??0);
      }
    }else{
      renderUnconfiguredStock(null);
    }
    const note=$("#adminCatalogNote");
    if(note){
      const dbCount=Number(all.error?NaN:all.count);
      if(!all.error&&dbCount===0&&STATIC.length){
        note.hidden=false;
        note.textContent=`سانداندا ھازىر 0 كىتاب بار. تور بەت ${STATIC.length} دانە ستاتىك كاتالوگ (catalog.js) كىتابىنى كۆرسىتىدۇ. ئۇلارنى بۇ يەردە تەھرىرلىگىلى بولمايدۇ؛ CSV/Excel ئالدىن كۆرۈش ۋە جەزملەشتىن كېيىنلا ساندانغا كىرگۈزۈلىدۇ.`;
      }else{
        note.hidden=true;
      }
    }
  }catch(error){
    console.warn(error);
    if(opts&&opts.reportFailure)return {ok:false};
  }
  return {ok:true};
}

async function loadBooks(opts){
  if(!db)return {ok:false};
  const signal=opts&&opts.signal;
  const req=++listRequest;
  status($("#adminStatus"),opts&&opts.reportFailure?(saveStatusText("refresh")||"تىزىملىك يېڭىلىنىۋاتىدۇ..."):"كىتابلار يۈكلىنىۋاتىدۇ...");
  const from=listPage*PAGE_SIZE;
  const to=from+PAGE_SIZE-1;
  const found=searchSafe(listFilters.q)?await bookSearchIds(listFilters.q):null;
  if(req!==listRequest)return {ok:true};
  if(signal&&signal.aborted)return {ok:false};
  let query=applySaveAbort(applyListFilters(db.from("books").select(columnList(),{count:"exact"}).range(from,to),found),signal);
  let {data,error,count}=await query;
  if(signal&&signal.aborted)return {ok:false};
  if(error){
    const missing=Bib.missingColumnsFromError?Bib.missingColumnsFromError(error):[];
    if(missing.length){
      disableBibColumns(Bib.BIB_OPTIONAL_COLS||missing);
      query=applySaveAbort(applyListFilters(db.from("books").select(columnList(),{count:"exact"}).range(from,to),found),signal);
      ({data,error,count}=await query);
      if(signal&&signal.aborted)return {ok:false};
    }
  }
  if(req!==listRequest)return {ok:true};
  if(error){
    status($("#adminStatus"),"سانداندىن كىتاب ئوقۇش مەغلۇپ بولدى: "+uyError(error),"error");
    $("#adminBookList").innerHTML=`<div class="admin-empty">${esc(uyError(error))}</div>`;
    return {ok:false};
  }
  books=data||[];
  listTotal=count||0;
  const maxPage=Math.max(0,Math.ceil(listTotal/PAGE_SIZE)-1);
  if(listPage>maxPage){listPage=maxPage;return loadBooks(opts)}
  selectedIds=new Set([...selectedIds].map(id=>String(id)).filter(id=>books.some(b=>String(b.id)===id)));
  if(!migrationWarned||isbnColumn){
    status($("#adminStatus"),`باشقۇرغۇچى كىرىش مۇۋەپپەقىيەتلىك — ${user?.email||""}`,"ok");
  }
  renderBooks();
  if(found&&found.near&&books.length&&books.every(b=>found.ids.includes(String(b.id))))$("#adminBookList").insertAdjacentHTML("afterbegin",'<p class="admin-near" style="margin:0 0 8px;text-align:center;font-size:13px;opacity:.75">يېقىن نەتىجىلەر</p>');
  renderPager();
  renderSelection();
  return {ok:true};
}

function renderSelection(){
  const el=$("#adminSelectedCount");
  if(el)el.textContent=`تاللانغان: ${selectedIds.size} (پەقەت نۆۋەتتىكى بەت / يۈكلەنگەن نەتىجە)`;
}
function renderPager(){
  const host=$("#adminPager");if(!host)return;
  const pages=Math.max(1,Math.ceil(listTotal/PAGE_SIZE));
  host.innerHTML=`<button type="button" data-page="prev" ${listPage<=0?"disabled":""}>‹</button>
    <span>${listPage+1} / ${pages} · جەمئىي ${listTotal} كىتاب · ھەر بەتتە ${PAGE_SIZE}</span>
    <button type="button" data-page="next" ${listPage>=pages-1?"disabled":""}>›</button>`;
  host.querySelector("[data-page='prev']").onclick=()=>{if(listPage>0){listPage--;loadBooks()}};
  host.querySelector("[data-page='next']").onclick=()=>{if(listPage<pages-1){listPage++;loadBooks()}};
}
// Read-only notice for the new admin page (admin-new.html), which draws its own list from the same rows.
function announceBooks(){
  try{
    document.dispatchEvent(new CustomEvent("kutadgu:admin-books-rendered",{detail:{
      books:books.map(b=>({...b})),
      total:listTotal,
      page:listPage,
      pageSize:PAGE_SIZE,
      selected:[...selectedIds].map(String),
      stockColumn:presentBookCols.has("stock")
    }}));
  }catch(err){}
}
function renderBooks(){
  const host=$("#adminBookList");
  if(!books.length){host.innerHTML='<div class="admin-empty">كىتاب تېپىلمىدى.</div>';renderSelection();announceBooks();return}
  host.innerHTML=books.map(b=>`
    <article class="admin-book-row ${b.is_active===false?"admin-hidden-book":""}" data-book-id="${esc(b.id)}">
      <label class="admin-book-check-wrap">
        <input class="admin-book-check" type="checkbox" data-select="${esc(b.id)}" ${selectedIds.has(String(b.id))||selectedIds.has(b.id)?"checked":""} aria-label="تاللاش: ${esc(b.title||b.id)}">
      </label>
      ${Safe.isSafeCoverUrl&&Safe.isSafeCoverUrl(b.image_url)?`<img src="${esc(b.image_url)}" alt="${esc(b.title)}">`:"<div>📕</div>"}
      <div>
        <div class="admin-book-title">${esc(b.title)}</div>
        ${statusBadgesHtml(b)}
        <div class="admin-quality-row">${Quality.qualityChipsHtml?Quality.qualityChipsHtml(b,{descriptionSupported:true,isbnSupported:isbnColumn}):""}</div>
        <div class="admin-book-meta">${esc(b.author||"—")} · ${esc(b.category||"")} · ${money(b.price)}${adminStockMetaHtml(b)}</div>
        <div class="admin-book-meta">${b.is_active===false?"🙈 يوشۇرۇلغان":"✅ كۆرۈنىدۇ"} ${Number(b.sales_count)>0?` · 🔥 سېتىلغان ${Number(b.sales_count)}`:""}${b.isbn?` · ISBN <span class="admin-isbn">${esc(b.isbn)}</span>`:""}${b.publisher?` · ${esc(b.publisher)}`:""}</div>
      </div>
      <div class="admin-book-actions">
        <a href="${esc(/^\d+$/.test(String(b.id||"").trim())?`/book/${encodeURIComponent(String(b.id).trim())}`:(b.href||`book.html?id=${encodeURIComponent(b.id)}`))}" target="_blank">👁️ كۆرۈش</a>
        <button type="button" data-quick-edit="${esc(b.id)}">تېز تەھرىر</button>
        <button type="button" data-edit="${esc(b.id)}">✏️ تەھرىرلەش</button>
        <button type="button" data-hide="${esc(b.id)}">${b.is_active===false?"♻️ قايتا كۆرسىتىش":"🙈 يوشۇرۇش"}</button>
        <button type="button" class="admin-danger" data-delete="${esc(b.id)}">🗑️ ئۆچۈرۈش</button>
      </div>
    </article>`).join("");

  host.querySelectorAll("[data-edit]").forEach(btn=>btn.onclick=()=>openEdit(btn.dataset.edit));
  host.querySelectorAll("[data-quick-edit]").forEach(btn=>btn.onclick=()=>openQuickEdit(btn.dataset.quickEdit,btn));
  host.querySelectorAll("[data-hide]").forEach(btn=>btn.onclick=()=>toggleActive(btn.dataset.hide));
  host.querySelectorAll("[data-delete]").forEach(btn=>btn.onclick=()=>deleteBook(btn.dataset.delete));
  host.querySelectorAll(".admin-book-row > img").forEach(img=>{
    const hide=()=>{img.style.visibility="hidden"};
    img.addEventListener("error",hide);
    if(img.complete&&!img.naturalWidth)hide();
  });
  host.querySelectorAll("[data-select]").forEach(box=>box.onchange=()=>{
    if(box.checked)selectedIds.add(String(box.dataset.select));else selectedIds.delete(String(box.dataset.select));
    renderSelection();
    if($("#bulkPriceModal")&&!$("#bulkPriceModal").hidden){
      invalidateBulkPricePreview();
      syncBulkPriceScopeUi();
    }
    if($("#bulkResetModal")&&!$("#bulkResetModal").hidden){
      invalidateBulkResetPreview();
      syncBulkResetScopeUi();
    }
  });
  renderSelection();
  announceBooks();
}
function dateText(value){
  if(!value)return "—";
  const d=new Date(value);if(Number.isNaN(d.getTime()))return "—";
  const two=n=>String(n).padStart(2,"0");
  return `${d.getFullYear()}-يىلى ${d.getMonth()+1}-ئاينىڭ ${d.getDate()}-كۈنى، ${two(d.getHours())}:${two(d.getMinutes())}`;
}
const PENDING_SUBMISSION_SELECT="id,title,author,translator,category,source,price,original_price,stock,isbn,publisher,publish_year,pages,cover_type,book_size,dimensions,is_color_print,interior_print_type,image_url,gallery_images,description,submitted_by,submitted_at,submission_status,is_active,is_available";
const PENDING_SUBMISSION_PAGE_SIZE=10;
let pendingSubmissions=[];
let pendingSubmissionBusy=false;
let pendingEditMode=false;
let pendingSubmissionPage=0;
let pendingSubmissionTotal=0;
let pendingSubmissionRequest=0;
let pendingSubmissionEpoch=0;
let pendingSubmissionSearchTimer=0;
let pendingSubmissionCommitted=null;
let pendingSubmissionFailed=null;
function pendingSubmissionCountLabel(count){
  return `تەستىق ساقلاۋاتقان: ${Number(count)||0}`;
}
function formatStaffSubmissionError(error){
  const code=String(error&&error.code||"");
  const msg=String(error&&(error.message||error.details||error.hint||error.code)||"");
  const low=msg.toLowerCase();
  if(code==="PGRST202"||code==="42883"||low.includes("could not find the function")||low.includes("schema cache")||/function .* does not exist/i.test(msg)){
    return "تەستىق فۇنكسىيەسى تېپىلمىدى. ساندان RPC تەڭشەكنى تەكشۈرۈڭ.";
  }
  if(isAal2OrderUpdateError(error)||low.includes("aal2 required")){
    return aal2RequiredOrderUpdateMessage();
  }
  if(low.includes("admin permission")||low.includes("permission denied")||code==="42501"){
    return "بۇ مەشغۇلات ئۈچۈن باشقۇرغۇچى ھوقۇقى كېرەك.";
  }
  if(code==="P0002"||low.includes("only pending")){
    return "بۇ تەكلىپ ئاللىقاچان بىر تەرەپ قىلىنغان ياكى تېپىلمىدى.";
  }
  if(low.includes("failed to fetch")||low.includes("network")||low.includes("load failed")){
    return "تور ياكى ساندان ئۇلىنىشى مەغلۇپ بولدى.";
  }
  return "مەشغۇلات مەغلۇپ بولدى: "+uyError(error);
}
function pendingGalleryUrls(b){
  const raw=b&&b.gallery_images;
  let list=[];
  if(Array.isArray(raw))list=raw;
  else if(typeof raw==="string"){
    try{
      const parsed=JSON.parse(raw);
      if(Array.isArray(parsed))list=parsed;
    }catch(e){list=[]}
  }
  const out=[];
  list.forEach(item=>{
    const url=String(item==null?"":item).trim();
    if(url&&Safe.isSafeCoverUrl&&Safe.isSafeCoverUrl(url))out.push(url);
  });
  return out.slice(0,4);
}
function pendingSubmissionLastPage(total){
  const count=Number(total)||0;
  return Math.max(0,Math.ceil(count/PENDING_SUBMISSION_PAGE_SIZE)-1);
}
function pendingSubmissionRawTerm(){
  const search=$("#pendingSubmissionSearch");
  return search?String(search.value||""):"";
}
function pendingSubmissionTerm(){
  return searchSafe(pendingSubmissionRawTerm());
}
function exactPendingCount(count){
  if(typeof count==="number"&&Number.isInteger(count)&&count>=0)return count;
  if(typeof count==="string"&&/^(0|[1-9]\d*)$/.test(count))return Number(count);
  return null;
}
function pendingPageLength(count,page){
  const from=page*PENDING_SUBMISSION_PAGE_SIZE;
  if(from>=count)return 0;
  return Math.min(PENDING_SUBMISSION_PAGE_SIZE,count-from);
}
function pendingSubmittedAt(row){
  if(!row||row.submitted_at==null||row.submitted_at==="")return null;
  const parsed=Date.parse(row.submitted_at);
  return Number.isNaN(parsed)?null:parsed;
}
function pendingSubmissionSearchFilter(){
  const term=pendingSubmissionTerm();
  if(!term)return "";
  const parts=[
    postgrestIlike("title",term),
    postgrestIlike("author",term),
    postgrestIlike("isbn",term)
  ];
  const digits=normalizeIsbn(term);
  if(digits&&digits!==term)parts.push(postgrestIlike("isbn",digits));
  isbnForms(term).slice(1).forEach(form=>parts.push(postgrestIlike("isbn",form)));
  return parts.join(",");
}
function pendingRowMatchesTerm(row,term){
  const t=searchSafe(term).toLocaleLowerCase("en");
  if(!t)return true;
  const title=String(row&&row.title||"").toLocaleLowerCase("en");
  const author=String(row&&row.author||"").toLocaleLowerCase("en");
  const isbn=String(row&&row.isbn||"").toLocaleLowerCase("en");
  if(title.includes(t)||author.includes(t)||isbn.includes(t))return true;
  const digits=normalizeIsbn(term).toLocaleLowerCase("en");
  if(!digits)return false;
  const stored=normalizeIsbn(row&&row.isbn).toLocaleLowerCase("en");
  if(isbn.includes(digits)||stored.includes(digits))return true;
  return isbnForms(term).some(form=>stored.includes(form.toLocaleLowerCase("en")));
}
function comparePendingSubmissions(a,b){
  const ta=pendingSubmittedAt(a);
  const tb=pendingSubmittedAt(b);
  if(ta==null&&tb==null)return (Number(b&&b.id)||0)-(Number(a&&a.id)||0);
  if(ta==null)return 1;
  if(tb==null)return -1;
  if(tb!==ta)return tb-ta;
  return (Number(b&&b.id)||0)-(Number(a&&a.id)||0);
}
function pendingSubmissionEmptyCopy(term){
  return searchSafe(term)?"بۇ ئىزدەشكە ماس كىتاب تېپىلمىدى.":"تەستىق كۈتۈۋاتقان كىتاب يوق.";
}
function pendingSubmissionStatusText(){
  if(!pendingSubmissionTotal)return pendingSubmissionEmptyCopy(pendingSubmissionCommitted&&pendingSubmissionCommitted.term);
  return `تەستىق كۈتۈۋاتقان ${pendingSubmissionTotal} كىتاب.`;
}
function pendingReadContext(){
  return {page:pendingSubmissionPage,rawTerm:pendingSubmissionRawTerm(),term:pendingSubmissionTerm()};
}
function pendingReadCurrent(generation,context){
  if(generation!==pendingSubmissionRequest)return false;
  if(!context)return false;
  if(pendingSubmissionRawTerm()!==context.rawTerm)return false;
  if(pendingSubmissionPage!==context.page)return false;
  return true;
}
function samePendingIdentity(before,after){
  return !!(before&&after&&before.id&&after.id===before.id&&before.aal==="aal2"&&after.aal==="aal2");
}
function pendingListEffectsCurrent(epoch){
  return epoch===pendingSubmissionEpoch&&dashboardAuthorized();
}
async function pendingWriteStillCurrent(epoch,origin){
  if(!pendingListEffectsCurrent(epoch))return false;
  if(!(origin&&origin.id&&origin.aal==="aal2"))return true;
  let now={id:"",aal:""};
  try{now=await readMemberAdmin()}catch(err){now={id:"",aal:""}}
  if(!pendingListEffectsCurrent(epoch))return false;
  return samePendingIdentity(origin,now);
}
function pendingRangeUnsatisfiable(result){
  const error=result&&result.error;
  if(!error||String(error.code||"")!=="PGRST103")return false;
  const status=Number(result.status!=null?result.status:error.status);
  if(status!==416)return false;
  const details=String(error.details||"");
  if(!/an offset of \d+ was requested, but there are only \d+ rows\./i.test(details))return false;
  return /requested range not satisfiable/i.test(String(error.message||""));
}
function pendingBooksPageQuery(from,to){
  let query=db.from("books").select(PENDING_SUBMISSION_SELECT,{count:"exact"}).eq("submission_status","pending");
  const orFilter=pendingSubmissionSearchFilter();
  if(orFilter)query=query.or(orFilter);
  return query.order("submitted_at",{ascending:false,nullsFirst:false}).order("id",{ascending:false}).range(from,to);
}
function failPendingAuth(){
  clearPendingSubmissionPrivate();
  showPendingReadFailure({page:0,rawTerm:"",term:""},aal2RequiredOrderUpdateMessage());
  return {ok:false,stale:true,reason:"aal"};
}
function clearPendingSubmissionPrivate(){
  pendingSubmissionEpoch+=1;
  pendingSubmissionRequest+=1;
  clearTimeout(pendingSubmissionSearchTimer);
  pendingSubmissionSearchTimer=0;
  pendingSubmissionPage=0;
  pendingSubmissionTotal=0;
  pendingSubmissions=[];
  pendingSubmissionCommitted=null;
  pendingSubmissionFailed=null;
  const search=$("#pendingSubmissionSearch");
  if(search)search.value="";
  const host=$("#pendingSubmissionList");
  if(host)host.replaceChildren();
  const pager=$("#pendingSubmissionPager");
  if(pager){pager.hidden=true;pager.replaceChildren()}
  const countEl=$("#pendingSubmissionCount");
  if(countEl)countEl.textContent="تەستىق ساقلاۋاتقان: —";
  const statusEl=$("#pendingSubmissionStatus");
  if(statusEl){statusEl.className="admin-status";statusEl.replaceChildren()}
  if(window.KutadguAdminReviews&&typeof window.KutadguAdminReviews.clear==="function")window.KutadguAdminReviews.clear();
  if(window.KutadguAdminContentReports&&typeof window.KutadguAdminContentReports.clear==="function")window.KutadguAdminContentReports.clear();
  if(window.KutadguAdminFeedback&&typeof window.KutadguAdminFeedback.clear==="function")window.KutadguAdminFeedback.clear();
  if(window.KutadguAdminCommunity)window.KutadguAdminCommunity.clear();
  if(window.KutadguAdminAuthors)window.KutadguAdminAuthors.clear();
}
function showPendingReadFailure(context,message){
  if(!dashboardAuthorized())return;
  pendingSubmissionFailed=context||pendingReadContext();
  if(pendingSubmissionCommitted){
    pendingSubmissionPage=pendingSubmissionCommitted.page;
    pendingSubmissionTotal=pendingSubmissionCommitted.total;
    pendingSubmissions=(pendingSubmissionCommitted.rows||[]).map(row=>({...row}));
    renderPendingSubmissions();
  }else{
    pendingSubmissions=[];
    pendingSubmissionTotal=0;
    const host=$("#pendingSubmissionList");
    if(host)host.replaceChildren();
    const pager=$("#pendingSubmissionPager");
    if(pager){pager.hidden=true;pager.replaceChildren()}
    const countEl=$("#pendingSubmissionCount");
    if(countEl)countEl.textContent="تەستىق ساقلاۋاتقان: —";
  }
  const statusEl=$("#pendingSubmissionStatus");
  if(!statusEl)return;
  statusEl.className="admin-status error";
  statusEl.replaceChildren();
  const line=document.createElement("span");
  line.textContent=message||"تەستىق كۈتۈۋاتقان كىتابلارنى ئوقۇش مەغلۇپ بولدى. كۆرۈنۈپ تۇرغان تىزىملىك ئالدىنقى نەتىجە.";
  const button=document.createElement("button");
  button.type="button";
  button.id="pendingSubmissionRetry";
  button.className="admin-secondary";
  button.textContent="قايتا سىناش";
  button.addEventListener("click",()=>{
    const failed=pendingSubmissionFailed||context||{page:0,rawTerm:""};
    const search=$("#pendingSubmissionSearch");
    if(search)search.value=failed.rawTerm||"";
    pendingSubmissionPage=Number(failed.page)||0;
    loadPendingSubmissions();
  });
  statusEl.append(line,document.createTextNode(" "),button);
  const list=$("#pendingSubmissionList");
  if(list&&!list.querySelector(".admin-submission-row")){
    list.replaceChildren();
    const empty=document.createElement("div");
    empty.className="admin-empty";
    empty.textContent=message||"تەستىق كۈتۈۋاتقان كىتابلارنى ئوقۇش مەغلۇپ بولدى.";
    list.appendChild(empty);
  }
}
function commitPendingSubmissionPage(context,rows,total){
  if(!dashboardAuthorized())return false;
  pendingSubmissionPage=context.page;
  pendingSubmissionTotal=total;
  pendingSubmissions=rows.map(row=>({...row}));
  pendingSubmissionCommitted={
    page:context.page,
    term:context.term,
    rawTerm:context.rawTerm,
    total,
    rows:pendingSubmissions.map(row=>({...row})),
    adminId:context.adminId||"",
    aal:context.aal||""
  };
  pendingSubmissionFailed=null;
  renderPendingSubmissions();
  status($("#pendingSubmissionStatus"),pendingSubmissionStatusText(),"ok");
  return true;
}
function forgetPendingSubmissionRow(id){
  const before=pendingSubmissions.length;
  pendingSubmissions=pendingSubmissions.filter(row=>String(row.id)!==String(id));
  if(pendingSubmissions.length===before)return;
  pendingSubmissionTotal=Math.max(0,pendingSubmissionTotal-1);
  pendingSubmissionPage=Math.min(pendingSubmissionPage,pendingSubmissionLastPage(pendingSubmissionTotal));
  if(pendingSubmissionCommitted){
    pendingSubmissionCommitted={
      ...pendingSubmissionCommitted,
      page:pendingSubmissionPage,
      total:pendingSubmissionTotal,
      rows:pendingSubmissions.map(row=>({...row}))
    };
  }
  renderPendingSubmissions();
}
function renderPendingSubmissionPager(){
  const host=$("#pendingSubmissionPager");
  if(!host)return;
  const pages=Math.max(1,Math.ceil(pendingSubmissionTotal/PENDING_SUBMISSION_PAGE_SIZE));
  if(!pendingSubmissionTotal){host.hidden=true;host.innerHTML="";return}
  host.hidden=false;
  host.innerHTML=`<button type="button" data-pending-page="prev" ${pendingSubmissionPage<=0?"disabled":""}>‹</button>
    <span>${pendingSubmissionPage+1} / ${pages} · جەمئىي ${pendingSubmissionTotal} كىتاب · ھەر بەتتە ${PENDING_SUBMISSION_PAGE_SIZE}</span>
    <button type="button" data-pending-page="next" ${pendingSubmissionPage>=pages-1?"disabled":""}>›</button>`;
  host.querySelector("[data-pending-page='prev']").onclick=()=>{
    const committed=pendingSubmissionCommitted;
    if(!committed||committed.page<=0)return;
    pendingSubmissionPage=committed.page-1;
    pendingSubmissionRequest+=1;
    loadPendingSubmissions();
  };
  host.querySelector("[data-pending-page='next']").onclick=()=>{
    const committed=pendingSubmissionCommitted;
    if(!committed||committed.page>=pages-1)return;
    pendingSubmissionPage=committed.page+1;
    pendingSubmissionRequest+=1;
    loadPendingSubmissions();
  };
}
// Who sent a waiting book: the staff member's name, also for one who has since been removed.
const submitterNames=new Map();
async function fillSubmitterNames(host){
  const spots=Array.from(host.querySelectorAll("[data-submitter]"));
  const ids=Array.from(new Set(spots.map(el=>el.getAttribute("data-submitter")).filter(id=>id&&!submitterNames.has(id))));
  if(!ids.length||!db)return;
  try{
    const {data,error}=await db.from("profiles").select(BOOK_STAFF_PROFILE_SELECT).in("id",ids);
    if(error)return;
    (data||[]).forEach(p=>submitterNames.set(p.id,p.full_name||p.email||"—"));
  }catch(e){return}
  spots.forEach(el=>{const name=submitterNames.get(el.getAttribute("data-submitter"));if(name)el.textContent=name});
}
function renderPendingSubmissions(){
  const host=$("#pendingSubmissionList");
  const countEl=$("#pendingSubmissionCount");
  if(countEl)countEl.textContent=pendingSubmissionCountLabel(pendingSubmissionTotal);
  renderPendingSubmissionPager();
  if(!host)return;
  if(!pendingSubmissions.length){
    if(pendingSubmissionFailed){
      host.replaceChildren();
      return;
    }
    host.innerHTML=`<div class="admin-empty">${esc(pendingSubmissionEmptyCopy(pendingSubmissionCommitted&&pendingSubmissionCommitted.term))}</div>`;
    return;
  }
  host.innerHTML=pendingSubmissions.map(b=>{
    const cover=Safe.isSafeCoverUrl&&Safe.isSafeCoverUrl(b.image_url)?`<img class="admin-submission-cover" src="${esc(b.image_url)}" alt="${esc(b.title||"")}">`:`<div class="admin-submission-cover-slot">📕</div>`;
    const extra=[
      b.publisher||"",
      b.publish_year||"",
      b.pages?`${b.pages} بەت`:"",
      b.isbn?`ISBN ${b.isbn}`:"",
      b.cover_type||"",
      b.book_size||""
    ].filter(Boolean).join(" · ");
    const orig=b.original_price!=null&&b.original_price!==""?` · ئەسلى باھا ${money(b.original_price)}`:"";
    const gallery=pendingGalleryUrls(b).map((url,index)=>`<figure class="admin-submission-gallery-item"><span>${index+1}</span><img src="${esc(url)}" alt=""></figure>`).join("");
    const galleryBlock=gallery?`<div class="admin-submission-gallery">${gallery}</div>`:"";
    return `<article class="admin-submission-row" data-pending-id="${esc(b.id)}">
      ${cover}
      <div>
        <div class="admin-submission-title">${esc(b.title||"—")}</div>
        <div><span class="admin-submission-status">تەستىق كۈتۈۋاتىدۇ</span></div>
        <div class="admin-submission-meta">${esc(b.author||"—")} · ${esc(b.category||"")} · ${esc(b.source||"")}</div>
        <div class="admin-submission-meta">باھا ${money(b.price)}${orig} · ئامبار ${b.stock==null?"—":esc(b.stock)} · ID ${esc(b.id)}</div>
        ${extra?`<div class="admin-submission-meta">${esc(extra)}</div>`:""}
        ${galleryBlock}
        <div class="admin-submission-meta">يوللىغۇچى <span data-submitter="${esc(b.submitted_by||"")}">${esc(submitterNames.get(b.submitted_by)||"—")}</span> · ${esc(dateText(b.submitted_at))}</div>
        <div class="admin-submission-actions">
          <button type="button" class="admin-secondary" data-edit-submission="${esc(b.id)}">تەھرىرلەش</button>
          <button type="button" class="admin-primary" data-approve-submission="${esc(b.id)}">تەستىقلاش</button>
          <button type="button" class="admin-secondary" data-reject-submission="${esc(b.id)}">رەت قىلىش</button>
        </div>
      </div>
    </article>`;
  }).join("");
  fillSubmitterNames(host);
}
function applyPendingSubmissionPage(rows,context){
  const term=context?context.term:pendingSubmissionTerm();
  const matched=(rows||[]).filter(b=>String(b&&b.submission_status||"")==="pending").filter(b=>pendingRowMatchesTerm(b,term)).sort(comparePendingSubmissions);
  const total=matched.length;
  const page=Math.min(context?context.page:pendingSubmissionPage,pendingSubmissionLastPage(total));
  const from=page*PENDING_SUBMISSION_PAGE_SIZE;
  return {page,total,rows:matched.slice(from,from+PENDING_SUBMISSION_PAGE_SIZE)};
}
async function recoverPendingSubmissionRange(generation,context,before){
  async function stillCurrent(){
    if(!pendingReadCurrent(generation,context)||!dashboardAuthorized())return false;
    const after=await readMemberAdmin().catch(()=>({id:"",aal:""}));
    if(!pendingReadCurrent(generation,context)||!dashboardAuthorized())return false;
    if(!samePendingIdentity(before,after)){
      failPendingAuth();
      return false;
    }
    return true;
  }
  if(!await stillCurrent())return {ok:false,stale:true};
  let probe;
  try{
    probe=await pendingBooksPageQuery(0,0);
  }catch(err){
    if(!await stillCurrent())return {ok:false,stale:true};
    showPendingReadFailure(context,formatStaffSubmissionError(err));
    return {ok:false,error:err,reason:"range"};
  }
  if(!await stillCurrent())return {ok:false,stale:true};
  if(!probe||probe.error||pendingRangeUnsatisfiable(probe)){
    const error=probe&&probe.error;
    if(isAal2OrderUpdateError(error))return failPendingAuth();
    showPendingReadFailure(context,formatStaffSubmissionError(error||new Error("تەستىق كۈتۈۋاتقان كىتابلارنى ئوقۇش مەغلۇپ بولدى.")));
    return {ok:false,error,reason:"range"};
  }
  const total=exactPendingCount(probe.count);
  const probeRows=Array.isArray(probe.data)?probe.data:null;
  const expectedProbe=total===0?0:1;
  if(total==null||!probeRows||probeRows.length!==expectedProbe){
    showPendingReadFailure(context,"تەستىق كۈتۈۋاتقان كىتابلارنىڭ ئېنىق سانى كەلمىدى. كۆرۈنۈپ تۇرغان تىزىملىك ئالدىنقى نەتىجە.");
    return {ok:false,reason:"range"};
  }
  if(!await stillCurrent())return {ok:false,stale:true};
  if(total===0){
    if(!commitPendingSubmissionPage({...context,page:0},[],0))return {ok:false,stale:true};
    return {ok:true,total:0};
  }
  const last=pendingSubmissionLastPage(total);
  if(last>=context.page){
    showPendingReadFailure(context,"تەستىق كۈتۈۋاتقان كىتابلارنى ئوقۇش مەغلۇپ بولدى. كۆرۈنۈپ تۇرغان تىزىملىك ئالدىنقى نەتىجە.");
    return {ok:false,reason:"range"};
  }
  const from=last*PENDING_SUBMISSION_PAGE_SIZE;
  const to=from+PENDING_SUBMISSION_PAGE_SIZE-1;
  let pageResult;
  try{
    pageResult=await pendingBooksPageQuery(from,to);
  }catch(err){
    if(!await stillCurrent())return {ok:false,stale:true};
    showPendingReadFailure(context,formatStaffSubmissionError(err));
    return {ok:false,error:err,reason:"range"};
  }
  if(!await stillCurrent())return {ok:false,stale:true};
  if(!pageResult||pageResult.error||pendingRangeUnsatisfiable(pageResult)){
    const error=pageResult&&pageResult.error;
    if(isAal2OrderUpdateError(error))return failPendingAuth();
    showPendingReadFailure(context,formatStaffSubmissionError(error||new Error("تەستىق كۈتۈۋاتقان كىتابلارنى ئوقۇش مەغلۇپ بولدى.")));
    return {ok:false,error,reason:"range"};
  }
  const pageTotal=exactPendingCount(pageResult.count);
  const rows=Array.isArray(pageResult.data)?pageResult.data:null;
  if(pageTotal==null||pageTotal!==total||!rows||rows.length!==pendingPageLength(pageTotal,last)){
    showPendingReadFailure(context,"تەستىق كۈتۈۋاتقان كىتابلارنىڭ ئېنىق سانى كەلمىدى. كۆرۈنۈپ تۇرغان تىزىملىك ئالدىنقى نەتىجە.");
    return {ok:false,reason:"range"};
  }
  if(!await stillCurrent())return {ok:false,stale:true};
  if(!commitPendingSubmissionPage({...context,page:last},rows,pageTotal))return {ok:false,stale:true};
  return {ok:true,total:pageTotal};
}
async function loadPendingSubmissions(){
  const statusEl=$("#pendingSubmissionStatus");
  const generation=++pendingSubmissionRequest;
  const context=pendingReadContext();
  if(!dashboardAuthorized())return {ok:false,stale:true,reason:"auth"};
  if(Array.isArray(window.__kutadguPendingSubmissionFixtures)){
    if(!pendingReadCurrent(generation,context))return {ok:false,stale:true};
    const page=applyPendingSubmissionPage(window.__kutadguPendingSubmissionFixtures,context);
    if(!commitPendingSubmissionPage({...context,page:page.page},page.rows,page.total))return {ok:false,stale:true};
    return {ok:true,total:page.total};
  }
  if(!db||typeof db.from!=="function"){
    if(!pendingReadCurrent(generation,context))return {ok:false,stale:true};
    showPendingReadFailure(context,"ساندان تېخى ئۇلانمىدى.");
    return {ok:false,reason:"no_db"};
  }
  let before={id:"",aal:""};
  try{before=await readMemberAdmin()}catch(err){before={id:"",aal:""}}
  if(!pendingReadCurrent(generation,context)||!dashboardAuthorized())return {ok:false,stale:true};
  if(!before.id||before.aal!=="aal2")return failPendingAuth();
  context.adminId=before.id;
  context.aal=before.aal;
  status(statusEl,"تەستىق كۈتۈۋاتقان كىتابلار يۈكلىنىۋاتىدۇ...");
  const from=context.page*PENDING_SUBMISSION_PAGE_SIZE;
  const to=from+PENDING_SUBMISSION_PAGE_SIZE-1;
  let result;
  try{
    result=await pendingBooksPageQuery(from,to);
  }catch(err){
    if(!pendingReadCurrent(generation,context)||!dashboardAuthorized())return {ok:false,stale:true};
    const after=await readMemberAdmin().catch(()=>({id:"",aal:""}));
    if(!pendingReadCurrent(generation,context)||!dashboardAuthorized())return {ok:false,stale:true};
    if(!samePendingIdentity(before,after))return failPendingAuth();
    showPendingReadFailure(context,formatStaffSubmissionError(err));
    return {ok:false,error:err};
  }
  if(!pendingReadCurrent(generation,context)||!dashboardAuthorized())return {ok:false,stale:true};
  const after=await readMemberAdmin().catch(()=>({id:"",aal:""}));
  if(!pendingReadCurrent(generation,context)||!dashboardAuthorized())return {ok:false,stale:true};
  if(!samePendingIdentity(before,after))return failPendingAuth();
  if(!result||result.error){
    const error=result&&result.error;
    if(isAal2OrderUpdateError(error))return failPendingAuth();
    if(pendingRangeUnsatisfiable(result)&&context.page>0)return recoverPendingSubmissionRange(generation,context,before);
    showPendingReadFailure(context,formatStaffSubmissionError(error||new Error("تەستىق كۈتۈۋاتقان كىتابلارنى ئوقۇش مەغلۇپ بولدى.")));
    return {ok:false,error};
  }
  const total=exactPendingCount(result.count);
  const rows=Array.isArray(result.data)?result.data:null;
  if(total==null||!rows||rows.length!==pendingPageLength(total,context.page)){
    showPendingReadFailure(context,"تەستىق كۈتۈۋاتقان كىتابلارنىڭ ئېنىق سانى كەلمىدى. كۆرۈنۈپ تۇرغان تىزىملىك ئالدىنقى نەتىجە.");
    return {ok:false,reason:"count"};
  }
  const maxPage=pendingSubmissionLastPage(total);
  if(context.page>maxPage){
    if(!pendingReadCurrent(generation,context)||!dashboardAuthorized())return {ok:false,stale:true};
    pendingSubmissionPage=maxPage;
    return loadPendingSubmissions();
  }
  if(!commitPendingSubmissionPage(context,rows,total))return {ok:false,stale:true};
  return {ok:true,total};
}
async function fingerprintRemoteCover(imageUrl,excludeId){
  const url=String(imageUrl||"").trim();
  if(!url)return null;
  if(isSampleDemoCoverUrl(url))throw new Error("ئۆرنەك ياكى سىناق مۇقاۋىسىنى ھەقىقىي كىتاب مۇقاۋىسى قىلىپ تەستىقلىغىلى بولمايدۇ.");
  const response=await fetch(url);
  if(!response.ok)throw new Error("مۇقاۋا يۈكلەنمىدى. تەستىق توختىتىلدى.");
  const blob=await response.blob();
  const file=new File([blob],"cover",{type:blob.type||"application/octet-stream"});
  const fp=await fingerprintSelectedCover(file,excludeId);
  return {imageUrl:url,hash:fp.hash,visual:fp.visual};
}
async function stampApprovedCoverFingerprint(id,approvalFp){
  if(!approvalFp||!presentBookCols.has("cover_sha256")||!presentBookCols.has("cover_dhash"))return;
  const printed=await db.from("books").update({cover_sha256:approvalFp.hash,cover_dhash:approvalFp.visual}).eq("id",id).eq("image_url",approvalFp.imageUrl).select("id");
  if(printed&&printed.error)throw printed.error;
  if(!printed||!printed.data||!printed.data.length)throw new Error("بۇ كىتابنىڭ مۇقاۋىسى ئارىدا ئۆزگەرگەن. قايتا تەكشۈرۈڭ.");
}
async function reviewStaffSubmission(bookId,action){
  const id=String(bookId||"").trim();
  if(!id||pendingSubmissionBusy)return;
  const approve=action==="approve";
  const confirmed=approve
    ?confirm("بۇ كىتابنى تەستىقلاپ ئاممىۋى قىلامسىز؟\nتەستىقلانغاندىن كېيىن تور بەتتە كۆرۈنىدۇ.")
    :confirm("بۇ تەكلىپنى رەت قىلامسىز؟\nكىتاب ئاكتىپ بولمايدۇ ۋە رەت قىلىندى دەپ بەلگىلىنىدۇ.");
  if(!confirmed)return;
  const epoch=pendingSubmissionEpoch;
  pendingSubmissionBusy=true;
  status($("#pendingSubmissionStatus"),approve?"تەستىقلىنىۋاتىدۇ...":"رەت قىلىنىۋاتىدۇ...");
  const origin=await readMemberAdmin().catch(()=>({id:"",aal:""}));
  const rpcName=approve?"approve_staff_book_submission":"reject_staff_book_submission";
  try{
    let error=null;
    if(typeof window.__kutadguAdminReviewStaff==="function"){
      ({error}=await window.__kutadguAdminReviewStaff(Number(id),approve));
    }else if(!db){
      if(!await pendingWriteStillCurrent(epoch,origin))return;
      status($("#pendingSubmissionStatus"),"ساندان تېخى ئۇلانمىدى.","error");
      return;
    }else{
      if(approve){
        const approvalFp=await fingerprintRemoteCover((pendingSubmissions.find(b=>String(b.id)===id)||{}).image_url,id);
        if(!approvalFp)throw new Error("مۇقاۋىسى يوق كىتابنى تەستىقلىغىلى بولمايدۇ.");
        await stampApprovedCoverFingerprint(id,approvalFp);
      }
      ({error}=await db.rpc(rpcName,{p_book_id:Number(id)}));
    }
    if(error){
      if(!await pendingWriteStillCurrent(epoch,origin))return;
      status($("#pendingSubmissionStatus"),formatStaffSubmissionError(error),"error");
      return;
    }
    if(!await pendingWriteStillCurrent(epoch,origin))return;
    pendingSubmissionRequest+=1;
    forgetPendingSubmissionRow(id);
    const successText=approve?"كىتاب تەستىقلاندى ۋە ئاممىۋى بولدى.":"تەكلىپ رەت قىلىندى ۋە ئاكتىپ ئەمەس ھالەتتە قالدى.";
    status($("#pendingSubmissionStatus"),successText,"ok");
    try{if(window.KutadguAdminApprovals&&typeof window.KutadguAdminApprovals.refresh==="function")window.KutadguAdminApprovals.refresh()}catch(ignore){}
    let refresh={ok:false};
    try{refresh=await loadPendingSubmissions()}catch(err){refresh={ok:false,error:err}}
    if(!await pendingWriteStillCurrent(epoch,origin))return;
    try{await Promise.all([loadBooks(),loadStats()])}catch(err){}
    if(!await pendingWriteStillCurrent(epoch,origin))return;
    if(refresh&&refresh.stale)return;
    if(!refresh||refresh.ok===false)showPendingReadFailure(pendingReadContext(),successText+" تىزىملىك يېڭىلانمىدى.");
  }catch(err){
    if(!await pendingWriteStillCurrent(epoch,origin))return;
    status($("#pendingSubmissionStatus"),formatStaffSubmissionError(err),"error");
  }finally{
    pendingSubmissionBusy=false;
  }
}
function bindPendingSubmissionActions(){
  const search=$("#pendingSubmissionSearch");
  if(search&&search.dataset.bound!=="1"){
    search.dataset.bound="1";
    search.addEventListener("input",()=>{
      pendingSubmissionPage=0;
      pendingSubmissionRequest+=1;
      clearTimeout(pendingSubmissionSearchTimer);
      pendingSubmissionSearchTimer=setTimeout(()=>loadPendingSubmissions(),250);
    });
  }
  const host=$("#pendingSubmissionList");
  if(!host||host.dataset.bound==="1")return;
  host.dataset.bound="1";
  host.addEventListener("click",e=>{
    const edit=e.target.closest("[data-edit-submission]");
    const approve=e.target.closest("[data-approve-submission]");
    const reject=e.target.closest("[data-reject-submission]");
    if(edit)openPendingSubmissionEdit(edit.getAttribute("data-edit-submission"));
    else if(approve)reviewStaffSubmission(approve.getAttribute("data-approve-submission"),"approve");
    else if(reject)reviewStaffSubmission(reject.getAttribute("data-reject-submission"),"reject");
  });
  const lock=$("#idleLockPanel");
  if(lock&&lock.dataset.pendingLockBound!=="1"&&typeof MutationObserver==="function"){
    lock.dataset.pendingLockBound="1";
    const observer=new MutationObserver(()=>{if(!lock.hidden)clearPendingSubmissionPrivate()});
    observer.observe(lock,{attributes:true,attributeFilter:["hidden"]});
  }
}
function isPendingSubmissionRow(row){
  return String(row&&row.submission_status||"")==="pending";
}
function applyPendingEditChrome(on){
  pendingEditMode=!!on;
  const modalEl=$("#bookModal");
  const help=$("#pendingEditHelp");
  const saveBtn=$("#bookSaveBtn");
  const coverBtn=$("#bookCoverPickBtn");
  const galleryBtn=$("#bookGalleryPickBtn");
  const galleryHead=$("#bookGalleryHeading");
  const descLabel=$("#bookDescriptionLabel");
  if(modalEl)modalEl.classList.toggle("is-pending-edit",pendingEditMode);
  if(help)help.hidden=!pendingEditMode;
  if(saveBtn)saveBtn.textContent=pendingEditMode?"ئۆزگەرتىشلەرنى ساقلاش":"💾 ساقلاش";
  if(coverBtn)coverBtn.textContent=pendingEditMode?"رەسىمنى ئالماشتۇرۇش":"مۇقاۋا رەسىمى تاللاش";
  if(galleryBtn)galleryBtn.textContent=pendingEditMode?"رەسىمنى ئالماشتۇرۇش":"رەسىم تاللاش";
  if(galleryHead)galleryHead.textContent=pendingEditMode?"ئىچكى بەت رەسىملىرى":"قوشۇمچە كىتاب رەسىملىرى";
  if(descLabel)descLabel.innerHTML=pendingEditMode?'قىسقىچە چۈشەندۈرۈش <small class="admin-optional">(ئىختىيارىي)</small>':'كىتاب ھەققىدە <small class="admin-optional">(ئىختىيارىي)</small>';
  document.querySelectorAll("[data-pending-only='1']").forEach(el=>{el.hidden=!pendingEditMode});
  const interiorWrap=$("#bookInteriorPrintType")&&$("#bookInteriorPrintType").closest("[data-book-col='interior_print_type']");
  const interiorLabel=interiorWrap&&interiorWrap.querySelector("span");
  if(interiorLabel&&!interiorLabel.dataset.normalLabel)interiorLabel.dataset.normalLabel=interiorLabel.innerHTML;
  if(interiorWrap){
    if(pendingEditMode)interiorWrap.hidden=false;
    else interiorWrap.hidden=!presentBookCols.has("interior_print_type");
  }
  if(interiorLabel){
    interiorLabel.innerHTML=pendingEditMode
      ?'ئىچكى بېسىش تىپى <small class="admin-optional">(ئىختىيارىي)</small>'
      :(interiorLabel.dataset.normalLabel||interiorLabel.innerHTML);
  }
  const diag=$("#bookSaveDiag");
  if(diag&&pendingEditMode){diag.hidden=true;diag.textContent=""}
}
function restoreBookSaveBtnLabel(){
  const saveBtn=$("#bookSaveBtn");
  if(!saveBtn)return;
  saveBtn.textContent=pendingEditMode?"ئۆزگەرتىشلەرنى ساقلاش":"💾 ساقلاش";
}
function setSaveStatus(text){
  const el=$("#bookSaveStatus");
  if(!el)return;
  if(!text){el.hidden=true;el.textContent="";return;}
  el.hidden=false;
  el.textContent=text;
}
function saveStatusText(key){
  const status=SaveGuard.STATUS||{};
  return status[key]||"";
}
function fillPendingReviewFields(row){
  const orig=$("#pendingOriginalPrice");
  if(orig)orig.value=row&&row.original_price!=null&&row.original_price!==""?row.original_price:"";
  const dim=$("#pendingDimensions");
  if(dim)dim.value=row&&row.dimensions!=null?String(row.dimensions):"";
  const color=$("#pendingColorPrint");
  if(color)color.checked=!!(row&&row.is_color_print===true);
  if($("#bookInteriorPrintType")){
    const raw=row&&row.interior_print_type;
    $("#bookInteriorPrintType").value=(raw==="color"||raw==="bw")?raw:"";
  }
}
function readPendingReviewFields(){
  const rawOrig=String($("#pendingOriginalPrice")&&$("#pendingOriginalPrice").value||"").trim();
  let originalPrice=null;
  if(rawOrig){
    if(!/^[0-9]+(\.[0-9]+)?$/.test(rawOrig))return {ok:false,error:"ئەسلى باھا توغرا ئەمەس."};
    originalPrice=Number(rawOrig);
    if(!Number.isFinite(originalPrice)||originalPrice<0)return {ok:false,error:"ئەسلى باھا توغرا ئەمەس."};
  }
  const dimensions=String($("#pendingDimensions")&&$("#pendingDimensions").value||"").trim().slice(0,120);
  const interior=String($("#bookInteriorPrintType")&&$("#bookInteriorPrintType").value||"").trim();
  if(interior&&interior!=="color"&&interior!=="bw")return {ok:false,error:"ئىچكى بېسىش تىپى توغرا ئەمەس."};
  return {
    ok:true,
    values:{
      original_price:originalPrice,
      dimensions,
      is_color_print:!!($("#pendingColorPrint")&&$("#pendingColorPrint").checked),
      interior_print_type:interior||null
    }
  };
}
function pendingEditPayload(row,imageUrl,galleryUrls,opts){
  const payload={
    title:row.title,
    author:row.author||"",
    category:row.category,
    source:row.source,
    price:row.price==null?null:Number(row.price),
    translator:row.translator||null,
    publisher:row.publisher||null,
    publish_year:row.publish_year==null?null:row.publish_year,
    pages:row.pages==null?null:row.pages
  };
  if(isbnColumn)payload.isbn=row.isbn||"";
  if(presentBookCols.has("stock"))payload.stock=row.stock==null?null:row.stock;
  if(presentBookCols.has("cover_type")&&Object.prototype.hasOwnProperty.call(row,"cover_type"))payload.cover_type=row.cover_type||null;
  if(presentBookCols.has("book_size")&&Object.prototype.hasOwnProperty.call(row,"book_size"))payload.book_size=row.book_size||null;
  payload.original_price=Object.prototype.hasOwnProperty.call(row,"original_price")?row.original_price:null;
  payload.dimensions=row.dimensions==null?"":String(row.dimensions).slice(0,120);
  payload.is_color_print=row.is_color_print===true;
  payload.interior_print_type=row.interior_print_type==="color"||row.interior_print_type==="bw"?row.interior_print_type:null;
  if(!(opts&&opts.keepStoredDescription))payload.description=row.description||null;
  if(imageUrl&&!isSampleDemoCoverUrl(imageUrl))payload.image_url=imageUrl;
  if(presentBookCols.has("gallery_images"))payload.gallery_images=normalizeGalleryField(galleryUrls,imageUrl)||[];
  ["is_active","is_available","is_new","is_recommended","is_kids","submission_status","submitted_by","submitted_at","sales_count","id"].forEach(key=>delete payload[key]);
  return payload;
}
async function persistPendingSubmission(bookId,payload,signal){
  if(typeof window.__kutadguAdminPersistPending==="function"){
    return window.__kutadguAdminPersistPending(bookId,payload);
  }
  if(!db)return {error:new Error("ساندان تېخى ئۇلانمىدى.")};
  return applySaveAbort(db.rpc("update_pending_staff_book_submission",{p_book_id:Number(bookId),payload}),signal);
}
async function openPendingSubmissionEdit(id){
  const row=pendingSubmissions.find(b=>String(b.id)===String(id));
  if(row&&!isPendingSubmissionRow(row)){
    status($("#pendingSubmissionStatus"),"بۇ تەكلىپ ئاللىقاچان بىر تەرەپ قىلىنغان ياكى تېپىلمىدى.","error");
    return;
  }
  await openEdit(id);
}

const BOOK_STAFF_PROFILE_SELECT="id,email,full_name";
let bookStaffAccounts=[];
let bookStaffBusy=false;
function normalizeBookStaffEmail(value){
  return String(value||"").trim().toLowerCase();
}
function shortBookStaffUserId(id){
  const raw=String(id||"").trim();
  return raw?raw.slice(0,8):"—";
}
function formatBookStaffError(error){
  const code=String(error&&error.code||"");
  const msg=String(error&&(error.message||error.details||error.hint||error.code)||"");
  const low=msg.toLowerCase();
  if(code==="PGRST202"||code==="42883"||low.includes("could not find the function")||low.includes("schema cache")||/function .* does not exist/i.test(msg)){
    return "خادىم فۇنكسىيەسى تېپىلمىدى. ساندان RPC تەڭشەكنى تەكشۈرۈڭ.";
  }
  if(isAal2OrderUpdateError(error)||low.includes("aal2 required")){
    return aal2RequiredOrderUpdateMessage();
  }
  if(low.includes("admin permission")||low.includes("permission denied")||code==="42501"){
    return "بۇ مەشغۇلات ئۈچۈن باشقۇرغۇچى ھوقۇقى كېرەك.";
  }
  if(low.includes("authenticated user not found")){
    return "بۇ ئېلخەت بىلەن تىزىملاتقان ھېسابات تېپىلمىدى. خادىم ئاۋۋال شۇ ئېلخەت بىلەن تىزىملىتىڭ.";
  }
  if(code==="22023"||low.includes("valid email")){
    return "ئىناۋەتلىك ئېلخەت كىرگۈزۈڭ.";
  }
  if(low.includes("book staff user was deleted")){
    return "بۇ خادىم ئۆچۈرۈلگەن. ئۇنى قايتا خادىم قىلغىلى بولمايدۇ.";
  }
  if(low.includes("disable the book staff user first")){
    return "ئاۋۋال خادىمنى توختىتىڭ، ئاندىن ئۆچۈرۈڭ.";
  }
  if(code==="P0002"||low.includes("book staff user not found")){
    return "بۇ خادىم تېپىلمىدى ياكى ئاللىقاچان ئۆزگەرتىلگەن.";
  }
  if(low.includes("failed to fetch")||low.includes("network")||low.includes("load failed")){
    return "تور ياكى ساندان ئۇلىنىشى مەغلۇپ بولدى.";
  }
  return "مەشغۇلات مەغلۇپ بولدى: "+uyError(error);
}
function renderBookStaffAccounts(){
  const host=$("#bookStaffList");
  if(!host)return;
  if(!bookStaffAccounts.length){
    host.innerHTML='<div class="admin-empty">كىتاب قوشۇش خادىمى يوق.</div>';
    return;
  }
  host.innerHTML=bookStaffAccounts.map(row=>{
    const active=row.active!==false;
    const name=row.full_name||"";
    const email=row.email||"—";
    return `<article class="admin-staff-row" data-staff-id="${esc(row.user_id)}">
      <div>
        <div class="admin-staff-title" dir="ltr">${esc(email)}</div>
        ${name?`<div class="admin-staff-meta">${esc(name)}</div>`:""}
        <div><span class="admin-staff-status ${active?"is-active":"is-inactive"}">${active?"ئىشلەۋاتىدۇ":"بىكار قىلىنغان"}</span></div>
        <div class="admin-staff-meta">قوشۇلغان ۋاقتى ${esc(dateText(row.created_at))} · ID ${esc(shortBookStaffUserId(row.user_id))}</div>
        <div class="admin-staff-actions">
          <button type="button" class="${active?"admin-secondary":"admin-primary"}" data-staff-toggle="${esc(row.user_id)}" data-staff-active="${active?"0":"1"}">${active?"توختىتىش":"قايتا قوزغىتىش"}</button>
          ${active?"":`<button type="button" class="admin-danger" data-staff-delete="${esc(row.user_id)}">ئۆچۈرۈش</button>`}
        </div>
      </div>
    </article>`;
  }).join("");
}
async function loadBookStaffAccounts(opts){
  const quiet=!!(opts&&opts.quiet);
  const statusEl=$("#bookStaffStatus");
  if(!db){
    bookStaffAccounts=[];
    renderBookStaffAccounts();
    status(statusEl,"ساندان تېخى ئۇلانمىدى.","warn");
    return false;
  }
  if(!quiet)status(statusEl,"كىتاب قوشۇش خادىملىرى يۈكلىنىۋاتىدۇ...");
  try{
    const staffResult=await db.from("book_staff_users")
      .select("*")
      .order("created_at",{ascending:false});
    if(staffResult.error){
      bookStaffAccounts=[];
      renderBookStaffAccounts();
      status(statusEl,formatBookStaffError(staffResult.error),"error");
      return false;
    }
    const rows=(staffResult.data||[]).filter(r=>!r.deleted_at);
    const ids=rows.map(r=>r.user_id).filter(Boolean);
    let profiles=[];
    if(ids.length){
      const profileResult=await db.from("profiles").select(BOOK_STAFF_PROFILE_SELECT).in("id",ids);
      if(profileResult.error){
        bookStaffAccounts=[];
        renderBookStaffAccounts();
        status(statusEl,formatBookStaffError(profileResult.error),"error");
        return false;
      }
      profiles=profileResult.data||[];
    }
    const byId=new Map(profiles.map(p=>[p.id,p]));
    bookStaffAccounts=rows.map(row=>{
      const profile=byId.get(row.user_id)||{};
      return {
        user_id:row.user_id,
        active:row.active,
        created_at:row.created_at,
        created_by:row.created_by,
        email:profile.email||"",
        full_name:profile.full_name||""
      };
    });
    renderBookStaffAccounts();
    if(!quiet)status(statusEl,bookStaffAccounts.length?`خادىم سانى: ${bookStaffAccounts.length}`:"كىتاب قوشۇش خادىمى يوق.","ok");
    return true;
  }catch(err){
    bookStaffAccounts=[];
    renderBookStaffAccounts();
    status(statusEl,formatBookStaffError(err),"error");
    return false;
  }
}
async function addBookStaffAccount(){
  if(bookStaffBusy)return;
  if(!db){
    status($("#bookStaffStatus"),"ساندان تېخى ئۇلانمىدى.","error");
    return;
  }
  const email=normalizeBookStaffEmail($("#bookStaffEmail")&&$("#bookStaffEmail").value);
  if(!email||email.indexOf("@")<0){
    status($("#bookStaffStatus"),"ئىناۋەتلىك ئېلخەت كىرگۈزۈڭ.","error");
    return;
  }
  if(!confirm("بۇ ئېلخەتنى كىتاب قوشۇش خادىمى قىلامسىز؟\nبۇ پەقەت چەكلىك خادىم ھوقۇقى بېرىدۇ، تولۇق باشقۇرغۇچى قىلمايدۇ.\nخادىم ئاۋۋال شۇ ئېلخەت بىلەن تىزىملاتقان بولۇشى كېرەك."))return;
  bookStaffBusy=true;
  const addBtn=$("#bookStaffAddBtn");
  if(addBtn)addBtn.disabled=true;
  status($("#bookStaffStatus"),"خادىم قوشۇلىۋاتىدۇ...");
  try{
    const {error}=await db.rpc("add_kutadgu_book_staff",{p_email:email});
    if(error){
      status($("#bookStaffStatus"),formatBookStaffError(error),"error");
      return;
    }
    if($("#bookStaffEmail"))$("#bookStaffEmail").value="";
    const refreshed=await loadBookStaffAccounts({quiet:true});
    if(refreshed)status($("#bookStaffStatus"),"خادىم قوشۇلدى. تولۇق باشقۇرغۇچى قىلىنمىدى.","ok");
  }catch(err){
    status($("#bookStaffStatus"),formatBookStaffError(err),"error");
  }finally{
    bookStaffBusy=false;
    if(addBtn)addBtn.disabled=false;
  }
}
async function setBookStaffActive(userId,active){
  const id=String(userId||"").trim();
  if(!id||bookStaffBusy)return;
  if(!db){
    status($("#bookStaffStatus"),"ساندان تېخى ئۇلانمىدى.","error");
    return;
  }
  const enable=!!active;
  const confirmed=enable
    ?confirm("بۇ خادىمنى قايتا قوزغىتامسىز؟ كىتاب قوشۇش ھوقۇقى قايتىدۇ.")
    :confirm("بۇ خادىمنى توختىتامسىز؟ كىتاب قوشۇش ھوقۇقى توختايدۇ.");
  if(!confirmed)return;
  bookStaffBusy=true;
  status($("#bookStaffStatus"),enable?"قايتا قوزغىتىلىۋاتىدۇ...":"توختىتىلىۋاتىدۇ...");
  try{
    const {error}=await db.rpc("set_kutadgu_book_staff_active",{p_user_id:id,p_active:enable});
    if(error){
      status($("#bookStaffStatus"),formatBookStaffError(error),"error");
      return;
    }
    const refreshed=await loadBookStaffAccounts({quiet:true});
    if(refreshed)status($("#bookStaffStatus"),enable?"خادىم قايتا قوزغىتىلدى.":"خادىم توختىتىلدى.","ok");
  }catch(err){
    status($("#bookStaffStatus"),formatBookStaffError(err),"error");
  }finally{
    bookStaffBusy=false;
  }
}
async function deleteBookStaffAccount(userId){
  const id=String(userId||"").trim();
  if(!id||bookStaffBusy)return;
  if(!db){
    status($("#bookStaffStatus"),"ساندان تېخى ئۇلانمىدى.","error");
    return;
  }
  if(!confirm("راستتىنلا ئۆچۈرەمسىز؟\nبۇ خادىم تىزىمدىن مەڭگۈلۈك ئۆچىدۇ، خادىم سۈپىتىدە قايتا كىرەلمەيدۇ. ئۇ قوشقان كىتابلاردا ئىسمى تارىخ سۈپىتىدە قالىدۇ."))return;
  bookStaffBusy=true;
  status($("#bookStaffStatus"),"ئۆچۈرۈلۈۋاتىدۇ...");
  try{
    const {error}=await db.rpc("delete_kutadgu_book_staff",{p_user_id:id});
    if(error){
      status($("#bookStaffStatus"),formatBookStaffError(error),"error");
      return;
    }
    const refreshed=await loadBookStaffAccounts({quiet:true});
    if(refreshed)status($("#bookStaffStatus"),"خادىم ئۆچۈرۈلدى.","ok");
  }catch(err){
    status($("#bookStaffStatus"),formatBookStaffError(err),"error");
  }finally{
    bookStaffBusy=false;
  }
}
function bindBookStaffUi(){
  const form=$("#bookStaffAddForm");
  if(form&&form.dataset.bound!=="1"){
    form.dataset.bound="1";
    form.addEventListener("submit",e=>{
      e.preventDefault();
      addBookStaffAccount();
    });
    form.addEventListener("reset",()=>status($("#bookStaffStatus"),""));
  }
  const host=$("#bookStaffList");
  if(!host||host.dataset.bound==="1")return;
  host.dataset.bound="1";
  host.addEventListener("click",e=>{
    const del=e.target.closest("[data-staff-delete]");
    if(del){deleteBookStaffAccount(del.getAttribute("data-staff-delete"));return}
    const btn=e.target.closest("[data-staff-toggle]");
    if(!btn)return;
    setBookStaffActive(btn.getAttribute("data-staff-toggle"),btn.getAttribute("data-staff-active")==="1");
  });
}

function memberDirectoryInput(){
  const status=$("#memberStatusFilter")?.value||"all";
  const cart=$("#memberCartFilter")?.value||"all";
  return {
    query:String($("#memberSearch")?.value||"").trim().slice(0,80),
    status:status==="suspended"||status==="active"?status:"all",
    cart:cart==="with_items"?"with_items":"all"
  };
}
function memberDirectoryContext(page){
  return {...memberDirectoryInput(),page:Number.isInteger(page)?page:0};
}
function memberSurfaceOpen(){
  const dash=$("#dashboardPanel");
  const lock=$("#idleLockPanel");
  if(!dash||dash.hidden)return false;
  if(lock&&!lock.hidden)return false;
  return true;
}
function readTokenAal(token){
  try{
    const part=String(token||"").split(".")[1]||"";
    if(!part)return "";
    const json=JSON.parse(atob(part.replace(/-/g,"+").replace(/_/g,"/")));
    return String(json&&json.aal||"");
  }catch(err){
    return "";
  }
}
async function readMemberAdmin(){
  if(!db||!db.auth||typeof db.auth.getSession!=="function")return {id:user&&user.id||"",aal:""};
  try{
    const {data}=await db.auth.getSession();
    const session=data&&data.session;
    if(!session)return {id:"",aal:""};
    return {id:session.user&&session.user.id||"",aal:readTokenAal(session.access_token)};
  }catch(err){
    return {id:"",aal:""};
  }
}
function setMemberNotice(text,retryContext){
  const notice=$("#adminMemberNotice");
  if(!notice)return;
  notice.replaceChildren();
  if(!text){notice.hidden=true;return}
  notice.hidden=false;
  const line=document.createElement("span");
  line.textContent=text;
  notice.appendChild(line);
  if(retryContext){
    const button=document.createElement("button");
    button.type="button";
    button.id="memberDirectoryRetry";
    button.textContent="قايتا سىناش";
    button.addEventListener("click",()=>loadMembers({context:retryContext}));
    notice.appendChild(document.createTextNode(" "));
    notice.appendChild(button);
  }
}
function resetMemberDirectoryStats(){
  const membersEl=$("#statMembers");
  const visitsEl=$("#statVisits");
  const ordersEl=$("#statOrders");
  const revenueEl=$("#statRevenue");
  if(membersEl)membersEl.textContent="0";
  if(visitsEl)visitsEl.textContent="0";
  if(ordersEl)ordersEl.textContent="0";
  if(revenueEl)revenueEl.textContent="0 ₺";
}
function clearMemberPrivate(){
  memberDirectoryGeneration+=1;
  memberDirectoryCommitted=null;
  memberDirectoryFailed=null;
  members=[];
  memberStats=null;
  profileById=new Map();
  const host=$("#adminMemberList");
  if(host)host.replaceChildren();
  const pager=$("#adminMemberPager");
  if(pager){pager.hidden=true;pager.replaceChildren()}
  setMemberNotice("");
  resetMemberDirectoryStats();
  if(window.KutadguAdminMemberCart&&typeof window.KutadguAdminMemberCart.syncList==="function")window.KutadguAdminMemberCart.syncList([]);
  resetCartShareAdmin();
  announceMembers();
}
function discardUnownedMemberDirectory(admin){
  const committed=memberDirectoryCommitted;
  const owned=!!(admin&&committed&&committed.adminId===admin.id&&committed.aal==="aal2"&&admin.aal==="aal2");
  if(owned)return true;
  memberDirectoryCommitted=null;
  memberDirectoryFailed=null;
  members=[];
  memberStats=null;
  if(committed){
    profileById=new Map();
    resetMemberDirectoryStats();
  }
  const host=$("#adminMemberList");
  if(host)host.replaceChildren();
  const pager=$("#adminMemberPager");
  if(pager){pager.hidden=true;pager.replaceChildren()}
  setMemberNotice("");
  if(window.KutadguAdminMemberCart&&typeof window.KutadguAdminMemberCart.syncList==="function")window.KutadguAdminMemberCart.syncList([]);
  announceMembers();
  return false;
}
async function finishMemberDirectoryAuth(generation,before){
  if(generation!==memberDirectoryGeneration)return {ok:false,stale:true};
  const after=await readMemberAdmin();
  if(generation!==memberDirectoryGeneration)return {ok:false,stale:true};
  if(!memberSurfaceOpen()||!after.id||after.id!==before.id||after.aal!=="aal2")return {ok:false,reason:"auth",after};
  return {ok:true,after};
}
function rejectMemberDirectoryAuth(context,after){
  clearMemberPrivate();
  if(!after||after.aal!=="aal2")showMemberFailure(context,"بۇ مەشغۇلات ئۈچۈن 2-باسقۇچلۇق دەلىللەش (AAL2) كېرەك. قايتا كىرىپ قايتا سىناڭ.");
}
function keepOwnedDirectoryFailure(admin,context,message){
  discardUnownedMemberDirectory(admin);
  showMemberFailure(context,message);
}
function applyMemberDirectoryStats(stats){
  if(!stats)return;
  memberStats={
    members:Number(stats.members)||0,
    visits:Number(stats.visits)||0,
    orders:Number(stats.orders)||0,
    revenue:Number(stats.revenue)||0
  };
  const membersEl=$("#statMembers");
  const visitsEl=$("#statVisits");
  const ordersEl=$("#statOrders");
  const revenueEl=$("#statRevenue");
  if(membersEl)membersEl.textContent=String(memberStats.members);
  if(visitsEl)visitsEl.textContent=memberStats.visits.toLocaleString("tr-TR");
  if(ordersEl)ordersEl.textContent=String(memberStats.orders);
  if(revenueEl)revenueEl.textContent=money(memberStats.revenue);
}
function showMemberFailure(context,message){
  memberDirectoryFailed=context;
  const text=message||"يېڭى ئوقۇش مەغلۇپ بولدى. كۆرۈنۈپ تۇرغان تىزىملىك ئالدىنقى نەتىجە.";
  const host=$("#adminMemberList");
  if(!memberDirectoryCommitted){
    if(host){
      host.replaceChildren();
      const empty=document.createElement("div");
      empty.className="admin-empty";
      empty.textContent=text;
      const button=document.createElement("button");
      button.type="button";
      button.id="memberDirectoryRetry";
      button.textContent="قايتا سىناش";
      button.addEventListener("click",()=>loadMembers({context}));
      host.appendChild(empty);
      host.appendChild(button);
    }
    const pager=$("#adminMemberPager");
    if(pager){pager.hidden=true;pager.replaceChildren()}
    setMemberNotice("");
    announceMembers();
    return;
  }
  setMemberNotice(text,context);
}
async function loadMembers(request){
  const host=$("#adminMemberList");
  const opts=request||{};
  const context=opts.context||memberDirectoryContext(memberDirectoryCommitted?memberDirectoryCommitted.page:0);
  const generation=++memberDirectoryGeneration;
  const before=await readMemberAdmin();
  if(generation!==memberDirectoryGeneration)return {ok:false,stale:true};
  if(!memberSurfaceOpen()){
    clearMemberPrivate();
    return {ok:false,reason:"closed"};
  }
  if(!before.id||before.aal!=="aal2"){
    clearMemberPrivate();
    showMemberFailure(context,"بۇ مەشغۇلات ئۈچۈن 2-باسقۇچلۇق دەلىللەش (AAL2) كېرەك. قايتا كىرىپ قايتا سىناڭ.");
    memberDirectoryCommitted=null;
    return {ok:false,reason:"aal"};
  }
  if(!db||typeof db.rpc!=="function"){
    showMemberFailure(context,"خېرىدارلارنى ئوقۇش مەغلۇپ بولدى.");
    return {ok:false,reason:"no_db"};
  }
  if(!opts.silent&&!memberDirectoryCommitted&&host)host.innerHTML='<div class="admin-empty">خېرىدارلار يۈكلىنىۋاتىدۇ...</div>';
  if(!opts.silent&&!memberDirectoryCommitted)announceMembers();
  if(!opts.silent&&memberDirectoryCommitted)setMemberNotice("خېرىدارلار يۈكلىنىۋاتىدۇ...");
  let result;
  try{
    result=await db.rpc("admin_member_directory_page",{
      p_query:context.query,
      p_status:context.status,
      p_cart:context.cart,
      p_page:context.page
    });
  }catch(err){
    const auth=await finishMemberDirectoryAuth(generation,before);
    if(!auth.ok){
      if(auth.stale)return {ok:false,stale:true};
      rejectMemberDirectoryAuth(context,auth.after);
      return {ok:false,reason:"auth",error:err};
    }
    keepOwnedDirectoryFailure(auth.after,context,"خېرىدارلارنى ئوقۇش مەغلۇپ بولدى.");
    return {ok:false,error:err};
  }
  const auth=await finishMemberDirectoryAuth(generation,before);
  if(!auth.ok){
    if(auth.stale)return {ok:false,stale:true};
    rejectMemberDirectoryAuth(context,auth.after);
    return {ok:false,reason:"auth"};
  }
  const after=auth.after;
  if(!result||result.error){
    const code=String(result&&result.error&&result.error.code||"");
    const blob=String(result&&result.error&&(result.error.message||result.error.details||result.error.hint)||"");
    if(code==="42501"||/42501|aal2|permission denied|admin permission/i.test(blob)){
      clearMemberPrivate();
      showMemberFailure(context,"بۇ مەشغۇلات ئۈچۈن 2-باسقۇچلۇق دەلىللەش (AAL2) كېرەك. قايتا كىرىپ قايتا سىناڭ.");
      memberDirectoryCommitted=null;
      return {ok:false,reason:"denied"};
    }
    keepOwnedDirectoryFailure(after,context);
    return {ok:false,error:result&&result.error};
  }
  const payload=result.data&&typeof result.data==="string"?JSON.parse(result.data):result.data;
  const total=Number(payload&&payload.total)||0;
  const rows=payload&&Array.isArray(payload.rows)?payload.rows:[];
  const maxPage=Math.max(0,Math.ceil(total/MEMBER_PAGE_SIZE)-1);
  if(context.page>maxPage){
    return loadMembers({context:{...context,page:maxPage},silent:opts.silent});
  }
  memberDirectoryCommitted={...context,total,rows,adminId:after.id,aal:after.aal};
  memberDirectoryFailed=null;
  members=rows.map(row=>({...row}));
  rows.forEach(row=>{if(row&&row.id)profileById.set(row.id,{id:row.id,full_name:row.full_name,email:row.email})});
  applyMemberDirectoryStats(payload&&payload.stats);
  setMemberNotice("");
  cartShareAdmin.loaded=false;
  cartShareAdmin.error=false;
  cartShareAdmin.grants=new Map();
  cartShareAdmin.pendingKey="";
  cartShareAdmin.writeOp=0;
  cartShareAdmin.pageGeneration=generation;
  renderMembers();
  loadCartShareState(rows.map(row=>row&&row.id).filter(Boolean),generation,after);
  return {ok:true,total};
}
const COUNTED_ORDER_STATUSES=new Set(["confirmed","processing","shipped","completed"]);
function orderStatusKey(order){
  return String(order?.status||"").trim().toLowerCase();
}
function countsTowardOrderStats(order){
  return COUNTED_ORDER_STATUSES.has(orderStatusKey(order));
}
function orderStatsCount(list){
  return (list||[]).filter(countsTowardOrderStats).length;
}
function orderStatsRevenue(list){
  return (list||[]).filter(countsTowardOrderStats).reduce((sum,o)=>sum+(Number(o.total)||0),0);
}
function renderMemberStats(){
  const memberIds=new Set(members.map(m=>m.id));
  const customerOrders=orders.filter(o=>memberIds.has(o.user_id));
  $("#statMembers").textContent=members.length;
  $("#statVisits").textContent=members.reduce((sum,m)=>sum+(Number(m.visit_count)||0),0).toLocaleString("tr-TR");
  $("#statOrders").textContent=orderStatsCount(customerOrders);
  $("#statRevenue").textContent=money(orderStatsRevenue(customerOrders));
}
function memberOrderSummary(memberId){
  const list=orders.filter(o=>o.user_id===memberId);
  return {
    count:orderStatsCount(list),
    total:orderStatsRevenue(list)
  };
}
let cartShareWriteSeq=0;
let cartShareReadSeq=0;
let cartShareAdmin={
  pageGeneration:0,
  loaded:false,
  error:false,
  globalEnabled:false,
  selfId:"",
  selfGranted:false,
  selfEligible:false,
  grants:new Map(),
  pendingKey:"",
  writeOp:0,
  readOp:0
};
function resetCartShareAdmin(){
  cartShareAdmin={
    pageGeneration:0,
    loaded:false,
    error:false,
    globalEnabled:false,
    selfId:"",
    selfGranted:false,
    selfEligible:false,
    grants:new Map(),
    pendingKey:"",
    writeOp:0,
    readOp:0
  };
  renderCartShareControls();
}
function cartShareSavedLabel(granted){
  return granted?"ساقلانغان ئالاھىدە ئىجازەت: ئوچۇق":"ساقلانغان ئالاھىدە ئىجازەت: تاقاق";
}
function renderCartShareControls(){
  const status=$("#cartShareStatus");
  const button=$("#cartShareGlobal");
  const self=$("#cartShareSelf");
  if(!status||!button||!self)return;
  const state=cartShareAdmin;
  button.disabled=!state.loaded||!!state.error||!!state.pendingKey;
  button.setAttribute("aria-pressed",state.globalEnabled?"true":"false");
  button.textContent=state.globalEnabled?"بارلىق ئەزالارغا سېۋەت ئۇلانمىسىنى تاقاش":"بارلىق ئەزالارغا سېۋەت ئۇلانمىسىنى ئېچىش";
  if(!state.loaded&&!state.error)status.textContent="سېۋەت ئۇلانمىسى ئىجازىتى يۈكلىنىۋاتىدۇ...";
  else if(state.error)status.textContent="سېۋەت ئۇلانمىسى ئىجازىتىنى ئوقۇيالمىدۇق. قايتا سىناڭ.";
  else if(state.globalEnabled)status.textContent="ئومۇمىي ئىجازەت ئوچۇق. ھازىر ۋە كېيىن قوشۇلىدىغان نورمال ئەزالار سېۋەت ئۇلانمىسى ياسىيالايدۇ. توختىتىلغان ھېساب ۋە مېھمانلار ياسىيالمايدۇ. ساقلانغان ئالاھىدە ئىجازەتلەر ئۆزگەرمەيدۇ.";
  else status.textContent="ئومۇمىي ئىجازەت تاقاق. پەقەت ئايرىم ئېچىلغان نورمال ئەزالار سېۋەت ئۇلانمىسى ياسىيالايدۇ.";
  self.replaceChildren();
  if(!state.loaded||state.error){
    if(state.error){
      const retry=document.createElement("button");
      retry.type="button";
      retry.id="cartShareRetry";
      retry.textContent="قايتا سىناش";
      retry.addEventListener("click",()=>{retryCartShareState()});
      self.appendChild(retry);
    }
    return;
  }
  if(state.globalEnabled){
    const saved=document.createElement("p");
    saved.className="admin-member-share-saved";
    const extra=state.selfEligible?"":" بۇ ھېساب نورمال ئەمەس، ئومۇمىي ئىجازەتمۇ ئۇنى ئاچمايدۇ.";
    saved.textContent="مېنىڭ ھېسابىم: "+cartShareSavedLabel(state.selfGranted)+extra;
    self.appendChild(saved);
    return;
  }
  if(!state.selfEligible){
    const note=document.createElement("p");
    note.className="admin-member-share-saved";
    note.textContent="بۇ ھېساب نورمال ئەمەس. ساقلانغان ئىجازەت سېۋەت ئۇلانمىسى ياساشقا يەتمەيدۇ.";
    self.appendChild(note);
  }
  const mine=document.createElement("button");
  mine.type="button";
  mine.id="cartShareSelfToggle";
  mine.setAttribute("aria-pressed",state.selfGranted?"true":"false");
  mine.disabled=!!state.pendingKey;
  mine.textContent=state.pendingKey==="self"?"ساقلاۋاتىدۇ...":("مېنىڭ ھېسابىمغا سېۋەت ئۇلانمىسى: "+(state.selfGranted?"تاقاش":"ئېچىش"));
  mine.addEventListener("click",()=>{setCartShareGrant(state.selfId,!state.selfGranted,"self")});
  self.appendChild(mine);
}
function cartShareRowControl(member){
  const state=cartShareAdmin;
  if(state.error)return `<span class="admin-member-share-saved">سېۋەت ئۇلانمىسى ئوقۇلمىدى</span>`;
  if(!state.loaded)return `<span class="admin-member-share-saved">سېۋەت ئۇلانمىسى يۈكلىنىۋاتىدۇ</span>`;
  const granted=state.grants.get(member.id)===true;
  if(state.globalEnabled)return `<span class="admin-member-share-saved">${esc(cartShareSavedLabel(granted))}</span>`;
  const pending=state.pendingKey===member.id;
  const label=pending?"ساقلاۋاتىدۇ...":(granted?"سېۋەت ئۇلانمىسى: تاقاش":"سېۋەت ئۇلانمىسى: ئېچىش");
  return `<button type="button" data-cart-share="${esc(member.id)}" data-next-granted="${granted?"0":"1"}" aria-pressed="${granted?"true":"false"}"${pending||state.pendingKey?" disabled":""}>${esc(label)}</button>`;
}
function cartSharePayload(result){
  const data=result&&result.data;
  if(typeof data==="string"){
    try{return JSON.parse(data)}catch(err){return null}
  }
  return data&&typeof data==="object"?data:null;
}
async function loadCartShareState(ids,generation,before){
  const readOp=++cartShareReadSeq;
  cartShareAdmin.readOp=readOp;
  cartShareAdmin.writeOp=0;
  cartShareAdmin.pageGeneration=generation;
  cartShareAdmin.loaded=false;
  cartShareAdmin.error=false;
  cartShareAdmin.pendingKey="";
  cartShareAdmin.grants=new Map();
  renderCartShareControls();
  if(!db||typeof db.rpc!=="function"||!before||!before.id||before.aal!=="aal2"){
    if(cartShareAdmin.readOp!==readOp)return;
    cartShareAdmin.error=true;
    renderCartShareControls();
    renderMembers();
    return;
  }
  let result;
  try{
    result=await db.rpc("admin_cart_share_state",{p_user_ids:(ids||[]).slice(0,20)});
  }catch(err){
    result={error:err};
  }
  if(cartShareAdmin.readOp!==readOp||generation!==memberDirectoryGeneration)return;
  const after=await readMemberAdmin();
  if(cartShareAdmin.readOp!==readOp||generation!==memberDirectoryGeneration)return;
  if(!memberSurfaceOpen()||!after.id||after.id!==before.id||after.aal!=="aal2"){
    if(cartShareAdmin.readOp===readOp)resetCartShareAdmin();
    return;
  }
  const payload=cartSharePayload(result);
  const grantsOk=payload&&Array.isArray(payload.grants);
  if(cartShareAdmin.readOp!==readOp||generation!==memberDirectoryGeneration)return;
  if(!result||result.error||!payload||typeof payload.global_enabled!=="boolean"||String(payload.self_id||"")!==after.id||!grantsOk){
    cartShareAdmin.error=true;
    cartShareAdmin.loaded=false;
    cartShareAdmin.pendingKey="";
    cartShareAdmin.writeOp=0;
    renderCartShareControls();
    renderMembers();
    return;
  }
  const grants=new Map();
  payload.grants.forEach(row=>{if(row&&row.id)grants.set(String(row.id),row.granted===true)});
  if(cartShareAdmin.readOp!==readOp||generation!==memberDirectoryGeneration)return;
  cartShareAdmin={
    pageGeneration:generation,
    loaded:true,
    error:false,
    globalEnabled:payload.global_enabled===true,
    selfId:String(payload.self_id),
    selfGranted:payload.self_granted===true,
    selfEligible:payload.self_eligible===true,
    grants,
    pendingKey:"",
    writeOp:0,
    readOp
  };
  renderCartShareControls();
  renderMembers();
}
function retryCartShareState(){
  const generation=memberDirectoryGeneration;
  const ids=(members||[]).map(member=>member&&member.id).filter(Boolean);
  readMemberAdmin().then(before=>{
    if(generation!==memberDirectoryGeneration||!before.id||before.aal!=="aal2")return;
    loadCartShareState(ids,generation,before);
  }).catch(()=>{});
}
function cartShareWriteCurrent(op,key){
  return cartShareAdmin.writeOp===op&&cartShareAdmin.pendingKey===key;
}
async function reloadCartShareAfterWrite(op,key,generation,admin){
  if(!cartShareWriteCurrent(op,key)||generation!==memberDirectoryGeneration)return;
  const ids=(members||[]).map(member=>member&&member.id).filter(Boolean);
  const status=$("#cartShareStatus");
  if(status)status.textContent="سېۋەت ئۇلانمىسى ئىجازىتى ساقلانمىدى. قايتا سىناڭ.";
  await loadCartShareState(ids,generation,admin);
  if(cartShareAdmin.error){
    const failed=$("#cartShareStatus");
    if(failed)failed.textContent="سېۋەت ئۇلانمىسى ئىجازىتى ساقلانمىدى. قايتا سىناڭ.";
  }
}
async function setCartShareGlobal(nextEnabled){
  if(!cartShareAdmin.loaded||cartShareAdmin.error||cartShareAdmin.pendingKey)return;
  const op=++cartShareWriteSeq;
  cartShareAdmin.writeOp=op;
  cartShareAdmin.pendingKey="global";
  const generation=memberDirectoryGeneration;
  const expectedId=cartShareAdmin.selfId;
  renderCartShareControls();
  renderMembers();
  const before=await readMemberAdmin();
  if(!cartShareWriteCurrent(op,"global")||generation!==memberDirectoryGeneration)return;
  if(!before.id||before.id!==expectedId||before.aal!=="aal2"){
    if(cartShareWriteCurrent(op,"global")){
      resetCartShareAdmin();
      showMemberFailure(memberDirectoryCommitted||memberDirectoryContext(0),"بۇ مەشغۇلات ئۈچۈن 2-باسقۇچلۇق دەلىللەش (AAL2) كېرەك. قايتا كىرىپ قايتا سىناڭ.");
    }
    return;
  }
  let result;
  try{
    result=await db.rpc("admin_set_cart_share_global",{p_enabled:!!nextEnabled});
  }catch(err){
    result={error:err};
  }
  if(!cartShareWriteCurrent(op,"global")||generation!==memberDirectoryGeneration)return;
  const after=await readMemberAdmin();
  if(!cartShareWriteCurrent(op,"global")||generation!==memberDirectoryGeneration)return;
  if(!after.id||after.id!==before.id||after.aal!=="aal2"){
    if(cartShareWriteCurrent(op,"global"))resetCartShareAdmin();
    return;
  }
  const payload=cartSharePayload(result);
  if(!result||result.error||!payload||typeof payload.global_enabled!=="boolean"){
    await reloadCartShareAfterWrite(op,"global",generation,after);
    return;
  }
  if(!cartShareWriteCurrent(op,"global")||generation!==memberDirectoryGeneration)return;
  cartShareAdmin.globalEnabled=payload.global_enabled===true;
  cartShareAdmin.pendingKey="";
  cartShareAdmin.writeOp=0;
  renderCartShareControls();
  renderMembers();
}
async function setCartShareGrant(userId,nextGranted,pendingKey){
  const key=pendingKey||userId;
  if(!userId||!cartShareAdmin.loaded||cartShareAdmin.error||cartShareAdmin.pendingKey||cartShareAdmin.globalEnabled)return;
  const op=++cartShareWriteSeq;
  cartShareAdmin.writeOp=op;
  cartShareAdmin.pendingKey=key;
  const generation=memberDirectoryGeneration;
  const expectedId=cartShareAdmin.selfId;
  renderCartShareControls();
  renderMembers();
  const before=await readMemberAdmin();
  if(!cartShareWriteCurrent(op,key)||generation!==memberDirectoryGeneration)return;
  if(!before.id||before.id!==expectedId||before.aal!=="aal2"){
    if(cartShareWriteCurrent(op,key))resetCartShareAdmin();
    return;
  }
  if(key==="self"&&userId!==before.id){
    if(cartShareWriteCurrent(op,key)){
      cartShareAdmin.pendingKey="";
      cartShareAdmin.writeOp=0;
      renderCartShareControls();
      renderMembers();
    }
    return;
  }
  let result;
  try{
    result=await db.rpc("admin_set_cart_share_grant",{p_user_id:userId,p_granted:!!nextGranted});
  }catch(err){
    result={error:err};
  }
  if(!cartShareWriteCurrent(op,key)||generation!==memberDirectoryGeneration)return;
  const after=await readMemberAdmin();
  if(!cartShareWriteCurrent(op,key)||generation!==memberDirectoryGeneration)return;
  if(!after.id||after.id!==before.id||after.aal!=="aal2"){
    if(cartShareWriteCurrent(op,key))resetCartShareAdmin();
    return;
  }
  const payload=cartSharePayload(result);
  if(!result||result.error||!payload||String(payload.user_id||"")!==String(userId)||typeof payload.granted!=="boolean"){
    await reloadCartShareAfterWrite(op,key,generation,after);
    return;
  }
  if(!cartShareWriteCurrent(op,key)||generation!==memberDirectoryGeneration)return;
  if(key==="self")cartShareAdmin.selfGranted=payload.granted===true;
  cartShareAdmin.grants.set(String(userId),payload.granted===true);
  cartShareAdmin.pendingKey="";
  cartShareAdmin.writeOp=0;
  renderCartShareControls();
  renderMembers();
}
function lastVisitCountryText(code){
  const core=window.KutadguAnalyticsCore;
  if(!core||typeof core.countryLabel!=="function")return "نامەلۇم";
  const label=String(core.countryLabel(code)||"");
  if(!label||label==="نامەلۇم"||/^[A-Za-z]{2}$/.test(label))return "نامەلۇم";
  return label;
}
function lastVisitCountryLine(member){
  const country=lastVisitCountryText(member&&member.last_visit_country);
  const observed=member&&member.last_visit_observed_at?dateText(member.last_visit_observed_at):"";
  if(!observed||observed==="—")return "ئاخىرقى زىيارەت دۆلىتى: نامەلۇم";
  return `ئاخىرقى زىيارەت دۆلىتى: ${country} · ${observed}`;
}
function memberLastPageText(value){
  const helper=window.KutadguMemberPageLabel;
  if(!helper||typeof helper.memberPageLabel!=="function")return "نامەلۇم";
  return helper.memberPageLabel(value);
}
// Read-only notice for the new admin page (admin-new.html), which draws its own member list. It carries no country data.
function announceMembers(){
  try{
    const st=cartShareAdmin;
    const c=memberDirectoryCommitted;
    document.dispatchEvent(new CustomEvent("kutadgu:admin-members-rendered",{detail:{
      members:members.map(m=>{
        const sum=m.order_count==null?memberOrderSummary(m.id):{count:Number(m.order_count)||0,total:Number(m.order_total)||0};
        return {id:m.id,full_name:m.full_name,email:m.email,phone:m.phone,city:m.city,created_at:m.created_at,last_login_at:m.last_login_at,last_seen_at:m.last_seen_at,visit_count:m.visit_count,status:m.status,order_count:sum.count,order_total:sum.total};
      }),
      total:c?c.total:members.length,
      page:c?c.page:0,
      pageSize:MEMBER_PAGE_SIZE,
      share:{loaded:!!st.loaded,error:!!st.error,globalEnabled:!!st.globalEnabled,pendingKey:st.pendingKey||"",grants:[...st.grants].filter(e=>e[1]===true).map(e=>String(e[0]))}
    }}));
  }catch(err){}
}
function renderMembers(){
  const host=$("#adminMemberList");if(!host)return;
  renderCartShareControls();
  const filtered=members;
  if(!filtered.length){
    host.innerHTML='<div class="admin-empty">ماس خېرىدار تېپىلمىدى.</div>';
    renderMemberPager();
    announceMembers();
    if(window.KutadguAdminMemberCart&&typeof window.KutadguAdminMemberCart.syncList==="function")window.KutadguAdminMemberCart.syncList([]);
    return;
  }
  host.innerHTML=filtered.map(m=>{
    const summary=m.order_count==null?memberOrderSummary(m.id):{count:Number(m.order_count)||0,total:Number(m.order_total)||0},suspended=m.status==="suspended";
    const contact=[m.phone,m.country,m.city].filter(Boolean).join(" · ")||"قوشۇمچە ئالاقە ئۇچۇرى يوق";
    return `<article class="admin-member-row ${suspended?"is-suspended":""}">
      <div>
        <div class="admin-member-name">${esc(m.full_name||"ئىسمى كىرگۈزۈلمىگەن")}</div>
        <div class="admin-member-email">${esc(m.email||"—")}</div>
        <div class="admin-member-contact">${esc(contact)}</div>
      </div>
      <div class="admin-member-metrics">
        <div class="admin-member-metric"><span>تىزىملاتقان</span><strong>${dateText(m.created_at)}</strong></div>
        <div class="admin-member-metric"><span>ئاخىرقى كىرىش</span><strong>${dateText(m.last_login_at)}</strong></div>
        <div class="admin-member-metric"><span>ئاخىرقى زىيارەت</span><strong>${dateText(m.last_seen_at)}</strong></div>
        <div class="admin-member-metric"><span>زىيارەت / زاكاز</span><strong>${Number(m.visit_count)||0} / ${summary.count} · ${money(summary.total)}</strong></div>
      </div>
      <div class="admin-member-side">
        <span class="admin-member-badge ${suspended?"is-suspended":""}">${suspended?"⛔ توختىتىلغان":"✅ نورمال"}</span>
        <button type="button" data-member-cart="${esc(m.id)}">سېۋەتنى كۆرۈش</button>
        ${cartShareRowControl(m)}
        <button type="button" class="${suspended?"":"member-suspend"}" data-member-status="${esc(m.id)}" data-next-status="${suspended?"active":"suspended"}">${suspended?"♻️ قايتا ئېچىش":"⛔ توختىتىش"}</button>
      </div>
      <div class="admin-member-last-page">${esc(lastVisitCountryLine(m))}</div>
      <div class="admin-member-last-page">ئاخىرقى بەت: ${esc(memberLastPageText(m.last_page))}</div>
    </article>`;
  }).join("");
  host.querySelectorAll("[data-member-status]").forEach(btn=>btn.onclick=()=>toggleMemberStatus(btn.dataset.memberStatus,btn.dataset.nextStatus));
  host.querySelectorAll("[data-cart-share]").forEach(btn=>btn.addEventListener("click",()=>setCartShareGrant(btn.dataset.cartShare,btn.dataset.nextGranted==="1",btn.dataset.cartShare)));
  renderMemberPager();
  announceMembers();
  if(window.KutadguAdminMemberCart&&typeof window.KutadguAdminMemberCart.syncList==="function")window.KutadguAdminMemberCart.syncList(filtered.map(m=>m.id));
}
function renderMemberPager(){
  const host=$("#adminMemberPager");if(!host)return;
  const committed=memberDirectoryCommitted;
  if(!committed||!committed.total){host.hidden=true;host.innerHTML="";return}
  const pages=Math.max(1,Math.ceil(committed.total/MEMBER_PAGE_SIZE));
  host.hidden=false;
  host.innerHTML=`<button type="button" data-member-page="prev" ${committed.page<=0?"disabled":""}>ئالدىنقى</button>
    <span>بەت ${committed.page+1} / ${pages} · جەمئىي ${committed.total} ئەزا · ھەر بەتتە ${MEMBER_PAGE_SIZE}</span>
    <button type="button" data-member-page="next" ${committed.page>=pages-1?"disabled":""}>كېيىنكى</button>`;
  host.querySelector("[data-member-page='prev']").onclick=()=>{
    if(!memberDirectoryCommitted||memberDirectoryCommitted.page<=0)return;
    const current=memberDirectoryCommitted;
    loadMembers({context:{query:current.query,status:current.status,cart:current.cart,page:current.page-1}});
  };
  host.querySelector("[data-member-page='next']").onclick=()=>{
    if(!memberDirectoryCommitted)return;
    const current=memberDirectoryCommitted;
    const pagesNow=Math.max(1,Math.ceil(current.total/MEMBER_PAGE_SIZE));
    if(current.page>=pagesNow-1)return;
    loadMembers({context:{query:current.query,status:current.status,cart:current.cart,page:current.page+1}});
  };
}
async function toggleMemberStatus(memberId,nextStatus){
  const member=members.find(m=>m.id===memberId);if(!member)return;
  const label=nextStatus==="suspended"?"توختىتىش":"قايتا ئېچىش";
  if(!confirm(`${member.full_name||member.email||"بۇ خېرىدار"} ھېسابىنى ${label}نى جەزملەشتۈرەمسىز؟`))return;
  const {error}=await db.rpc("set_member_status",{member_id:memberId,new_status:nextStatus});
  if(error){alert("ھېساب ھالىتىنى ئۆزگەرتىش مەغلۇپ بولدى:\n"+uyError(error));return}
  const current=memberDirectoryCommitted;
  await loadMembers({context:current?{query:current.query,status:current.status,cart:current.cart,page:current.page}:memberDirectoryContext(0)});
}
function isAllowedOrderStatus(status){
  return ORDER_STATUS_SET.has(orderStatusKey({status}));
}
function orderStatusLabel(status){
  const key=orderStatusKey({status});
  return ORDER_STATUS_LABELS[key]||(key||"—");
}
function shouldConfirmOrderStatus(nextStatus){
  return orderStatusKey({status:nextStatus})==="cancelled";
}
function orderUpdateSucceeded(data,error){
  if(error)return false;
  const row=Array.isArray(data)?data[0]:data;
  return !!(row&&row.id);
}
function isAal2OrderUpdateError(error){
  const msg=String(error&&(error.message||error.details||error.hint||error.code)||"").toLowerCase();
  return String(error&&error.code||"")==="42501"||msg.includes("aal2")||msg.includes("row-level security")||msg.includes("permission denied")||msg.includes("42501");
}
function aal2RequiredOrderUpdateMessage(){
  return "بۇ مەشغۇلات ئۈچۈن 2-باسقۇچلۇق دەلىللەش (AAL2) كېرەك. قايتا كىرىپ قايتا سىناڭ.";
}
function aalUnknownOrderUpdateMessage(){
  return "2-باسقۇچلۇق دەلىللەش ھالىتىنى تەكشۈرگىلى بولمىدى. قايتا سىناڭ ياكى قايتا كىرىڭ.";
}
function orderUpdateEmptyMessage(){
  return "ئۆزگەرتىش يېزىلمىدى";
}
function isInsufficientStockError(error){
  const blob=String(error&&(error.message||error.details||error.hint||error.code)||"");
  return /insufficient_stock/i.test(blob);
}
function insufficientStockOrderUpdateMessage(){
  return "ئامبار سانى يەتمىدى. زاكاز ھالىتى ئۆزگەرتىلمىدى، ئامبار سانىمۇ ئۆزگەرمىدى.";
}
function isBookHasCommittedStockError(error){
  const blob=String(error&&(error.message||error.details||error.hint||error.code)||"");
  return /book_has_committed_stock/i.test(blob);
}
function isOrderStockCommitted(order){
  if(order&&typeof order.stock_committed==="boolean")return order.stock_committed===true;
  return COUNTED_ORDER_STATUSES.has(orderStatusKey(order));
}
function orderStockCommittedLabel(order){
  return isOrderStockCommitted(order)?"ئامبار تۇتۇلدى":"ئامبار تۇتۇلمىدى";
}
function formatOrderUpdateError(error){
  if(isAal2OrderUpdateError(error))return aal2RequiredOrderUpdateMessage();
  if(isInsufficientStockError(error))return insufficientStockOrderUpdateMessage();
  if(!error)return orderUpdateEmptyMessage();
  return "زاكاز ھالىتىنى ئۆزگەرتىش مەغلۇپ بولدى"+(error.message?":\n"+uyError(error):".");
}
function normalizeAdminAal(level){
  return String(level==null?"":level).trim().toLowerCase();
}
function isAdminAal2(level){
  return normalizeAdminAal(level)==="aal2";
}
function isBelowAal2(level){
  return normalizeAdminAal(level)==="aal1";
}
function knownAdminAal(level){
  if(isAdminAal2(level))return "aal2";
  if(isBelowAal2(level))return "aal1";
  return "";
}
function readAdminAalFromInspect(inspect){
  return knownAdminAal(inspect&&inspect.assurance&&inspect.assurance.currentLevel);
}
function readAdminAalFromMfaResult(res){
  if(!res||res.error||!res.data)return "";
  return knownAdminAal(res.data.currentLevel);
}
function resolveAdminOrderAal(inspectAal,fallbackAal){
  return knownAdminAal(inspectAal)||knownAdminAal(fallbackAal);
}
function decideAdminOrderStatusUpdate(aal){
  if(isAdminAal2(aal))return {allowUpdate:true,reason:"aal2"};
  if(isBelowAal2(aal))return {allowUpdate:false,reason:"aal2_required",message:aal2RequiredOrderUpdateMessage()};
  return {allowUpdate:false,reason:"aal_unknown",message:aalUnknownOrderUpdateMessage()};
}
function orderBelongsToStatusFilter(order,filter){
  const status=String(filter||"all");
  if(status==="all")return true;
  return isAllowedOrderStatus(status)&&orderStatusKey(order)===status;
}
function parseOrderItems(raw){
  let items=raw;
  if(typeof items==="string"){
    try{items=JSON.parse(items)}catch(err){return []}
  }
  if(!Array.isArray(items))return [];
  return items.map(item=>{
    if(!item||typeof item!=="object")return {title:"كىتاب",author:"",qty:1,price:null,line_total:null};
    const qty=Number(item.qty);
    const price=item.price==null||item.price===""?null:Number(item.price);
    let line=item.line_total==null||item.line_total===""?null:Number(item.line_total);
    if(line==null&&price!=null&&Number.isFinite(price)&&Number.isFinite(qty))line=price*qty;
    return {
      kind:item.kind==="set"?"set":"book",
      title:item.title||item.book_id||"كىتاب",
      author:item.author||"",
      qty:Number.isFinite(qty)&&qty>0?qty:1,
      physical_qty:Number.isFinite(Number(item.physical_qty))?Number(item.physical_qty):null,
      components:Array.isArray(item.components)?item.components.map(component=>({
        book_id:component&&component.book_id,
        title:component&&component.title||component&&component.book_id||"كىتاب",
        qty:Number(component&&component.qty)||1
      })):[],
      price:Number.isFinite(price)?price:null,
      line_total:Number.isFinite(line)?line:null
    };
  });
}
async function hydrateOrderMemberProfiles(rows){
  const ids=[...new Set((rows||[]).map(order=>order&&order.user_id).filter(Boolean))].filter(id=>!profileById.has(id));
  if(!ids.length||!db||typeof db.from!=="function")return;
  const generation=memberDirectoryGeneration;
  const cache=profileById;
  if(!memberSurfaceOpen())return;
  const before=await readMemberAdmin();
  if(generation!==memberDirectoryGeneration||cache!==profileById||!memberSurfaceOpen())return;
  if(!before.id||before.aal!=="aal2")return;
  try{
    const result=await db.from("profiles").select("id,full_name,email").in("id",ids);
    if(generation!==memberDirectoryGeneration||cache!==profileById||!memberSurfaceOpen())return;
    const after=await readMemberAdmin();
    if(generation!==memberDirectoryGeneration||cache!==profileById||!memberSurfaceOpen())return;
    if(!after.id||after.id!==before.id||after.aal!=="aal2")return;
    if(!result||result.error||!Array.isArray(result.data))return;
    if(cache!==profileById)return;
    result.data.forEach(row=>{if(row&&row.id)cache.set(row.id,row)});
  }catch(err){}
}
function bindMemberDirectory(){
  if(document.body&&document.body.dataset.memberDirectoryBound==="1")return;
  if(document.body)document.body.dataset.memberDirectoryBound="1";
  let memberSearchTimer=0;
  const search=$("#memberSearch");
  if(search)search.addEventListener("input",()=>{
    clearTimeout(memberSearchTimer);
    memberSearchTimer=setTimeout(()=>loadMembers({context:memberDirectoryContext(0)}),250);
  });
  const reload=$("#reloadMembers");
  if(reload)reload.onclick=()=>{
    const input=memberDirectoryInput();
    const current=memberDirectoryCommitted;
    const same=current&&current.query===input.query&&current.status===input.status&&current.cart===input.cart;
    loadMembers({context:{...input,page:same?current.page:0}});
  };
  ["memberStatusFilter","memberCartFilter"].forEach(id=>{
    const el=$("#"+id);
    if(el)el.addEventListener("change",()=>loadMembers({context:memberDirectoryContext(0)}));
  });
  const cartShareGlobal=$("#cartShareGlobal");
  if(cartShareGlobal)cartShareGlobal.addEventListener("click",()=>{
    if(!cartShareAdmin.loaded||cartShareAdmin.pendingKey)return;
    setCartShareGlobal(!cartShareAdmin.globalEnabled);
  });
  const lock=$("#idleLockPanel");
  if(lock&&typeof MutationObserver==="function"){
    const observer=new MutationObserver(()=>{if(!lock.hidden)clearMemberPrivate()});
    observer.observe(lock,{attributes:true,attributeFilter:["hidden"]});
  }
}
function orderMemberContext(order){
  const profile=order&&order.user_id?profileById.get(order.user_id):null;
  if(!profile)return {name:"ئەزا تېپىلمىدى",email:"—"};
  return {name:profile.full_name||"ئىسمى كىرگۈزۈلمىگەن",email:profile.email||"—"};
}
function patchOrdersStatus(list,orderId,nextStatus,updatedAt){
  return (list||[]).map(order=>{
    if(String(order&&order.id)!==String(orderId))return order;
    return updatedAt?{...order,status:nextStatus,updated_at:updatedAt}:{...order,status:nextStatus};
  });
}
function applyAdminOrderFilters(query){
  const status=String($("#adminOrderStatusFilter")?.value||"all");
  if(status!=="all"&&isAllowedOrderStatus(status))query=query.eq("status",status);
  const term=searchSafe($("#adminOrderSearch")?.value||"");
  if(term){
    query=query.or([postgrestIlike("order_no",term),postgrestIlike("customer_name",term),postgrestIlike("customer_phone",term)].join(","));
  }
  return query.order("created_at",{ascending:false}).order("id",{ascending:false});
}
async function loadAdminOrders(opts){
  const silent=!!(opts&&opts.silent);
  const host=$("#adminOrderList");
  const pager=$("#adminOrderPager");
  if(!host)return {ok:false,reason:"no_host"};
  if(!db){
    host.innerHTML='<div class="admin-empty">زاكازلار يۈكلىنىشى ئۈچۈن باشقۇرغۇچى كىرىشى كېرەك.</div>';
    announceOrders("زاكازلار يۈكلىنىشى ئۈچۈن باشقۇرغۇچى كىرىشى كېرەك.");
    if(pager)pager.hidden=true;
    return {ok:false,reason:"no_db"};
  }
  const req=++adminOrdersRequest;
  if(!silent)host.innerHTML='<div class="admin-empty">زاكازلار يۈكلىنىۋاتىدۇ...</div>';
  const from=adminOrderPage*ADMIN_ORDER_PAGE_SIZE;
  const to=from+ADMIN_ORDER_PAGE_SIZE-1;
  let query=db.from("orders").select(ADMIN_ORDER_SELECT,{count:"exact"}).range(from,to);
  query=applyAdminOrderFilters(query);
  const {data,error,count}=await query;
  if(req!==adminOrdersRequest)return {ok:true,stale:true};
  if(error){
    host.innerHTML=`<div class="admin-empty">زاكازلارنى ئوقۇش مەغلۇپ بولدى: ${esc(uyError(error))}</div>`;
    announceOrders("زاكازلارنى ئوقۇش مەغلۇپ بولدى. قايتا سىناپ كۆرۈڭ.");
    if(pager)pager.hidden=true;
    return {ok:false,error};
  }
  adminOrders=data||[];
  adminOrderTotal=count||0;
  await hydrateOrderMemberProfiles(adminOrders);
  if(req!==adminOrdersRequest)return {ok:true,stale:true};
  const maxPage=Math.max(0,Math.ceil(adminOrderTotal/ADMIN_ORDER_PAGE_SIZE)-1);
  if(adminOrderPage>maxPage){adminOrderPage=maxPage;return loadAdminOrders(opts)}
  if(adminOrderDetail){
    adminOrderDetail=adminOrders.find(order=>String(order.id)===String(adminOrderDetail.id))||null;
  }
  renderAdminOrders();
  return {ok:true,total:adminOrderTotal};
}
function renderAdminOrderPager(){
  const host=$("#adminOrderPager");if(!host)return;
  const pages=Math.max(1,Math.ceil(adminOrderTotal/ADMIN_ORDER_PAGE_SIZE));
  if(!adminOrderTotal){host.hidden=true;host.innerHTML="";return}
  host.hidden=false;
  host.innerHTML=`<button type="button" data-order-page="prev" ${adminOrderPage<=0?"disabled":""}>‹</button>
    <span>${adminOrderPage+1} / ${pages} · جەمئىي ${adminOrderTotal} زاكاز · ھەر بەتتە ${ADMIN_ORDER_PAGE_SIZE}</span>
    <button type="button" data-order-page="next" ${adminOrderPage>=pages-1?"disabled":""}>›</button>`;
  host.querySelector("[data-order-page='prev']").onclick=()=>{if(adminOrderPage>0){adminOrderPage--;loadAdminOrders()}};
  host.querySelector("[data-order-page='next']").onclick=()=>{if(adminOrderPage<pages-1){adminOrderPage++;loadAdminOrders()}};
}
// Read-only notice for the new admin page (admin-new.html), which draws its own order list.
function announceOrders(note){
  try{
    document.dispatchEvent(new CustomEvent("kutadgu:admin-orders-rendered",{detail:{
      orders:(note?[]:adminOrders).map(o=>({id:o.id,order_no:o.order_no,created_at:o.created_at,customer_name:o.customer_name,customer_phone:o.customer_phone,customer_city:o.customer_city,total:o.total,total_qty:o.total_qty,status_key:orderStatusKey(o),status_label:orderStatusLabel(o.status)})),
      total:adminOrderTotal,
      page:adminOrderPage,
      pageSize:ADMIN_ORDER_PAGE_SIZE,
      detailId:adminOrderDetail?String(adminOrderDetail.id):"",
      note:note||""
    }}));
  }catch(err){}
}
function renderAdminOrders(){
  const host=$("#adminOrderList");if(!host)return;
  if(!adminOrders.length){
    host.innerHTML='<div class="admin-empty">ماس زاكاز تېپىلمىدى.</div>';
    renderAdminOrderPager();
    renderAdminOrderDetail();
    announceOrders();
    return;
  }
  host.innerHTML=adminOrders.map(order=>{
    const selected=adminOrderDetail&&String(adminOrderDetail.id)===String(order.id);
    const member=orderMemberContext(order);
    return `<button type="button" class="admin-order-row ${selected?"is-selected":""}" data-open-order="${esc(order.id)}">
      <div>
        <div class="admin-order-no">${esc(order.order_no||"—")}</div>
        <div class="admin-order-meta">${esc(dateText(order.created_at))}</div>
        <span class="admin-order-status is-${esc(orderStatusKey(order))}">${esc(orderStatusLabel(order.status))}</span>
      </div>
      <div>
        <div class="admin-order-customer">${esc(order.customer_name||"—")}</div>
        <div class="admin-order-meta"><span class="admin-order-phone">${esc(order.customer_phone||"—")}</span> · ${esc(order.customer_city||"—")}</div>
        <div class="admin-order-meta">${esc(member.name)} · ${esc(member.email)}</div>
      </div>
      <div class="admin-order-totals">
        <strong>${esc(money(order.total))}</strong>
        <span class="admin-order-meta">${Number(order.total_qty)||0} دانە</span>
      </div>
    </button>`;
  }).join("");
  host.querySelectorAll("[data-open-order]").forEach(btn=>btn.onclick=()=>openAdminOrder(btn.getAttribute("data-open-order")));
  renderAdminOrderPager();
  renderAdminOrderDetail();
  announceOrders();
}
function openAdminOrder(orderId){
  adminOrderDetail=adminOrders.find(order=>String(order.id)===String(orderId))||null;
  renderAdminOrders();
  const detail=$("#adminOrderDetail");
  if(detail)detail.scrollIntoView({behavior:"smooth",block:"nearest"});
}
function renderAdminOrderDetail(){
  const host=$("#adminOrderDetail");if(!host)return;
  const order=adminOrderDetail;
  if(!order){host.hidden=true;host.innerHTML="";return}
  host.hidden=false;
  const member=orderMemberContext(order);
  const items=parseOrderItems(order.items);
  const itemHtml=items.length?items.map(item=>`<article class="admin-order-item">
      <div class="admin-order-item-title">${esc(item.title)}</div>
      ${item.author?`<div class="admin-order-item-meta">${esc(item.author)}</div>`:""}
      <div class="admin-order-item-meta">${item.kind==="set"?`تولۇق توپلام × ${item.qty} · ${item.components.length} جىلد · ${item.physical_qty||item.components.reduce((sum,row)=>sum+row.qty,0)} دانە كىتاب`:`${item.qty} دانە`} · ${esc(money(item.price))} · ${esc(money(item.line_total))}</div>
      ${item.kind==="set"&&item.components.length?`<div class="admin-order-item-meta">${item.components.map(row=>`${esc(row.title)} × ${row.qty}`).join(" · ")}</div>`:""}
    </article>`).join(""):'<div class="admin-empty">بۇ زاكازدا كىتاب تۈرى يوق.</div>';
  const statusOptions=ORDER_STATUSES.map(status=>`<option value="${esc(status)}" ${orderStatusKey(order)===status?"selected":""}>${esc(orderStatusLabel(status))}</option>`).join("");
  host.innerHTML=`<h3>زاكاز ${esc(order.order_no||"—")}</h3>
    <div class="admin-order-detail-grid">
      <div class="admin-order-detail-item"><span>ئامبار</span><strong>${esc(orderStockCommittedLabel(order))}</strong></div>
      <div class="admin-order-detail-item"><span>ۋاقتى</span><strong>${esc(dateText(order.created_at))}</strong></div>
      <div class="admin-order-detail-item"><span>ھالەت</span><strong>${esc(orderStatusLabel(order.status))}</strong></div>
      <div class="admin-order-detail-item"><span>خېرىدار</span><strong>${esc(order.customer_name||"—")}</strong></div>
      <div class="admin-order-detail-item"><span>تېلېفون</span><strong class="admin-order-phone">${esc(order.customer_phone||"—")}</strong></div>
      <div class="admin-order-detail-item"><span>شەھەر</span><strong>${esc(order.customer_city||"—")}</strong></div>
      <div class="admin-order-detail-item"><span>يەتكۈزۈش</span><strong>${esc(order.delivery_method||"—")}</strong></div>
      <div class="admin-order-detail-item"><span>ئەزا</span><strong>${esc(member.name)}</strong></div>
      <div class="admin-order-detail-item"><span>ئېلخەت</span><strong>${esc(member.email)}</strong></div>
      <div class="admin-order-detail-item"><span>جەمئىي سانى</span><strong>${Number(order.total_qty)||0}</strong></div>
      <div class="admin-order-detail-item"><span>جەمئىي سومما</span><strong>${esc(money(order.total))}</strong></div>
      <div class="admin-order-detail-item is-wide"><span>ئادرېس</span><strong class="admin-order-address">${esc(order.customer_address||"—")}</strong></div>
      <div class="admin-order-detail-item is-wide"><span>ئىزاھات</span><strong class="admin-order-note">${esc(order.customer_note||"—")}</strong></div>
    </div>
    <div class="admin-order-items">${itemHtml}</div>
    <div class="admin-order-status-form">
      <label for="adminOrderStatusSelect">يېڭى ھالەت</label>
      <select id="adminOrderStatusSelect">${statusOptions}</select>
      <button type="button" class="admin-secondary" id="adminOrderStatusSave">ھالەتنى ساقلاش</button>
      <p id="adminOrderStatusMsg" class="admin-order-status-msg" hidden></p>
    </div>`;
  $("#adminOrderStatusSave")&&($("#adminOrderStatusSave").onclick=()=>saveAdminOrderStatus(order.id));
  if(window.KutadguAdminCommunity)window.KutadguAdminCommunity.mountPickup(host,order);
}
function setAdminOrderStatusMsg(text,ok){
  const el=$("#adminOrderStatusMsg");if(!el)return;
  el.hidden=!text;
  el.textContent=text||"";
  el.className="admin-order-status-msg "+(ok?"is-ok":"is-error");
}
async function readCurrentAdminAal(){
  let inspectAal="";
  if(typeof Mfa.inspectAccess==="function"){
    try{
      inspectAal=readAdminAalFromInspect(await Mfa.inspectAccess(()=>db));
    }catch(err){}
  }
  if(inspectAal)return inspectAal;
  const api=db&&db.auth&&db.auth.mfa;
  if(api&&typeof api.getAuthenticatorAssuranceLevel==="function"){
    try{
      return readAdminAalFromMfaResult(await api.getAuthenticatorAssuranceLevel());
    }catch(err){}
  }
  return "";
}
async function saveAdminOrderStatus(orderId){
  const nextStatus=orderStatusKey({status:$("#adminOrderStatusSelect")?.value});
  if(!isAllowedOrderStatus(nextStatus)){
    setAdminOrderStatusMsg("بۇ ھالەت ئىناۋەتسىز.",false);
    return {ok:false,reason:"invalid_status"};
  }
  const current=adminOrders.find(order=>String(order.id)===String(orderId))||adminOrderDetail;
  if(current&&orderStatusKey(current)===nextStatus){
    setAdminOrderStatusMsg("ھالەت ئۆزگەرمىدى.",true);
    return {ok:true,reason:"unchanged"};
  }
  const orderStatusConfirmText=shouldConfirmOrderStatus(nextStatus)
    ?"بۇ زاكازنى بىكار قىلىشنى جەزملەشتۈرەمسىز؟"
    :"زاكازنىڭ ھالىتىنى «"+orderStatusLabel(nextStatus)+"» قىلىپ ئۆزگەرتەمسىز؟";
  if(!confirm(orderStatusConfirmText)){
    return {ok:false,reason:"cancelled_by_user"};
  }
  if(!db){
    setAdminOrderStatusMsg("ساندان تەييار ئەمەس.",false);
    return {ok:false,reason:"no_db"};
  }
  const aal=await readCurrentAdminAal();
  const aalDecision=decideAdminOrderStatusUpdate(aal);
  if(!aalDecision.allowUpdate){
    setAdminOrderStatusMsg(aalDecision.message,false);
    return {ok:false,reason:aalDecision.reason,aal};
  }
  const {data,error}=await db.from("orders").update({status:nextStatus}).eq("id",orderId).select("id,status,stock_committed,updated_at");
  if(!orderUpdateSucceeded(data,error)){
    setAdminOrderStatusMsg(formatOrderUpdateError(error),false);
    return {ok:false,reason:isInsufficientStockError(error)?"insufficient_stock":"update_failed",error,empty:!error};
  }
  const row=Array.isArray(data)?data[0]:data;
  orders=patchOrdersStatus(orders,orderId,row.status,row.updated_at);
  const currentMembers=memberDirectoryCommitted;
  if(currentMembers)await loadMembers({context:{query:currentMembers.query,status:currentMembers.status,cart:currentMembers.cart,page:currentMembers.page},silent:true});
  else renderMemberStats();
  const reloaded=await loadAdminOrders({silent:true});
  try{await loadBooks()}catch(err){}
  if(!reloaded||reloaded.ok===false){
    setAdminOrderStatusMsg("ھالەت يېزىلدى، لېكىن تىزىملىك يېڭىلانمىدى.",false);
    return {ok:false,reason:"reload_failed",status:row.status};
  }
  if($("#adminOrderStatusMsg"))setAdminOrderStatusMsg("ھالەت يېڭىلاندى.",true);
  return {ok:true,status:row.status};
}
function setSaveMode(mode){
  const form=$("#bookForm");
  if(form)form.dataset.saveMode=mode==="edit"?"edit":"create";
  const diag=$("#bookSaveDiag");
  if(diag){
    diag.hidden=true;
    diag.textContent="";
  }
}
function logSavePlan(plan){
  const safe={
    mode:plan&&plan.mode||"",
    editingBookId:plan&&plan.editingBookId||"",
    operation:plan&&plan.operation||""
  };
  console.info("[kutadgu-admin-save]",safe);
  const diag=$("#bookSaveDiag");
  if(diag){
    diag.hidden=true;
    diag.textContent="";
  }
}
function planCurrentSave(){
  const formMode=$("#bookForm")&&$("#bookForm").dataset.saveMode;
  const formId=$("#bookId")?$("#bookId").value:"";
  if(Write.planBookSave)return Write.planBookSave(editing,formId,formMode);
  const editingBookId=canonicalBookId(editing&&editing.id)||canonicalBookId(formId);
  if(formMode==="edit"||editing||editingBookId){
    return {mode:"edit",editingBookId,operation:editingBookId?"UPDATE":"STOP"};
  }
  return {mode:"create",editingBookId:"",operation:"INSERT"};
}
function hideCreateConflict(){
  createConflictAck=false;
  const box=$("#createDuplicateWarning");
  const ack=$("#createDuplicateConfirm");
  if(box)box.hidden=true;
  if(ack)ack.checked=false;
  const list=$("#createDuplicateMatches");
  if(list)list.innerHTML="";
}
function renderCreateConflict(matches){
  const box=$("#createDuplicateWarning");
  const list=$("#createDuplicateMatches");
  const msg=$("#createDuplicateMessage");
  if(!box||!list)return;
  if(msg)msg.textContent=Quality.createDuplicateMessage?Quality.createDuplicateMessage(matches):"بۇ نام ۋە ئاپتور بىلەن ئوخشاش كىتاب بار.";
  list.innerHTML=(matches||[]).map(row=>`<div class="admin-dup-match">
    <strong>id ${esc(row.id)}</strong>
    <span>${esc(row.title||"—")}</span>
    <span>${esc(row.author||"—")}</span>
    <span>${money(row.price)}</span>
    <span>${row.is_active===false?"يوشۇرۇلغان":"كۆرۈنىدۇ"}</span>
  </div>`).join("");
  box.hidden=false;
  const ack=$("#createDuplicateConfirm");
  if(ack)ack.checked=false;
  createConflictAck=false;
}
async function findCreateConflicts({title,author,isbn,excludeId,signal}){
  if(!db)return [];
  const merged=[];
  const t=Quality.normalizeCatalogText?Quality.normalizeCatalogText(title):String(title||"").trim();
  const a=Quality.normalizeCatalogText?Quality.normalizeCatalogText(author):String(author||"").trim();
  if(t&&a){
    const {data,error}=await applySaveAbort(db.from("books").select("id,title,author,price,is_active,isbn").eq("title",t).eq("author",a).limit(8),signal);
    if(!error&&Quality.mergeConflictRows)merged.push(...Quality.mergeConflictRows(data,"title_author"));
  }
  const isbnN=normalizeIsbn(isbn);
  if(isbnN&&isbnColumn){
    let query=db.from("books").select("id,title,author,price,is_active,isbn").or([`isbn.eq.${isbnN},isbn.eq."${isbnN}"`].concat(isbnForms(isbnN).slice(1).map(form=>`isbn.ilike.${form}`)).join(",")).limit(8);
    if(excludeId)query=query.neq("id",excludeId);
    query=applySaveAbort(query,signal);
    const {data,error}=await query;
    if(!error&&Quality.mergeConflictRows){
      Quality.mergeConflictRows(data,"isbn").forEach(row=>{
        const existing=merged.find(x=>String(x.id)===String(row.id));
        if(existing){
          if(!existing.reasons.includes("isbn"))existing.reasons.push("isbn");
        }else merged.push(row);
      });
    }
  }
  if(excludeId)return merged.filter(row=>String(row.id)!==String(excludeId));
  return merged;
}
function creditFieldValues(primaryId,extrasId){
  const values=[];
  const primary=$(`#${primaryId}`);
  values.push(primary?primary.value:"");
  const extras=$(`#${extrasId}`);
  if(extras)extras.querySelectorAll("input").forEach(input=>values.push(input.value));
  return values;
}
function resetCreditExtras(){
  const authorExtras=$("#bookAuthorExtras");
  const translatorExtras=$("#bookTranslatorExtras");
  if(authorExtras)authorExtras.replaceChildren();
  if(translatorExtras)translatorExtras.replaceChildren();
}
function addCreditInput(extrasId,value,suggestField){
  const extras=$(`#${extrasId}`);
  if(!extras)return;
  const count=1+extras.querySelectorAll("input").length;
  if(count>=8)return;
  const row=document.createElement("div");
  row.className="book-credit-extra";
  const input=document.createElement("input");
  input.dir="auto";
  input.maxLength=500;
  input.value=value||"";
  const remove=document.createElement("button");
  remove.type="button";
  remove.className="admin-secondary";
  remove.textContent="ئۆچۈرۈش";
  remove.addEventListener("click",()=>row.remove());
  row.append(input,remove);
  extras.appendChild(row);
  input.addEventListener("input",()=>{
    const editor=creditEditorState();
    if(editor)editor.markDirty(suggestField);
  });
  const S=window.KutadguBookEntrySuggest;
  if(S&&S.attachCombobox){
    S.attachCombobox(input,()=>S.uniqueValuesFromRows(suggestionCatalogRows(),suggestField));
  }
}
function fillCreditRole(primaryId,extrasId,book,role,suggestField){
  const Credits=window.KutadguCredits;
  const entries=Credits&&Credits.roleEntries?Credits.roleEntries(book,role):[];
  const names=entries.map(item=>item.name).filter(Boolean);
  const primary=$(`#${primaryId}`);
  const extras=$(`#${extrasId}`);
  if(extras)extras.replaceChildren();
  if(primary)primary.value=names[0]||"";
  names.slice(1).forEach(name=>addCreditInput(extrasId,name,suggestField));
}
function currentCreditPlan(){
  const Credits=window.KutadguCredits;
  const authors=creditFieldValues("bookAuthor","bookAuthorExtras");
  const translators=creditFieldValues("bookTranslator","bookTranslatorExtras");
  const publisher=$("#bookPublisher")&&$("#bookPublisher").value;
  if(!Credits||!Credits.planCreditSave){
    return {
      ok:true,
      writeCredits:false,
      omitLegacy:creditSaveMode==="blocked",
      authors:[],
      translators:[],
      publisher:null,
      legacy:{
        author:String(authors[0]||"").trim(),
        translator:String(translators[0]||"").trim()||null,
        publisher:String(publisher||"").trim()||null
      }
    };
  }
  const plan=Credits.planCreditSave({
    loading:creditSaveMode==="loading",
    blocked:creditSaveMode==="blocked",
    legacyOnly:creditSaveMode==="legacyOnly",
    authors,
    translators,
    publisher
  });
  if(plan&&plan.ok!==false&&plan.writeCredits&&!(db&&typeof db.rpc==="function")){
    return Object.assign({},plan,{writeCredits:false});
  }
  return plan;
}
function creditEditorState(){
  const Credits=window.KutadguCredits;
  if(!Credits||!Credits.createCreditEditor)return null;
  if(!creditEditor)creditEditor=Credits.createCreditEditor();
  return creditEditor;
}
function watchCreditEditorInput(input,role){
  if(!input)return;
  if(role)input.dataset.creditRole=role;
  if(input.dataset.creditWatch==="1")return;
  input.dataset.creditWatch="1";
  input.addEventListener("input",()=>{
    const editor=creditEditorState();
    if(editor)editor.markDirty(input.dataset.creditRole);
  });
}
function applyCreditColumns(row,plan){
  const Credits=window.KutadguCredits;
  const columns=Credits&&Credits.legacyColumnsForBookWrite?Credits.legacyColumnsForBookWrite(plan):null;
  if(!row)return;
  if(!columns){
    delete row.author;
    delete row.translator;
    delete row.publisher;
    return;
  }
  row.author=columns.author;
  row.translator=columns.translator;
  row.publisher=columns.publisher;
}
async function finishContributorWrite(bookId,plan){
  const Credits=window.KutadguCredits;
  if(!plan||!plan.writeCredits)return;
  if(bookId==null||String(bookId).trim()===""){
    throw new Error("كىتاب ID تېپىلمىدى. ئاپتور ئۇلانمىسى ساقلانمىدى.");
  }
  if(!db||!Credits||!Credits.commitAdminContributorWrite){
    throw new Error("ئاپتور ئۇلانمىسى ساقلانمىدى. ئىلگىرىكى ئاپتور، تەرجىمان ۋە نەشرىيات ئۆزگەرمىدى.");
  }
  const outcome=await Credits.commitAdminContributorWrite({
    plan,
    writeBook:async()=>({error:null,id:bookId}),
    writeCredits:()=>db.rpc("set_book_credits",{
      p_book_id:Number(bookId),
      p_authors:plan.authors,
      p_translators:plan.translators,
      p_publisher:plan.publisher
    }),
    writeLegacyText:legacy=>db.from("books").update({
      author:legacy&&legacy.author||"",
      translator:legacy?legacy.translator:null,
      publisher:legacy?legacy.publisher:null
    }).eq("id",bookId)
  });
  if(outcome.status==="credit-failed"){
    const failure=new Error("ئاپتور ئۇلانمىسى ساقلانمىدى. ئىلگىرىكى ئاپتور، تەرجىمان ۋە نەشرىيات ئۆزگەرمىدى.\n"+(outcome.error?uyError(outcome.error):""));
    failure.creditWriteFailed=true;
    throw failure;
  }
  if(outcome.status==="legacy-fallback"){
    alert("كىتاب تېكىستى ساقلاندى. ئايرىم ئاپتور، تەرجىمان ۋە نەشرىيات ئۇلانمىسى ئۈچۈن STAGE106_CATALOG_CREDITS.sql نى Supabase SQL Editor دا ئىجرا قىلىڭ.");
  }
}
async function loadEditorCredits(book,token){
  const Credits=window.KutadguCredits;
  const editor=creditEditorState();
  resetCreditExtras();
  if(!editor||!Credits||!Credits.loadCreditEditor){
    creditSaveMode="blocked";
    return;
  }
  const settled=await Credits.loadCreditEditor(editor,token,book&&book.id,async()=>{
    if(!(db&&typeof db.from==="function")||!book||book.id==null)return {ok:false,missing:true};
    const {data,error}=await db.from("book_credits").select("role,position,identity_id,catalog_identities(id,display_name)").eq("book_id",book.id).order("position");
    if(error)return {ok:false,missing:!!(Credits.creditRelationMissing&&Credits.creditRelationMissing(error)),error};
    return {ok:true,rows:Array.isArray(data)?data:[]};
  });
  if(!settled||settled.ignored)return;
  creditSaveMode=settled.mode||creditSaveMode;
  if(settled.mode==="blocked"){
    alert("ئاپتور ۋە تەرجىمان ئۇچۇرى يۈكلەنمىدى. باشقا مەيدانلارنى ساقلىسىڭىز، ئاپتور ئۇچۇرى ئۆزگەرمەيدۇ.");
    return;
  }
  if(settled.mode!=="ready")return;
  const roles=Array.isArray(settled.applyRoles)?settled.applyRoles:["author","translator","publisher"];
  const next=Object.assign({},book,{credits:Array.isArray(settled.rows)?settled.rows:[]});
  if(roles.includes("author"))fillCreditRole("bookAuthor","bookAuthorExtras",next,"author","author");
  if(roles.includes("translator"))fillCreditRole("bookTranslator","bookTranslatorExtras",next,"translator","translator");
  if(roles.includes("publisher")){
    const publisher=Credits.roleEntries?Credits.roleEntries(next,"publisher"):[];
    if(publisher.length&&$("#bookPublisher"))$("#bookPublisher").value=publisher[0].name;
  }
}
const GIFT_PARTIAL="كىتاب ساقلاندى، لېكىن سوۋغا تەڭشىكى يېزىلمىدى.";
const GIFT_CONFLICT="كىتاب ساقلاندى، لېكىن سوۋغا تەڭشىكى يېڭىراق تاللاش بىلەن توقۇنۇشتى. قايتا ئېچىپ تەكشۈرۈڭ.";
const GIFT_AAL="كىتاب ساقلاندى، لېكىن سوۋغا تەڭشىكى ئىككىنچى دەلىللەشنى تەلەپ قىلىدۇ.";
let giftOfferSeq=0;
let giftOfferState={status:"new",enabled:false,updatedAt:null,bookId:"",seq:0,present:false};
function setGiftOfferNote(text){
  const el=$("#bookGiftStatus");
  if(!el)return;
  el.hidden=!text;
  el.textContent=text||"";
}
function resetGiftOfferForCreate(){
  giftOfferState={status:"new",enabled:false,updatedAt:null,bookId:"",seq:++giftOfferSeq,present:false};
  const box=$("#bookIsGift");
  if(box){box.checked=false;box.indeterminate=false;box.disabled=false}
  setGiftOfferNote("");
}
function captureGiftOfferSnapshot(){
  const box=$("#bookIsGift");
  return {
    status:giftOfferState.status,
    enabled:giftOfferState.enabled===true,
    updatedAt:giftOfferState.updatedAt||null,
    present:giftOfferState.present===true,
    bookId:giftOfferState.bookId,
    seq:giftOfferState.seq,
    want:!!(box&&box.checked)
  };
}
async function fetchGiftOffer(bookId){
  if(typeof window.__kutadguAdminFetchGiftOffer==="function")return window.__kutadguAdminFetchGiftOffer(bookId);
  if(!db||typeof db.from!=="function")return {ok:false,error:new Error("no client")};
  const {data,error}=await db.from("gift_book_offers").select("book_id,enabled,updated_at").eq("book_id",bookId).maybeSingle();
  if(error)return {ok:false,error};
  if(!data)return {ok:true,present:false,enabled:false,updatedAt:null};
  return {ok:true,present:true,enabled:data.enabled===true,updatedAt:data.updated_at||null};
}
function beginGiftOfferLoad(bookId){
  const seq=++giftOfferSeq;
  const id=String(bookId);
  // The new admin page has no gift checkbox: do not read or write any gift offer from there.
  if(!$("#bookIsGift")){
    giftOfferState={status:"absent",enabled:null,updatedAt:null,bookId:id,seq,present:false};
    return;
  }
  giftOfferState={status:"loading",enabled:null,updatedAt:null,bookId:id,seq,present:false};
  const box=$("#bookIsGift");
  if(box){box.checked=false;box.indeterminate=true;box.disabled=true}
  setGiftOfferNote("سوۋغا تەڭشىكى يۈكلىنىۋاتىدۇ...");
  loadGiftOfferIntoForm(id,seq);
}
async function loadGiftOfferIntoForm(bookId,seq){
  let result;
  try{result=await fetchGiftOffer(bookId)}
  catch(err){result={ok:false,error:err}}
  if(seq!==giftOfferSeq||String(giftOfferState.bookId)!==String(bookId))return;
  const box=$("#bookIsGift");
  if(!result||result.ok!==true){
    giftOfferState={status:"failed",enabled:null,updatedAt:null,bookId:String(bookId),seq,present:false};
    if(box){box.checked=false;box.indeterminate=true;box.disabled=true}
    setGiftOfferNote("سوۋغا تەڭشىكى ئوقۇلمىدى. بۇ ساقلاش سوۋغىنى ئۆچۈرمەيدۇ.");
    return;
  }
  giftOfferState={status:"ready",enabled:result.enabled===true,updatedAt:result.updatedAt||null,bookId:String(bookId),seq,present:result.present===true};
  if(box){box.disabled=false;box.indeterminate=false;box.checked=result.enabled===true}
  setGiftOfferNote("");
}
async function writeGiftOfferRow(savedId,snapshot){
  const admin=await readMemberAdmin();
  if(!admin||admin.aal!=="aal2")return {ok:false,message:GIFT_AAL};
  if(typeof window.__kutadguAdminPersistGiftOffer==="function")return window.__kutadguAdminPersistGiftOffer(savedId,snapshot);
  if(!db||typeof db.from!=="function")return {ok:false,message:GIFT_PARTIAL};
  if(!snapshot.present&&snapshot.want){
    const {data,error}=await db.from("gift_book_offers").insert({book_id:savedId,enabled:true}).select("book_id,enabled,updated_at");
    if(error)return {ok:false,message:String(error.code||"")==="23505"?GIFT_CONFLICT:GIFT_PARTIAL};
    const row=Array.isArray(data)?data[0]:null;
    return {ok:true,enabled:true,updatedAt:row&&row.updated_at||null,present:true};
  }
  if(!snapshot.updatedAt)return {ok:false,message:GIFT_PARTIAL};
  const {data,error}=await db.from("gift_book_offers").update({enabled:snapshot.want===true}).eq("book_id",savedId).eq("updated_at",snapshot.updatedAt).select("book_id,enabled,updated_at");
  if(error)return {ok:false,message:GIFT_PARTIAL};
  if(!Array.isArray(data)||!data.length)return {ok:false,message:GIFT_CONFLICT};
  return {ok:true,enabled:data[0].enabled===true,updatedAt:data[0].updated_at||null,present:true};
}
async function persistGiftOfferAfterBookSave(savedId,snapshot){
  if(snapshot&&snapshot.status==="new"&&!snapshot.want)return {ok:true,skipped:true};
  if(!snapshot||(snapshot.status!=="ready"&&snapshot.status!=="new"))return {ok:true,skipped:true};
  if(savedId==null||String(savedId)==="")return {ok:false,message:GIFT_PARTIAL};
  if(snapshot.status==="new")return writeGiftOfferRow(savedId,snapshot);
  if(snapshot.enabled==null||String(snapshot.bookId)!==String(savedId))return {ok:false,message:GIFT_PARTIAL};
  if(snapshot.present&&snapshot.enabled===snapshot.want)return {ok:true,skipped:true};
  if(!snapshot.present&&!snapshot.want)return {ok:true,skipped:true};
  return writeGiftOfferRow(savedId,snapshot);
}
function applyGiftOfferWriteResult(result,snapshot){
  if(!result||result.skipped||snapshot.seq!==giftOfferState.seq)return;
  giftOfferState={status:"ready",enabled:result.enabled===true,updatedAt:result.updatedAt||null,bookId:String(giftOfferState.bookId||snapshot.bookId||""),seq:snapshot.seq,present:true};
  const box=$("#bookIsGift");
  if(box){box.checked=result.enabled===true;box.indeterminate=false;box.disabled=false}
}
function clearForm(){
  abandonBookEditor();
  const editor=creditEditorState();
  if(editor)editor.openCreate();
  creditSaveMode=editor?editor.snapshot().mode:"create";
  resetCreditExtras();
  applyPendingEditChrome(false);
  editing=null;
  hideCreateConflict();
  $("#bookForm").reset();
  setSaveMode("create");
  if(window.KutadguAdminReading&&typeof window.KutadguAdminReading.mountBook==="function")window.KutadguAdminReading.mountBook(null);
  $("#bookId").value=idForNew();
  $("#bookIsActive").checked=true;
  $("#bookIsNew").checked=false;
  $("#bookIsRecommended").checked=false;
  if($("#bookIsKids"))$("#bookIsKids").checked=false;
  resetGiftOfferForCreate();
  $("#bookIsbn").value="";
  setStockInputValue($("#bookStock"),null);
  setStockStatusSelect($("#bookStockStatus"),"");
  syncDerivedStockStatus();
  $("#bookSalesCount").value=0;
  releaseCoverSelection();
  setSaveStatus("");
  $("#bookCoverPreview").src="";
  $("#bookCoverPreview").style.visibility="hidden";
  $("#bookCoverText").textContent="يېڭى ھۆججەت تاللانمىسا مۇقاۋا قوشۇلمايدۇ";
  if($("#bookCoverType"))$("#bookCoverType").value="";
  if($("#bookSize"))$("#bookSize").value="";
  if($("#bookInteriorPrintType"))$("#bookInteriorPrintType").value="";
  if($("#pendingOriginalPrice"))$("#pendingOriginalPrice").value="";
  if($("#pendingDimensions"))$("#pendingDimensions").value="";
  if($("#pendingColorPrint"))$("#pendingColorPrint").checked=false;
  resetGalleryDraft([]);
  resetBookDescriptionLimitForCreate();
  $("#bookModalTitle").textContent="➕ يېڭى كىتاب";
  renderOriginalPriceStatus(null,{create:true});
  setOriginalPriceNote("");
}
function openNew(){
  clearForm();
  modal(true);
}
async function fetchBook(id){
  const fixtures=window.__kutadguPendingSubmissionFixtures;
  if(Array.isArray(fixtures)){
    const hit=fixtures.find(x=>String(x&&x.id)===String(id));
    if(hit)return hit;
  }
  if(typeof window.__kutadguAdminFetchBook==="function"){
    return window.__kutadguAdminFetchBook(id);
  }
  const local=books.find(x=>String(x.id)===String(id));
  if(!db)return local||null;
  const {data,error}=await db.from("books").select("*").eq("id",id).maybeSingle();
  if(error)throw error;
  return data||local||null;
}
async function openEdit(id){
  abandonBookEditor();
  releaseCoverSelection();
  let b;
  try{b=await fetchBook(id)}catch(err){alertuyError(err);return}
  if(!b)return;
  editing=b;
  setSaveMode("edit");
  $("#bookModalTitle").textContent="✏️ كىتابنى تەھرىرلەش";
  $("#bookId").value=b.id;
  $("#bookTitle").value=b.title||"";
  $("#bookAuthor").value=b.author||"";
  $("#bookIsbn").value=b.isbn||"";
  $("#bookPrice").value=b.price??"";
  renderOriginalPriceStatus(b.original_price,{create:false});
  setOriginalPriceNote("");
  setStockInputValue($("#bookStock"),b.stock);
  setStockStatusSelect($("#bookStockStatus"),b.stock_status);
  syncDerivedStockStatus();
  $("#bookSalesCount").value=b.sales_count??0;
  renderSourceOptions({book:b.source||"",bookLabel:b.category||""});
  $("#bookSource").value=b.source||"";
  $("#bookPages").value=b.pages??"";
  $("#bookTranslator").value=b.translator||"";
  $("#bookLanguage").value=b.language||"";
  $("#bookPublishDate").value=b.publish_date||"";
  $("#bookPublishYear").value=b.publish_year||"";
  $("#bookPublisher").value=b.publisher||"";
  if($("#bookCoverType"))$("#bookCoverType").value=(Bib.normalizeCoverType?Bib.normalizeCoverType(b.cover_type):"")||"";
  if($("#bookSize"))$("#bookSize").value=(Bib.normalizeBookSize?Bib.normalizeBookSize(b.book_size):"")||"";
  if($("#bookInteriorPrintType")){
    if(isPendingSubmissionRow(b)){
      const raw=b.interior_print_type;
      $("#bookInteriorPrintType").value=(raw==="color"||raw==="bw")?raw:"";
    }else{
      const printType=Bib.resolveInteriorPrintType?Bib.resolveInteriorPrintType(b):(b.interior_print_type||(b.is_color_print===true?"color":""));
      $("#bookInteriorPrintType").value=printType||"";
    }
  }
  $("#bookDescription").value=b.description||"";
  beginBookDescriptionMembership(b.id);
  if(window.KutadguAdminReading&&typeof window.KutadguAdminReading.mountBook==="function")window.KutadguAdminReading.mountBook(isPendingSubmissionRow(b)?null:b);
  $("#bookIsActive").checked=b.is_active!==false;
  $("#bookIsNew").checked=b.is_new===true;
  $("#bookIsRecommended").checked=b.is_recommended===true;
  if($("#bookIsKids"))$("#bookIsKids").checked=b.is_kids===true;
  beginGiftOfferLoad(b.id);
  const coverPreview=Safe.isSafeCoverUrl&&Safe.isSafeCoverUrl(b.image_url)?b.image_url:"";
  $("#bookCoverPreview").src=coverPreview;
  $("#bookCoverPreview").style.visibility=coverPreview?"visible":"hidden";
  $("#bookCoverText").textContent=b.image_url?"ھازىرقى مۇقاۋا — يېڭى ھۆججەت تاللانمىسا ئۆزگەرمەيدۇ":"مۇقاۋا يوق";
  setCoverPickStatus(false);
  hideCreateConflict();
  resetGalleryDraft(normalizeGalleryField(b.gallery_images,b.image_url));
  applyPendingEditChrome(isPendingSubmissionRow(b));
  const editor=creditEditorState();
  const creditToken=editor?editor.openBook(b.id):null;
  creditSaveMode=editor?editor.snapshot().mode:"loading";
  watchCreditEditorInput($("#bookAuthor"),"author");
  watchCreditEditorInput($("#bookTranslator"),"translator");
  watchCreditEditorInput($("#bookPublisher"),"publisher");
  if(pendingEditMode){
    $("#bookModalTitle").textContent="كىتاب ئۇچۇرلىرىنى تەكشۈرۈش";
    fillPendingReviewFields(b);
  }
  modal(true);
  logSavePlan(planCurrentSave());
  try{await loadEditorCredits(b,creditToken)}catch(err){
    if(editor&&creditToken&&editor.complete(creditToken,"blocked"))creditSaveMode="blocked";
  }
}
function renderOriginalPriceStatus(value,opts){
  const el=$("#bookOriginalPriceStatus");
  const btn=$("#bookOriginalPriceCorrectBtn");
  const resetBtn=$("#bookOriginalPriceResetBtn");
  const status=Orig.originalPriceStatus?Orig.originalPriceStatus(value,opts):{text:"",initialized:false};
  if(el)el.textContent=status.text||"";
  const isCreate=!!(opts&&opts.create);
  const existing=!!(editing&&!isCreate);
  if(btn){
    btn.hidden=!presentBookCols.has("original_price")||!existing;
    btn.textContent=status.initialized?"ئەسلى باھانى تۈزىتىش":"ئەسلى باھانى بەلگىلەش";
  }
  if(resetBtn){
    const show=existing&&presentBookCols.has("original_price")&&Orig.canShowSingleBookReset&&Orig.canShowSingleBookReset({
      id:editing&&editing.id,
      price:editing&&editing.price,
      original_price:value
    });
    resetBtn.hidden=!show;
  }
  renderPriceHistoryButton(opts);
}
function setOriginalPriceNote(msg){
  const el=$("#bookOriginalPriceNote");
  if(!el)return;
  el.hidden=!msg;
  el.textContent=msg||"";
}
function setOriginalPriceCorrectError(msg){
  const el=$("#originalPriceCorrectError");
  if(!el)return;
  if(!msg){el.hidden=true;el.textContent="";return}
  el.hidden=false;
  el.textContent=msg;
}
function closeOriginalPriceCorrectModal(){
  if(originalCorrectInFlight)return;
  const modalEl=$("#originalPriceCorrectModal");
  if(modalEl)modalEl.hidden=true;
  originalCorrectDraft=null;
  const input=$("#originalPriceCorrectValue");
  if(input)input.value="";
  setOriginalPriceCorrectError("");
  const st=$("#originalPriceCorrectStatus");
  if(st)st.textContent="";
  const save=$("#originalPriceCorrectSaveBtn");
  if(save){save.disabled=false;save.textContent="ئەسلى باھانى ساقلاش"}
}
function openOriginalPriceCorrectModal(){
  if(saveInFlight||originalCorrectInFlight)return;
  if(!presentBookCols.has("original_price"))return;
  const id=canonicalBookId(editing&&editing.id)||canonicalBookId($("#bookId")&&$("#bookId").value);
  if(!id){
    alert("كىتاب ID تېپىلمىدى. يېڭى قۇر يېزىلمايدۇ.");
    return;
  }
  const initialized=Orig.isValidPrice?Orig.isValidPrice(editing&&editing.original_price):false;
  originalCorrectDraft={
    id,
    loadedOriginal:editing?editing.original_price:null,
    loadedPrice:editing?editing.price:null,
    title:editing&&editing.title||($("#bookTitle")&&$("#bookTitle").value)||""
  };
  const titleEl=$("#originalPriceCorrectTitle");
  if(titleEl)titleEl.textContent=initialized?"ئەسلى باھانى تۈزىتىش":"ئەسلى باھانى بەلگىلەش";
  const bookEl=$("#originalPriceCorrectBook");
  if(bookEl)bookEl.textContent=originalCorrectDraft.title||"(نامسىز)";
  const currentEl=$("#originalPriceCorrectCurrent");
  if(currentEl)currentEl.textContent="ھازىرقى سېتىش باھاسى: "+money(originalCorrectDraft.loadedPrice);
  const existingEl=$("#originalPriceCorrectExisting");
  if(existingEl){
    const status=Orig.originalPriceStatus?Orig.originalPriceStatus(originalCorrectDraft.loadedOriginal,{create:false}):{text:"ئەسلى باھا تېخى ساقلانمىغان"};
    existingEl.textContent=status.text||"ئەسلى باھا تېخى ساقلانمىغان";
  }
  const input=$("#originalPriceCorrectValue");
  if(input)input.value=initialized?String(originalCorrectDraft.loadedOriginal):"";
  setOriginalPriceCorrectError("");
  const st=$("#originalPriceCorrectStatus");
  if(st)st.textContent="";
  setOriginalPriceNote("");
  const modalEl=$("#originalPriceCorrectModal");
  if(modalEl)modalEl.hidden=false;
  if(input)input.focus();
}
async function persistOriginalPriceCorrection(id,patch,expectedOriginal){
  if(Orig.assertOriginalPriceOnlyPatch)Orig.assertOriginalPriceOnlyPatch(patch);
  const canonical=canonicalBookId(id);
  if(!canonical)return {error:new Error("كىتاب ID تېپىلمىدى. يېڭى قۇر يېزىلمايدۇ.")};
  let result={error:null,data:[]};
  if(typeof window.__kutadguAdminCorrectOriginal==="function"){
    result=await window.__kutadguAdminCorrectOriginal(canonical,patch,expectedOriginal);
  }else if(!db){
    return {error:new Error("ساندان يوق.")};
  }else{
    let query=db.from("books").update(patch).eq("id",canonical);
    query=Orig.applyExpectedOriginalFilter?Orig.applyExpectedOriginalFilter(query,expectedOriginal):query;
    const {data,error}=await query.select("id,price,original_price");
    result={error,data};
  }
  if(result&&result.error)return {error:result.error};
  const rows=Array.isArray(result&&result.data)?result.data:[];
  if(rows.length===1)return {error:null,data:rows};
  let existing=null;
  try{existing=await fetchBook(canonical)}catch(err){return {error:err}}
  const classified=Orig.originalPriceCasResult?Orig.originalPriceCasResult(rows,existing):{
    ok:false,
    error:existing?(Orig.STALE_ORIGINAL_ERROR||"ئەسلى باھا باشقا بەتتە ئۆزگەرتىلگەن. كىتابنى قايتا ئېچىپ قايتا سىناڭ."):(Orig.MISSING_BOOK_ERROR||"كىتاب تېپىلمىدى. يېڭى قۇر يېزىلمايدۇ.")
  };
  if(classified.ok)return {error:null,data:classified.data};
  return {error:new Error(classified.error)};
}
async function saveOriginalPriceCorrection(){
  if(originalCorrectInFlight)return;
  const draft=originalCorrectDraft;
  const entered=$("#originalPriceCorrectValue")?$("#originalPriceCorrectValue").value:"";
  const planned=Orig.planOriginalPriceCorrection?Orig.planOriginalPriceCorrection({
    bookId:draft&&draft.id,
    loadedOriginal:draft&&draft.loadedOriginal,
    enteredValue:entered
  }):{ok:false,error:"تۈزىتىش يوق"};
  if(!planned.ok){
    setOriginalPriceCorrectError(planned.error||"ئىناۋەتسىز ئەسلى باھا.");
    return;
  }
  if(planned.noop){
    setOriginalPriceCorrectError("");
    closeOriginalPriceCorrectModal();
    setOriginalPriceNote("ئەسلى باھا ئۆزگەرتىلمىدى.");
    return;
  }
  originalCorrectInFlight=true;
  const save=$("#originalPriceCorrectSaveBtn");
  if(save){save.disabled=true;save.textContent="ساقلىنىۋاتىدۇ..."}
  const st=$("#originalPriceCorrectStatus");
  if(st)st.textContent="ساقلىنىۋاتىدۇ...";
  setOriginalPriceCorrectError("");
  try{
    const fresh=await fetchBook(draft.id);
    if(!fresh)throw new Error("كىتاب تېپىلمىدى. يېڭى قۇر يېزىلمايدۇ.");
    if(Orig.isStaleOriginal&&Orig.isStaleOriginal(draft.loadedOriginal,fresh.original_price)){
      throw new Error("ئەسلى باھا باشقا بەتتە ئۆزگەرتىلگەن. كىتابنى قايتا ئېچىپ قايتا سىناڭ.");
    }
    const {error,data}=await persistOriginalPriceCorrection(draft.id,planned.patch,draft.loadedOriginal);
    if(error)throw error;
    const saved=Array.isArray(data)&&data[0]?data[0]:null;
    const nextOriginal=saved&&Object.prototype.hasOwnProperty.call(saved,"original_price")?saved.original_price:planned.original_price;
    if(editing&&String(editing.id)===String(draft.id))editing={...editing,original_price:nextOriginal};
    if(Prod.mergeBookPatch){
      books=Prod.mergeBookPatch(books,draft.id,{original_price:nextOriginal});
      if(previewBooksMaster.length)previewBooksMaster=Prod.mergeBookPatch(previewBooksMaster,draft.id,{original_price:nextOriginal});
    }
    if(Array.isArray(window.__kutadguAdminPreviewBooks)){
      window.__kutadguAdminPreviewBooks=Prod.mergeBookPatch?Prod.mergeBookPatch(window.__kutadguAdminPreviewBooks,draft.id,{original_price:nextOriginal}):window.__kutadguAdminPreviewBooks;
    }
    invalidateBulkResetPreview();
    if($("#bulkResetModal")&&!$("#bulkResetModal").hidden)renderBulkResetPreview();
    renderOriginalPriceStatus(nextOriginal,{create:false});
    originalCorrectInFlight=false;
    closeOriginalPriceCorrectModal();
    setOriginalPriceNote("ئەسلى باھا ساقلاندى. سېتىش باھاسى ئۆزگەرمىدى.");
    if(db)await Promise.all([loadBooks(),loadStats()]);
    else renderBooks();
  }catch(err){
    setOriginalPriceCorrectError(uyError(err));
    if(st)st.textContent="";
  }finally{
    originalCorrectInFlight=false;
    if(save){save.disabled=false;save.textContent="ئەسلى باھانى ساقلاش"}
  }
}
function setSingleOriginalResetError(msg){
  const el=$("#singleOriginalResetError");
  if(!el)return;
  if(!msg){el.hidden=true;el.textContent="";return}
  el.hidden=false;
  el.textContent=msg;
}
function closeSingleOriginalResetModal(){
  if(originalResetInFlight)return;
  const modalEl=$("#singleOriginalResetModal");
  if(modalEl)modalEl.hidden=true;
  originalResetDraft=null;
  setSingleOriginalResetError("");
  const st=$("#singleOriginalResetStatus");
  if(st)st.textContent="";
  const save=$("#singleOriginalResetSaveBtn");
  if(save){save.disabled=false;save.textContent="ئەسلى باھاغا قايتۇرۇش"}
}
function openSingleOriginalResetModal(){
  if(saveInFlight||originalCorrectInFlight||originalResetInFlight)return;
  if(!presentBookCols.has("original_price"))return;
  const id=canonicalBookId(editing&&editing.id)||canonicalBookId($("#bookId")&&$("#bookId").value);
  if(!id){
    alert("كىتاب ID تېپىلمىدى. يېڭى قۇر يېزىلمايدۇ.");
    return;
  }
  const planned=Orig.planSingleBookReset?Orig.planSingleBookReset({
    id,
    price:editing&&editing.price,
    original_price:editing&&editing.original_price
  }):{ok:false,error:"قايتۇرۇش يوق"};
  if(!planned.ok||!planned.write){
    setOriginalPriceNote(planned.error||"قايتۇرۇلمايدۇ.");
    return;
  }
  originalResetDraft={
    id,
    loadedPrice:editing?editing.price:null,
    loadedOriginal:editing?editing.original_price:null,
    title:editing&&editing.title||($("#bookTitle")&&$("#bookTitle").value)||"",
    patch:planned.patch,
    newPrice:planned.price
  };
  const bookEl=$("#singleOriginalResetBook");
  if(bookEl)bookEl.textContent=originalResetDraft.title||"";
  const previewEl=$("#singleOriginalResetPreview");
  if(previewEl){
    const oldTxt=Orig.formatMoney?Orig.formatMoney(originalResetDraft.loadedPrice):(String(originalResetDraft.loadedPrice)+" ₺");
    const newTxt=Orig.formatMoney?Orig.formatMoney(originalResetDraft.newPrice):(String(originalResetDraft.newPrice)+" ₺");
    previewEl.textContent=`${oldTxt} → ${newTxt}`;
  }
  setSingleOriginalResetError("");
  const st=$("#singleOriginalResetStatus");
  if(st)st.textContent="";
  const modalEl=$("#singleOriginalResetModal");
  if(modalEl)modalEl.hidden=false;
}
async function persistSingleBookReset(id,patch,expected){
  if(Orig.assertPriceOnlyPatch)Orig.assertPriceOnlyPatch(patch);
  const canonical=canonicalBookId(id);
  if(!canonical)return {error:new Error("كىتاب ID تېپىلمىدى. يېڭى قۇر يېزىلمايدۇ.")};
  let result={error:null,data:[]};
  if(typeof window.__kutadguAdminResetOneBook==="function"){
    result=await window.__kutadguAdminResetOneBook(canonical,patch,expected);
  }else if(!db){
    return {error:new Error("ساندان يوق.")};
  }else{
    let query=db.from("books").update(patch).eq("id",canonical);
    query=Orig.applySingleResetCasFilter?Orig.applySingleResetCasFilter(query,expected):query;
    const {data,error}=await query.select("id,price,original_price");
    result={error,data};
  }
  if(result&&result.error)return {error:result.error};
  const rows=Array.isArray(result&&result.data)?result.data:[];
  if(rows.length===1)return {error:null,data:rows};
  let existing=null;
  try{existing=await fetchBook(canonical)}catch(err){return {error:err}}
  const classified=Orig.singleResetCasResult?Orig.singleResetCasResult(rows,existing):{
    ok:false,
    error:existing?(Orig.STALE_RESET_ERROR||"باھا باشقا بەتتە ئۆزگەرتىلگەن. كىتابنى قايتا ئېچىپ قايتا سىناڭ."):(Orig.MISSING_BOOK_ERROR||"كىتاب تېپىلمىدى. يېڭى قۇر يېزىلمايدۇ.")
  };
  if(classified.ok)return {error:null,data:classified.data};
  return {error:new Error(classified.error)};
}
async function saveSingleOriginalReset(){
  if(originalResetInFlight)return;
  const draft=originalResetDraft;
  if(!draft||!draft.patch)return;
  originalResetInFlight=true;
  const save=$("#singleOriginalResetSaveBtn");
  if(save){save.disabled=true;save.textContent="ساقلىنىۋاتىدۇ..."}
  const st=$("#singleOriginalResetStatus");
  if(st)st.textContent="ساقلىنىۋاتىدۇ...";
  setSingleOriginalResetError("");
  try{
    const fresh=await fetchBook(draft.id);
    if(!fresh)throw new Error("كىتاب تېپىلمىدى. يېڭى قۇر يېزىلمايدۇ.");
    if(Orig.isStaleSingleReset&&Orig.isStaleSingleReset({
      price:draft.loadedPrice,
      original_price:draft.loadedOriginal
    },fresh)){
      throw new Error(Orig.STALE_RESET_ERROR||"باھا باشقا بەتتە ئۆزگەرتىلگەن. كىتابنى قايتا ئېچىپ قايتا سىناڭ.");
    }
    const {error,data}=await persistSingleBookReset(draft.id,draft.patch,{
      price:draft.loadedPrice,
      original_price:draft.loadedOriginal
    });
    if(error)throw error;
    const saved=Array.isArray(data)&&data[0]?data[0]:null;
    const nextPrice=saved&&Object.prototype.hasOwnProperty.call(saved,"price")?saved.price:draft.newPrice;
    const nextOriginal=saved&&Object.prototype.hasOwnProperty.call(saved,"original_price")?saved.original_price:draft.loadedOriginal;
    if(editing&&String(editing.id)===String(draft.id))editing={...editing,price:nextPrice,original_price:nextOriginal};
    if($("#bookPrice"))$("#bookPrice").value=nextPrice;
    if(Prod.mergeBookPatch){
      books=Prod.mergeBookPatch(books,draft.id,{price:nextPrice});
      if(previewBooksMaster.length)previewBooksMaster=Prod.mergeBookPatch(previewBooksMaster,draft.id,{price:nextPrice});
    }
    if(Array.isArray(window.__kutadguAdminPreviewBooks)){
      window.__kutadguAdminPreviewBooks=Prod.mergeBookPatch?Prod.mergeBookPatch(window.__kutadguAdminPreviewBooks,draft.id,{price:nextPrice}):window.__kutadguAdminPreviewBooks;
    }
    invalidateBulkPricePreview();
    invalidateBulkResetPreview();
    if($("#bulkPriceModal")&&!$("#bulkPriceModal").hidden)renderBulkPricePreview();
    if($("#bulkResetModal")&&!$("#bulkResetModal").hidden)renderBulkResetPreview();
    renderOriginalPriceStatus(nextOriginal,{create:false});
    originalResetInFlight=false;
    closeSingleOriginalResetModal();
    setOriginalPriceNote("سېتىش باھاسى ئەسلى باھاغا قايتۇرۇلدى. ئەسلى باھا ئۆزگەرمىدى.");
    if(db)await Promise.all([loadBooks(),loadStats()]);
    else renderBooks();
  }catch(err){
    setSingleOriginalResetError(uyError(err));
    if(st)st.textContent="";
  }finally{
    originalResetInFlight=false;
    if(save){save.disabled=false;save.textContent="ئەسلى باھاغا قايتۇرۇش"}
  }
}
function renderPriceHistoryButton(opts){
  const btn=$("#bookPriceHistoryBtn");
  if(!btn)return;
  const isCreate=!!(opts&&opts.create);
  const id=canonicalBookId(editing&&editing.id)||canonicalBookId($("#bookId")&&$("#bookId").value);
  btn.hidden=isCreate||!id;
}
function isMissingPriceHistory(error){
  const msg=String((error&&(error.message||error.code))||error||"");
  return /book_price_history|rollback_book_price|does not exist|42P01|42883|PGRST/i.test(msg)||(error&&(error.code==="42P01"||error.code==="42883"||error.code==="PGRST202"||error.code==="PGRST205"));
}
function setPriceHistoryError(msg){
  const el=$("#priceHistoryError");
  if(!el)return;
  if(!msg){el.hidden=true;el.textContent="";return}
  el.hidden=false;
  el.textContent=msg;
}
function setPriceRollbackError(msg){
  const el=$("#priceRollbackError");
  if(!el)return;
  if(!msg){el.hidden=true;el.textContent="";return}
  el.hidden=false;
  el.textContent=msg;
}
function resetPriceHistoryState(){
  priceHistoryDraft=null;
  priceHistoryRows=[];
  priceHistoryOffset=0;
  priceHistoryHasMore=false;
}
function closePriceHistoryModal(){
  if(priceRollbackInFlight)return;
  closePriceRollbackModal();
  const modalEl=$("#priceHistoryModal");
  if(modalEl)modalEl.hidden=true;
  resetPriceHistoryState();
  const more=$("#priceHistoryMoreBtn");
  if(more)more.hidden=true;
  const list=$("#priceHistoryList");
  if(list)list.innerHTML="";
  const empty=$("#priceHistoryEmpty");
  if(empty)empty.hidden=true;
  setPriceHistoryError("");
  const st=$("#priceHistoryStatus");
  if(st)st.textContent="";
}
function closePriceRollbackModal(){
  if(priceRollbackInFlight)return;
  const modalEl=$("#priceRollbackModal");
  if(modalEl)modalEl.hidden=true;
  priceRollbackDraft=null;
  setPriceRollbackError("");
  const st=$("#priceRollbackStatus");
  if(st)st.textContent="";
  const save=$("#priceRollbackSaveBtn");
  if(save){save.disabled=false;save.textContent="بۇ باھاغا قايتۇرۇش"}
}
function currentEditingPrice(){
  if(editing&&Object.prototype.hasOwnProperty.call(editing,"price"))return editing.price;
  const input=$("#bookPrice");
  if(input&&input.value!=="")return Number(input.value);
  return null;
}
function renderPriceHistoryMeta(){
  const title=priceHistoryDraft&&priceHistoryDraft.title||(editing&&editing.title)||"";
  const bookEl=$("#priceHistoryBook");
  if(bookEl)bookEl.textContent=title||"(نامسىز)";
  const price=currentEditingPrice();
  const currentEl=$("#priceHistoryCurrent");
  if(currentEl)setLabeledLtrMoney(currentEl,"ھازىرقى باھا: ",price);
  const originalEl=$("#priceHistoryOriginal");
  if(originalEl){
    const original=editing?editing.original_price:null;
    if(Hist.isValidRollbackPrice&&Hist.isValidRollbackPrice(original)){
      originalEl.hidden=false;
      setLabeledLtrMoney(originalEl,"ئەسلى باھا: ",original);
    }else{
      originalEl.hidden=false;
      originalEl.textContent="ئەسلى باھا تېخى ساقلانمىغان";
    }
  }
}
function setLabeledLtrMoney(el,label,value){
  if(!el)return;
  const amount=Hist.formatMoney?Hist.formatMoney(value):money(value);
  el.replaceChildren();
  el.append(document.createTextNode(label));
  const bdi=document.createElement("bdi");
  bdi.className="admin-price-ltr";
  bdi.dir="ltr";
  bdi.textContent=amount;
  el.append(bdi);
}
function renderPriceHistoryList(){
  const list=$("#priceHistoryList");
  const empty=$("#priceHistoryEmpty");
  const more=$("#priceHistoryMoreBtn");
  if(!list)return;
  const current=currentEditingPrice();
  if(!priceHistoryRows.length){
    list.innerHTML="";
    if(empty){
      empty.hidden=false;
      empty.textContent=(Hist.EMPTY_TEXT||"تېخى باھا ئۆزگىرىش تارىخى يوق.");
    }
    if(more)more.hidden=true;
    return;
  }
  if(empty)empty.hidden=true;
  list.innerHTML=priceHistoryRows.map(row=>{
    const can=Hist.canRollbackHistoryRow?Hist.canRollbackHistoryRow(row,current):false;
    const already=Hist.pricesEqual?Hist.pricesEqual(row.old_price,current)&&(Hist.isValidRollbackPrice?Hist.isValidRollbackPrice(row.old_price):true):false;
    const kind=Hist.changeKindLabel?Hist.changeKindLabel(row.change_kind):row.change_kind;
    const parts=Hist.priceTransitionParts?Hist.priceTransitionParts(row.old_price,row.new_price):null;
    const prices=parts
      ?`<bdi class="admin-price-history-old">${esc(parts.oldText)}</bdi> <span class="admin-price-history-arrow" aria-hidden="true">${esc(parts.arrow)}</span> <bdi class="admin-price-history-new">${esc(parts.newText)}</bdi>`
      :esc(Hist.formatPriceTransition?Hist.formatPriceTransition(row.old_price,row.new_price):`${money(row.old_price)} → ${money(row.new_price)}`);
    const when=dateText(row.changed_at);
    const action=can
      ?`<button type="button" class="admin-secondary" data-history-rollback="${esc(row.id)}">بۇ باھاغا قايتۇرۇش</button>`
      :(already?`<span class="admin-price-history-current">ھازىرقى باھا</span>`:"");
    return `<article class="admin-price-history-item" data-history-id="${esc(row.id)}">
      <div class="admin-price-history-meta">${esc(when)}</div>
      <div class="admin-price-history-prices" dir="ltr">${prices}</div>
      <div class="admin-price-history-kind">${esc(kind)}</div>
      ${action}
    </article>`;
  }).join("");
  list.querySelectorAll("[data-history-rollback]").forEach(btn=>{
    btn.onclick=()=>openPriceRollbackModal(btn.dataset.historyRollback);
  });
  if(more)more.hidden=!priceHistoryHasMore;
}
async function fetchPriceHistoryPage(bookId,offset){
  const limit=Hist.PAGE_SIZE||20;
  if(typeof window.__kutadguAdminFetchPriceHistory==="function"){
    const result=await window.__kutadguAdminFetchPriceHistory(bookId,offset,limit);
    if(result&&result.error)return {error:result.error,rows:[],hasMore:false};
    return {
      error:null,
      rows:Array.isArray(result&&result.rows)?result.rows:[],
      hasMore:!!(result&&result.hasMore)
    };
  }
  if(!db)return {error:new Error("ساندان يوق."),rows:[],hasMore:false};
  const from=Math.max(0,Number(offset)||0);
  const historyBookId=Hist.decimalId?Hist.decimalId(bookId):canonicalBookId(bookId);
  if(!historyBookId)return {error:new Error("كىتاب ID تېپىلمىدى."),rows:[],hasMore:false};
  const {data,error}=await db.from("book_price_history")
    .select("id,book_id,old_price,new_price,change_kind,changed_at")
    .eq("book_id",historyBookId)
    .order("changed_at",{ascending:false})
    .order("id",{ascending:false})
    .range(from,from+limit);
  if(error)return {error,rows:[],hasMore:false};
  const rows=Array.isArray(data)?data:[];
  const hasMore=rows.length>limit;
  return {error:null,rows:hasMore?rows.slice(0,limit):rows,hasMore};
}
async function loadPriceHistory({reset=false}={}){
  const id=priceHistoryDraft&&priceHistoryDraft.id;
  if(!id)return;
  if(priceHistoryInFlight||priceRollbackInFlight)return;
  if(reset){
    priceHistoryRows=[];
    priceHistoryOffset=0;
    priceHistoryHasMore=false;
  }
  priceHistoryInFlight=true;
  const st=$("#priceHistoryStatus");
  if(st)st.textContent="يۈكلىنىۋاتىدۇ...";
  setPriceHistoryError("");
  try{
    const page=await fetchPriceHistoryPage(id,priceHistoryOffset);
    if(page.error){
      if(isMissingPriceHistory(page.error))throw new Error(Hist.MISSING_TABLE_ERROR||"باھا تارىخى جەدۋىلى تېخى سانداندا يوق. STAGE65_PRICE_HISTORY.sql نى Supabase SQL Editor دا ئىجرا قىلىڭ.");
      throw page.error;
    }
    priceHistoryRows=priceHistoryRows.concat(page.rows||[]);
    priceHistoryOffset=priceHistoryRows.length;
    priceHistoryHasMore=!!page.hasMore;
    renderPriceHistoryMeta();
    renderPriceHistoryList();
    if(st)st.textContent="";
  }catch(err){
    setPriceHistoryError(uyError(err));
    if(st)st.textContent="";
    if(!priceHistoryRows.length){
      const empty=$("#priceHistoryEmpty");
      if(empty)empty.hidden=true;
    }
  }finally{
    priceHistoryInFlight=false;
  }
}
function openPriceHistoryModal(){
  if(saveInFlight||priceRollbackInFlight)return;
  const id=canonicalBookId(editing&&editing.id)||canonicalBookId($("#bookId")&&$("#bookId").value);
  if(!id){
    alert("كىتاب ID تېپىلمىدى. يېڭى قۇر يېزىلمايدۇ.");
    return;
  }
  closeOriginalPriceCorrectModal();
  closeSingleOriginalResetModal();
  closePriceRollbackModal();
  priceHistoryDraft={
    id,
    title:editing&&editing.title||($("#bookTitle")&&$("#bookTitle").value)||""
  };
  priceHistoryRows=[];
  priceHistoryOffset=0;
  priceHistoryHasMore=false;
  setPriceHistoryError("");
  const list=$("#priceHistoryList");
  if(list)list.innerHTML="";
  const empty=$("#priceHistoryEmpty");
  if(empty){
    empty.hidden=true;
    empty.textContent=Hist.EMPTY_TEXT||"تېخى باھا ئۆزگىرىش تارىخى يوق.";
  }
  const more=$("#priceHistoryMoreBtn");
  if(more)more.hidden=true;
  renderPriceHistoryMeta();
  const modalEl=$("#priceHistoryModal");
  if(modalEl)modalEl.hidden=false;
  loadPriceHistory({reset:true});
}
function openPriceRollbackModal(historyId){
  if(priceRollbackInFlight)return;
  const row=priceHistoryRows.find(item=>String(item.id)===String(historyId));
  const id=priceHistoryDraft&&priceHistoryDraft.id||canonicalBookId(editing&&editing.id);
  const planned=Hist.planRollback?Hist.planRollback({
    bookId:id,
    historyRow:row,
    currentPrice:currentEditingPrice()
  }):{ok:false,error:"قايتۇرۇش يوق"};
  if(!planned.ok||!planned.canRollback){
    if(planned&&planned.alreadyCurrent){
      renderPriceHistoryList();
      return;
    }
    setPriceHistoryError((planned&&planned.error)||"قايتۇرۇشقا بولمايدۇ.");
    return;
  }
  priceRollbackDraft={
    bookId:id,
    historyId:row.id,
    historyRow:row,
    loadedPrice:currentEditingPrice(),
    targetPrice:planned.targetPrice,
    title:priceHistoryDraft&&priceHistoryDraft.title||(editing&&editing.title)||""
  };
  const bookEl=$("#priceRollbackBook");
  if(bookEl)bookEl.textContent=priceRollbackDraft.title||"(نامسىز)";
  const currentEl=$("#priceRollbackCurrent");
  if(currentEl)setLabeledLtrMoney(currentEl,"ھازىرقى باھا: ",priceRollbackDraft.loadedPrice);
  const targetEl=$("#priceRollbackTarget");
  if(targetEl)setLabeledLtrMoney(targetEl,"قايتۇرۇلىدىغان باھا: ",priceRollbackDraft.targetPrice);
  const whenEl=$("#priceRollbackWhen");
  if(whenEl)whenEl.textContent=dateText(row.changed_at);
  setPriceRollbackError("");
  const st=$("#priceRollbackStatus");
  if(st)st.textContent="";
  const modalEl=$("#priceRollbackModal");
  if(modalEl)modalEl.hidden=false;
}
async function persistPriceRollback(bookId,historyId,expectedPrice){
  const args=Hist.rollbackRpcArgs?Hist.rollbackRpcArgs(bookId,historyId,expectedPrice):{
    p_book_id:Hist.decimalId?Hist.decimalId(bookId):canonicalBookId(bookId),
    p_history_id:Hist.decimalId?Hist.decimalId(historyId):canonicalBookId(historyId),
    p_expected_price:expectedPrice
  };
  if(!args.p_book_id)return {error:new Error("كىتاب ID تېپىلمىدى."),data:[]};
  if(!args.p_history_id)return {error:new Error(Hist.MISSING_HISTORY_ERROR||"تارىخ قۇرى تېپىلمىدى."),data:[]};
  if(typeof window.__kutadguAdminRollbackPrice==="function"){
    return window.__kutadguAdminRollbackPrice(args.p_book_id,args.p_history_id,args.p_expected_price);
  }
  if(!db)return {error:new Error("ساندان يوق."),data:[]};
  const {data,error}=await db.rpc("rollback_book_price",args);
  return {error,data};
}
function invalidatePriceRelatedPreviews(){
  invalidateBulkPricePreview();
  invalidateBulkResetPreview();
  closeBulkPriceHighRiskModal();
  closeBulkResetHighRiskModal();
  if($("#bulkPriceModal")&&!$("#bulkPriceModal").hidden)renderBulkPricePreview();
  if($("#bulkResetModal")&&!$("#bulkResetModal").hidden)renderBulkResetPreview();
}
async function savePriceRollback(){
  if(priceRollbackInFlight)return;
  const draft=priceRollbackDraft;
  if(!draft)return;
  priceRollbackInFlight=true;
  const save=$("#priceRollbackSaveBtn");
  if(save){save.disabled=true;save.textContent="ساقلىنىۋاتىدۇ..."}
  const st=$("#priceRollbackStatus");
  if(st)st.textContent="ساقلىنىۋاتىدۇ...";
  setPriceRollbackError("");
  try{
    const fresh=await fetchBook(draft.bookId);
    if(!fresh)throw new Error(Hist.MISSING_BOOK_ERROR||"كىتاب تېپىلمىدى.");
    if(Hist.isStaleCurrentPrice&&Hist.isStaleCurrentPrice(draft.loadedPrice,fresh.price)){
      throw new Error(Hist.STALE_PRICE_ERROR||"باھا باشقا بەتتە ئۆزگەرتىلگەن. كىتابنى قايتا ئېچىپ قايتا سىناڭ.");
    }
    const {error,data}=await persistPriceRollback(draft.bookId,draft.historyId,draft.loadedPrice);
    if(error){
      if(isMissingPriceHistory(error))throw new Error(Hist.MISSING_TABLE_ERROR||"باھا تارىخى جەدۋىلى تېخى سانداندا يوق. STAGE65_PRICE_HISTORY.sql نى Supabase SQL Editor دا ئىجرا قىلىڭ.");
      throw error;
    }
    const saved=Array.isArray(data)&&data[0]?data[0]:null;
    const nextPrice=saved&&Object.prototype.hasOwnProperty.call(saved,"price")?saved.price:draft.targetPrice;
    const nextOriginal=saved&&Object.prototype.hasOwnProperty.call(saved,"original_price")
      ?saved.original_price
      :(editing&&String(editing.id)===String(draft.bookId)?editing.original_price:null);
    if(editing&&String(editing.id)===String(draft.bookId)){
      editing={...editing,price:nextPrice,original_price:nextOriginal};
    }
    if($("#bookPrice"))$("#bookPrice").value=nextPrice==null||nextPrice===""?"":nextPrice;
    if(Prod.mergeBookPatch){
      books=Prod.mergeBookPatch(books,draft.bookId,{price:nextPrice});
      if(previewBooksMaster.length)previewBooksMaster=Prod.mergeBookPatch(previewBooksMaster,draft.bookId,{price:nextPrice});
    }
    if(Array.isArray(window.__kutadguAdminPreviewBooks)){
      window.__kutadguAdminPreviewBooks=Prod.mergeBookPatch?Prod.mergeBookPatch(window.__kutadguAdminPreviewBooks,draft.bookId,{price:nextPrice}):window.__kutadguAdminPreviewBooks;
    }
    invalidatePriceRelatedPreviews();
    renderOriginalPriceStatus(nextOriginal,{create:false});
    priceRollbackInFlight=false;
    closePriceRollbackModal();
    renderPriceHistoryMeta();
    await loadPriceHistory({reset:true});
    if(db)await Promise.all([loadBooks(),loadStats()]);
    else renderBooks();
  }catch(err){
    setPriceRollbackError(uyError(err));
    if(st)st.textContent="";
  }finally{
    priceRollbackInFlight=false;
    if(save){save.disabled=false;save.textContent="بۇ باھاغا قايتۇرۇش"}
  }
}
function setQuickEditError(msg){
  const err=$("#quickEditError");
  const st=$("#quickEditStatus");
  if(err){
    err.hidden=!msg;
    err.textContent=msg||"";
  }
  if(st&&msg)st.textContent="";
}
function closeQuickEdit(){
  const modalEl=$("#quickEditModal");
  if(modalEl)modalEl.hidden=true;
  quickSaveInFlight=false;
  const save=$("#quickEditSave");
  if(save){save.disabled=false;save.textContent="ساقلاش"}
  const id=$("#quickEditId")?$("#quickEditId").value:"";
  const live=id?document.querySelector(`[data-quick-edit="${CSS.escape?CSS.escape(id):id}"]`):null;
  const target=live||quickEditReturnFocus;
  if(target&&typeof target.focus==="function")target.focus();
  quickEditReturnFocus=null;
}
async function openQuickEdit(id,trigger){
  let b=books.find(x=>String(x.id)===String(id));
  if(!b&&db){
    try{b=await fetchBook(id)}catch(err){alertuyError(err);return}
  }
  if(!b)return;
  quickEditReturnFocus=trigger||document.activeElement;
  renderSourceOptions({quick:b.source||"",quickLabel:b.category||""});
  $("#quickEditId").value=b.id;
  $("#quickTitle").value=b.title||"";
  $("#quickAuthor").value=b.author||"";
  $("#quickPrice").value=b.price??"";
  $("#quickSource").value=b.source||"";
  if($("#quickStock"))setStockInputValue($("#quickStock"),b.stock);
  setStockStatusSelect($("#quickStockStatus"),b.stock_status);
  syncDerivedStockStatus();
  $("#quickCoverUrl").value=b.image_url||"";
  if($("#quickEditId"))$("#quickEditId").dataset.currentImageUrl=b.image_url||"";
  $("#quickIsActive").checked=b.is_active!==false;
  $("#quickIsRecommended").checked=b.is_recommended===true;
  $("#quickIsNew").checked=b.is_new===true;
  setQuickEditError("");
  const st=$("#quickEditStatus");
  if(st)st.textContent="";
  $("#quickEditModal").hidden=false;
  $("#quickTitle").focus();
}
function collectQuickEditInput(){
  return {
    title:$("#quickTitle")?$("#quickTitle").value:"",
    author:$("#quickAuthor")?$("#quickAuthor").value:"",
    price:$("#quickPrice")?$("#quickPrice").value:"",
    source:$("#quickSource")?$("#quickSource").value:"",
    category:sourceCategory($("#quickSource")?$("#quickSource").value:""),
    stock:$("#quickStock")?$("#quickStock").value:"",
    stock_status:$("#quickStockStatus")?$("#quickStockStatus").value:"",
    image_url:$("#quickCoverUrl")?$("#quickCoverUrl").value:"",
    is_active:$("#quickIsActive")?$("#quickIsActive").checked:true,
    is_recommended:$("#quickIsRecommended")?$("#quickIsRecommended").checked:false,
    is_new:$("#quickIsNew")?$("#quickIsNew").checked:false
  };
}
async function persistQuickEdit(id,patch){
  if(typeof window.__kutadguAdminPersistQuick==="function"){
    return window.__kutadguAdminPersistQuick(id,patch);
  }
  if(!db)return {error:null};
  const payload=Prod.stripProtectedFields?Prod.stripProtectedFields(patch):{...patch};
  let result=await persistBookRow(payload,"UPDATE",id);
  if(result&&result.error&&Object.prototype.hasOwnProperty.call(payload,"stock")&&isMissingStockColumnError(result.error)){
    disableStockColumn();
    delete payload.stock;
    result=await persistBookRow(payload,"UPDATE",id);
  }
  if(result&&result.error&&Object.prototype.hasOwnProperty.call(payload,"stock_status")&&isMissingStockStatusColumnError(result.error)){
    disableStockStatusColumn();
    delete payload.stock_status;
    result=await persistBookRow(payload,"UPDATE",id);
  }
  return result;
}
async function saveQuickEdit(e){
  if(e)e.preventDefault();
  if(quickSaveInFlight)return;
  const id=$("#quickEditId")?$("#quickEditId").value:"";
  if(!id){setQuickEditError("كىتاب ID تېپىلمىدى.");return}
  const built=Prod.buildQuickEditPatch?Prod.buildQuickEditPatch(collectQuickEditInput(),{presentBookCols,currentImageUrl:$("#quickEditId")&&$("#quickEditId").dataset.currentImageUrl||""}):{ok:false,error:"تېز تەھرىر يوق"};
  if(!built.ok){setQuickEditError(built.error);return}
  const save=$("#quickEditSave");
  quickSaveInFlight=true;
  if(save){save.disabled=true;save.textContent="ساقلىنىۋاتىدۇ..."}
  setQuickEditError("");
  const st=$("#quickEditStatus");
  if(st)st.textContent="ساقلىنىۋاتىدۇ...";
  try{
    const {error}=await persistQuickEdit(id,built.patch);
    if(error)throw error;
    if(Prod.mergeBookPatch)books=Prod.mergeBookPatch(books,id,built.patch);
    if(previewBooksMaster.length)previewBooksMaster=Prod.mergeBookPatch(previewBooksMaster,id,built.patch);
    renderBooks();
    if(st)st.textContent="ساقلاندى ✅";
    if(db)await Promise.all([loadBooks(),loadStats()]);
  }catch(err){
    setQuickEditError("ساقلاش مەغلۇپ بولدى: "+uyError(err));
    if(st)st.textContent="";
  }finally{
    quickSaveInFlight=false;
    if(save){save.disabled=false;save.textContent="ساقلاش"}
  }
}
function syncProblemFilterUi(){
  const current=String(listFilters.problem||"");
  document.querySelectorAll("[data-problem-filter]").forEach(btn=>{
    const on=String(btn.dataset.problemFilter||"")===current;
    btn.classList.toggle("is-active",on);
    btn.setAttribute("aria-pressed",on?"true":"false");
  });
}
function applyProblemChip(which){
  listFilters.problem=String(which||"");
  listPage=0;
  syncProblemFilterUi();
  refreshBookList();
}
function previewFilterOpts(){
  return {
    stockSupported:presentBookCols.has("stock"),
    stockStatusSupported:presentBookCols.has("stock_status"),
    isbnSupported:isbnColumn,
    descriptionSupported:true
  };
}
function refreshPreviewBooks(){
  const master=previewBooksMaster.length?previewBooksMaster:(Array.isArray(window.__kutadguAdminPreviewBooks)?window.__kutadguAdminPreviewBooks:books);
  const filtered=Prod.filterLoadedBooks?Prod.filterLoadedBooks(master,listFilters,previewFilterOpts()):master;
  books=filtered;
  listTotal=filtered.length;
  renderBooks();
  renderPager();
  renderSelection();
  if(presentBookCols.has("stock")){
    const lib=stockLib();
    renderUnconfiguredStock(lib.countUnconfiguredActiveBooks?lib.countUnconfiguredActiveBooks(master):null);
  }else{
    renderUnconfiguredStock(null);
  }
}
function refreshBookList(){
  if(db)loadBooks();
  else refreshPreviewBooks();
}
function setBulkResult(msg,type){
  const el=$("#adminBulkResult");
  if(!el)return;
  el.hidden=!msg;
  el.textContent=msg||"";
  el.className=`admin-help admin-bulk-result ${type||""}`.trim();
}
function closeBulkConfirm(result){
  const modalEl=$("#bulkConfirmModal");
  if(modalEl)modalEl.hidden=true;
  const resolve=bulkConfirmResolver;
  bulkConfirmResolver=null;
  if(resolve)resolve(!!result);
}
function requestBulkConfirm({count,field,value}){
  const text=Prod.formatBulkConfirm?Prod.formatBulkConfirm({count,field,value}):`${count} ${field} ${value}`;
  const countEl=$("#bulkConfirmCount");
  if(countEl)countEl.textContent=`تاللانغان: ${count} دانە كىتاب`;
  const pre=$("#bulkConfirmText");
  if(pre)pre.textContent=text;
  const modalEl=$("#bulkConfirmModal");
  if(!modalEl)return Promise.resolve(window.confirm(text));
  modalEl.hidden=false;
  $("#bulkConfirmOk")&&$("#bulkConfirmOk").focus();
  return new Promise(resolve=>{bulkConfirmResolver=resolve});
}

async function detectOptionalGalleryColumn(){
  if(!db)return;
  const {error}=await db.from("books").select("gallery_images").limit(1);
  const missing=!!error&&(error.code==="42703"||/gallery_images/.test(String(error.message||"")));
  if(missing)presentBookCols.delete("gallery_images");
  else if(!error)presentBookCols.add("gallery_images");
  document.querySelectorAll('[data-book-col="gallery_images"]').forEach(el=>{
    el.hidden=!presentBookCols.has("gallery_images");
  });
}
async function detectOptionalKidsColumn(){
  if(!db)return;
  try{
    const {error}=await db.from("books").select("is_kids").limit(1);
    kidsColumn=!error;
  }catch(err){
    console.warn(err);
  }
  document.querySelectorAll("[data-kids-col]").forEach(el=>{el.hidden=!kidsColumn});
}
async function detectOptionalStockColumn(){
  if(!db)return;
  try{
    const {error}=await db.from("books").select("stock").limit(1);
    if(error&&isMissingStockColumnError(error)){
      disableStockColumn();
      return;
    }
    if(!error)enableStockColumn();
  }catch(err){
    console.warn(err);
  }
}
async function detectOptionalStockStatusColumn(){
  if(!db)return;
  try{
    const {error}=await db.from("books").select("stock_status").limit(1);
    if(error&&isMissingStockStatusColumnError(error)){
      disableStockStatusColumn();
      return;
    }
    if(!error)enableStockStatusColumn();
  }catch(err){
    console.warn(err);
  }
}
function isMissingCoverSha256ColumnError(error){
  const msg=String(error&&error.message||"");
  const code=String(error&&error.code||"");
  return /cover_sha256|cover_dhash/i.test(msg)&&(code==="42703"||code==="PGRST204"||/does not exist/i.test(msg)||/schema cache/i.test(msg));
}
function disableCoverSha256Column(){
  LIVE_OPTIONAL_BOOK_COLS.cover_sha256=false;
  LIVE_OPTIONAL_BOOK_COLS.cover_dhash=false;
  const spec=window.KUTADGU_BOOKS_SCHEMA||{optionalColumns:{}};
  spec.optionalColumns=spec.optionalColumns||{};
  spec.optionalColumns.cover_sha256=false;
  spec.optionalColumns.cover_dhash=false;
  window.KUTADGU_BOOKS_SCHEMA=spec;
  applyBooksSchema();
}
function enableCoverSha256Column(){
  LIVE_OPTIONAL_BOOK_COLS.cover_sha256=true;
  LIVE_OPTIONAL_BOOK_COLS.cover_dhash=true;
  const spec=window.KUTADGU_BOOKS_SCHEMA||{optionalColumns:{}};
  spec.optionalColumns=spec.optionalColumns||{};
  spec.optionalColumns.cover_sha256=true;
  spec.optionalColumns.cover_dhash=true;
  window.KUTADGU_BOOKS_SCHEMA=spec;
  applyBooksSchema();
}
async function detectOptionalCoverSha256Column(){
  if(!db)return;
  try{
    const {error}=await db.from("books").select("cover_sha256,cover_dhash").limit(1);
    if(error&&isMissingCoverSha256ColumnError(error)){
      disableCoverSha256Column();
      return;
    }
    if(!error)enableCoverSha256Column();
  }catch(err){
    console.warn(err);
  }
}
function isMissingColorPrintColumnError(error){
  const msg=String(error&&error.message||"");
  const code=String(error&&error.code||"");
  return /is_color_print/i.test(msg)&&(code==="42703"||code==="PGRST204"||/does not exist/i.test(msg)||/schema cache/i.test(msg));
}
function disableColorPrintColumn(){
  LIVE_OPTIONAL_BOOK_COLS.is_color_print=false;
  const spec=window.KUTADGU_BOOKS_SCHEMA||{optionalColumns:{}};
  spec.optionalColumns=spec.optionalColumns||{};
  spec.optionalColumns.is_color_print=false;
  window.KUTADGU_BOOKS_SCHEMA=spec;
  applyBooksSchema();
}
function enableColorPrintColumn(){
  LIVE_OPTIONAL_BOOK_COLS.is_color_print=true;
  const spec=window.KUTADGU_BOOKS_SCHEMA||{optionalColumns:{}};
  spec.optionalColumns=spec.optionalColumns||{};
  spec.optionalColumns.is_color_print=true;
  window.KUTADGU_BOOKS_SCHEMA=spec;
  applyBooksSchema();
}
async function detectOptionalColorPrintColumn(){
  if(!db)return;
  try{
    const {error}=await db.from("books").select("is_color_print").limit(1);
    if(error&&isMissingColorPrintColumnError(error)){
      disableColorPrintColumn();
      return;
    }
    if(!error)enableColorPrintColumn();
  }catch(err){
    console.warn(err);
  }
}
function isMissingInteriorPrintTypeColumnError(error){
  const msg=String(error&&error.message||"");
  const code=String(error&&error.code||"");
  return /interior_print_type/i.test(msg)&&(code==="42703"||code==="PGRST204"||/does not exist/i.test(msg)||/schema cache/i.test(msg));
}
function disableInteriorPrintTypeColumn(){
  LIVE_OPTIONAL_BOOK_COLS.interior_print_type=false;
  const spec=window.KUTADGU_BOOKS_SCHEMA||{optionalColumns:{}};
  spec.optionalColumns=spec.optionalColumns||{};
  spec.optionalColumns.interior_print_type=false;
  window.KUTADGU_BOOKS_SCHEMA=spec;
  applyBooksSchema();
}
function enableInteriorPrintTypeColumn(){
  LIVE_OPTIONAL_BOOK_COLS.interior_print_type=true;
  const spec=window.KUTADGU_BOOKS_SCHEMA||{optionalColumns:{}};
  spec.optionalColumns=spec.optionalColumns||{};
  spec.optionalColumns.interior_print_type=true;
  window.KUTADGU_BOOKS_SCHEMA=spec;
  applyBooksSchema();
}
async function detectOptionalInteriorPrintTypeColumn(){
  if(!db)return;
  try{
    const {error}=await db.from("books").select("interior_print_type").limit(1);
    if(error&&isMissingInteriorPrintTypeColumnError(error)){
      disableInteriorPrintTypeColumn();
      return;
    }
    if(!error)enableInteriorPrintTypeColumn();
  }catch(err){
    console.warn(err);
  }
}
function galleryLib(){
  return window.KutadguGallery||{};
}
function normalizeGalleryField(value,coverUrl){
  const fn=galleryLib().normalizeGalleryImages;
  if(fn)return fn(value,{coverUrl,max:galleryLib().MAX_GALLERY_IMAGES||4});
  if(!Array.isArray(value))return [];
  return value.map(v=>String(v||"").trim()).filter(Boolean).slice(0,4);
}
function galleryPickCountText(count){
  const n=Math.max(0,Number(count)||0);
  if(!n)return "رەسىم تاللانمىدى";
  return `${n} رەسىم تاللاندى`;
}
function setGalleryPickStatus(count){
  const el=$("#bookGalleryPickStatus");
  if(el)el.textContent=galleryPickCountText(count);
}
function galleryTrashIcon(){
  return `<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" focusable="false"><path fill="currentColor" d="M9 3h6l1 2h4v2H4V5h4l1-2zm2 6h2v9h-2V9zm4 0h2v9h-2V9zM8 8h8l-.8 12.2A2 2 0 0 1 13.2 22h-2.4a2 2 0 0 1-2-1.8L8 8z"/></svg>`;
}
function resetGalleryDraft(urls){
  galleryDraft=(urls||[]).map(url=>({url,file:null,preview:url}));
  const input=$("#bookGallery");
  if(input)input.value="";
  setGalleryPickStatus(0);
  renderGalleryDraft();
}
// the new admin page shows the same pictures under its photo buttons
function announceGalleryDraft(){
  document.dispatchEvent(new CustomEvent("kutadgu:gallery-draft",{detail:{
    busy:saveInFlight,
    items:galleryDraft.map(item=>({preview:item.preview||item.url||"",isNew:!!item.file,state:item.state||""}))
  }}));
}
// nothing is removed while a save is sending the pictures
function removeGalleryDraft(i){
  if(saveInFlight||!galleryDraft[i])return;
  galleryDraft.splice(i,1);
  renderGalleryDraft();
}
function clearNewGalleryDraft(){
  if(saveInFlight)return;
  galleryDraft=galleryDraft.filter(item=>!item.file);
  renderGalleryDraft();
}
function renderGalleryDraft(){
  announceGalleryDraft();
  const host=$("#bookGalleryList");
  const statusEl=$("#bookGalleryStatus");
  const max=galleryLib().MAX_GALLERY_IMAGES||4;
  if(statusEl){
    statusEl.textContent=galleryDraft.length
      ?`${galleryDraft.length} / ${max} قوشۇمچە رەسىم`
      :"ھازىرچە قوشۇمچە رەسىم يوق.";
  }
  if(!host)return;
  host.innerHTML=galleryDraft.map((item,index)=>`<article class="admin-gallery-item">
      <img src="${esc(item.preview||item.url||"")}" alt="قوشۇمچە رەسىم ${index+1}">
      <div class="admin-gallery-item-actions">
        <button type="button" data-gallery-up="${index}" ${index===0?"disabled":""}>↑</button>
        <button type="button" data-gallery-down="${index}" ${index===galleryDraft.length-1?"disabled":""}>↓</button>
        <button type="button" class="admin-gallery-remove" data-gallery-remove="${index}" aria-label="${pendingEditMode?"رەسىمنى ئۆچۈرۈش":"ئۆچۈرۈش"}" title="${pendingEditMode?"رەسىمنى ئۆچۈرۈش":"ئۆچۈرۈش"}">${galleryTrashIcon()}</button>
      </div>
    </article>`).join("");
  host.querySelectorAll("[data-gallery-remove]").forEach(btn=>btn.onclick=()=>{
    removeGalleryDraft(Number(btn.dataset.galleryRemove));
  });
  host.querySelectorAll("[data-gallery-up]").forEach(btn=>btn.onclick=()=>{
    const i=Number(btn.dataset.galleryUp);
    if(i<=0||saveInFlight)return;
    const swap=galleryDraft[i-1];galleryDraft[i-1]=galleryDraft[i];galleryDraft[i]=swap;
    renderGalleryDraft();
  });
  host.querySelectorAll("[data-gallery-down]").forEach(btn=>btn.onclick=()=>{
    const i=Number(btn.dataset.galleryDown);
    if(i>=galleryDraft.length-1||saveInFlight)return;
    const swap=galleryDraft[i+1];galleryDraft[i+1]=galleryDraft[i];galleryDraft[i]=swap;
    renderGalleryDraft();
  });
}
function bindGalleryPicker(){
  const input=$("#bookGallery");
  const btn=$("#bookGalleryPickBtn");
  if(!input||input.dataset.galleryPickerBound==="1")return;
  input.dataset.galleryPickerBound="1";
  if(btn)btn.onclick=()=>input.click();
  input.addEventListener("change",()=>{
    const files=input.files||[];
    setGalleryPickStatus(files.length);
    addGalleryFiles(files);
    input.value="";
  });
}
function setCoverPickStatus(selected){
  const el=$("#bookCoverPickStatus");
  if(el)el.textContent=selected?"مۇقاۋا رەسىمى تاللاندى":"مۇقاۋا رەسىمى تاللانمىدى";
}
function releaseCoverSelection(){
  coverFormEpoch++;
  const input=$("#bookCover");
  if(input)input.value="";
  if(coverPreviewObjectUrl){
    try{URL.revokeObjectURL(coverPreviewObjectUrl)}catch(e){}
    coverPreviewObjectUrl="";
  }
  setCoverPickStatus(false);
}
function clearCoverPick(){
  releaseCoverSelection();
  if(editing&&editing.image_url){
    $("#bookCoverPreview").src=editing.image_url;
    $("#bookCoverPreview").style.visibility="visible";
    $("#bookCoverText").textContent="ھازىرقى مۇقاۋا — يېڭى ھۆججەت تاللانمىسا ئۆزگەرمەيدۇ";
  }else{
    $("#bookCoverPreview").src="";
    $("#bookCoverPreview").style.visibility="hidden";
    $("#bookCoverText").textContent="يېڭى ھۆججەت تاللانمىسا مۇقاۋا قوشۇلمايدۇ";
  }
}
function bindCoverPicker(){
  const input=$("#bookCover");
  const btn=$("#bookCoverPickBtn");
  if(!input||input.dataset.coverPickerBound==="1")return;
  input.dataset.coverPickerBound="1";
  if(btn)btn.onclick=()=>input.click();
  input.addEventListener("change",()=>{
    const file=input.files&&input.files[0];
    if(!file)return;
    const maxBytes=coverByteLimit();
    if(Number(file.size)>maxBytes){
      releaseCoverSelection();
      alert((window.KutadguCoverImage&&window.KutadguCoverImage.COVER_TOO_LARGE)||"مۇقاۋا رەسىمى بەك چوڭ (ئەڭ چوڭ 50MB). تېلېفون رەسىمى ياكى ئادەتتىكى سىكان قوبۇل قىلىنىدۇ؛ بۇ ھۆججەتنى كىچىكلىتىپ قايتا تاللاڭ.");
      return;
    }
    coverFormEpoch++;
    if(coverPreviewObjectUrl){
      try{URL.revokeObjectURL(coverPreviewObjectUrl)}catch(e){}
      coverPreviewObjectUrl="";
    }
    coverPreviewObjectUrl=URL.createObjectURL(file);
    setCoverPickStatus(true);
    $("#bookCoverPreview").src=coverPreviewObjectUrl;
    $("#bookCoverPreview").style.visibility="visible";
    $("#bookCoverText").textContent=file.name;
  });
  $("#clearCoverPick")&&($("#clearCoverPick").onclick=clearCoverPick);
}
async function readMagicMime(file){
  const sniff=galleryLib().sniffImageMime;
  if(!sniff||!file?.slice)return "";
  try{
    const buf=new Uint8Array(await file.slice(0,16).arrayBuffer());
    return sniff(buf);
  }catch(e){return ""}
}
async function addGalleryFiles(fileList){
  const files=[...fileList||[]];
  const max=galleryLib().MAX_GALLERY_IMAGES||4;
  const maxBytes=galleryLib().MAX_GALLERY_BYTES||8*1024*1024;
  const plan=(galleryLib().planGallerySelection||((c,n,m)=>{
    const room=Math.max(0,(m||4)-c);return {ok:n<=room,take:Math.min(n,room),skipped:Math.max(0,n-room)};
  }))(galleryDraft.length,files.length,max);
  if(!plan.take){
    alert(`ئەڭ كۆپ ${max} دانە قوشۇمچە رەسىم قوشقىلى بولىدۇ.`);
    return;
  }
  if(!plan.ok){
    alert(`ئەڭ كۆپ ${max} دانە قوشۇمچە رەسىم. پەقەت ${plan.take} دانىسى قوشۇلدى.`);
  }
  const chosen=files.slice(0,plan.take);
  for(const file of chosen){
    const magic=await readMagicMime(file);
    const mime=magic||String(file.type||"").toLowerCase();
    if(!(galleryLib().isAllowedGalleryMime||(t=>String(t||"").startsWith("image/")&&t!=="image/svg+xml"))(mime)){
      alert(`«${file.name}» رەسىم ھۆججىتى ئەمەس. JPEG / PNG / WebP / GIF قوبۇل قىلىنىدۇ.`);
      continue;
    }
    if(file.size>maxBytes){
      alert(`«${file.name}» بەك چوڭ (ئەڭ چوڭ 8MB).`);
      continue;
    }
    galleryDraft.push({url:"",file,preview:URL.createObjectURL(file)});
  }
  renderGalleryDraft();
}
function coverImageApi(){
  const api=window.KutadguCoverImage;
  if(!api||typeof api.optimizeUploadImage!=="function"||typeof api.prepareStorageUpload!=="function"||typeof api.uniqueStorageStamp!=="function"||typeof api.postR2CoverUpload!=="function"){
    throw new Error("رەسىم تەييارلاش تەييار ئەمەس.");
  }
  return api;
}
async function optimizeGalleryImage(file){
  return coverImageApi().optimizeUploadImage(file);
}
function storageToken(id){
  return String(id||"book").replace(/[^a-zA-Z0-9._-]/g,"-").slice(0,80)||"book";
}
async function adminAccessToken(){
  if(!db||!db.auth||typeof db.auth.getSession!=="function")throw new Error("كىرىش ۋاقتى توشتى. قايتا كىرىڭ.");
  const {data,error}=await db.auth.getSession();
  if(error)throw error;
  const token=data&&data.session&&data.session.access_token;
  if(!token)throw new Error("كىرىش ۋاقتى توشتى. قايتا كىرىڭ.");
  return token;
}
async function uploadPreparedBookImage(objectKey,prepared){
  const token=await adminAccessToken();
  const contentType=prepared&&prepared.options&&prepared.options.contentType;
  const url=await coverImageApi().postR2CoverUpload({
    token,
    objectKey,
    contentType,
    body:prepared&&prepared.body
  });
  // Shape and edge colors of the picture that was just stored (cover, inner page or set part). Never blocks the save.
  if(window.KutadguCoverMeta)await window.KutadguCoverMeta.saveForUpload(db,url,prepared&&prepared.body,contentType);
  return url;
}
async function uploadGalleryFile(id,file){
  assertCoverFileSize(file);
  const optimized=await optimizeGalleryImage(file);
  const ext=(optimized.name.split(".").pop()||"webp").toLowerCase().replace(/[^a-z0-9]/g,"")||"webp";
  const objectKey=`book-covers/${storageToken(id)}/gallery/${coverImageApi().uniqueStorageStamp()}.${ext}`;
  if(Idle.noteActivity&&!(Idle.readState&&Idle.readState().locked))Idle.noteActivity({force:true});
  const prepared=await coverImageApi().prepareStorageUpload(optimized);
  return uploadPreparedBookImage(objectKey,prepared);
}
async function collectGalleryUrls(id,stillWanted){
  if(!presentBookCols.has("gallery_images"))return [];
  const list=galleryDraft.slice();
  const uploads=list.filter(item=>item&&item.file);
  uploads.forEach(item=>{item.state="waiting"});
  if(uploads.length)renderGalleryDraft();
  const urls=[];
  let n=0;
  for(const item of list){
    if(stillWanted&&!stillWanted())return urls;
    if(item.file){
      n++;
      setSaveStatus((SaveGuard.STATUS&&SaveGuard.STATUS.gallery?SaveGuard.STATUS.gallery(n,uploads.length):"")||("قوشۇمچە رەسىم يوللىنىۋاتىدۇ: "+n+" / "+uploads.length));
      item.state="uploading";
      renderGalleryDraft();
      try{
        const uploadOne=()=>uploadGalleryFile(id,item.file);
        const url=SaveGuard.withTimeout
          ?await SaveGuard.withTimeout(uploadOne,SaveGuard.STORAGE_UPLOAD_MS,"gallery")
          :await uploadOne();
        urls.push(url);
        if(stillWanted&&!stillWanted())return urls;
        item.state="done";
        renderGalleryDraft();
      }catch(err){
        const why=SaveGuard.isSaveTimeout&&SaveGuard.isSaveTimeout(err)?"يوللاش ۋاقتى ئېشىپ كەتتى.":uyError(err);
        const wrapped=new Error("قوشۇمچە رەسىم "+n+" / "+uploads.length+" يوللانمىدى. ساقلاش توختىتىلدى. "+why);
        wrapped.step="gallery";
        throw wrapped;
      }
    }else if(item.url)urls.push(item.url);
  }
  return urls;
}

const KNOWN_SAMPLE_COVER_SHA256=new Set([
  "596d3ed8ffab73b6c5b9059cd97cba5e12e9222da66dd0efe5bf3eaaa4aae183",
  "2e144fd20d419c3360b53dca21ce97df2f105b7f637cc48644b043fddb4bc6b9"
]);
const KNOWN_SAMPLE_COVER_DHASH=new Set([
  "6305088ce639c9a0",
  "6305088ce638c9a0"
]);
const COVER_DHASH_REVIEW_DISTANCE=5; // same cutoff as scripts/audit-book-covers.js; distances 1–5 are review-only
function dhashDistance(hashA,hashB){
  const a=String(hashA||"").trim().toLowerCase();
  const b=String(hashB||"").trim().toLowerCase();
  if(!/^[0-9a-f]{16}$/.test(a)||!/^[0-9a-f]{16}$/.test(b))return null;
  let dist=0;
  for(let i=0;i<16;i++){
    let xor=parseInt(a[i],16)^parseInt(b[i],16);
    while(xor){dist+=xor&1;xor>>=1;}
  }
  return dist;
}
function isSampleDemoCoverUrl(src){
  return /(?:^|\/)(?:sample-book-cover(?:\(\d+\))?|carousel-sample-cover)\.png(?:$|\?)/i.test(String(src||"").trim());
}
function isKnownSampleCoverFingerprint(sha,visual){
  const hash=String(sha||"").trim().toLowerCase();
  const dhash=String(visual||"").trim().toLowerCase();
  return !!(hash&&KNOWN_SAMPLE_COVER_SHA256.has(hash))||!!(dhash&&KNOWN_SAMPLE_COVER_DHASH.has(dhash));
}
function coverByteLimit(){
  const fromImage=window.KutadguCoverImage&&window.KutadguCoverImage.MAX_COVER_BYTES;
  const fromGuard=SaveGuard.MAX_COVER_BYTES;
  return Number(fromImage||fromGuard)||50*1024*1024;
}
function assertCoverFileSize(file){
  if(file&&Number(file.size)>coverByteLimit()){
    throw new Error((window.KutadguCoverImage&&window.KutadguCoverImage.COVER_TOO_LARGE)||"مۇقاۋا رەسىمى بەك چوڭ (ئەڭ چوڭ 50MB). تېلېفون رەسىمى ياكى ئادەتتىكى سىكان قوبۇل قىلىنىدۇ؛ بۇ ھۆججەتنى كىچىكلىتىپ قايتا تاللاڭ.");
  }
}
async function coverSha256(file){
  if(!file)return "";
  if(!window.crypto||!window.crypto.subtle||typeof file.arrayBuffer!=="function"){
    throw new Error("مۇقاۋا fingerprint ھېسابلاشنى بۇ توركۆرگۈ قوللىمايدۇ. توركۆرگۈنى يېڭىلاپ قايتا سىناڭ.");
  }
  const bytes=await file.arrayBuffer();
  const digest=await window.crypto.subtle.digest("SHA-256",bytes);
  return Array.from(new Uint8Array(digest)).map(b=>b.toString(16).padStart(2,"0")).join("");
}
function coverDhashFromBitmap(bitmap){
  const canvas=document.createElement("canvas");
  canvas.width=9;canvas.height=8;
  const ctx=canvas.getContext("2d",{alpha:false});
  ctx.drawImage(bitmap,0,0,9,8);
  const data=ctx.getImageData(0,0,9,8).data;
  let bits="";
  const gray=(x,y)=>{
    const i=(y*9+x)*4;
    return data[i]*0.299+data[i+1]*0.587+data[i+2]*0.114;
  };
  for(let y=0;y<8;y++)for(let x=0;x<8;x++)bits+=gray(x,y)>gray(x+1,y)?"1":"0";
  let hex="";
  for(let i=0;i<bits.length;i+=4)hex+=parseInt(bits.slice(i,i+4),2).toString(16);
  return hex;
}
async function coverDhash(file){
  if(!file)return "";
  if(typeof createImageBitmap!=="function")throw new Error("مۇقاۋا كۆرۈنۈش fingerprint ھېسابلاشنى بۇ توركۆرگۈ قوللىمايدۇ. توركۆرگۈنى يېڭىلاڭ.");
  assertCoverFileSize(file);
  const bitmap=await createImageBitmap(file);
  try{
    return coverDhashFromBitmap(bitmap);
  }finally{
    bitmap.close?.();
  }
}
function closeCoverBitmap(bitmap){
  if(!bitmap||bitmap.__kutadguClosed)return;
  try{bitmap.__kutadguClosed=true;}catch(e){}
  try{bitmap.close&&bitmap.close();}catch(e){}
}
async function decodeCoverBitmap(file){
  if(typeof createImageBitmap!=="function")throw new Error("مۇقاۋا كۆرۈنۈش fingerprint ھېسابلاشنى بۇ توركۆرگۈ قوللىمايدۇ. توركۆرگۈنى يېڭىلاڭ.");
  assertCoverFileSize(file);
  let bitmap=null;
  const pending=createImageBitmap(file).then(function(bmp){bitmap=bmp;return bmp;});
  try{
    if(!SaveGuard.withTimeout)return await pending;
    return await SaveGuard.withTimeout(function(){return pending;},SaveGuard.IMAGE_DECODE_MS,"decode");
  }catch(err){
    if(bitmap)closeCoverBitmap(bitmap);
    else pending.then(closeCoverBitmap).catch(function(){});
    throw err;
  }
}
async function findCoverFingerprintConflict(hash,dhash,excludeId,signal){
  const sha=String(hash||"").trim().toLowerCase();
  const visual=String(dhash||"").trim().toLowerCase();
  if((!sha&&!visual)||!presentBookCols.has("cover_sha256")||!presentBookCols.has("cover_dhash")||!db)return null;
  const filters=[];
  if(sha)filters.push("cover_sha256.eq."+sha);
  if(visual)filters.push("cover_dhash.eq."+visual);
  let query=db.from("books").select("id,title").or(filters.join(",")).limit(2);
  const skip=canonicalBookId(excludeId);
  if(skip)query=query.neq("id",skip);
  query=applySaveAbort(query,signal);
  const {data,error}=await query;
  if(error){
    if(isMissingCoverSha256ColumnError(error)){
      disableCoverSha256Column();
      return null;
    }
    throw error;
  }
  return Array.isArray(data)&&data.length?data[0]:null;
}
async function fingerprintSelectedCover(file,excludeId,opts){
  const hooks=opts||{};
  assertCoverFileSize(file);
  const hash=await coverSha256(file);
  const visual=hooks.bitmap?coverDhashFromBitmap(hooks.bitmap):await coverDhash(file);
  if(isKnownSampleCoverFingerprint(hash,visual)){
    throw new Error("ئۆرنەك ياكى سىناق مۇقاۋىسىنى ھەقىقىي كىتاب مۇقاۋىسى قىلىپ ساقلىغىلى بولمايدۇ.");
  }
  if(presentBookCols.has("cover_sha256")&&presentBookCols.has("cover_dhash")){
    const runLookup=SaveGuard.withTimeout
      ?SaveGuard.withTimeout((signal)=>findCoverFingerprintConflict(hash,visual,excludeId,signal),SaveGuard.FINGERPRINT_MS,"fingerprint")
      :findCoverFingerprintConflict(hash,visual,excludeId);
    const conflict=await runLookup;
    if(conflict)throw new Error(duplicateCoverMessage(conflict));
    const nearMatches=await findCoverNearDhashMatches(visual,excludeId,hooks.onScanPage);
    const exactVisual=nearMatches.filter(match=>match.distance===0);
    if(exactVisual.length)throw new Error(duplicateCoverMessage(exactVisual[0]));
    await confirmNearCoverMatch(nearMatches);
  }
  return {hash,visual};
}
function duplicateCoverShaError(error){
  const code=String(error&&error.code||"");
  const msg=String(error&&error.message||error||"");
  return code==="23505"&&/cover_sha256|cover_dhash|books_cover_(?:sha256|dhash)_unique_idx/i.test(msg);
}
function duplicateCoverMessage(book){
  const title=book&&book.title?" «"+book.title+"»":"";
  const id=book&&book.id!=null?" (ID "+book.id+")":"";
  return "بۇ مۇقاۋا ئاللىقاچان باشقا كىتابقا"+title+id+" باغلانغان. ھەر كىتابقا ئۆزىنىڭ مۇقاۋىسىنى تاللاڭ.";
}
async function findCoverNearDhashMatches(dhash,excludeId,onPage){
  const visual=String(dhash||"").trim().toLowerCase();
  if(!/^[0-9a-f]{16}$/.test(visual)||!presentBookCols.has("cover_dhash")||!db)return [];
  const skip=canonicalBookId(excludeId);
  const matches=[];
  const pageSize=500;
  for(let page=1,from=0;;page++,from+=pageSize){
    if(typeof onPage==="function")onPage(page);
    const query=db.from("books").select("id,title,cover_dhash").not("cover_dhash","is",null).order("id",{ascending:true});
    const runPage=async (signal)=>{
      const {data,error}=await applySaveAbort(query,signal).range(from,from+pageSize-1);
      return {data,error};
    };
    const pageResult=SaveGuard.withTimeout
      ?await SaveGuard.withTimeout(runPage,SaveGuard.DHASH_PAGE_MS,"dhash-page")
      :await runPage();
    const {data,error}=pageResult;
    if(error){
      if(isMissingCoverSha256ColumnError(error)){disableCoverSha256Column();return [];}
      throw error;
    }
    const rows=Array.isArray(data)?data:[];
    rows.forEach(row=>{
      if(skip&&String(row.id)===String(skip))return;
      const dist=dhashDistance(visual,row.cover_dhash);
      if(dist==null||dist>COVER_DHASH_REVIEW_DISTANCE)return;
      matches.push({id:row.id,title:row.title||"",cover_dhash:row.cover_dhash,distance:dist});
    });
    if(rows.length<pageSize)break;
  }
  matches.sort((a,b)=>a.distance-b.distance||Number(a.id)-Number(b.id));
  return matches;
}
function nearCoverDecisionMessage(match){
  const title=match&&match.title?" «"+match.title+"»":"";
  const id=match&&match.id!=null?" (ID "+match.id+")":"";
  const dist=match&&match.distance!=null?String(match.distance):"?";
  return "بۇ مۇقاۋا كىتاب"+title+id+" نىڭ مۇقاۋىسىغا بەك ئوخشايدۇ.\nكۆرۈنۈش ئارىلىقى: "+dist+".\nبۇ باشقا كىتابنىڭ مۇقاۋىسى بولسا ساقلىماڭ.\nبۇ كىتابنىڭ ئۆز مۇقاۋىسى ئىكەنلىكىنى جەزملەمسىز؟";
}
async function confirmNearCoverMatch(matches){
  const list=(matches||[]).filter(match=>match&&match.distance>0);
  if(!list.length)return;
  const message=nearCoverDecisionMessage(list[0]);
  if(typeof setSaveStatus==="function")setSaveStatus(saveStatusText("confirm")||"ئوخشاش مۇقاۋا جەزملەنمىسى كۈتۈلىۋاتىدۇ...");
  if(typeof confirm!=="function"||!confirm(message))throw new Error("ئوخشاش كۆرۈنۈشلۈك مۇقاۋا جەزملەنمىدى. ساقلاش توختىتىلدى.");
}
async function optimizeCover(file){
  return coverImageApi().optimizeUploadImage(file);
}
function skipAuthPreviewCoverUrl(id,file){
  const token=storageToken(id);
  const raw=String(file&&file.name||"cover");
  const ext=(raw.split(".").pop()||"png").toLowerCase().replace(/[^a-z0-9]/g,"")||"png";
  return "https://cdn.example/admin-preview-covers/"+token+"/"+Date.now().toString(36)+"-"+Math.random().toString(36).slice(2,8)+"."+ext;
}
async function uploadCover(id,file,opts){
  if(!file)return editing?.image_url||"";
  if(!db&&window.__kutadguSkipAdminAuth)return skipAuthPreviewCoverUrl(id,file);
  if(Idle.noteActivity&&!(Idle.readState&&Idle.readState().locked))Idle.noteActivity({force:true});
  // opts.prepared means the save path already decoded once and built the WebP.
  // The caller bounds the R2 upload wait with withTimeout.
  const optimized=opts&&opts.prepared?file:await optimizeCover(file);
  const ext=(optimized.name.split(".").pop()||"webp").toLowerCase().replace(/[^a-z0-9]/g,"")||"webp";
  const objectKey=`book-covers/${storageToken(id)}/${coverImageApi().uniqueStorageStamp()}.${ext}`;
  const prepared=await coverImageApi().prepareStorageUpload(optimized);
  return uploadPreparedBookImage(objectKey,prepared);
}
function seriesCoverKey(requestId,position,ext){
  const id=String(requestId||"").toLowerCase();
  const part=Number(position);
  if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id))throw new Error("ساقلاش نومۇرى توغرا ئەمەس.");
  if(!Number.isInteger(part)||part<1||part>100)throw new Error("قىسىم نومۇرى توغرا ئەمەس.");
  return `book-covers/series-new/${id}/part-${part}-${coverImageApi().uniqueStorageStamp()}.${ext}`;
}
async function uploadSeriesPartCover(requestId,position,file){
  if(!file)throw new Error("مۇقاۋا كېرەك.");
  if(!db&&window.__kutadguSkipAdminAuth){
    const ext=(String(file.name||"cover").split(".").pop()||"webp").toLowerCase().replace(/[^a-z0-9]/g,"")||"webp";
    const key=seriesCoverKey(requestId,position,ext==="jpeg"?"jpg":ext);
    const url="https://www.kutadgubilik.com/__r2/"+key.split("/").map(encodeURIComponent).join("/");
    return {url,key};
  }
  assertCoverFileSize(file);
  const optimized=await optimizeCover(file);
  const ext=(optimized.name.split(".").pop()||"webp").toLowerCase().replace(/[^a-z0-9]/g,"")||"webp";
  const objectKey=seriesCoverKey(requestId,position,ext);
  const prepared=await coverImageApi().prepareStorageUpload(optimized);
  const url=await uploadPreparedBookImage(objectKey,prepared);
  return {url,key:objectKey};
}
async function discardUnusedSeriesCover(key){
  const objectKey=String(key||"").trim();
  if(!/^book-covers\/series-new\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/part-[1-9][0-9]{0,2}-[A-Za-z0-9._-]+\.(?:webp|jpe?g|png)$/i.test(objectKey)){
    throw new Error("بۇ رەسىم يولى تازىلانمايدۇ.");
  }
  if(!db&&window.__kutadguSkipAdminAuth){
    window.__kutadguDiscardedSeriesCovers=window.__kutadguDiscardedSeriesCovers||[];
    window.__kutadguDiscardedSeriesCovers.push(objectKey);
    return {ok:true,key:objectKey};
  }
  const token=await adminAccessToken();
  const response=await fetch("/api/r2-series-cover-delete",{
    method:"POST",
    headers:{Authorization:`Bearer ${token}`,"x-kutadgu-object-key":objectKey}
  });
  let payload=null;
  try{payload=await response.json()}catch(error){payload=null}
  if(!response.ok||!payload||payload.ok!==true)throw new Error(payload&&payload.error||"يېڭى مۇقاۋا تازىلانمىدى.");
  return payload;
}
window.kutadguUploadSeriesPartCover=uploadSeriesPartCover;
window.kutadguDiscardUnusedSeriesCover=discardUnusedSeriesCover;
window.kutadguUploadBookGallery=uploadBookGalleryFile;
window.kutadguPersistBookGallery=persistBookGallery;
async function persistBookRow(payload,operation,editingBookId,signal){
  if(Idle.noteActivity&&!(Idle.readState&&Idle.readState().locked))Idle.noteActivity({force:true});
  const op=Write.enforcePersistOperation?Write.enforcePersistOperation(operation,editingBookId):(canonicalBookId(editingBookId)?"UPDATE":(operation==="UPDATE"?"STOP":"INSERT"));
  logSavePlan({mode:op==="INSERT"?"create":"edit",editingBookId:canonicalBookId(editingBookId),operation:op});
  if(op==="STOP"){
    return {error:new Error("تەھرىرلەش ئۈچۈن كىتاب ID تېپىلمىدى. يېڭى قۇر قوشۇلمايدۇ.")};
  }
  if(typeof window.__kutadguAdminPersistBook==="function"){
    return window.__kutadguAdminPersistBook(payload,op,editingBookId);
  }
  if(op==="UPDATE"){
    const {data,error}=await applySaveAbort(db.from("books").update(payload).eq("id",editingBookId).select("id"),signal);
    if(error)return {error};
    if(!Array.isArray(data)||data.length!==1){
      return {error:new Error("بۇ كىتاب يېڭىلانمىدى. يېڭى قۇر قوشۇلمىدى.")};
    }
    return {error:null,data};
  }
  if(canonicalBookId(editingBookId)){
    return {error:new Error("CREATE cannot INSERT while a canonical book id is present.")};
  }
  const insertPayload={...payload};
  delete insertPayload.id;
  return applySaveAbort(db.from("books").insert(insertPayload).select("id"),signal);
}
async function uploadBookGalleryFile(bookId,file){
  if(!file)throw new Error("رەسىم كېرەك.");
  if(!db&&window.__kutadguSkipAdminAuth){
    const ext=(String(file.name||"page").split(".").pop()||"webp").toLowerCase().replace(/[^a-z0-9]/g,"")||"webp";
    const safeExt=/^(webp|png|gif|jpg|jpeg)$/.test(ext)?(ext==="jpeg"?"jpg":ext):"webp";
    const objectKey=`book-covers/${storageToken(bookId)}/gallery/${coverImageApi().uniqueStorageStamp()}.${safeExt}`;
    window.__kutadguGalleryUploads=window.__kutadguGalleryUploads||[];
    window.__kutadguGalleryUploads.push({bookId:String(bookId),key:objectKey,name:String(file.name||"")});
    return "https://www.kutadgubilik.com/__r2/"+objectKey.split("/").map(encodeURIComponent).join("/");
  }
  return uploadGalleryFile(bookId,file);
}
async function persistBookGallery(bookId,urls,coverUrl){
  const max=galleryLib().MAX_GALLERY_IMAGES||4;
  const incoming=(Array.isArray(urls)?urls:[]).map(value=>String(value||"").trim()).filter(Boolean);
  if(incoming.length>max){
    const error=new Error("gallery_images may contain at most 4 items");
    error.code="22023";
    throw error;
  }
  const list=normalizeGalleryField(incoming,coverUrl||"");
  if(!db&&window.__kutadguSkipAdminAuth){
    if(window.__galleryPersistFails){
      window.__galleryPersistFails-=1;
      throw new Error("gallery_persist_failed");
    }
    window.__kutadguPersistedGalleries=window.__kutadguPersistedGalleries||[];
    window.__kutadguPersistedGalleries.push({bookId:String(bookId),gallery_images:list});
    return {error:null,data:[{id:bookId}]};
  }
  if(typeof window.__kutadguAdminPersistBook==="function"){
    return window.__kutadguAdminPersistBook({gallery_images:list},"UPDATE",bookId);
  }
  if(!db)throw new Error("كىتاب ئۇلانمىدى.");
  const {data,error}=await db.from("books").update({gallery_images:list}).eq("id",bookId).select("id");
  if(error)throw error;
  if(!Array.isArray(data)||data.length!==1)throw new Error("ئىچ بەت رەسىمى ساقلانمىدى.");
  return {error:null,data};
}
async function refreshCatalogAfterSave(attempt){
  if(attempt!==saveAttempt)return;
  status($("#adminStatus"),saveStatusText("refresh")||"تىزىملىك يېڭىلىنىۋاتىدۇ...");
  let bookResult=null;
  let statsResult=null;
  try{
    const run=async (signal)=>Promise.all([
      loadBooks({signal,reportFailure:true}),
      loadStats({signal,reportFailure:true})
    ]);
    const pair=SaveGuard.withTimeout
      ?await SaveGuard.withTimeout(run,SaveGuard.CATALOG_REFRESH_MS,"refresh")
      :await run();
    bookResult=pair&&pair[0];
    statsResult=pair&&pair[1];
  }catch(err){
    if(attempt!==saveAttempt)return;
    status($("#adminStatus"),(SaveGuard.STATUS&&SaveGuard.STATUS.refreshFailed)||"كىتاب ساقلاندى، لېكىن تىزىملىك يېڭىلانمىدى. ساقلاش تاماملانغان.","warn");
    return;
  }
  if(attempt!==saveAttempt)return;
  if(!bookResult||bookResult.ok===false||!statsResult||statsResult.ok===false){
    status($("#adminStatus"),(SaveGuard.STATUS&&SaveGuard.STATUS.refreshFailed)||"كىتاب ساقلاندى، لېكىن تىزىملىك يېڭىلانمىدى. ساقلاش تاماملانغان.","warn");
  }
}
async function saveBook(e){
  e.preventDefault();
  if(saveInFlight||bookDescriptionValidation)return;
  const source=$("#bookSource").value;
  if(!source){alert("كىتاب تۈرىنى تاللاڭ.");return}
  const isbn=formatIsbn($("#bookIsbn").value);
  if(isbn&&!isbnLooksValid(isbn)){alert("ISBN 10 ياكى 13 خانىلىق بولسۇن (بوش قالدۇرۇشقا بولىدۇ).");return}
  const year=Bib.parsePublishYear?Bib.parsePublishYear($("#bookPublishYear").value):{ok:true,value:$("#bookPublishYear").value.trim()||null};
  if(!year.ok){alert(year.error);return}
  const pages=Bib.parsePages?Bib.parsePages($("#bookPages").value):{ok:true,value:$("#bookPages").value===""?null:Number($("#bookPages").value)};
  if(!pages.ok){alert(pages.error);return}
  const title=Quality.normalizeCatalogText?Quality.normalizeCatalogText($("#bookTitle").value):$("#bookTitle").value.trim();
  if(!title){alert("كىتاب ئىسمى كېرەك.");return}
  const creditPlan=currentCreditPlan();
  if(!creditPlan.ok){alert(creditPlan.message);return}
  const author=creditPlan.omitLegacy?(editing&&editing.author||""):(creditPlan.legacy.author||"");
  let stockValue;
  if(presentBookCols.has("stock")){
    const parsed=stockLib().requireConfiguredStock?stockLib().requireConfiguredStock($("#bookStock")&&$("#bookStock").value):(stockLib().parseAdminStock?stockLib().parseAdminStock($("#bookStock")&&$("#bookStock").value):{ok:false,error:"ئامبار سانى توغرا پۈتۈن سان بولسۇن."});
    if(!parsed.ok){alert(parsed.error);return}
    if(parsed.configured===false){alert("ئامبار سانىنى كىرگۈزۈڭ (0 ياكى ئۇنىڭدىن چوڭ پۈتۈن سان).");return}
    stockValue=parsed.value;
  }
  const plan=planCurrentSave();
  logSavePlan(plan);
  if(plan.operation==="STOP"||(Write.editMustStop&&Write.editMustStop(editing,$("#bookId").value,$("#bookForm")&&$("#bookForm").dataset.saveMode))){
    alert("تەھرىرلەش ئۈچۈن كىتاب ID تېپىلمىدى. يېڭى قۇر قوشۇلمايدۇ.");
    return;
  }
  const pendingSave=pendingEditMode||isPendingSubmissionRow(editing);
  let pendingReview=null;
  if(pendingSave){
    pendingReview=readPendingReviewFields();
    if(!pendingReview.ok){alert(pendingReview.error);return}
  }
  const editorEpoch=bookEditorEpoch;
  const validationToken={};
  bookDescriptionValidation=validationToken;
  const validationSubmit=$("#bookForm button[type='submit']");
  if(validationSubmit){
    validationSubmit.disabled=true;
    validationSubmit.textContent="ساقلىنىۋاتىدۇ...";
  }
  const descriptionText=$("#bookDescription")&&$("#bookDescription").value;
  let descriptionPlan;
  try{
    descriptionPlan=await bookDescriptionSavePlan(descriptionText);
  }catch(err){
    if(bookDescriptionValidation===validationToken)releaseBookDescriptionValidation(validationToken);
    alert("ساقلاش مەغلۇپ بولدى:\n"+uyError(err));
    return;
  }
  if(bookDescriptionValidation!==validationToken||bookEditorEpoch!==editorEpoch)return;
  if(!descriptionPlan||!descriptionPlan.ok){
    releaseBookDescriptionValidation(validationToken);
    if(!descriptionPlan||descriptionPlan.reason!=="stale"){
      alert(bookDescriptionError(descriptionPlan&&descriptionPlan.reason));
      syncBookDescriptionCount();
    }
    return;
  }
  bookDescriptionValidation=null;
  const isEdit=plan.operation==="UPDATE";
  const editingBookId=plan.editingBookId;
  const coverEpochAtSave=coverFormEpoch;
  const coverFile=$("#bookCover")&&$("#bookCover").files&&$("#bookCover").files[0]||null;
  function coverSelectionCurrent(){
    if(coverFormEpoch!==coverEpochAtSave)return false;
    const live=$("#bookCover")&&$("#bookCover").files&&$("#bookCover").files[0]||null;
    return live===coverFile;
  }
  if(!isEdit&&!pendingSave&&!coverFile){
    if(validationSubmit){
      validationSubmit.disabled=false;
      restoreBookSaveBtnLabel();
    }
    alert("يېڭى كىتابقا مۇقاۋا رەسىمى تاللاش كېرەك. باشقا كىتابنىڭ ياكى ئۆرنەك مۇقاۋىنىڭ رەسىمى ئىشلىتىلمەيدۇ.");
    return;
  }
  const submit=$("#bookForm button[type='submit']");
  const attempt=++saveAttempt;
  saveInFlight=true;
  saveStoppable=true; // nothing is written while the pictures are prepared and uploaded
  submit.disabled=true;
  submit.textContent="ساقلىنىۋاتىدۇ...";
  function releaseSaveUi(){
    if(attempt!==saveAttempt)return;
    saveInFlight=false;
    clearGalleryStates();
    if(submit){
      submit.disabled=false;
      restoreBookSaveBtnLabel();
    }
  }
  function stopForDuplicate(matches){
    renderCreateConflict(matches);
    setSaveStatus("");
    releaseSaveUi();
  }
  try{
    setSaveStatus(saveStatusText("duplicates")||"تەكرارلىق تەكشۈرۈلىۋاتىدۇ...");
    if(!Quality.shouldSkipCreateDuplicateCheck||!Quality.shouldSkipCreateDuplicateCheck(plan.operation)){
      const matches=SaveGuard.withTimeout
        ?await SaveGuard.withTimeout((signal)=>findCreateConflicts({title,author,isbn,excludeId:"",signal}),SaveGuard.DUPLICATE_MS,"duplicate")
        :await findCreateConflicts({title,author,isbn,excludeId:""});
      if(attempt!==saveAttempt)return;
      if(Quality.shouldWarnCreateDuplicates(plan.operation,matches)&&!createConflictAck){
        stopForDuplicate(matches);
        return;
      }
    }else if(isbn){
      const isbnHits=SaveGuard.withTimeout
        ?await SaveGuard.withTimeout((signal)=>findCreateConflicts({title:"",author:"",isbn,excludeId:editingBookId,signal}),SaveGuard.DUPLICATE_MS,"duplicate")
        :await findCreateConflicts({title:"",author:"",isbn,excludeId:editingBookId});
      if(attempt!==saveAttempt)return;
      const isbnOnly=isbnHits.filter(row=>(row.reasons||[]).includes("isbn"));
      if(isbnOnly.length&&!createConflictAck){
        stopForDuplicate(isbnOnly);
        return;
      }
    }
    const storageId=isEdit?editingBookId:(String($("#bookId").value||"").trim()||"book");
    if(!coverSelectionCurrent())throw new Error("مۇقاۋا تاللىشى ئۆزگەرگەن. قايتا تاللاپ ساقلاڭ.");
    let coverHash="",coverVisualHash="";
    let uploadFile=coverFile;
    if(coverFile){
      assertCoverFileSize(coverFile);
      setSaveStatus(saveStatusText("cover")||"مۇقاۋا تەكشۈرۈلىۋاتىدۇ...");
      const bitmap=await decodeCoverBitmap(coverFile);
      try{
        if(!coverSelectionCurrent()||attempt!==saveAttempt)throw new Error("مۇقاۋا تاللىشى ئۆزگەرگەن. قايتا تاللاپ ساقلاڭ.");
        const fp=await fingerprintSelectedCover(coverFile,isEdit?editingBookId:"",{
          bitmap,
          onScanPage:function(page){
            if(attempt!==saveAttempt)return;
            const label=SaveGuard.STATUS&&SaveGuard.STATUS.coverPage?SaveGuard.STATUS.coverPage(page):"";
            setSaveStatus(label||("مۇقاۋا سېلىشتۇرۇلىۋاتىدۇ (بەت "+page+")..."));
          }
        });
        if(!coverSelectionCurrent()||attempt!==saveAttempt)throw new Error("مۇقاۋا تاللىشى ئۆزگەرگەن. قايتا تاللاپ ساقلاڭ.");
        coverHash=fp.hash;
        coverVisualHash=fp.visual;
        setSaveStatus(saveStatusText("prepare")||"مۇقاۋا رەسىمى تەييارلىنىۋاتىدۇ...");
        uploadFile=SaveGuard.withTimeout
          ?await SaveGuard.withTimeout(()=>coverImageApi().optimizeUploadImage(coverFile,{bitmap}),SaveGuard.IMAGE_ENCODE_MS,"prepare")
          :await coverImageApi().optimizeUploadImage(coverFile,{bitmap});
      }finally{
        closeCoverBitmap(bitmap);
      }
    }
    if(!coverSelectionCurrent()||attempt!==saveAttempt)throw new Error("مۇقاۋا تاللىشى ئۆزگەرگەن. قايتا تاللاپ ساقلاڭ.");
    if(coverFile)setSaveStatus(saveStatusText("uploadCover")||"مۇقاۋا يوللىنىۋاتىدۇ...");
    const imageUrl=coverFile
      ?(SaveGuard.withTimeout
        ?await SaveGuard.withTimeout(()=>uploadCover(storageId,uploadFile,{prepared:true}),SaveGuard.STORAGE_UPLOAD_MS,"upload-cover")
        :await uploadCover(storageId,uploadFile,{prepared:true}))
      :await uploadCover(storageId,coverFile);
    if(!coverSelectionCurrent()||attempt!==saveAttempt)throw new Error("مۇقاۋا تاللىشى ئۆزگەرگەن. قايتا تاللاپ ساقلاڭ.");
    if(imageUrl&&Safe.isSafeCoverUrl&&!Safe.isSafeCoverUrl(imageUrl)){
      throw new Error(Safe.COVER_URL_ERROR||"مۇقاۋا URL بىخەتەر ئەمەس.");
    }
    const galleryUrls=await collectGalleryUrls(storageId,()=>attempt===saveAttempt);
    if(attempt!==saveAttempt)return;
    const row={
      title,
      author,
      price:$("#bookPrice").value===""?null:Number($("#bookPrice").value),
      category:sourceCategory(source),
      source,
      image_url:imageUrl,
      href:editing?.href||(isEdit?`book.html?id=${encodeURIComponent(editingBookId)}`:""),
      pages:pages.value,
      translator:$("#bookTranslator").value.trim()||null,
      language:$("#bookLanguage").value.trim(),
      publish_date:$("#bookPublishDate").value.trim(),
      publish_year:year.value,
      publisher:$("#bookPublisher").value.trim()||null,
      sales_count:Number($("#bookSalesCount").value)||0,
      is_active:$("#bookIsActive").checked,
      is_new:$("#bookIsNew").checked,
      is_recommended:$("#bookIsRecommended").checked
    };
    if(kidsColumn&&$("#bookIsKids"))row.is_kids=$("#bookIsKids").checked;
    if(!descriptionPlan.keepStored)row.description=descriptionPlan.text.trim();
    if(coverHash&&coverVisualHash&&presentBookCols.has("cover_sha256")&&presentBookCols.has("cover_dhash")){row.cover_sha256=coverHash;row.cover_dhash=coverVisualHash;}
    const coverPlan=Bib.canonicalOptionalForSave
      ?Bib.canonicalOptionalForSave($("#bookCoverType")?$("#bookCoverType").value:"",editing&&editing.cover_type,isEdit,Bib.normalizeCoverType)
      :{include:true,value:($("#bookCoverType")&&$("#bookCoverType").value)||null};
    if(coverPlan.include)row.cover_type=coverPlan.value;
    const sizePlan=Bib.canonicalOptionalForSave
      ?Bib.canonicalOptionalForSave($("#bookSize")?$("#bookSize").value:"",editing&&editing.book_size,isEdit,Bib.normalizeBookSize)
      :{include:true,value:($("#bookSize")&&$("#bookSize").value)||null};
    if(sizePlan.include)row.book_size=sizePlan.value;
    if(presentBookCols.has("gallery_images"))row.gallery_images=normalizeGalleryField(galleryUrls,imageUrl);
    if(isbnColumn)row.isbn=isbn;
    if(presentBookCols.has("stock"))row.stock=stockValue;
    if(presentBookCols.has("stock_status")){
      const statusParsed=readStockStatusSelect($("#bookStockStatus"));
      if(!statusParsed.ok){
        setSaveStatus("");
        releaseSaveUi();
        alert(statusParsed.error);
        return;
      }
      row.stock_status=statusParsed.value;
    }
    if(!pendingSave){
      if(presentBookCols.has("interior_print_type")){
        const printType=Bib.normalizeInteriorPrintType?Bib.normalizeInteriorPrintType($("#bookInteriorPrintType")&&$("#bookInteriorPrintType").value):((($("#bookInteriorPrintType")&&$("#bookInteriorPrintType").value)||"")||null);
        row.interior_print_type=printType||null;
        if(presentBookCols.has("is_color_print"))row.is_color_print=printType==="color";
      }
      if(presentBookCols.has("original_price")&&Orig.planInsertOriginalPrice&&Orig.planUpdateOriginalPrice){
        const planned=isEdit
          ?Orig.planUpdateOriginalPrice(editing&&editing.original_price,row.price,editing&&editing.price)
          :Orig.planInsertOriginalPrice(row.price);
        if(planned&&planned.include)row.original_price=planned.original_price;
      }
    }
    applyCreditColumns(row,creditPlan);
    saveStoppable=false; // from here the book itself is written
    setSaveStatus(saveStatusText("saving")||"كىتاب ساقلىنىۋاتىدۇ...");
    if(pendingSave){
      Object.assign(row,pendingReview.values);
      const pendingPayload=pendingEditPayload(row,imageUrl,galleryUrls,{keepStoredDescription:descriptionPlan.keepStored});
      if(creditPlan.omitLegacy||creditPlan.writeCredits){
        delete pendingPayload.author;
        delete pendingPayload.translator;
        delete pendingPayload.publisher;
      }
      const epoch=pendingSubmissionEpoch;
      const origin=await readMemberAdmin().catch(()=>({id:"",aal:""}));
      let pendingResult;
      try{
        pendingResult=SaveGuard.withTimeout
          ?await SaveGuard.withTimeout((signal)=>persistPendingSubmission(editingBookId,pendingPayload,signal),SaveGuard.BOOK_WRITE_MS,"write")
          :await persistPendingSubmission(editingBookId,pendingPayload);
      }catch(writeErr){
        if(attempt!==saveAttempt||!await pendingWriteStillCurrent(epoch,origin))return;
        throw writeErr;
      }
      if(attempt!==saveAttempt||!await pendingWriteStillCurrent(epoch,origin))return;
      if(pendingResult&&pendingResult.error)throw pendingResult.error;
      await finishContributorWrite(editingBookId,creditPlan);
      if(attempt!==saveAttempt||!await pendingWriteStillCurrent(epoch,origin))return;
      pendingSubmissionRequest+=1;
      const savedRow=pendingSubmissions.find(row=>String(row.id)===String(editingBookId));
      if(savedRow){
        Object.assign(savedRow,pendingPayload);
        if(!pendingRowMatchesTerm(savedRow,pendingSubmissionTerm()))forgetPendingSubmissionRow(editingBookId);
        else if(pendingSubmissionCommitted){
          pendingSubmissionCommitted={...pendingSubmissionCommitted,rows:pendingSubmissions.map(row=>({...row}))};
          renderPendingSubmissions();
        }
      }
      setSaveStatus(saveStatusText("saved")||"كىتاب ساقلاندى.");
      modal(false);
      showAdminSection("submissions",{skipLoad:true});
      releaseSaveUi();
      try{
        const refresh=SaveGuard.withTimeout
          ?await SaveGuard.withTimeout(()=>loadPendingSubmissions(),SaveGuard.CATALOG_REFRESH_MS,"refresh")
          :await loadPendingSubmissions();
        if(attempt!==saveAttempt||!await pendingWriteStillCurrent(epoch,origin)||(refresh&&refresh.stale))return;
        if(refresh&&refresh.ok===false)showPendingReadFailure(pendingReadContext(),"ئۆزگەرتىشلەر ساقلاندى، لېكىن تىزىملىك يېڭىلانمىدى.");
        else status($("#pendingSubmissionStatus"),"ئۆزگەرتىشلەر ساقلىنىپ بولدى.","ok");
      }catch(refreshErr){
        if(attempt!==saveAttempt||!await pendingWriteStillCurrent(epoch,origin))return;
        showPendingReadFailure(pendingReadContext(),"ئۆزگەرتىشلەر ساقلاندى، لېكىن تىزىملىك يېڭىلانمىدى.");
      }
      return;
    }
    const giftSnapshot=captureGiftOfferSnapshot();
    let payload=writeBookRow(row,{mode:isEdit?"update":"insert",omitId:!isEdit});
    if(isEdit&&Write.stripIdentityFields)payload=Write.stripIdentityFields(payload);
    let persistResult=null;
    async function runPersist(nextPayload,op,id){
      if(attempt!==saveAttempt)throw new Error("ساقلاش ئاللىقاچان ئالماشتى.");
      if(!coverSelectionCurrent())throw new Error("مۇقاۋا تاللىشى ئۆزگەرگەن. قايتا تاللاپ ساقلاڭ.");
      persistResult=SaveGuard.withTimeout
        ?await SaveGuard.withTimeout((signal)=>persistBookRow(nextPayload,op,id,signal),SaveGuard.BOOK_WRITE_MS,"write")
        :await persistBookRow(nextPayload,op,id);
      if(attempt!==saveAttempt)return persistResult&&persistResult.error;
      return persistResult&&persistResult.error;
    }
    let error=await runPersist(payload,plan.operation,editingBookId);
    if(error&&generatedIdError(error)&&plan.operation==="INSERT"){
      generatedAlwaysId=true;
      payload=writeBookRow(row,{omitId:true,mode:"insert"});
      error=await runPersist(payload,"INSERT","");
    }
    if(error&&/gallery_images/.test(String(error.message||""))){
      presentBookCols.delete("gallery_images");
      delete payload.gallery_images;
      error=await runPersist(payload,plan.operation,editingBookId);
    }
    const bibMissing=Bib.missingColumnsFromError?Bib.missingColumnsFromError(error):[];
    if(error&&bibMissing.length){
      const cols=Bib.BIB_OPTIONAL_COLS||bibMissing;
      disableBibColumns(cols);
      cols.forEach(col=>delete payload[col]);
      error=await runPersist(payload,plan.operation,editingBookId);
      if(!error){
        alert("تەرجىمان / نەشرىيات / نەشر يىلى / بەت سانى ستونى تېخى سانداندا يوق. STAGE61_BIBLIOGRAPHIC_METADATA.sql نى Supabase SQL Editor دا ئىجرا قىلىڭ. باشقا مەيدانلار ساقلاندى.");
      }
    }
    const sizeMissing=Bib.missingCoverSizeColumnsFromError?Bib.missingCoverSizeColumnsFromError(error):[];
    if(error&&sizeMissing.length){
      disableBibColumns(sizeMissing);
      sizeMissing.forEach(col=>delete payload[col]);
      error=await runPersist(payload,plan.operation,editingBookId);
      if(!error){
        alert("مۇقاۋا تۈرى / كىتاب ئۆلچىمى ستونى تېخى سانداندا يوق. STAGE62_COVER_TYPE_BOOK_SIZE.sql نى Supabase SQL Editor دا ئىجرا قىلىڭ. باشقا مەيدانلار ساقلاندى.");
      }
    }
    if(error&&payload&&payload.cover_type==null&&/null value/i.test(String(error.message||""))&&/cover_type/i.test(String(error.message||""))){
      payload.cover_type="";
      error=await runPersist(payload,plan.operation,editingBookId);
    }
    if(error&&Object.prototype.hasOwnProperty.call(payload||{},"stock")&&isMissingStockColumnError(error)){
      disableStockColumn();
      delete payload.stock;
      error=await runPersist(payload,plan.operation,editingBookId);
      if(!error){
        alert("stock ستونى تېخى سانداندا يوق. STAGE82_STOCK_FOUNDATION.sql نى Supabase SQL Editor دا ئىجرا قىلىڭ. باشقا مەيدانلار ساقلاندى.");
      }
    }
    if(error&&Object.prototype.hasOwnProperty.call(payload||{},"cover_sha256")&&isMissingCoverSha256ColumnError(error)){
      disableCoverSha256Column();
      delete payload.cover_sha256;
      delete payload.cover_dhash;
      error=await runPersist(payload,plan.operation,editingBookId);
    }
    if(error&&duplicateCoverShaError(error)){
      throw new Error("بۇ مۇقاۋا ئاللىقاچان باشقا كىتابقا باغلانغان. ھەر كىتابقا ئۆزىنىڭ مۇقاۋىسىنى تاللاڭ.");
    }
    if(error&&Object.prototype.hasOwnProperty.call(payload||{},"stock_status")&&isMissingStockStatusColumnError(error)){
      disableStockStatusColumn();
      delete payload.stock_status;
      error=await runPersist(payload,plan.operation,editingBookId);
      if(!error){
        alert("stock_status ستونى تېخى سانداندا يوق. STAGE85_STOCK_STATUS_OVERRIDE.sql نى Supabase SQL Editor دا ئىجرا قىلىڭ. باشقا مەيدانلار ساقلاندى.");
      }
    }
    if(error&&Object.prototype.hasOwnProperty.call(payload||{},"is_color_print")&&isMissingColorPrintColumnError(error)){
      disableColorPrintColumn();
      delete payload.is_color_print;
      error=await runPersist(payload,plan.operation,editingBookId);
      if(!error){
        alert("is_color_print ستونى تېخى سانداندا يوق. STAGE_COLOR_PRINT.sql نى Supabase SQL Editor دا ئىجرا قىلىڭ. باشقا مەيدانلار ساقلاندى.");
      }
    }
    if(error&&Object.prototype.hasOwnProperty.call(payload||{},"interior_print_type")&&isMissingInteriorPrintTypeColumnError(error)){
      disableInteriorPrintTypeColumn();
      delete payload.interior_print_type;
      error=await runPersist(payload,plan.operation,editingBookId);
      if(!error){
        alert("interior_print_type ستونى تېخى سانداندا يوق. STAGE_INTERIOR_PRINT_TYPE.sql نى Supabase SQL Editor دا ئىجرا قىلىڭ. باشقا مەيدانلار ساقلاندى.");
      }
    }
    if(error&&Object.prototype.hasOwnProperty.call(payload||{},"original_price")&&(/original_price/i.test(String(error.message||""))||/42703/.test(String(error.code||"")))){
      presentBookCols.delete("original_price");
      delete payload.original_price;
      error=await runPersist(payload,plan.operation,editingBookId);
      if(!error){
        alert("original_price ستونى تېخى سانداندا يوق. STAGE64_ORIGINAL_PRICE.sql نى Supabase SQL Editor دا ئىجرا قىلىڭ. باشقا مەيدانلار ساقلاندى.");
      }
    }
    if(error)throw error;
    if(attempt!==saveAttempt)return;
    const savedId=persistSavedId(persistResult,isEdit?editingBookId:"");
    if(!isEdit&&savedId){
      editing={id:savedId,author:(creditPlan.legacy&&creditPlan.legacy.author)||""};
      setSaveMode("edit");
      if($("#bookId"))$("#bookId").value=savedId;
    }
    await finishContributorWrite(savedId,creditPlan);
    rememberAdminSuggestionRow({
      title:row.title,
      author:(creditPlan.legacy&&creditPlan.legacy.author)||row.author,
      translator:(creditPlan.legacy&&creditPlan.legacy.translator)||row.translator,
      publisher:(creditPlan.legacy&&creditPlan.legacy.publisher)||row.publisher,
      isbn:isbnColumn?isbn:(row.isbn||"")
    },persistSavedId(persistResult,isEdit?editingBookId:""));
    const giftResult=await persistGiftOfferAfterBookSave(savedId,giftSnapshot);
    if(attempt!==saveAttempt)return;
    if(!giftResult||giftResult.ok!==true){
      setSaveStatus(giftResult&&giftResult.message||GIFT_PARTIAL);
      releaseSaveUi();
      return;
    }
    applyGiftOfferWriteResult(giftResult,giftSnapshot);
    setSaveStatus(saveStatusText("saved")||"كىتاب ساقلاندى.");
    modal(false);
    releaseSaveUi();
    if(attempt!==saveAttempt)return;
    document.dispatchEvent(new CustomEvent("kutadgu:admin-book-saved",{detail:{id:savedId?String(savedId):"",mode:isEdit?"edit":"create"}}));
    if(isEdit&&savedId){
      const savedDetail={id:String(savedId),title:payload.title,author:payload.author,price:payload.price,image_url:payload.image_url,is_active:payload.is_active};
      if(Object.prototype.hasOwnProperty.call(payload,"pages"))savedDetail.pages=payload.pages;
      if(Object.prototype.hasOwnProperty.call(payload,"stock"))savedDetail.stock=payload.stock;
      if(Object.prototype.hasOwnProperty.call(payload,"isbn"))savedDetail.isbn=payload.isbn;
      document.dispatchEvent(new CustomEvent("kutadgu:member-book-saved",{detail:savedDetail}));
    }
    await refreshCatalogAfterSave(attempt);
  }catch(err){
    if(attempt!==saveAttempt)return;
    setSaveStatus("");
    if(SaveGuard.isSaveTimeout&&SaveGuard.isSaveTimeout(err)&&err.step==="write"){
      alert(err.message||SaveGuard.WRITE_TIMEOUT_MESSAGE||"ساقلاش ۋاقتى ئېشىپ كەتتى. كىتاب تىزىملىكىنى تەكشۈرۈپ ئاندىن قايتا ساقلاڭ. مۇلازىمېتىر يېزىشنى تاماملىغان بولۇشى مۇمكىن.");
    }else{
      alert("ساقلاش مەغلۇپ بولدى:\n"+uyError(err));
    }
  }finally{
    if(attempt===saveAttempt)releaseSaveUi();
  }
}
async function toggleActive(id){
  const b=await fetchBook(id).catch(()=>null);if(!b)return;
  const next=b.is_active===false;
  const {error}=await db.from("books").update({is_active:next}).eq("id",id);
  if(error){alert(uyError(error));return}
  await Promise.all([loadBooks(),loadStats()]);
}
async function deleteBook(id){
  const b=await fetchBook(id).catch(()=>null);if(!b)return;
  if(!confirm(`«${b.title||id}» نى سانداندىن پۈتۈنلەي ئۆچۈرەمسىز؟\nبۇ مەشغۇلاتنى قايتۇرغىلى بولمايدۇ.`))return;
  const {error}=await db.from("books").delete().eq("id",id);
  if(error){
    alert(isBookHasCommittedStockError(error)
      ?"بۇ كىتاب ئىلگىرى سېتىلغان، شۇڭا ئۆچۈرگىلى بولمايدۇ. خېرىدارلارغا كۆرۈنمىسۇن دېسىڭىز، ئۇنى يوشۇرۇپ قويۇڭ."
      :"ئۆچۈرۈش مەغلۇپ بولدى:\n"+uyError(error));
    return;
  }
  selectedIds.delete(id);
  await Promise.all([loadBooks(),loadStats()]);
}
function catalogForSelectionHint(){
  const master=previewBooksMaster.length?previewBooksMaster:(Array.isArray(window.__kutadguAdminPreviewBooks)?window.__kutadguAdminPreviewBooks:[]);
  return master.length?master:books;
}
function renderSelectedScopeHint(kind){
  const isPrice=kind==="price";
  const settings=isPrice?readBulkPriceSettings():readBulkResetSettings();
  const wrap=$(isPrice?"#bulkPriceSelectedWrap":"#bulkResetSelectedWrap");
  const hint=$(isPrice?"#bulkPriceSelectedHint":"#bulkResetSelectedHint");
  const list=$(isPrice?"#bulkPriceSelectedList":"#bulkResetSelectedList");
  const selected=settings.scope==="selected";
  if(wrap)wrap.hidden=!selected;
  if(!selected){
    if(hint){hint.textContent="";hint.className="admin-help"}
    if(list){list.hidden=true;list.innerHTML=""}
    return;
  }
  const info=Price.describeSelectedScope?Price.describeSelectedScope(settings.selectedIds,catalogForSelectionHint()):{
    count:0,
    empty:!settings.selectedIds.length,
    text:settings.selectedIds.length?`تاللانغان كىتاب: ${settings.selectedIds.length}`:(Price.EMPTY_SELECTED_MESSAGE||"ئالدى بىلەن كىتاب تىزىملىكىدىن كىتاب تاللاڭ."),
    titles:[]
  };
  if(hint){
    hint.textContent=info.text||"";
    hint.className=info.empty?"admin-status warn":"admin-help";
  }
  if(list){
    const titles=info.titles||[];
    list.hidden=!titles.length;
    list.innerHTML=titles.map(title=>`<li>${esc(title)}</li>`).join("");
  }
}
function selectedIdList(){
  return [...new Set([...selectedIds].map(id=>String(id||"").trim()).filter(Boolean))];
}
function readBulkPriceSettings(){
  const scopeEl=document.querySelector('input[name="bulkPriceScope"]:checked');
  return {
    scope:scopeEl?scopeEl.value:"all",
    source:$("#bulkPriceCategory")?$("#bulkPriceCategory").value:"",
    operation:$("#bulkPriceOperation")?$("#bulkPriceOperation").value:"",
    amount:$("#bulkPriceAmount")?$("#bulkPriceAmount").value:"",
    selectedIds:selectedIdList()
  };
}
function setBulkPriceError(msg){
  const el=$("#bulkPriceError");
  if(!el)return;
  if(!msg){el.hidden=true;el.textContent="";return}
  el.hidden=false;
  el.textContent=msg;
}
function syncBulkPriceConfirm(){
  const btn=$("#bulkPriceConfirmBtn");
  if(!btn)return;
  const allowed=Price.canConfirm?Price.canConfirm(bulkPricePreview,readBulkPriceSettings()):false;
  btn.disabled=!allowed||bulkPriceInFlight;
}
function invalidateBulkPricePreview(){
  bulkPricePreview=null;
  bulkPricePreviewPage=0;
  closeBulkPriceHighRiskModal();
  renderBulkPricePreview();
  syncBulkPriceConfirm();
}
function syncBulkPriceScopeUi(){
  const settings=readBulkPriceSettings();
  const catWrap=$("#bulkPriceCategoryWrap");
  if(catWrap)catWrap.hidden=settings.scope!=="category";
  renderSelectedScopeHint("price");
  const previewBtn=$("#bulkPricePreviewBtn");
  const canPreview=Price.canRunPricePreview?Price.canRunPricePreview(settings):!(settings.scope==="selected"&&!settings.selectedIds.length);
  if(previewBtn)previewBtn.disabled=!canPreview||bulkPriceInFlight;
  syncBulkPriceConfirm();
}
function renderBulkPricePreview(){
  const summary=$("#bulkPriceSummary");
  const wrap=$("#bulkPricePreviewWrap");
  const list=$("#bulkPricePreviewList");
  const pager=$("#bulkPricePreviewPager");
  const zeroWarn=$("#bulkPriceZeroWarning");
  if(!bulkPricePreview||!bulkPricePreview.ok){
    if(summary){summary.hidden=true;summary.textContent=""}
    if(wrap)wrap.hidden=true;
    if(pager)pager.hidden=true;
    if(zeroWarn){zeroWarn.hidden=true;zeroWarn.textContent=""}
    return;
  }
  const opBit=Price.operationSummary?Price.operationSummary(bulkPricePreview.operation,bulkPricePreview.amount):"";
  if(summary){
    summary.hidden=false;
    summary.textContent=`نىشان: ${bulkPricePreview.targeted} · يېڭىلىنىدۇ: ${bulkPricePreview.updateCount} · ئۆتكۈزۈلدى: ${bulkPricePreview.skippedCount} · 0 ₺ بولىدۇ: ${bulkPricePreview.zeroCount||0} · مەشغۇلات: ${bulkPricePreview.operationLabel||""} (${opBit})`;
  }
  if(zeroWarn){
    const warn=bulkPricePreview.zeroWarning||{};
    if(warn.text){
      zeroWarn.hidden=false;
      zeroWarn.textContent=warn.text;
      zeroWarn.className=`admin-status ${warn.level==="error"?"error":"warn"}`;
    }else{
      zeroWarn.hidden=true;
      zeroWarn.textContent="";
    }
  }
  const page=Price.previewPage?Price.previewPage(bulkPricePreview.rows,bulkPricePreviewPage,Price.PREVIEW_PAGE_SIZE):{rows:bulkPricePreview.rows||[],page:0,pages:1};
  bulkPricePreviewPage=page.page;
  if(list){
    list.innerHTML=(page.rows||[]).map(row=>{
      const cls=row.negative?"is-block":row.skipped?"is-skip":"";
      const body=Price.formatPreviewLine?Price.formatPreviewLine(row):"";
      const [title,...rest]=String(body).split("\n");
      return `<div class="admin-bulk-price-row ${cls}"><strong>${esc(title)}</strong><span>${esc(rest.join(" "))}</span></div>`;
    }).join("");
  }
  if(wrap)wrap.hidden=!(page.rows||[]).length;
  if(pager){
    pager.hidden=page.pages<=1;
    if(page.pages>1){
      pager.innerHTML=`<button type="button" data-price-page="prev" ${page.page<=0?"disabled":""}>‹</button>
        <span>${page.page+1} / ${page.pages}</span>
        <button type="button" data-price-page="next" ${page.page>=page.pages-1?"disabled":""}>›</button>`;
      pager.querySelector("[data-price-page='prev']").onclick=()=>{bulkPricePreviewPage=Math.max(0,page.page-1);renderBulkPricePreview()};
      pager.querySelector("[data-price-page='next']").onclick=()=>{bulkPricePreviewPage=page.page+1;renderBulkPricePreview()};
    }
  }
  syncBulkPriceConfirm();
}
function openBulkPriceModal(){
  const cat=$("#bulkPriceCategory");
  if(cat){
    cat.innerHTML=categoryOptions().map(([source,label])=>`<option value="${esc(source)}">${esc(label)}</option>`).join("");
  }
  invalidateBulkPricePreview();
  setBulkPriceError("");
  const st=$("#bulkPriceStatus");
  if(st)st.textContent="";
  renderBulkPricePreview();
  syncBulkPriceScopeUi();
  const modal=$("#bulkPriceModal");
  if(modal)modal.hidden=false;
  $("#bulkPriceAmount")&&$("#bulkPriceAmount").focus();
}
function closeBulkPriceModal(){
  if(bulkPriceInFlight)return;
  closeBulkPriceHighRiskModal();
  const modal=$("#bulkPriceModal");
  if(modal)modal.hidden=true;
  invalidateBulkPricePreview();
}
async function fetchBulkPriceTargetBooks(settings){
  if(typeof window.__kutadguAdminFetchPriceTargets==="function"){
    return window.__kutadguAdminFetchPriceTargets(settings);
  }
  if(!db){
    const master=previewBooksMaster.length?previewBooksMaster:(Array.isArray(window.__kutadguAdminPreviewBooks)?window.__kutadguAdminPreviewBooks:[]);
    const scoped=Price.selectScopeBooks?Price.selectScopeBooks(master,settings):{ok:true,books:master};
    if(!scoped.ok)throw new Error(scoped.error||"دائىرە ئىناۋەتسىز");
    return scoped.books;
  }
  const selectCols="id,title,price,source";
  if(settings.scope==="selected"){
    const ids=settings.selectedIds||[];
    const all=[];
    for(let i=0;i<ids.length;i+=100){
      const chunk=ids.slice(i,i+100);
      const {data,error}=await db.from("books").select(selectCols).in("id",chunk);
      if(error)throw error;
      all.push(...(data||[]));
    }
    return all;
  }
  if(!Price.fetchAllMatching)throw new Error("PRICE_SCOPE_QUERY");
  return Price.fetchAllMatching(()=>{
    let query=db.from("books").select(selectCols);
    if(Price.applyScopeToQuery)query=Price.applyScopeToQuery(query,settings);
    return query;
  },Price.FETCH_PAGE||500);
}
async function runBulkPricePreview(){
  if(bulkPriceInFlight)return;
  setBulkPriceError("");
  const settings=readBulkPriceSettings();
  if(Price.canRunPricePreview&&!Price.canRunPricePreview(settings)){
    setBulkPriceError(settings.scope==="selected"&&!(settings.selectedIds||[]).length
      ?(Price.EMPTY_SELECTED_MESSAGE||"ئالدى بىلەن كىتاب تىزىملىكىدىن كىتاب تاللاڭ.")
      :"ئالدىن كۆرۈش ئۈچۈن تەڭشەكلەرنى تولۇقلاڭ.");
    syncBulkPriceScopeUi();
    return;
  }
  const st=$("#bulkPriceStatus");
  if(st)st.textContent="ئالدىن كۆرۈش يۈكلىنىۋاتىدۇ...";
  try{
    const rows=await fetchBulkPriceTargetBooks(settings);
    const preview=Price.buildPreview(rows,settings);
    if(!preview||preview.ok===false){
      bulkPricePreview=null;
      renderBulkPricePreview();
      setBulkPriceError((preview&&preview.error)||"ئالدىن كۆرۈش مەغلۇپ بولدى.");
      if(st)st.textContent="";
      syncBulkPriceConfirm();
      return;
    }
    bulkPricePreview=preview;
    bulkPricePreviewPage=0;
    if(preview.error)setBulkPriceError(preview.error);
    renderBulkPricePreview();
    if(st)st.textContent=preview.canApply?"ئالدىن كۆرۈش تەييار. جەزملەشتۈرگەندىن كېيىن يېزىلىدۇ.":"ئالدىن كۆرۈش تەييار. ھازىرچە يېزىلمايدۇ.";
  }catch(err){
    bulkPricePreview=null;
    renderBulkPricePreview();
    setBulkPriceError("ئالدىن كۆرۈش مەغلۇپ بولدى: "+uyError(err));
    if(st)st.textContent="";
  }
  syncBulkPriceConfirm();
}
async function persistBulkPriceRow(id,patch){
  if(Orig.assertPriceOnlyPatch)Orig.assertPriceOnlyPatch(patch);
  let result={error:null};
  if(typeof window.__kutadguAdminBulkPriceUpdateOne==="function"){
    result=await window.__kutadguAdminBulkPriceUpdateOne(id,patch);
  }else if(db){
    const {data,error}=await db.from("books").update(patch).eq("id",id).select("id");
    if(error)result={error};
    else if(!Array.isArray(data)||!data.length)result={error:new Error("يېڭىلانمىدى")};
    else result={error:null,data};
  }
  if(!(result&&result.error)&&Prod.mergeBookPatch){
    books=Prod.mergeBookPatch(books,id,patch);
    if(previewBooksMaster.length)previewBooksMaster=Prod.mergeBookPatch(previewBooksMaster,id,patch);
  }
  return result;
}
async function confirmBulkPrice(){
  if(bulkPriceInFlight)return;
  const settings=readBulkPriceSettings();
  if(!Price.canConfirm||!Price.canConfirm(bulkPricePreview,settings)){
    setBulkPriceError("تەڭشەكلەر ئۆزگەردى. قايتا ئالدىن كۆرۈڭ.");
    syncBulkPriceConfirm();
    return;
  }
  if(!bulkPricePreview.canApply){
    setBulkPriceError(bulkPricePreview.error||"ئىجرا قىلىنمايدۇ.");
    return;
  }
  if(Price.isHighRisk&&Price.isHighRisk(bulkPricePreview,settings)){
    openBulkPriceHighRiskModal();
    return;
  }
  await applyBulkPriceChange();
}
function closeBulkPriceHighRiskModal(){
  const modal=$("#bulkPriceHighRiskModal");
  if(modal)modal.hidden=true;
  const input=$("#bulkPriceHighRiskCount");
  if(input)input.value="";
  const btn=$("#bulkPriceHighRiskConfirmBtn");
  if(btn)btn.disabled=true;
}
function openBulkPriceHighRiskModal(){
  const preview=bulkPricePreview;
  const settings=readBulkPriceSettings();
  if(!preview||!preview.canApply)return;
  const text=$("#bulkPriceHighRiskText");
  const opBit=Price.operationSummary?Price.operationSummary(preview.operation,preview.amount):"";
  if(text){
    text.textContent=`دائىرە: ${preview.scopeLabel||settings.scope}\nمەشغۇلات: ${preview.operationLabel||""} (${opBit})\nيېڭىلىنىدۇ: ${preview.updateCount}\n0 ₺ بولىدۇ: ${preview.zeroCount||0}\nبۇ مەشغۇلات كۆپ ھەقىقىي كاتالوگ باھاسىنى ئۆزگەرتىدۇ.`;
  }
  const zeroEl=$("#bulkPriceHighRiskZero");
  if(zeroEl){
    const warn=preview.zeroWarning||{};
    if(warn.text){
      zeroEl.hidden=false;
      zeroEl.textContent=warn.text;
      zeroEl.className=`admin-status ${warn.level==="error"?"error":"warn"}`;
    }else{
      zeroEl.hidden=true;
      zeroEl.textContent="";
    }
  }
  const input=$("#bulkPriceHighRiskCount");
  if(input)input.value="";
  syncBulkPriceHighRiskFinal();
  const modal=$("#bulkPriceHighRiskModal");
  if(modal)modal.hidden=false;
  if(input)input.focus();
}
function syncBulkPriceHighRiskFinal(){
  const btn=$("#bulkPriceHighRiskConfirmBtn");
  if(!btn)return;
  const typed=$("#bulkPriceHighRiskCount")?$("#bulkPriceHighRiskCount").value:"";
  const allowed=Price.canFinalizeHighRisk?Price.canFinalizeHighRisk(bulkPricePreview,readBulkPriceSettings(),typed):false;
  btn.disabled=!allowed||bulkPriceInFlight;
}
async function finalizeBulkPriceHighRisk(){
  if(bulkPriceInFlight)return;
  const typed=$("#bulkPriceHighRiskCount")?$("#bulkPriceHighRiskCount").value:"";
  if(!Price.canFinalizeHighRisk||!Price.canFinalizeHighRisk(bulkPricePreview,readBulkPriceSettings(),typed)){
    setBulkPriceError("يۇقىرى خەتەرلىك جەزملەش ئىناۋەتسىز. قايتا ئالدىن كۆرۈڭ.");
    syncBulkPriceHighRiskFinal();
    return;
  }
  await applyBulkPriceChange();
}
async function applyBulkPriceChange(){
  if(bulkPriceInFlight)return;
  const settings=readBulkPriceSettings();
  if(!Price.canConfirm||!Price.canConfirm(bulkPricePreview,settings)){
    setBulkPriceError("تەڭشەكلەر ئۆزگەردى. قايتا ئالدىن كۆرۈڭ.");
    closeBulkPriceHighRiskModal();
    syncBulkPriceConfirm();
    return;
  }
  if(!bulkPricePreview.canApply){
    setBulkPriceError(bulkPricePreview.error||"ئىجرا قىلىنمايدۇ.");
    return;
  }
  bulkPriceInFlight=true;
  const btn=$("#bulkPriceConfirmBtn");
  const riskBtn=$("#bulkPriceHighRiskConfirmBtn");
  if(btn){btn.disabled=true;btn.textContent="يېڭىلىنىۋاتىدۇ..."}
  if(riskBtn)riskBtn.disabled=true;
  const st=$("#bulkPriceStatus");
  if(st)st.textContent="يېزىلىۋاتىدۇ...";
  try{
    const result=await Price.applyPriceUpdates(persistBulkPriceRow,bulkPricePreview.updatable);
    if(!result.fullSuccess){
      setBulkPriceError(result.text);
      if(st)st.textContent="";
      setBulkResult(result.text,"error");
      const detail=(result.fail||[]).map(row=>`${row.id}: ${row.error}`).join("\n");
      alert(`${result.text}\n${detail}`);
      return;
    }
    setBulkPriceError("");
    if(st)st.textContent=result.text;
    setBulkResult(result.text,"ok");
    bulkPricePreview=null;
    bulkPricePreviewPage=0;
    renderBulkPricePreview();
    if(db)await Promise.all([loadBooks(),loadStats()]);
    else refreshPreviewBooks();
    bulkPriceInFlight=false;
    closeBulkPriceHighRiskModal();
    closeBulkPriceModal();
  }catch(err){
    setBulkPriceError("باھا ئۆزگەرتىش مەغلۇپ بولدى: "+uyError(err));
    if(st)st.textContent="";
  }finally{
    bulkPriceInFlight=false;
    if(btn)btn.textContent="باھا ئۆزگەرتىشنى جەزملەشتۈرۈش";
    syncBulkPriceConfirm();
    syncBulkPriceHighRiskFinal();
  }
}
function readBulkResetSettings(){
  const scopeEl=document.querySelector('input[name="bulkResetScope"]:checked');
  return {
    scope:scopeEl?scopeEl.value:"all",
    source:$("#bulkResetCategory")?$("#bulkResetCategory").value:"",
    selectedIds:selectedIdList()
  };
}
function setBulkResetError(msg){
  const el=$("#bulkResetError");
  if(!el)return;
  if(!msg){el.hidden=true;el.textContent="";return}
  el.hidden=false;
  el.textContent=msg;
}
function syncBulkResetConfirm(){
  const btn=$("#bulkResetConfirmBtn");
  if(!btn)return;
  const allowed=Orig.canConfirmReset?Orig.canConfirmReset(bulkResetPreview,readBulkResetSettings()):false;
  btn.disabled=!allowed||bulkResetInFlight;
}
function invalidateBulkResetPreview(){
  bulkResetPreview=null;
  bulkResetPreviewPage=0;
  closeBulkResetHighRiskModal();
  renderBulkResetPreview();
  syncBulkResetConfirm();
}
function syncBulkResetScopeUi(){
  const settings=readBulkResetSettings();
  const catWrap=$("#bulkResetCategoryWrap");
  if(catWrap)catWrap.hidden=settings.scope!=="category";
  renderSelectedScopeHint("reset");
  const previewBtn=$("#bulkResetPreviewBtn");
  const canPreview=Orig.canRunResetPreview?Orig.canRunResetPreview(settings):!(settings.scope==="selected"&&!settings.selectedIds.length);
  if(previewBtn)previewBtn.disabled=!canPreview||bulkResetInFlight;
  syncBulkResetConfirm();
}
function renderBulkResetPreview(){
  const summary=$("#bulkResetSummary");
  const wrap=$("#bulkResetPreviewWrap");
  const list=$("#bulkResetPreviewList");
  const pager=$("#bulkResetPreviewPager");
  if(!bulkResetPreview||!bulkResetPreview.ok){
    if(summary){summary.hidden=true;summary.textContent=""}
    if(wrap)wrap.hidden=true;
    if(list)list.innerHTML="";
    if(pager)pager.hidden=true;
    syncBulkResetConfirm();
    return;
  }
  if(summary){
    summary.hidden=false;
    summary.textContent=`نىشان: ${bulkResetPreview.targeted} · قايتۇرۇلىدۇ: ${bulkResetPreview.updateCount} · ئۆتكۈزۈلدى: ${bulkResetPreview.skippedCount} · ئەسلى باھا يوق: ${bulkResetPreview.missingCount||0}`;
  }
  const page=Price.previewPage?Price.previewPage(bulkResetPreview.rows,bulkResetPreviewPage,Price.PREVIEW_PAGE_SIZE):{rows:bulkResetPreview.rows||[],page:0,pages:1};
  bulkResetPreviewPage=page.page;
  if(list){
    list.innerHTML=(page.rows||[]).map(row=>{
      const cls=row.skipped?"is-skip":"";
      const body=Orig.formatResetLine?Orig.formatResetLine(row):"";
      const [title,...rest]=String(body).split("\n");
      return `<div class="admin-bulk-price-row ${cls}"><strong>${esc(title)}</strong><span>${esc(rest.join(" "))}</span></div>`;
    }).join("");
  }
  if(wrap)wrap.hidden=!(page.rows||[]).length;
  if(pager){
    pager.hidden=page.pages<=1;
    if(page.pages>1){
      pager.innerHTML=`<button type="button" data-reset-page="prev" ${page.page<=0?"disabled":""}>‹</button>
        <span>${page.page+1} / ${page.pages}</span>
        <button type="button" data-reset-page="next" ${page.page>=page.pages-1?"disabled":""}>›</button>`;
      pager.querySelector("[data-reset-page='prev']").onclick=()=>{bulkResetPreviewPage=Math.max(0,page.page-1);renderBulkResetPreview()};
      pager.querySelector("[data-reset-page='next']").onclick=()=>{bulkResetPreviewPage=page.page+1;renderBulkResetPreview()};
    }
  }
  syncBulkResetConfirm();
}
function openBulkResetModal(){
  const cat=$("#bulkResetCategory");
  if(cat){
    cat.innerHTML=categoryOptions().map(([source,label])=>`<option value="${esc(source)}">${esc(label)}</option>`).join("");
  }
  invalidateBulkResetPreview();
  setBulkResetError("");
  const st=$("#bulkResetStatus");
  if(st)st.textContent="";
  renderBulkResetPreview();
  syncBulkResetScopeUi();
  const modal=$("#bulkResetModal");
  if(modal)modal.hidden=false;
}
function closeBulkResetModal(){
  if(bulkResetInFlight)return;
  closeBulkResetHighRiskModal();
  const modal=$("#bulkResetModal");
  if(modal)modal.hidden=true;
  invalidateBulkResetPreview();
}
async function fetchBulkResetTargetBooks(settings){
  if(typeof window.__kutadguAdminFetchResetTargets==="function"){
    return window.__kutadguAdminFetchResetTargets(settings);
  }
  if(!db){
    const master=previewBooksMaster.length?previewBooksMaster:(Array.isArray(window.__kutadguAdminPreviewBooks)?window.__kutadguAdminPreviewBooks:[]);
    const scoped=Price.selectScopeBooks?Price.selectScopeBooks(master,settings):{ok:true,books:master};
    if(!scoped.ok)throw new Error(scoped.error||"دائىرە ئىناۋەتسىز");
    return scoped.books;
  }
  const selectCols="id,title,price,source,original_price";
  if(settings.scope==="selected"){
    const ids=settings.selectedIds||[];
    const all=[];
    for(let i=0;i<ids.length;i+=100){
      const chunk=ids.slice(i,i+100);
      const {data,error}=await db.from("books").select(selectCols).in("id",chunk);
      if(error)throw error;
      all.push(...(data||[]));
    }
    return all;
  }
  if(!Price.fetchAllMatching)throw new Error("PRICE_SCOPE_QUERY");
  return Price.fetchAllMatching(()=>{
    let query=db.from("books").select(selectCols);
    if(Price.applyScopeToQuery)query=Price.applyScopeToQuery(query,settings);
    return query;
  },Price.FETCH_PAGE||500);
}
async function runBulkResetPreview(){
  if(bulkResetInFlight)return;
  setBulkResetError("");
  const settings=readBulkResetSettings();
  if(Orig.canRunResetPreview&&!Orig.canRunResetPreview(settings)){
    setBulkResetError(settings.scope==="selected"&&!(settings.selectedIds||[]).length
      ?(Price.EMPTY_SELECTED_MESSAGE||"ئالدى بىلەن كىتاب تىزىملىكىدىن كىتاب تاللاڭ.")
      :"ئالدىن كۆرۈش ئۈچۈن تەڭشەكلەرنى تولۇقلاڭ.");
    syncBulkResetScopeUi();
    return;
  }
  const st=$("#bulkResetStatus");
  if(st)st.textContent="ئالدىن كۆرۈش يۈكلىنىۋاتىدۇ...";
  try{
    const rows=await fetchBulkResetTargetBooks(settings);
    const preview=Orig.buildResetPreview(rows,settings);
    if(!preview||preview.ok===false){
      bulkResetPreview=null;
      renderBulkResetPreview();
      setBulkResetError((preview&&preview.error)||"ئالدىن كۆرۈش مەغلۇپ بولدى.");
      if(st)st.textContent="";
      syncBulkResetConfirm();
      return;
    }
    bulkResetPreview=preview;
    bulkResetPreviewPage=0;
    if(preview.error)setBulkResetError(preview.error);
    renderBulkResetPreview();
    if(st)st.textContent=preview.canApply?"ئالدىن كۆرۈش تەييار. جەزملەشتۈرگەندىن كېيىن يېزىلىدۇ.":"ئالدىن كۆرۈش تەييار. ھازىرچە يېزىلمايدۇ.";
  }catch(err){
    bulkResetPreview=null;
    renderBulkResetPreview();
    setBulkResetError("ئالدىن كۆرۈش مەغلۇپ بولدى: "+uyError(err));
    if(st)st.textContent="";
  }
  syncBulkResetConfirm();
}
async function persistBulkResetRow(id,patch){
  if(Orig.assertPriceOnlyPatch)Orig.assertPriceOnlyPatch(patch);
  let result={error:null};
  if(typeof window.__kutadguAdminBulkResetUpdateOne==="function"){
    result=await window.__kutadguAdminBulkResetUpdateOne(id,patch);
  }else if(db){
    const {data,error}=await db.from("books").update(patch).eq("id",id).select("id");
    if(error)result={error};
    else if(!Array.isArray(data)||!data.length)result={error:new Error("يېڭىلانمىدى")};
    else result={error:null,data};
  }
  if(!(result&&result.error)&&Prod.mergeBookPatch){
    books=Prod.mergeBookPatch(books,id,patch);
    if(previewBooksMaster.length)previewBooksMaster=Prod.mergeBookPatch(previewBooksMaster,id,patch);
  }
  return result;
}
async function confirmBulkReset(){
  if(bulkResetInFlight)return;
  const settings=readBulkResetSettings();
  if(!Orig.canConfirmReset||!Orig.canConfirmReset(bulkResetPreview,settings)){
    setBulkResetError("تەڭشەكلەر ئۆزگەردى. قايتا ئالدىن كۆرۈڭ.");
    syncBulkResetConfirm();
    return;
  }
  if(!bulkResetPreview.canApply){
    setBulkResetError(bulkResetPreview.error||"ئىجرا قىلىنمايدۇ.");
    return;
  }
  if(bulkResetPreview.highRisk){
    openBulkResetHighRiskModal();
    return;
  }
  await applyBulkReset();
}
function closeBulkResetHighRiskModal(){
  const modal=$("#bulkResetHighRiskModal");
  if(modal)modal.hidden=true;
  const input=$("#bulkResetHighRiskCount");
  if(input)input.value="";
  const btn=$("#bulkResetHighRiskConfirmBtn");
  if(btn)btn.disabled=true;
}
function openBulkResetHighRiskModal(){
  const preview=bulkResetPreview;
  const settings=readBulkResetSettings();
  if(!preview||!preview.canApply)return;
  const text=$("#bulkResetHighRiskText");
  if(text){
    text.textContent=`دائىرە: ${preview.scopeLabel||settings.scope}\nقايتۇرۇلىدۇ: ${preview.updateCount}\nئەسلى باھا يوق: ${preview.missingCount||0}\nبۇ مەشغۇلات كۆپ ھەقىقىي كاتالوگ باھاسىنى ئەسلى باھاغا قايتۇرىدۇ.`;
  }
  const input=$("#bulkResetHighRiskCount");
  if(input)input.value="";
  syncBulkResetHighRiskFinal();
  const modal=$("#bulkResetHighRiskModal");
  if(modal)modal.hidden=false;
  if(input)input.focus();
}
function syncBulkResetHighRiskFinal(){
  const btn=$("#bulkResetHighRiskConfirmBtn");
  if(!btn)return;
  const typed=$("#bulkResetHighRiskCount")?$("#bulkResetHighRiskCount").value:"";
  const allowed=Orig.canFinalizeReset?Orig.canFinalizeReset(bulkResetPreview,readBulkResetSettings(),typed):false;
  btn.disabled=!allowed||bulkResetInFlight;
}
async function finalizeBulkResetHighRisk(){
  if(bulkResetInFlight)return;
  const typed=$("#bulkResetHighRiskCount")?$("#bulkResetHighRiskCount").value:"";
  if(!Orig.canFinalizeReset||!Orig.canFinalizeReset(bulkResetPreview,readBulkResetSettings(),typed)){
    setBulkResetError("يۇقىرى خەتەرلىك جەزملەش ئىناۋەتسىز. قايتا ئالدىن كۆرۈڭ.");
    syncBulkResetHighRiskFinal();
    return;
  }
  await applyBulkReset();
}
async function applyBulkReset(){
  if(bulkResetInFlight)return;
  const settings=readBulkResetSettings();
  if(!Orig.canConfirmReset||!Orig.canConfirmReset(bulkResetPreview,settings)){
    setBulkResetError("تەڭشەكلەر ئۆزگەردى. قايتا ئالدىن كۆرۈڭ.");
    closeBulkResetHighRiskModal();
    syncBulkResetConfirm();
    return;
  }
  if(!bulkResetPreview.canApply){
    setBulkResetError(bulkResetPreview.error||"ئىجرا قىلىنمايدۇ.");
    return;
  }
  bulkResetInFlight=true;
  const btn=$("#bulkResetConfirmBtn");
  const riskBtn=$("#bulkResetHighRiskConfirmBtn");
  if(btn){btn.disabled=true;btn.textContent="يېڭىلىنىۋاتىدۇ..."}
  if(riskBtn)riskBtn.disabled=true;
  const st=$("#bulkResetStatus");
  if(st)st.textContent="يېزىلىۋاتىدۇ...";
  try{
    const result=await Price.applyPriceUpdates(persistBulkResetRow,bulkResetPreview.updatable);
    if(!result.fullSuccess){
      setBulkResetError(result.text);
      if(st)st.textContent="";
      setBulkResult(result.text,"error");
      const detail=(result.fail||[]).map(row=>`${row.id}: ${row.error}`).join("\n");
      alert(`${result.text}\n${detail}`);
      return;
    }
    setBulkResetError("");
    if(st)st.textContent=result.text;
    setBulkResult(result.text,"ok");
    bulkResetPreview=null;
    bulkResetPreviewPage=0;
    renderBulkResetPreview();
    if(db)await Promise.all([loadBooks(),loadStats()]);
    else refreshPreviewBooks();
    bulkResetInFlight=false;
    closeBulkResetHighRiskModal();
    closeBulkResetModal();
  }catch(err){
    setBulkResetError("ئەسلى باھاغا قايتۇرۇش مەغلۇپ بولدى: "+uyError(err));
    if(st)st.textContent="";
  }finally{
    bulkResetInFlight=false;
    if(btn)btn.textContent="ئەسلى باھاغا قايتۇرۇشنى جەزملەشتۈرۈش";
    syncBulkResetConfirm();
    syncBulkResetHighRiskFinal();
  }
}
function assertSelectedIds(ids){
  if(!Array.isArray(ids)||ids.length===0){
    throw new Error("NO_SELECTED_IDS");
  }
  if(ids.length>PAGE_SIZE){
    throw new Error("SELECTED_IDS_EXCEED_PAGE");
  }
}
function updateBulkValueUi(){
  const action=$("#bulkAction").value;
  const sel=$("#bulkValueSelect"),inp=$("#bulkValueInput");
  sel.hidden=true;inp.hidden=true;sel.innerHTML="";inp.value="";
  if(action==="category"){
    sel.hidden=false;
    sel.innerHTML=categoryOptions().map(([source,cat])=>`<option value="${esc(source)}">${esc(cat)}</option>`).join("");
  }else if(action==="stock"){
    inp.hidden=false;inp.type="text";inp.removeAttribute("min");inp.removeAttribute("step");inp.setAttribute("inputmode","numeric");inp.placeholder="ئامبار سانى";
  }else if(action==="publisher"){
    inp.hidden=false;inp.type="text";inp.placeholder="نەشرىيات";
  }
}
async function applyBulk(){
  if(bulkInFlight)return;
  const ids=selectedIdList();
  const action=$("#bulkAction").value;
  if(!ids.length){alert("ئالدى بىلەن نۆۋەتتىكى بەتتىن كىتاب تاللاڭ.");return}
  if(!action){alert("توپلام مەشغۇلات تاللاڭ.");return}
  const values={
    source:$("#bulkValueSelect")?$("#bulkValueSelect").value:"",
    category:sourceCategory($("#bulkValueSelect")?$("#bulkValueSelect").value:""),
    stock_status:$("#bulkValueSelect")?$("#bulkValueSelect").value:"",
    stock:$("#bulkValueInput")?$("#bulkValueInput").value:"",
    publisher:$("#bulkValueInput")?$("#bulkValueInput").value:""
  };
  const built=Prod.buildBulkPatch?Prod.buildBulkPatch(action,values,{
    presentBookCols,
    stockSupported:presentBookCols.has("stock"),
    stockStatusSupported:presentBookCols.has("stock_status"),
    publisherSupported:presentBookCols.has("publisher")
  }):null;
  if(!built||!built.ok){
    alert((built&&built.error)||"توپلام مەشغۇلات ئىناۋەتسىز.");
    return;
  }
  const missingPatch=Object.keys(built.patch).filter(k=>OPTIONAL_BOOK_COLS.includes(k)&&!presentBookCols.has(k));
  if(missingPatch.length){
    alert("بۇ توپلام مەشغۇلات بۇ ساندان لايىھەسىدە يوق ستونغا يېزىلىدۇ: "+missingPatch.join(", "));
    return;
  }
  try{
    if(Prod.assertVisibleSelection)Prod.assertVisibleSelection(ids,PAGE_SIZE);
    else assertSelectedIds(ids);
  }catch(err){
    alert("توپلام يېڭىلاش توختىتىلدى: تاللانغان ID يوق ياكى بەت چېكىدىن ئېشىپ كەتتى.");
    return;
  }
  const confirmed=await requestBulkConfirm({count:ids.length,field:built.field,value:built.valueLabel});
  if(!confirmed)return;
  bulkInFlight=true;
  const btn=$("#bulkApplyBtn");
  if(btn){btn.disabled=true;btn.textContent="يېڭىلىنىۋاتىدۇ..."}
  setBulkResult("");
  try{
    const updateOne=async(id,patch)=>{
      if(typeof window.__kutadguAdminBulkUpdateOne==="function"){
        return window.__kutadguAdminBulkUpdateOne(id,patch);
      }
      if(!db){
        books=Prod.mergeBookPatch?Prod.mergeBookPatch(books,id,patch):books;
        previewBooksMaster=Prod.mergeBookPatch?Prod.mergeBookPatch(previewBooksMaster,id,patch):previewBooksMaster;
        return {error:null};
      }
      const {data,error}=await db.from("books").update(patch).eq("id",id).select("id");
      if(error)return {error};
      if(!Array.isArray(data)||!data.length)return {error:new Error("يېڭىلانمىدى")};
      return {error:null,data};
    };
    const result=Prod.applyBulkUpdates
      ?await Prod.applyBulkUpdates(updateOne,ids,built.patch)
      :{ok:ids,fail:[],okCount:ids.length,failCount:0,text:`${ids.length} يېڭىلاندى، 0 مەغلۇپ`,fullSuccess:true};
    const failedIds=new Set((result.fail||[]).map(row=>String(row.id)));
    selectedIds=new Set([...selectedIds].filter(id=>failedIds.has(String(id))));
    setBulkResult(result.text,result.fullSuccess?"ok":"warn");
    if(db)await Promise.all([loadBooks(),loadStats()]);
    else refreshPreviewBooks();
    if(!result.fullSuccess){
      const detail=(result.fail||[]).map(row=>`${row.id}: ${row.error}`).join("\n");
      alert(`${result.text}\n${detail}`);
    }
  }catch(err){
    setBulkResult("توپلام يېڭىلاش مەغلۇپ بولدى: "+uyError(err),"error");
    alert("توپلام يېڭىلاش مەغلۇپ بولدى:\n"+uyError(err));
  }finally{
    bulkInFlight=false;
    if(btn){btn.disabled=false;btn.textContent="ئىجرا قىلىش"}
  }
}

let analyticsShown=null;
const analyticsRequests=window.KutadguAnalyticsCore&&window.KutadguAnalyticsCore.createAnalyticsLoadGate
  ?window.KutadguAnalyticsCore.createAnalyticsLoadGate()
  :{n:0,begin(){this.n+=1;return this.n},isCurrent(id){return id===this.n}};
function abandonAnalyticsContext(){
  analyticsShown=null;
  analyticsRequests.begin();
  clearVisitCountries();
}

function analyticsCountText(state){
  return state&&state.state==="value"?Number(state.value).toLocaleString("tr-TR"):"—";
}
function setAnalyticsCount(id,state){
  const el=$(id);
  if(el)el.textContent=analyticsCountText(state);
}
function countedVisitSource(view){
  if(view&&view.verifiedVisits)return view.verifiedVisits;
  const Core=window.KutadguAnalyticsCore;
  if(Core&&typeof Core.describeCountedVisits==="function")return Core.describeCountedVisits(null,new Date());
  return null;
}
function legacyVisitSource(view){
  return view&&view.countedVisits?view.countedVisits:null;
}
function setCountedVisit(id,metric){
  const el=$(id);
  if(!el)return;
  if(!metric||metric.status==="unavailable"||metric.visits==null)el.textContent="—";
  else if(metric.status==="partial")el.textContent=Number(metric.visits).toLocaleString("tr-TR")+" (قىسمەن)";
  else el.textContent=Number(metric.visits).toLocaleString("tr-TR");
}
function renderAnalyticsList(el,state,countKey,emptyText){
  if(!el)return;
  if(!state||state.state==="unsupported"){
    el.innerHTML='<div class="admin-empty">بۇ بۆلەك نۆۋەتتىكى ستاتىستىكا فۇنكسىيەسىدە يوق. نۆل دەپ قارالمايدۇ.</div>';
    return;
  }
  if(state.state!=="rows"||!state.rows.length){
    el.innerHTML=`<div class="admin-empty">${emptyText}</div>`;
    return;
  }
  el.innerHTML=state.rows.map((row,i)=>`<div class="admin-analytics-row"><span>${i+1}. ${esc(row.title||row.query||row.book_id||"—")}</span><strong>${Number(row[countKey]||row.views||row.adds||row.clicks||row.searches||0).toLocaleString("tr-TR")}</strong></div>`).join("");
}
function renderVisitCountChart(days){
  const host=$("#analyticsVisitorChart");
  if(!host)return;
  const rows=Array.isArray(days)?days:[];
  const max=Math.max(1,...rows.map(day=>day&&day.visits==null?0:Number(day.visits)||0));
  host.innerHTML=rows.map(day=>{
    const status=day&&day.status||"unavailable";
    const visits=day&&day.visits;
    const label=status==="unavailable"||visits==null?"—":Number(visits).toLocaleString("tr-TR");
    const height=status==="unavailable"||visits==null?0:Math.round((Number(visits)||0)/max*100);
    const cls=status==="partial"?"is-partial":status==="zero"?"is-zero":status==="complete"?"is-complete":"is-unavailable";
    return `<div class="admin-analytics-chart-col ${cls}"><strong>${esc(label)}</strong><div class="admin-analytics-chart-bar" title="${esc(day&&day.date||"")}"><span style="height:${height}%"></span></div><small>${esc(String(day&&day.date||"").slice(5))}</small></div>`;
  }).join("");
}
function paintCountedVisits(view){
  const counted=countedVisitSource(view);
  setCountedVisit("#analyticsVisitorsToday",counted&&counted.today);
  setCountedVisit("#analyticsVisitorsYesterday",counted&&counted.yesterday);
  setCountedVisit("#analyticsVisitorsPeriod",counted&&counted.period);
  renderVisitCountChart(counted&&counted.daily);
  const legacy=legacyVisitSource(view);
  const legacyEl=$("#analyticsLegacyVisits");
  if(legacyEl){
    const period=legacy&&legacy.period;
    const text=!period||period.status==="unavailable"||period.visits==null
      ?"—"
      :Number(period.visits).toLocaleString("tr-TR")+(period.status==="partial"?" (قىسمەن)":"");
    legacyEl.textContent="كونا ئىستاتىستىكا: "+text;
  }
}
function setVisitCountryOpen(open){
  const button=$("#analyticsVisitCountryToggle");
  const panel=$("#analyticsVisitCountryPanel");
  if(!button||!panel)return;
  button.setAttribute("aria-expanded",open?"true":"false");
  panel.hidden=!open;
}
const VISIT_COUNTRY_PAGE_SIZE=20;
const VISIT_HISTORY_PAGE_SIZE=20;
const VISIT_HISTORY_PREVIEW_TITLE="ئاخىرقى 20 سانىلىدىغان زىيارەت";
const VISIT_HISTORY_PREVIEW_NOTE="بۇ ئاخىرقى 20 قېتىمنىڭ كۆرۈنۈشى. تولۇق زىيارەت خاتىرىسى ئەمەس.";
let visitCountryPage=0;
let visitCountryBlock=null;
let visitHistorySession=null;
let visitHistoryFailed=null;
let visitHistoryFlight=false;
const visitHistoryRequests=window.KutadguAnalyticsCore&&window.KutadguAnalyticsCore.createAnalyticsLoadGate
  ?window.KutadguAnalyticsCore.createAnalyticsLoadGate()
  :{n:0,begin(){this.n+=1;return this.n},isCurrent(id){return id===this.n}};
function clearVisitCountries(){
  const totals=$("#analyticsVisitCountryTotals");
  const latest=$("#analyticsVisitCountryLatest");
  const status=$("#analyticsVisitCountryStatus");
  const retry=$("#analyticsVisitCountryRetry");
  const search=$("#analyticsVisitCountrySearch");
  const pager=$("#analyticsVisitCountryPager");
  visitCountryPage=0;
  visitCountryBlock=null;
  visitHistoryRequests.begin();
  visitHistoryFlight=false;
  visitHistorySession=null;
  visitHistoryFailed=null;
  if(search)search.value="";
  setVisitCountryControls(false);
  if(pager)pager.hidden=true;
  setHistoryPager(false);
  setHistoryChrome("preview");
  if(totals){
    totals.innerHTML='<div class="admin-empty">يۈكلىنىۋاتىدۇ...</div>';
    delete totals.dataset.ready;
  }
  if(latest)latest.innerHTML='<div class="admin-empty">يۈكلىنىۋاتىدۇ...</div>';
  if(status)status.textContent="يۈكلىنىۋاتىدۇ...";
  if(retry)retry.hidden=true;
  setVisitCountryOpen(false);
}
function setVisitCountryControls(visible){
  const filter=$("#analyticsVisitCountryFilter");
  if(filter)filter.hidden=!visible;
}
function visitCountrySearchValue(){
  const input=$("#analyticsVisitCountrySearch");
  return input?String(input.value||"").trim():"";
}
function visitCountryMatches(row, query){
  if(!query)return true;
  const needle=query.toLocaleLowerCase("en-US");
  const label=String(row&&row.label||"").toLocaleLowerCase("en-US");
  const code=String(row&&row.code||"").toLocaleLowerCase("en-US");
  return label.includes(needle)||code.includes(needle);
}
function countryNameCell(label){
  const text=label||"نامەلۇم";
  const latin=/^[A-Z]{2}$/.test(text);
  return `<div class="admin-country-name" role="cell"><bdi${latin?' dir="ltr"':""}>${esc(text)}</bdi></div>`;
}
function splitIstanbulStamp(stamp){
  const text=String(stamp||"");
  const match=text.match(/^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2})$/);
  if(!match)return {date:text||"—", time:"—"};
  return {date:match[1], time:match[2]};
}
function renderVisitCountryTables(block){
  visitCountryBlock=block||null;
  const totals=$("#analyticsVisitCountryTotals");
  const latest=$("#analyticsVisitCountryLatest");
  const pager=$("#analyticsVisitCountryPager");
  const pageLabel=$("#analyticsVisitCountryPage");
  const prev=$("#analyticsVisitCountryPrev");
  const next=$("#analyticsVisitCountryNext");
  if(!totals||!latest)return;
  const rows=Array.isArray(block&&block.rows)?block.rows:[];
  const query=visitCountrySearchValue();
  const filtered=rows.filter(row=>visitCountryMatches(row, query));
  setVisitCountryControls(rows.length>0);
  if(!rows.length){
    totals.innerHTML='<div class="admin-empty">سانىلىدىغان زىيارەت 0.</div>';
    if(pager)pager.hidden=true;
  }else if(!filtered.length){
    totals.innerHTML='<div class="admin-empty">ماس كېلىدىغان دۆلەت يوق.</div>';
    if(pager)pager.hidden=true;
  }else{
    const pages=Math.max(1, Math.ceil(filtered.length/VISIT_COUNTRY_PAGE_SIZE));
    if(visitCountryPage>pages-1)visitCountryPage=pages-1;
    if(visitCountryPage<0)visitCountryPage=0;
    const start=visitCountryPage*VISIT_COUNTRY_PAGE_SIZE;
    const slice=filtered.slice(start, start+VISIT_COUNTRY_PAGE_SIZE);
    const body=slice.map(row=>`<div class="admin-country-row" role="row">${countryNameCell(row.label)}<div class="admin-country-count" role="cell"><bdi dir="ltr">${esc(Number(row.visits||0).toLocaleString("tr-TR"))}</bdi> قېتىم</div></div>`).join("");
    totals.innerHTML=`<div class="admin-country-grid" role="table"><div class="admin-country-head" role="row"><div class="admin-country-name" role="columnheader">دۆلەت</div><div class="admin-country-count" role="columnheader">سانىلىدىغان زىيارەت</div></div>${body}</div>`;
    if(pager)pager.hidden=false;
    if(pageLabel)pageLabel.textContent=`${visitCountryPage+1} / ${pages} · ${query?`ماس كەلگىنى ${filtered.length}`:`جەمئىي ${rows.length}`}`;
    if(prev)prev.disabled=visitCountryPage<=0;
    if(next)next.disabled=visitCountryPage>=pages-1;
  }
  if(visitHistoryFailed&&(!visitHistorySession||visitHistorySession.mode!=="history")){
    // A failed first history read has no session. Totals search and paging
    // repaint this block and must leave that error and its retry in place.
  }else if(!visitHistorySession||visitHistorySession.mode!=="history"){
    paintVisitHistoryPreview(block);
  }
}
function setHistoryChrome(mode, session, extra){
  const title=$("#analyticsVisitCountryLatestTitle");
  const note=$("#analyticsVisitCountryLatestNote");
  if(mode==="history"&&session){
    if(title)title.textContent="تاللانغان ئارىلىقتىكى زىيارەت خاتىرىسى";
    const partial=session.status==="partial"?" قىسمەن خاتىرە. پەقەت خاتىرىلەنگەن قېتىم كۆرۈنىدۇ.":"";
    const suffix=extra?` ${extra}`:"";
    if(note)note.textContent=`تاللانغان ${session.days} كۈن ئىچىدىكى سانىلىدىغان زىيارەت. ھەر بەتتە 20 قۇر. بۇ ئارىلىقنىڭ خاتىرىسى، ئاخىرقى 20 نىڭلا كۆرۈنۈشى ئەمەس.${partial}${suffix}`;
    return;
  }
  if(title)title.textContent=VISIT_HISTORY_PREVIEW_TITLE;
  if(note)note.textContent=extra?`${VISIT_HISTORY_PREVIEW_NOTE} ${extra}`:VISIT_HISTORY_PREVIEW_NOTE;
}
function setHistoryError(notice){
  const title=$("#analyticsVisitCountryLatestTitle");
  const note=$("#analyticsVisitCountryLatestNote");
  if(title)title.textContent="تاللانغان ئارىلىقتىكى زىيارەت خاتىرىسى";
  if(note)note.textContent=notice;
  setHistoryPager(false);
  const latest=$("#analyticsVisitCountryLatest");
  if(latest)latest.innerHTML=`<div class="admin-empty">${esc(notice)}</div>`;
}
function setHistoryPager(visible){
  const pager=$("#analyticsVisitHistoryPager");
  if(pager)pager.hidden=!visible;
}
function paintHistoryRows(rows, emptyText){
  const latest=$("#analyticsVisitCountryLatest");
  if(!latest)return;
  const list=Array.isArray(rows)?rows:[];
  if(!list.length){
    latest.innerHTML=`<div class="admin-empty">${esc(emptyText||"سانىلىدىغان زىيارەت يوق.")}</div>`;
    return;
  }
  const body=list.map(row=>{
    const parts=splitIstanbulStamp(row.stamp);
    return `<div class="admin-country-row" role="row">${countryNameCell(row.label)}<div class="admin-country-date" role="cell"><bdi dir="ltr">${esc(parts.date)}</bdi></div><div class="admin-country-time" role="cell"><bdi dir="ltr">${esc(parts.time)}</bdi></div></div>`;
  }).join("");
  latest.innerHTML=`<div class="admin-country-grid admin-country-history" role="table"><div class="admin-country-head" role="row"><div class="admin-country-name" role="columnheader">دۆلەت</div><div class="admin-country-date" role="columnheader">چېسلا</div><div class="admin-country-time" role="columnheader">ۋاقىت</div></div>${body}</div>`;
}
function paintVisitHistoryPreview(block){
  setHistoryChrome("preview");
  setHistoryPager(false);
  const recent=Array.isArray(block&&block.latest)?block.latest:[];
  paintHistoryRows(recent, recent.length?"سانىلىدىغان زىيارەت يوق.":"سانىلىدىغان زىيارەت يوق.");
}
function paintHistorySession(session, extra){
  if(!session||session.mode!=="history")return;
  setHistoryChrome("history", session, extra||"");
  if(session.status==="unavailable"||session.rows==null){
    paintHistoryRows(null, "بۇ ئارىلىقتا دۆلەت خاتىرىسى يوق.");
    setHistoryPager(false);
    return;
  }
  if(session.status==="zero"||!session.total){
    paintHistoryRows(session.rows, "بۇ ئارىلىقتا سانىلىدىغان زىيارەت 0.");
    setHistoryPager(false);
    return;
  }
  paintHistoryRows(session.rows, "سانىلىدىغان زىيارەت يوق.");
  const pageLabel=$("#analyticsVisitHistoryPage");
  const prev=$("#analyticsVisitHistoryPrev");
  const next=$("#analyticsVisitHistoryNext");
  const pages=Math.max(1, Math.ceil(session.total/session.limit));
  const page=Math.floor(session.offset/session.limit)+1;
  setHistoryPager(true);
  if(pageLabel)pageLabel.textContent=`${page} / ${pages} · جەمئىي ${session.total}`;
  if(prev)prev.disabled=visitHistoryFlight||session.offset<=0;
  if(next)next.disabled=visitHistoryFlight||!session.hasMore;
}
function historyPreviewBlock(){
  const described=analyticsShown&&analyticsShown.described;
  return described&&described.verifiedVisitCountries?described.verifiedVisitCountries:visitCountryBlock;
}
async function loadVisitCountryHistory(intent){
  if(visitHistoryFlight&&intent&&intent.kind==="page")return;
  const Core=window.KutadguAnalyticsCore;
  if(!db||!Core||typeof Core.visitCountryHistoryRequest!=="function")return;
  const request=Core.visitCountryHistoryRequest({
    kind:intent&&intent.kind,
    selectedDays:intent&&intent.days,
    session:visitHistorySession,
    offset:intent&&intent.offset,
    limit:VISIT_HISTORY_PAGE_SIZE
  });
  if(!request)return;
  const token=visitHistoryRequests.begin();
  visitHistoryFlight=true;
  const keep=visitHistorySession&&visitHistorySession.mode==="history"?visitHistorySession:null;
  if(keep)paintHistorySession(keep, "يۈكلىنىۋاتىدۇ...");
  else{
    const latest=$("#analyticsVisitCountryLatest");
    if(latest)latest.innerHTML='<div class="admin-empty">يۈكلىنىۋاتىدۇ...</div>';
    setHistoryPager(false);
  }
  const retry=$("#analyticsVisitCountryRetry");
  if(retry)retry.hidden=true;
  let data=null;
  let error=null;
  try{
    const response=await db.rpc("get_kutadgu_verified_visit_history", request);
    data=response&&response.data;
    error=response&&response.error;
    if(!response)error=error||{message:""};
  }catch(err){
    error=err&&typeof err==="object"?err:{message:String(err||"")};
  }
  if(!visitHistoryRequests.isCurrent(token))return;
  visitHistoryFlight=false;
  if(error){
    if(typeof Core.missingVisitCountryHistoryRpc==="function"&&Core.missingVisitCountryHistoryRpc(error)){
      visitHistoryFailed=null;
      visitHistorySession=null;
      paintVisitHistoryPreview(historyPreviewBlock());
      return;
    }
    visitHistoryFailed={kind:intent.kind,days:intent.days,offset:intent.offset||0};
    const notice=`زىيارەت خاتىرىسى ئوقۇلمىدى: ${uyError(error)}. كۆرسىتىلگەن قۇر نۆلگە ئالماشتۇرۇلمىدى.`;
    if(keep&&intent.kind!=="initial"){
      paintHistorySession(keep, notice);
    }else{
      visitHistorySession=null;
      setHistoryError(notice);
    }
    if(retry)retry.hidden=false;
    return;
  }
  const page=Core.normalizeVisitCountryHistory?Core.normalizeVisitCountryHistory(data):null;
  if(!page){
    visitHistoryFailed={kind:intent.kind,days:intent.days,offset:intent.offset||0};
    const notice="زىيارەت خاتىرىسىنىڭ جاۋابى تولۇق ئەمەس. كۆرسىتىلگەن قۇر نۆلگە ئالماشتۇرۇلمىدى.";
    if(keep&&intent.kind!=="initial")paintHistorySession(keep, notice);
    else setHistoryError(notice);
    if(retry)retry.hidden=false;
    return;
  }
  if(intent.kind==="page"&&!Core.visitCountryHistoryPageMatches(keep, page, intent.offset||0)){
    visitHistoryFailed={kind:"page",days:keep&&keep.days,offset:intent.offset||0};
    if(keep)paintHistorySession(keep, "جاۋاب ساقلانغان بەت بىلەن ماس كەلمىدى. كۆرسىتىلگەن قۇر ئالمىشىپ كەتمىدى.");
    if(retry)retry.hidden=false;
    return;
  }
  visitHistoryFailed=null;
  visitHistorySession={
    mode:"history",
    status:page.status,
    days:page.days,
    offset:page.offset,
    limit:page.limit,
    asOf:page.asOf,
    snapshotId:page.snapshotId,
    total:page.total,
    rows:page.rows,
    hasMore:page.hasMore,
    rangeStart:page.rangeStart,
    rangeEnd:page.rangeEnd
  };
  paintHistorySession(visitHistorySession);
  if(retry)retry.hidden=true;
}
function retryVisitCountryRead(){
  if(visitHistoryFailed&&analyticsShown){
    loadVisitCountryHistory(visitHistoryFailed);
    return;
  }
  reloadAnalyticsView();
}
function repaintVisitCountryTables(){
  if(!visitCountryBlock)return;
  renderVisitCountryTables(visitCountryBlock);
}
function paintVisitCountries(view,opts){
  const totals=$("#analyticsVisitCountryTotals");
  const latest=$("#analyticsVisitCountryLatest");
  const status=$("#analyticsVisitCountryStatus");
  const retry=$("#analyticsVisitCountryRetry");
  if(!totals||!latest)return;
  const pending=!!(opts&&opts.pending);
  const errorText=opts&&opts.error;
  if(pending&&totals.dataset.ready==="1"){
    if(status)status.textContent="يۈكلىنىۋاتىدۇ... كۆرسىتىلگەن دۆلەت سانلىرى يەنىلا ئالدىنقى نەتىجە.";
    if(retry&&!visitHistoryFailed)retry.hidden=true;
    return;
  }
  if(pending){
    if(status)status.textContent="يۈكلىنىۋاتىدۇ...";
    totals.innerHTML='<div class="admin-empty">يۈكلىنىۋاتىدۇ...</div>';
    latest.innerHTML='<div class="admin-empty">يۈكلىنىۋاتىدۇ...</div>';
    setVisitCountryControls(false);
    const pager=$("#analyticsVisitCountryPager");
    if(pager)pager.hidden=true;
    if(retry)retry.hidden=true;
    delete totals.dataset.ready;
    return;
  }
  if(errorText){
    if(status)status.textContent=errorText;
    totals.innerHTML=`<div class="admin-empty">${esc(errorText)}</div>`;
    latest.innerHTML=`<div class="admin-empty">${esc(errorText)}</div>`;
    visitCountryBlock=null;
    visitHistoryRequests.begin();
    visitHistoryFlight=false;
    visitHistorySession=null;
    visitHistoryFailed=null;
    setHistoryChrome("preview");
    setHistoryPager(false);
    setVisitCountryControls(false);
    const pager=$("#analyticsVisitCountryPager");
    if(pager)pager.hidden=true;
    if(retry)retry.hidden=false;
    delete totals.dataset.ready;
    return;
  }
  const Core=window.KutadguAnalyticsCore;
  const block=view&&view.verifiedVisitCountries
    ?view.verifiedVisitCountries
    :(Core&&Core.describeVisitCountries?Core.describeVisitCountries(null):{status:"unavailable",rows:null,latest:null});
  // A retained analytics view must not hide the retry for a failed history read.
  if(retry)retry.hidden=!visitHistoryFailed;
  if(!block||block.status==="unavailable"){
    if(status)status.textContent="دۆلەت خاتىرىسى بۇ ئارىلىقتا يوق. بۇ نۆل ئەمەس.";
    totals.innerHTML='<div class="admin-empty">بۇ ئارىلىق دۆلەت خاتىرىسى باشلىنىشتىن بۇرۇن. نۆل دەپ قارالمايدۇ.</div>';
    latest.innerHTML='<div class="admin-empty">بۇ ئارىلىقتا دۆلەت خاتىرىسى يوق.</div>';
    visitCountryBlock=null;
    setHistoryChrome("preview");
    setHistoryPager(false);
    setVisitCountryControls(false);
    const pager=$("#analyticsVisitCountryPager");
    if(pager)pager.hidden=true;
    totals.dataset.ready="1";
    return;
  }
  if(block.status==="partial"){
    if(status)status.textContent="قىسمەن خاتىرە. پەقەت خاتىرە باشلانغاندىن كېيىنكى قېتىم كۆرۈنىدۇ.";
  }else if(block.status==="zero"){
    if(status)status.textContent="بۇ ئارىلىقتا سانىلىدىغان زىيارەت 0.";
  }else if(status){
    status.textContent="دۆلەت سانىلىدىغان زىيارەت بويىچە. بۇ دەلىللەنگەن ئادەم سانى ئەمەس.";
  }
  renderVisitCountryTables(block);
  totals.dataset.ready="1";
}
function renderAnalytics(described,opts){
  const pending=!!(opts&&opts.pending);
  const errorText=opts&&opts.error;
  const meta=$("#analyticsMeta");
  const Core=window.KutadguAnalyticsCore;
  if(errorText){
    if(meta){
      meta.textContent=errorText;
      delete meta.dataset.shownDays;
    }
    paintVisitCountries(null,{error:errorText});
    return;
  }
  if(pending){
    if(meta){
      const retained=meta.dataset.shownDays?` كۆرسىتىلگەن سانلار يەنىلا ئاخىرقى ${meta.dataset.shownDays} كۈن.` : "";
      meta.textContent=`ئىستانبۇل ۋاقتى · يۈكلىنىۋاتىدۇ...${retained}`;
    }
    const chart=$("#analyticsVisitorChart");
    if(chart&&!chart.childElementCount)paintCountedVisits(described);
    paintVisitCountries(described,{pending:true});
    return;
  }
  const view=described||{};
  paintCountedVisits(view);
  paintVisitCountries(view);
  setAnalyticsCount("#analyticsPageViews",view.counts&&view.counts.page_views);
  setAnalyticsCount("#analyticsBookViews",view.counts&&view.counts.book_views);
  setAnalyticsCount("#analyticsCartAdds",view.counts&&view.counts.cart_adds);
  setAnalyticsCount("#analyticsWhatsapp",view.counts&&view.counts.whatsapp_clicks);
  const unknown=$("#analyticsUnknownSearches");
  if(unknown){
    const state=view.counts&&view.counts.unknown_result_searches;
    unknown.textContent=state&&state.state==="value"
      ?`نامەلۇم نەتىجە: ${Number(state.value).toLocaleString("tr-TR")}.`
      :"نامەلۇم نەتىجە: —.";
  }
  const stamp=view.generatedAt&&Core&&Core.formatIstanbulStamp?Core.formatIstanbulStamp(view.generatedAt):"";
  const shownDays=Number(opts&&opts.shownDays);
  const shownDayCount=Number.isInteger(shownDays)&&shownDays>0?shownDays:null;
  if(meta){
    let base;
    if(view.schema===2&&view.range){
      base=`دائىرە: ${view.range.start} — ${view.range.end}${shownDayCount?` · ئاخىرقى ${shownDayCount} كۈن`:""} · ئىستانبۇل ۋاقتى${stamp?` · يېڭىلانغان: ${stamp}`:""}`;
    }else if(shownDayCount){
      base=`كۆرسىتىلگەن ۋەقە سانلىرى: ئاخىرقى ${shownDayCount} كۈن (كونا فۇنكسىيە، دومىلىما ئارىلىق). زىيارەت قېتىمى ئايرىم، ئىستانبۇل ۋاقتى كۈن چېگرىسىدە، بەت كۆرۈشتىن ھېسابلانمايدۇ.${stamp?` يېڭىلانغان: ${stamp}.`:""}`;
    }else{
      base=`ئىستانبۇل ۋاقتى${stamp?` · يېڭىلانغان: ${stamp}`:""}`;
    }
    meta.textContent=opts&&opts.notice?`${base} ${opts.notice}`:base;
    if(shownDayCount)meta.dataset.shownDays=String(shownDayCount);
  }
  const funnel=view.funnel&&view.funnel.funnel||{};
  const title=$("#analyticsFunnelTitle");
  const note=$("#analyticsFunnelNote");
  const userAction=view.funnel&&view.funnel.kind==="ordered_user_action";
  if(title)title.textContent=userAction
    ?"تەرتىپلىك ھەرىكەت يولى (كىتاب كۆرۈش → سېۋەت → WhatsApp مەقسىتى)"
    :"جەمئىي ۋەقە نىسبىتى (ئايلاندۇرۇش نىسبىتى ئەمەس)";
  if(note){
    const engagement=view.counts||{};
    const detail=analyticsCountText(engagement.book_engagement_detail);
    const cartEng=analyticsCountText(engagement.book_engagement_cart);
    if(userAction){
      const arrival=view.arrival;
      const arrivalText=arrival
        ?` يېتىپ كېلىش تەرتىپى ئىشلەتكۈچى ھەرىكىتى ئەمەس: كۆرۈش ${Number(arrival.views||0).toLocaleString("tr-TR")}، سېۋەت ${Number(arrival.cart_adds||0).toLocaleString("tr-TR")}، WhatsApp ${Number(arrival.whatsapp_clicks||0).toLocaleString("tr-TR")}.`
        :"";
      note.textContent=`بۇ يول توركۆرگۈچ بەلگىلىگەن ھەرىكەت تەرتىپى. مۇلازىمېتىر ۋاقىتنى 5 مىنۇت ئىچىدە تەكشۈرىدۇ. ئوخشاش تەرتىپ نومۇرى كېيىنكى قەدەم ھېسابلانمايدۇ. تەرتىپى يوق ۋەقە: ${Number(funnel.excluded_without_action_seq||0).toLocaleString("tr-TR")}. session_id يوق ۋەقە: ${Number(funnel.excluded_without_session||0).toLocaleString("tr-TR")}. يېتىپ كېلىش تەرتىپى ئىشلەتكۈچى ھەرىكىتى ئەمەس.${arrivalText} WhatsApp چېكىش مەقسەت، سېتىش ئەمەس. تەپسىلات ھەرىكىتى ${detail}، سېۋەت ھەرىكىتى ${cartEng}؛ كىتاب كۆرۈش ۋە سېۋەتكە قوشۇشقا قوشۇلمايدۇ.`;
    }else{
      note.textContent="بۇ نىسبەت ۋەقە ئومۇمىي سانىنى بۆلۈشتۇر. زىيارەتچى يولى ئەمەس ۋە 100% غا قىسقارتىلمايدۇ. WhatsApp چېكىش مەقسەت، سېتىش ئەمەس.";
    }
  }
  const fmtPct=value=>{
    if(value===null||value===undefined||value==="")return "";
    const n=Number(value);
    if(!Number.isFinite(n))return "";
    return ` · ${n.toLocaleString("tr-TR")}%`;
  };
  const funnelHost=$("#analyticsFunnelSteps");
  if(funnelHost){
    funnelHost.innerHTML=`
      <div class="admin-analytics-funnel-step"><span>1. كىتاب كۆرۈش</span><strong>${Number(funnel.views||0).toLocaleString("tr-TR")}</strong></div>
      <div class="admin-analytics-funnel-step"><span>2. سېۋەتكە قوشۇش${fmtPct(funnel.view_to_cart_pct)}</span><strong>${Number(funnel.cart_adds||0).toLocaleString("tr-TR")}</strong></div>
      <div class="admin-analytics-funnel-step"><span>3. WhatsApp زاكاز چېكىش (مەقسەت)${fmtPct(funnel.view_to_whatsapp_pct)}${funnel.cart_to_whatsapp_pct!=null?` · سېۋەتتىن ${Number(funnel.cart_to_whatsapp_pct).toLocaleString("tr-TR")}%`:""}</span><strong>${Number(funnel.whatsapp_clicks||0).toLocaleString("tr-TR")}</strong></div>`;
  }
}
function paintAnalyticsPending(){
  const Core=window.KutadguAnalyticsCore;
  if(!Core||!Core.describeAnalytics||!$("#analyticsActivityResults"))return;
  renderAnalytics(Core.describeAnalytics({},new Date()),{pending:true});
}

const ACTIVITY_PAGE=20;
const activityRequests=window.KutadguAnalyticsCore&&window.KutadguAnalyticsCore.createAnalyticsLoadGate
  ?window.KutadguAnalyticsCore.createAnalyticsLoadGate()
  :{n:0,begin(){this.n+=1;return this.n},isCurrent(id){return id===this.n}};
let activityOffset=0;
let activityShown=null;
let activityQueryTimer=0;

function activityPressed(selector, attr){
  return document.querySelector(`${selector}[${attr}]`)||null;
}
function activityCategory(){
  const button=activityPressed("[data-activity-category]","aria-selected=\"true\"");
  return button?button.getAttribute("data-activity-category"):"book_view";
}
function activityScope(){
  const button=activityPressed("[data-activity-scope]","aria-pressed=\"true\"");
  return button&&button.getAttribute("data-activity-scope")==="raw"?"raw":"verified";
}
function activityFilters(){
  return {
    category:activityCategory(),
    scope:activityScope(),
    sort:$("#analyticsActivitySort")?$("#analyticsActivitySort").value:"latest",
    preset:$("#analyticsActivityPreset")?$("#analyticsActivityPreset").value:"last_30",
    start:$("#analyticsActivityStart")?$("#analyticsActivityStart").value:"",
    end:$("#analyticsActivityEnd")?$("#analyticsActivityEnd").value:"",
    query:$("#analyticsActivityQuery")?$("#analyticsActivityQuery").value.trim():"",
    offset:activityOffset,
    limit:ACTIVITY_PAGE
  };
}
function activityContextKey(filters){
  return [
    filters.category,
    filters.scope,
    filters.sort,
    filters.preset,
    filters.start,
    filters.end,
    filters.query,
    String(filters.offset)
  ].join("\u0001");
}
function activityRangeReady(filters){
  return filters.preset!=="custom"||(!!filters.start&&!!filters.end&&filters.end>=filters.start);
}
function showActivityCustom(preset){
  const on=preset==="custom";
  const start=$("#analyticsActivityCustom");
  const end=$("#analyticsActivityCustomEnd");
  if(start)start.hidden=!on;
  if(end)end.hidden=!on;
}
function paintActivityPager(page){
  const pager=$("#analyticsActivityPager");
  const label=$("#analyticsActivityPage");
  const prev=$("#analyticsActivityPrev");
  const next=$("#analyticsActivityNext");
  if(!pager)return;
  const rows=page&&Array.isArray(page.rows)?page.rows:[];
  const total=page&&page.total!=null?Number(page.total):null;
  const visible=!!page&&page.status!=="unavailable"&&total!=null&&total>rows.length;
  pager.hidden=!visible&&!(page&&page.offset>0);
  if(page&&page.status!=="unavailable"&&total!=null&&(page.offset>0||page.offset+rows.length<total))pager.hidden=false;
  if(page&&(page.status==="unavailable"||total==null))pager.hidden=true;
  if(label){
    const from=total?page.offset+1:0;
    const to=page?page.offset+rows.length:0;
    label.textContent=total==null?"":`${from.toLocaleString("tr-TR")}–${to.toLocaleString("tr-TR")} / ${total.toLocaleString("tr-TR")}`;
  }
  if(prev)prev.disabled=!page||page.offset<=0;
  if(next)next.disabled=!page||total==null||page.offset+rows.length>=total;
}
function paintActivity(page, notice){
  const host=$("#analyticsActivityResults");
  const status=$("#analyticsActivityStatus");
  const phrase=$("#analyticsActivityPhraseNote");
  if(!host)return;
  const category=page&&page.category||activityCategory();
  if(phrase)phrase.hidden=category!=="search"&&category!=="zero_search";
  if(!page){
    if(status)status.textContent=notice||"يۈكلىنىۋاتىدۇ...";
    host.innerHTML='<div class="admin-empty">يۈكلىنىۋاتىدۇ...</div>';
    paintActivityPager(null);
    return;
  }
  const stamp=page.startedAt&&window.KutadguAnalyticsCore&&window.KutadguAnalyticsCore.formatIstanbulStamp
    ?window.KutadguAnalyticsCore.formatIstanbulStamp(page.startedAt):"";
  const started=stamp?` باشلىنىش: ${stamp}.`:"";
  let lead="";
  if(page.status==="unavailable")lead="دەلىللەش باشلىنىشتىن بۇرۇن. بۇ نۆل ئەمەس.";
  else if(page.status==="partial")lead="قىسمەن خاتىرە. پەقەت دەلىللەش باشلانغاندىن كېيىنكى ھەرىكەت كۆرۈنىدۇ.";
  else if(page.status==="zero")lead="بۇ ئارىلىقتا دەلىللەنگەن ھەرىكەت 0.";
  else if(page.status==="raw")lead="بارلىق خام خاتىرىلەر. بۇ تەكشۈرۈشتىن ئۆتكەن كۆرگۈچ ئەمەس.";
  else lead="تەكشۈرۈشتىن ئۆتكەن كۆرگۈچلەر. بۇ زىيارەت قېتىمى ئەمەس.";
  const range=page.rangeStart&&page.rangeEnd?` ${page.rangeStart} — ${page.rangeEnd}.`:"";
  if(status)status.textContent=`${lead}${started}${range}${notice?` ${notice}`:""}`;
  const rows=Array.isArray(page.rows)?page.rows:[];
  if(page.status==="unavailable"||page.rows==null){
    host.innerHTML='<div class="admin-empty">بۇ ئارىلىق دەلىللەش باشلىنىشتىن بۇرۇن. نۆل دەپ قارالمايدۇ.</div>';
  }else if(!rows.length&&page.status==="partial"){
    host.innerHTML='<div class="admin-empty">قىسمەن ئارىلىقتا دەلىللەنگەن ھەرىكەت يوق. بۇ تولۇق نۆل ئەمەس.</div>';
  }else if(!rows.length&&page.status==="raw"){
    host.innerHTML='<div class="admin-empty">بۇ ئارىلىقتا خام خاتىرە يوق.</div>';
  }else if(!rows.length){
    host.innerHTML='<div class="admin-empty">بۇ ئارىلىقتا ماس ھەرىكەت يوق.</div>';
  }else{
    host.innerHTML=rows.map((row,i)=>{
      const when=row.stamp?`<small>${esc(row.stamp)}</small>`:"";
      return `<div class="admin-analytics-row admin-activity-row"><span>${(page.offset+i+1).toLocaleString("tr-TR")}. ${esc(row.label)}${when}</span><strong dir="ltr">${Number(row.count||0).toLocaleString("tr-TR")}</strong></div>`;
    }).join("");
  }
  paintActivityPager(page);
}
function paintActivityUnmatched(notice){
  const host=$("#analyticsActivityResults");
  const status=$("#analyticsActivityStatus");
  const phrase=$("#analyticsActivityPhraseNote");
  const filters=activityFilters();
  if(phrase)phrase.hidden=filters.category!=="search"&&filters.category!=="zero_search";
  if(status)status.textContent=notice||"بۇ تاللاش ئوقۇلمىدى.";
  if(host)host.innerHTML='<div class="admin-empty">بۇ تاللاش ئوقۇلمىدى. ئالدىنقى تىزىملىك كۆرسىتىلمەيدۇ.</div>';
  paintActivityPager(null);
}
function paintActivityUnsupported(){
  activityShown=null;
  const host=$("#analyticsActivityResults");
  const status=$("#analyticsActivityStatus");
  if(host)host.innerHTML='<div class="admin-empty">ھەرىكەت تىزىملىكى ئۈچۈن سانلىق مەلۇمات فۇنكسىيەسى تېخى قاچىلانمىغان. بۇ تىزىملىك تولۇق ئەمەس دەپ كۆرسىتىلمەيدۇ. نۆل دەپ قارالمايدۇ.</div>';
  if(status)status.textContent="فۇنكسىيە قاچىلانمىغان. نۆل دەپ قارالمايدۇ.";
  paintActivityPager(null);
}
function paintActivityRangePrompt(filters){
  const host=$("#analyticsActivityResults");
  const status=$("#analyticsActivityStatus");
  const phrase=$("#analyticsActivityPhraseNote");
  if(status)status.textContent="ئارىلىقنى تولۇق تاللاڭ. ئىستانبۇل ۋاقتى كۈن چېگرىسى.";
  if(host)host.innerHTML='<div class="admin-empty">باشلىنىش ۋە ئاخىرلىشىش چېسلاسىنى تاللاڭ.</div>';
  if(phrase)phrase.hidden=filters.category!=="search"&&filters.category!=="zero_search";
  paintActivityPager(null);
}
async function loadAnalyticsActivity(){
  const host=$("#analyticsActivityResults");
  if(!db||!host)return;
  const Core=window.KutadguAnalyticsCore;
  const filters=activityFilters();
  const key=activityContextKey(filters);
  const token=activityRequests.begin();
  const retained=activityShown&&activityShown.contextKey===key?activityShown:null;
  if(!activityRangeReady(filters)){
    paintActivityRangePrompt(filters);
    return;
  }
  const request=Core&&typeof Core.activityPageRequest==="function"?Core.activityPageRequest(filters):null;
  if(!request){
    paintActivityUnmatched("جاۋاب تولۇق ئەمەس. كۆرسىتىلگەن سان نۆلگە ئالماشتۇرۇلمىدى.");
    return;
  }
  if(!retained)paintActivity(null);
  let data=null,error=null;
  try{
    const response=await db.rpc("get_kutadgu_analytics_activity", request);
    data=response&&response.data;
    error=response&&response.error;
  }catch(err){
    if(!activityRequests.isCurrent(token))return;
    if(retained)paintActivity(retained, `ئوقۇلمىدى: ${uyError(err)}. كۆرسىتىلگەن سان نۆلگە ئالماشتۇرۇلمىدى.`);
    else paintActivityUnmatched(`ئوقۇلمىدى: ${uyError(err)}. كۆرسىتىلگەن سان نۆلگە ئالماشتۇرۇلمىدى.`);
    return;
  }
  if(!activityRequests.isCurrent(token))return;
  if(error){
    if(Core&&typeof Core.missingActivityRpc==="function"&&Core.missingActivityRpc(error)){
      paintActivityUnsupported();
      return;
    }
    const notice=`ئوقۇلمىدى: ${uyError(error)}. كۆرسىتىلگەن سان نۆلگە ئالماشتۇرۇلمىدى.`;
    if(retained)paintActivity(retained, notice);
    else paintActivityUnmatched(notice);
    return;
  }
  const page=Core&&typeof Core.normalizeActivityPage==="function"?Core.normalizeActivityPage(data):null;
  if(!page||page.category!==filters.category||page.scope!==filters.scope||String(page.sort||"")!==filters.sort||page.offset!==filters.offset){
    paintActivityUnmatched("جاۋاب تولۇق ئەمەس. كۆرسىتىلگەن سان نۆلگە ئالماشتۇرۇلمىدى.");
    return;
  }
  page.contextKey=key;
  activityShown=page;
  paintActivity(page);
}
function resetActivityAndLoad(){
  activityOffset=0;
  loadAnalyticsActivity();
}

let zeroSummaryShown=null;
function paintZeroSearchSummary(total){
  const el=$("#analyticsZeroSearchesCount");
  if(!el)return;
  el.textContent=total==null?"—":Number(total).toLocaleString("tr-TR");
}
function paintZeroSearchSummaryNotice(text){
  const note=$("#analyticsZeroSearchesNote");
  if(!note)return;
  const message=text?String(text):"";
  note.textContent=message;
  note.hidden=!message;
}
function noteZeroSearchSummaryFailure(days){
  const shown=zeroSummaryShown;
  const retained=shown&&Number.isInteger(shown.days)&&Number.isInteger(shown.totalEvents);
  if(!retained){
    zeroSummaryShown=null;
    paintZeroSearchSummary(null);
    paintZeroSearchSummaryNotice(`${days} كۈنلۈك نەتىجىسىز ئىزدەش ئوقۇلمىدى. نۆل دەپ قارالمايدۇ.`);
    return;
  }
  paintZeroSearchSummary(shown.totalEvents);
  if(shown.days===days){
    paintZeroSearchSummaryNotice(`كۆرسىتىلگەن سان يەنىلا ئاخىرقى ${shown.days} كۈن. بۇ يېڭىلانمىغان سان. ${days} كۈنلۈك نەتىجىسىز ئىزدەش ئوقۇلمىدى.`);
    return;
  }
  paintZeroSearchSummaryNotice(`كۆرسىتىلگەن سان ئاخىرقى ${shown.days} كۈن. ${days} كۈنلۈك نەتىجىسىز ئىزدەش ئوقۇلمىدى.`);
}
async function loadZeroSearchSummary(days, token){
  const el=$("#analyticsZeroSearchesCount");
  if(!db||!el)return;
  if(zeroSummaryShown&&zeroSummaryShown.days!==days){
    paintZeroSearchSummaryNotice(`كۆرسىتىلگەن سان ئاخىرقى ${zeroSummaryShown.days} كۈن.`);
  }
  const Core=window.KutadguAnalyticsCore;
  const request=Core&&typeof Core.zeroSearchPageRequest==="function"
    ?Core.zeroSearchPageRequest({append:false,selectedDays:days,limit:1})
    :null;
  if(!request){
    if(analyticsRequests.isCurrent(token))noteZeroSearchSummaryFailure(days);
    return;
  }
  let data=null,error=null;
  try{
    const response=await db.rpc("get_kutadgu_zero_searches", request);
    data=response&&response.data;
    error=response&&response.error;
  }catch(err){
    if(!analyticsRequests.isCurrent(token))return;
    noteZeroSearchSummaryFailure(days);
    return;
  }
  if(!analyticsRequests.isCurrent(token))return;
  if(error){
    if(Core&&typeof Core.missingZeroSearchRpc==="function"&&Core.missingZeroSearchRpc(error)){
      zeroSummaryShown=null;
      paintZeroSearchSummary(null);
      paintZeroSearchSummaryNotice("نەتىجىسىز ئىزدەش فۇنكسىيەسى قاچىلانمىغان. نۆل دەپ قارالمايدۇ.");
      return;
    }
    noteZeroSearchSummaryFailure(days);
    return;
  }
  const page=Core&&typeof Core.normalizeZeroSearchPage==="function"?Core.normalizeZeroSearchPage(data):null;
  if(!page||page.days!==days||!Number.isInteger(page.total_events)){
    noteZeroSearchSummaryFailure(days);
    return;
  }
  zeroSummaryShown={days,totalEvents:page.total_events};
  paintZeroSearchSummary(page.total_events);
  paintZeroSearchSummaryNotice("");
}

async function loadAnalytics(){
  const hostTop=$("#analyticsBookViews");
  if(!db||!hostTop)return;
  const days=Math.max(1,Number($("#analyticsRange")?.value)||30);
  const token=analyticsRequests.begin();
  const zeroSummaryTask=loadZeroSearchSummary(days, token);
  const Core=window.KutadguAnalyticsCore;
  renderAnalytics(Core&&Core.describeAnalytics?Core.describeAnalytics({},new Date()):null,{pending:true});
  let data=null;
  let error=null;
  try{
    const response=await db.rpc("get_kutadgu_analytics",{p_days:days});
    data=response&&response.data;
    error=response&&response.error;
    if(!response)error=error||{message:""};
  }catch(err){
    if(!analyticsRequests.isCurrent(token))return;
    error=err&&typeof err==="object"?err:{message:String(err||"")};
  }
  if(!analyticsRequests.isCurrent(token))return;
  if(error){
    const notice=`${days} كۈنلۈك ستاتىستىكا ئوقۇلمىدى: ${uyError(error)}. كۆرسىتىلگەن سانلار نۆلگە ئالماشتۇرۇلمىدى.`;
    if(analyticsShown&&analyticsShown.described){
      renderAnalytics(analyticsShown.described,{
        shownDays:analyticsShown.days,
        notice:`كۆرسىتىلگەن سانلار يەنىلا ئاخىرقى ${analyticsShown.days} كۈن. ${notice}`
      });
      return;
    }
    renderAnalytics(null,{error:notice});
    return;
  }
  const summary=data&&typeof data==="object"?data:{};
  const described=Core&&Core.describeAnalytics?Core.describeAnalytics(summary,new Date()):null;
  const periodChanged=!analyticsShown||analyticsShown.days!==days;
  if(periodChanged){
    visitCountryPage=0;
    visitHistoryRequests.begin();
    visitHistoryFlight=false;
    visitHistorySession=null;
    visitHistoryFailed=null;
  }
  analyticsShown={days,described};
  renderAnalytics(described,{shownDays:days});
  await loadVisitCountryHistory({kind:periodChanged?"initial":"refresh",days,offset:0});
  await zeroSummaryTask;
}

function bindMfaCard(){
  if(mfaCtl||typeof Mfa.attach!=="function")return;
  mfaCtl=Mfa.attach({
    $:$,
    getDb:()=>db,
    isAdminSession:()=>!!(window.__kutadguSkipAdminAuth||user)
  });
}
function bindMfaGate(){
  if(mfaGateCtl||typeof Mfa.attachGate!=="function")return;
  mfaGateCtl=Mfa.attachGate({
    $:$,
    getDb:()=>db,
    onAal2:()=>routeSession(),
    onNoFactor:()=>routeSession(),
    onRetry:()=>routeSession(),
    onLogout:()=>logout(),
    onSessionInvalid:(category)=>{
      clearPendingSubmissionPrivate();
      user=null;
      show("loginPanel");
      $("#adminLogout").hidden=true;
      const reason=category==="tab_conflict"?"tab_conflict":"session";
      status($("#loginStatus"),(Mfa.mfaGateMessage&&Mfa.mfaGateMessage(reason))||(reason==="tab_conflict"?"باشقا كۆزنەكلەرنى تاقاپ، قايتا كىرىڭ":"كىرىش ۋاقتى توشتى. قايتا كىرىڭ."),"error");
    }
  });
}
async function loadMfaCard(){
  bindMfaCard();
  if(mfaCtl&&typeof mfaCtl.refresh==="function")await mfaCtl.refresh();
}

async function requestPasswordReset(){
  const email=$("#adminEmail").value.trim();
  if(!email){
    status($("#loginStatus"),"ئاۋۋال ئېلخەت ئادرېسىڭىزنى كىرگۈزۈڭ.","warn");
    $("#adminEmail").focus();
    return;
  }
  status($("#loginStatus"),"پارول يېڭىلاش ئۇلانمىسى ئەۋەتىلىۋاتىدۇ...");
  const redirectTo=(window.kutadguPasswordResetRedirectTo||function(){
    const origin=(typeof window.kutadguAuthCallbackOrigin==="function"?window.kutadguAuthCallbackOrigin():"https://www.kutadgubilik.com").replace(/\/+$/,"");
    return origin+"/reset-password.html?type=recovery&next=admin";
  })("admin");
  const {error}=await db.auth.resetPasswordForEmail(email,{redirectTo});
  if(error){
    status($("#loginStatus"),"ئۇلانما ئەۋەتىش مەغلۇپ بولدى: "+uyError(error),"error");
    return;
  }
  status($("#loginStatus"),"✅ پارول يېڭىلاش ئۇلانمىسى ئېلخەتكە ئەۋەتىلدى. ئېلخەتتىكى ئۇلانمىنى بېسىڭ.","ok");
}

async function login(e){
  e.preventDefault();
  const email=$("#adminEmail").value.trim();
  const password=$("#adminPassword").value;
  status($("#loginStatus"),"كىرىۋاتىدۇ...");
  const {error}=await db.auth.signInWithPassword({email,password});
  if(error){status($("#loginStatus"),"كىرىش مەغلۇپ بولدى: "+uyError(error),"error");return}
  const api=idleApi();
  if(api.beginAuthenticatedActivity&&!persistedIdleLocked())api.beginAuthenticatedActivity();
  await routeSession();
}
async function logout(){
  clearPendingSubmissionPrivate();
  const api=idleApi();
  if(api.clearState)api.clearState();
  abandonAnalyticsContext();
  try{
    if(db&&db.auth&&typeof db.auth.signOut==="function")await db.auth.signOut({scope:"local"});
  }catch(err){}
  user=null;
  clearAdminSuggestionState();
  clearMemberPrivate();
  show("loginPanel");
  $("#adminLogout").hidden=true;
}

function openImport(){
  importRows=[];
  importRunning=false;
  $("#importFile").value="";
  if($("#importCoverFiles"))$("#importCoverFiles").value="";
  $("#importPreviewWrap").hidden=true;
  $("#importProgress").hidden=true;
  $("#confirmImportBtn").disabled=true;
  const ignoreNote=$("#importUnsupportedNote");
  if(ignoreNote){ignoreNote.hidden=true;ignoreNote.textContent=""}
  status($("#importStatus"),"CSV ياكى Excel (.xlsx) تاللاڭ. مۇقاۋا رەسىملىرىنى ئايرىم تاللىسىڭىز بولىدۇ.");
  $("#importModal").hidden=false;
}
function closeImport(){
  if(importRunning)return;
  $("#importModal").hidden=true;
  importRows=[];
}

function loadScript(src,attrs={}){
  return new Promise((resolve,reject)=>{
    const s=document.createElement("script");
    s.src=src;s.async=true;
    if(attrs.integrity){
      s.integrity=attrs.integrity;
      s.crossOrigin=attrs.crossOrigin||"anonymous";
    }
    s.onload=()=>resolve();
    s.onerror=()=>reject(new Error("Excel كۈتۈپخانىسى يۈكلەنمىدى"));
    document.head.appendChild(s);
  });
}
async function ensureXlsx(){
  if(window.XLSX)return window.XLSX;
  if(!xlsxLoading){
    xlsxLoading=loadScript(
      "https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js",
      {integrity:"sha512-r22gChDnGvBylk90+2e/ycr3RVrDi8DIOkIGNhJlKfuyQM4tIRAI062MaV8sfjQKYVGjOBaZBOA87z+IhZE9DA==",crossOrigin:"anonymous"}
    );
  }
  await xlsxLoading;
  if(!window.XLSX)throw new Error("XLSX parser يوق");
  return window.XLSX;
}

async function parseImportFile(file){
  const name=String(file.name||"").toLowerCase();
  if(name.endsWith(".xlsx")||file.type.includes("spreadsheet")){
    const XLSX=await ensureXlsx();
    const buf=await file.arrayBuffer();
    const wb=XLSX.read(buf,{type:"array"});
    const sheet=wb.Sheets[wb.SheetNames[0]];
    if(!sheet)throw new Error("Excel ھۆججەتتە ۋاراق يوق");
    const rows=XLSX.utils.sheet_to_json(sheet,{header:1,raw:false,defval:""});
    return rowsToObjects(rows.map(r=>(r||[]).map(c=>c==null?"":String(c))));
  }
  const text=await file.text();
  return rowsToObjects(parseCsvText(text));
}

function titleAuthorKey(title,author){
  return `${String(title||"").trim().toLocaleLowerCase("ug")}|||${String(author||"").trim().toLocaleLowerCase("ug")}`;
}

async function loadExistingForImport(mapped){
  const scale=window.KutadguAdminImportScale;
  if(!scale||typeof scale.loadExistingForImport!=="function"){
    throw new Error("admin-import-scale.js missing");
  }
  return scale.loadExistingForImport(db,mapped,{
    isbnColumn,
    hasLegacy:presentBookCols.has("legacy_id"),
    normalizeIsbn,
    titleAuthorKey
  });
}

function selectedImportCoverFiles(){
  const input=$("#importCoverFiles");
  return input&&input.files?Array.from(input.files):[];
}

function refreshImportPlanSummary(){
  if(!CoverRepair.summarizeImportPlan||!importRows.length||!$("#importSummary"))return;
  const dupMode=$("#importDupIsbn")&&$("#importDupIsbn").value||"skip";
  $("#importSummary").textContent=CoverRepair.formatPlanText(CoverRepair.summarizeImportPlan(importRows,dupMode,ImportCovers.classifyImportRowAction))+" · جەزملەشتۈرمىگۈچە يېزىلمايدۇ ۋە رەسىم يۈكلەنمەيدۇ.";
}

const COVER_REPAIR_SELECT="id,title,author,isbn,image_url,price,sales_count,is_active";

function selectedCoverRepairFile(){
  const input=$("#coverRepairFile");
  return input&&input.files&&input.files[0]?input.files[0]:null;
}

function clearCoverRepairTargetDisplay(){
  const wrap=$("#coverRepairPreview");
  if(wrap)wrap.hidden=true;
  if($("#coverRepairConfirmBtn"))$("#coverRepairConfirmBtn").disabled=true;
  if($("#coverRepairTitle"))$("#coverRepairTitle").textContent="";
  if($("#coverRepairMeta"))$("#coverRepairMeta").textContent="";
  const thumb=$("#coverRepairThumb");
  if(thumb){
    thumb.removeAttribute("src");
    thumb.style.visibility="hidden";
  }
}

function resetCoverRepairPreview(msg){
  const file=selectedCoverRepairFile();
  coverRepairDraft=CoverRepair.invalidateRepairTarget?CoverRepair.invalidateRepairTarget({file:file}):{book:null,file:file};
  clearCoverRepairTargetDisplay();
  if(msg)status($("#coverRepairStatus"),msg);
}

function invalidateCoverRepairOnLookupChange(){
  coverRepairLookupGen+=1;
  const file=selectedCoverRepairFile()||(coverRepairDraft&&coverRepairDraft.file)||null;
  coverRepairDraft=CoverRepair.invalidateRepairTarget?CoverRepair.invalidateRepairTarget({file:file}):{book:null,file:file};
  clearCoverRepairTargetDisplay();
  if($("#coverRepairConfirmBtn"))$("#coverRepairConfirmBtn").disabled=true;
}

async function lookupCoverRepairBook(raw){
  if(!CoverRepair.parseLookup)throw new Error("admin-cover-repair.js يوق");
  const lookup=CoverRepair.parseLookup(raw,normalizeIsbn);
  if(!lookup.ok){
    return {ok:false,reason:lookup.error==="empty"?"empty":"unrecognized"};
  }
  let rows=[];
  if(lookup.kind==="id"){
    const {data,error}=await db.from("books").select(COVER_REPAIR_SELECT).eq("id",lookup.value);
    if(error)throw error;
    rows=Array.isArray(data)?data:(data?[data]:[]);
  }else if(lookup.kind==="isbn"){
    if(!isbnColumn)return {ok:false,reason:"none"};
    const scale=window.KutadguAdminImportScale;
    if(!scale||typeof scale.pageInColumn!=="function"||typeof scale.isbnLookupTokens!=="function"){
      throw new Error("admin-import-scale.js missing");
    }
    const tokens=scale.isbnLookupTokens(raw,normalizeIsbn);
    rows=await scale.pageInColumn(db,"isbn",tokens,COVER_REPAIR_SELECT,scale.ISBN_IN_CHUNK||80);
  }else{
    return {ok:false,reason:"unrecognized"};
  }
  return CoverRepair.resolveMatches(rows,lookup,normalizeIsbn);
}

// «بىكار قىلىش»: the chosen picture and the looked-up book are dropped
function cancelCoverRepair(){
  coverRepairLookupGen+=1;
  if($("#coverRepairFile"))$("#coverRepairFile").value="";
  if($("#coverRepairLookup"))$("#coverRepairLookup").value="";
  resetCoverRepairPreview("بىكار قىلىندى. ID ياكى ISBN كىرگۈزۈپ تەكشۈرۈڭ.");
}
function renderCoverRepairPreview(book,file){
  const wrap=$("#coverRepairPreview");
  if(!wrap||!book)return;
  wrap.hidden=false;
  const thumb=$("#coverRepairThumb");
  if(thumb){
    thumb.src=file?URL.createObjectURL(file):(book.image_url||"");
    thumb.style.visibility=(file||book.image_url)?"visible":"hidden";
  }
  if($("#coverRepairTitle"))$("#coverRepairTitle").textContent=book.title||"—";
  const coverState=book.image_url?"مۇقاۋا بار":"مۇقاۋا يوق";
  if($("#coverRepairMeta"))$("#coverRepairMeta").textContent=`ID ${book.id} · ${book.author||"—"} · ISBN ${book.isbn||"—"} · ${coverState}`;
  if($("#coverRepairConfirmBtn"))$("#coverRepairConfirmBtn").disabled=!file;
}

async function previewCoverRepair(){
  if(!db){status($("#coverRepairStatus"),"ساندان ئۇلىنىشى يوق.","error");return}
  const raw=$("#coverRepairLookup")&&$("#coverRepairLookup").value;
  const file=selectedCoverRepairFile();
  const gen=++coverRepairLookupGen;
  coverRepairDraft=CoverRepair.invalidateRepairTarget?CoverRepair.invalidateRepairTarget({file:file}):{book:null,file:file};
  clearCoverRepairTargetDisplay();
  status($("#coverRepairStatus"),"كىتاب تەكشۈرۈلىۋاتىدۇ...");
  try{
    const resolved=await lookupCoverRepairBook(raw);
    if(gen!==coverRepairLookupGen)return;
    coverRepairDraft=CoverRepair.applyLookupOutcome?CoverRepair.applyLookupOutcome({file:file},resolved):(!resolved.ok?{book:null,file:file}:{book:resolved.book,file:file});
    if(!resolved.ok||!coverRepairDraft.book){
      clearCoverRepairTargetDisplay();
      if(resolved.reason==="none")status($("#coverRepairStatus"),"ماس كىتاب تېپىلمىدى. يېزىلمايدۇ.","error");
      else if(resolved.reason==="ambiguous")status($("#coverRepairStatus"),`ISBN ${resolved.matches.length} كىتابقا ماس كەلدى — قايسىسى ئىكەنلىكى ئېنىق ئەمەس. يېزىلمايدۇ.`,"error");
      else status($("#coverRepairStatus"),"ID ياكى ISBN كىرگۈزۈڭ. ئىسىم بىلەن ئىزدەلمەيدۇ.","error");
      return;
    }
    renderCoverRepairPreview(coverRepairDraft.book,file||null);
    status($("#coverRepairStatus"),file?"كىتاب تېپىلدى. جەزملەشتۈرمىگۈچە پەقەت image_url ئۆزگەرمەيدۇ.":"كىتاب تېپىلدى. رەسىم تاللاپ جەزملەڭ.","ok");
  }catch(err){
    coverRepairDraft=CoverRepair.invalidateRepairTarget?CoverRepair.invalidateRepairTarget({file:file}):{book:null,file:file};
    clearCoverRepairTargetDisplay();
    status($("#coverRepairStatus"),"تەكشۈرۈش مەغلۇپ: "+uyError(err),"error");
  }
}

async function confirmCoverRepair(){
  const file=selectedCoverRepairFile()||(coverRepairDraft&&coverRepairDraft.file)||null;
  if(file&&coverRepairDraft)coverRepairDraft.file=file;
  if(CoverRepair.canWriteCoverRepair&&!CoverRepair.canWriteCoverRepair(coverRepairDraft)){
    status($("#coverRepairStatus"),"ئالدى بىلەن نۆۋەتتىكى ID/ISBN نى تەكشۈرۈڭ.","error");
    return;
  }
  if(!coverRepairDraft||!coverRepairDraft.book){status($("#coverRepairStatus"),"ئالدى بىلەن كىتابنى تەكشۈرۈڭ.","error");return}
  if(!file){status($("#coverRepairStatus"),"رەسىم تاللاڭ.","error");return}
  const book=coverRepairDraft.book;
  if(!confirm(`«${book.title||book.id}» غا پەقەت مۇقاۋا باغلامسىز؟\nباشقا مەيدانلار ئۆزگەرمەيدۇ.`))return;
  const btn=$("#coverRepairConfirmBtn");
  if(btn)btn.disabled=true;
  status($("#coverRepairStatus"),"مۇقاۋا يۈكلىنىۋاتىدۇ...");
  try{
    const fp=await fingerprintSelectedCover(file,book.id);
    const hash=fp.hash;
    const visualHash=fp.visual;
    const url=await uploadCover(book.id,file);
    const payload=CoverRepair.coverOnlyPayload(url);
    if(hash&&visualHash&&presentBookCols.has("cover_sha256")&&presentBookCols.has("cover_dhash")){payload.cover_sha256=hash;payload.cover_dhash=visualHash;}
    let repairQuery=db.from("books").update(payload).eq("id",book.id);
    if(book.image_url==null||book.image_url==="")repairQuery=repairQuery.is("image_url",null);
    else repairQuery=repairQuery.eq("image_url",book.image_url);
    const {error,data}=await repairQuery.select(COVER_REPAIR_SELECT);
    if(!error&&(!Array.isArray(data)||!data.length))throw new Error("بۇ كىتابنىڭ مۇقاۋىسى ئارىدا ئۆزگەرگەن. قايتا تەكشۈرۈڭ.");
    if(error&&duplicateCoverShaError(error))throw new Error("بۇ مۇقاۋا ئاللىقاچان باشقا كىتابقا باغلانغان. باشقا مۇقاۋا تاللاڭ.");
    if(error)throw error;
    const updated=Array.isArray(data)?data[0]:data;
    status($("#coverRepairStatus"),`مۇقاۋا باغلاش تاماملاندى (ID ${book.id}). پەقەت image_url يېڭىلاندى.`,"ok");
    if(updated)renderCoverRepairPreview(updated,null);
    coverRepairDraft={book:updated||book,file:null};
    if($("#coverRepairFile"))$("#coverRepairFile").value="";
    await Promise.all([loadBooks(),loadStats()]);
  }catch(err){
    status($("#coverRepairStatus"),"مۇقاۋا يۈكلەنمىدى؛ كىتاب قۇرى ئۆزگەرتىلمىدى: "+uyError(err),"error");
    if(btn)btn.disabled=false;
  }
}

function refreshImportPreviewFromInputs(){
  const file=$("#importFile")&&$("#importFile").files&&$("#importFile").files[0];
  if(file)buildImportPreview(file);
}

async function buildImportPreview(file){
  status($("#importStatus"),"ھۆججەت تەھلىل قىلىنىۋاتىدۇ...");
  $("#confirmImportBtn").disabled=true;
  let objects;
  try{
    objects=await parseImportFile(file);
  }catch(err){
    status($("#importStatus"),"ھۆججەتنى ئوقۇش مەغلۇپ بولدى: "+uyError(err),"error");
    importRows=[];
    return;
  }
  if(!objects.length){
    status($("#importStatus"),"ھۆججەتتە ئىمپورت قىلىدىغان قۇر يوق ياكى ستون ماۋزۇسى تونۇلمىدى.","error");
    importRows=[];
    return;
  }
  if(!ImportCovers.applyCoverMatches){
    status($("#importStatus"),"admin-import-covers.js يوق.","error");
    importRows=[];
    return;
  }
  const mapped=objects.map(mapImportRow);
  const seenIsbn=new Map();
  const seenLegacy=new Map();
  mapped.forEach(row=>{
    if(row.isbnKey){
      if(seenIsbn.has(row.isbnKey))row.errors.push("ئەسلى ھۆججەت ئىچىدە ئوخشاش ISBN تەكرار");
      else seenIsbn.set(row.isbnKey,row.row);
    }
    if(row.legacy_id){
      if(seenLegacy.has(row.legacy_id))row.errors.push("ئەسلى ھۆججەت ئىچىدە ئوخشاش كونا نومۇر تەكرار — قاپلىمايمىز");
      else seenLegacy.set(row.legacy_id,row.row);
    }
  });
  try{
    const {existingIsbn,existingTitle,existingLegacy}=await loadExistingForImport(mapped);
    mapped.forEach(row=>{
      if(row.legacy_id&&existingLegacy.has(row.legacy_id)){
        const match=existingLegacy.get(row.legacy_id);
        row.errors.push(`كونا نومۇر مەۋجۇت كىتابقا تەكرار (${match.id}) — قاپلىمايمىز`);
      }
      if(row.isbnKey&&existingIsbn.has(row.isbnKey)){
        const matches=existingIsbn.get(row.isbnKey)||[];
        row.isbnMatchCount=matches.length;
        if(matches.length===1){
          row.dbMatch=matches[0];
          row.duplicate="isbn";
          row.warnings.push(`ISBN مەۋجۇت بىر كىتابقا ماس كېلىدۇ (${row.dbMatch.id})`);
        }else{
          row.errors.push(`ISBN ${matches.length} كىتابقا ماس كەلدى؛ يېڭىلاش/ئاپتوماتىك ماسلاشتۇرۇش رۇخسەت قىلىنمايدۇ`);
        }
      }else{
        const t=existingTitle.get(titleAuthorKey(row.title,row.author));
        if(t){
          row.titleMatch=t;
          row.duplicate="title_author";
          row.warnings.push(`ئىسىم+ئاپتور ئوخشاش كىتاب بار (${t.id}) — يېڭى كىتاب قوشۇلمايدۇ، مەۋجۇت كىتاب قاپلانمايدۇ`);
        }
      }
    });
  }catch(err){
    status($("#importStatus"),"مەۋجۇت كىتابلارنى تەكشۈرۈش مەغلۇپ بولدى: "+uyError(err),"error");
    importRows=[];
    return;
  }
  ImportCovers.applyCoverMatches(mapped,selectedImportCoverFiles());
  mapped.forEach(row=>{
    if(row.errors.length)row.status="error";
    else if(row.duplicate==="isbn"||row.duplicate==="title_author")row.status="dup";
    else if(row.warnings.length)row.status="warn";
    else row.status="ok";
  });
  importRows=mapped;
  const errors=mapped.filter(r=>r.status==="error").length;
  const dups=mapped.filter(r=>r.duplicate==="isbn").length;
  const titleDups=mapped.filter(r=>r.duplicate==="title_author").length;
  const warns=mapped.filter(r=>r.status==="warn").length;
  const coverProblems=mapped.filter(r=>r.coverStatus==="missing"||r.coverStatus==="duplicate").length;
  $("#importPreviewWrap").hidden=false;
  const ignored=ignoredImportColumns(objects);
  const ignoreNote=$("#importUnsupportedNote");
  if(ignoreNote){
    if(ignored.length){
      ignoreNote.hidden=false;
      ignoreNote.textContent=`بۇ ھۆججەتتىكى ${ignored.join(", ")} ستونلىرى ھازىرقى books جەدۋىلىدە يوق. قىممەتلەر كىرگۈزۈلمەيدۇ.`;
    }else{
      ignoreNote.hidden=true;
      ignoreNote.textContent="";
    }
  }
  $("#importSummary").textContent=(CoverRepair.formatPlanText?CoverRepair.formatPlanText(CoverRepair.summarizeImportPlan(mapped,$("#importDupIsbn")&&$("#importDupIsbn").value||"skip",ImportCovers.classifyImportRowAction)):"")+` · جەزملەشتۈرمىگۈچە يېزىلمايدۇ ۋە رەسىم يۈكلەنمەيدۇ.`;
  $("#importPreviewBody").innerHTML=mapped.map(r=>{
    const cls=r.status==="error"?"admin-row-error":r.status==="dup"||r.status==="warn"?"admin-row-warn":"admin-row-ok";
    const coverNote=ImportCovers.coverStatusLabel?ImportCovers.coverStatusLabel(r.coverStatus):r.coverStatus;
    const coverDetail=r.cover_file?`${coverNote} (${r.cover_file})`:coverNote;
    const note=[...r.errors,...r.warnings].join("؛ ")||"جەزملەشنى ساقلاۋاتىدۇ";
    return `<tr class="${cls}"><td>${r.row}</td><td>${esc(r.title)}</td><td>${esc(r.author)}</td><td class="admin-isbn">${esc(r.isbn||"—")}</td><td class="admin-isbn">${esc(r.legacy_id||"—")}</td><td>${r.price==null?"—":esc(r.price)}</td><td>${esc(r.category||"—")}</td><td>${esc(coverDetail)}</td><td>${esc(note)}</td></tr>`;
  }).join("");
  const canImport=mapped.some(r=>r.status!=="error")||mapped.some(r=>r.duplicate==="isbn");
  $("#confirmImportBtn").disabled=!mapped.length;
  status($("#importStatus"),canImport?"ئالدىن كۆرۈش تەييار. خاتا قۇرلار كىرگۈزۈلمەيدۇ. ئىسىم+ئاپتور تەكرار قۇرلار ئۆتكۈزۈلىدۇ.":"ok","ok");
  if(errors&&errors===mapped.length){
    $("#confirmImportBtn").disabled=true;
    status($("#importStatus"),"ھەممە قۇر خاتا. ساندانغا يېزىلمايدۇ.","error");
  }
}

function rowToInsert(row,id){
  const rec={
    id,
    title:row.title,
    author:row.author||"",
    price:row.price,
    category:row.category,
    source:row.source,
    image_url:"",
    href:`book.html?id=${encodeURIComponent(id)}`,
    pages:row.pages==null?null:row.pages,
    translator:row.translator||null,
    language:row.language||"",
    publish_year:row.publish_year==null?null:row.publish_year,
    publisher:row.publisher||null,
    description:row.description||"",
    stock:row.stock,
    sales_count:row.sales_count||0,
    is_active:row.is_active!==false,
    is_new:row.is_new===true,
    is_recommended:row.is_recommended===true
  };
  if(isbnColumn)rec.isbn=row.isbn||"";
  if(presentBookCols.has("legacy_id")&&row.legacy_id)rec.legacy_id=row.legacy_id;
  if(presentBookCols.has("cover_type")&&Object.prototype.hasOwnProperty.call(row,"cover_type"))rec.cover_type=row.cover_type;
  if(presentBookCols.has("book_size")&&Object.prototype.hasOwnProperty.call(row,"book_size"))rec.book_size=row.book_size;
  if(presentBookCols.has("original_price")&&Orig.planInsertOriginalPrice){
    rec.original_price=Orig.planInsertOriginalPrice(row.price).original_price;
  }
  return rec;
}
function rowToUpdate(row){
  const rec={
    title:row.title,
    author:row.author||"",
    price:row.price,
    category:row.category,
    source:row.source,
    publisher:row.publisher||null,
    description:row.description||"",
    stock:row.stock,
    sales_count:row.sales_count||0,
    is_active:row.is_active!==false,
    is_new:row.is_new===true,
    is_recommended:row.is_recommended===true,
    translator:row.translator||null,
    publish_year:row.publish_year==null?null:row.publish_year,
    pages:row.pages==null?null:row.pages
  };
  if(isbnColumn)rec.isbn=row.isbn||"";
  if(presentBookCols.has("cover_type")&&Object.prototype.hasOwnProperty.call(row,"cover_type"))rec.cover_type=row.cover_type;
  if(presentBookCols.has("book_size")&&Object.prototype.hasOwnProperty.call(row,"book_size"))rec.book_size=row.book_size;
  return rec;
}

function queueRepairButtonHtml(id){
  const safe=ImportIntake.repairLookupValue?ImportIntake.repairLookupValue(id):"";
  if(!safe)return "";
  return `<button type="button" class="admin-secondary last-import-repair-btn" data-repair-id="${esc(safe)}">رېمونت</button>`;
}

function renderLastImportCoverQueue(){
  const items=lastImportMissingQueue||[];
  const modalWrap=$("#importMissingCoverWrap");
  const modalBody=$("#importMissingCoverBody");
  const modalSum=$("#importMissingCoverSummary");
  const dash=$("#lastImportCoverQueue");
  const dashBody=$("#lastImportCoverQueueBody");
  if(modalSum)modalSum.textContent=items.length?`بۇ كىرگۈزۈشتە مۇقاۋا يوق ${items.length} كىتاب. رەسىم تاللاپ جەزملەڭ.`:"بۇ كىرگۈزۈشتە مۇقاۋا نۆۋىتى قۇرۇق.";
  const rows=items.map(item=>{
    const btn=queueRepairButtonHtml(item.id);
    return `<tr><td class="admin-isbn">${esc(item.id)}</td><td>${esc(item.title||"—")}</td><td>${esc(item.author||"—")}</td><td>${esc(item.reasonLabel||item.reason||"—")}</td><td>${btn}</td></tr>`;
  }).join("");
  if(modalBody)modalBody.innerHTML=rows||"";
  if(modalWrap)modalWrap.hidden=!items.length;
  if(dashBody){
    dashBody.innerHTML=items.length?`<div class="admin-table-scroll"><table class="admin-import-table"><thead><tr><th>ID</th><th>كىتاب</th><th>ئاپتور</th><th>سەۋەب</th><th></th></tr></thead><tbody>${rows}</tbody></table></div>`:"<p class=\"admin-help\">نۆۋەت يوق.</p>";
  }
  if(dash)dash.hidden=!items.length;
}

function openCoverRepairFromQueue(id){
  const safe=ImportIntake.repairLookupValue?ImportIntake.repairLookupValue(id):"";
  if(!safe){status($("#coverRepairStatus"),"بۇ نۆۋەتتە بىخەتەر كىتاب ID يوق.","error");return}
  const lookup=$("#coverRepairLookup");
  if(lookup)lookup.value=safe;
  invalidateCoverRepairOnLookupChange();
  if(lookup)lookup.value=safe;
  const card=$("#coverRepairCard");
  if(dashboardAuthorized())showAdminSection("import-covers");
  if(card&&card.scrollIntoView)card.scrollIntoView({block:"start"});
  if($("#importModal")&&!$("#importModal").hidden)closeImport();
  previewCoverRepair();
}

function importInsertSelectCols(){
  return isbnColumn?"id,title,author,isbn":"id,title,author";
}

async function confirmImport(){
  if(importRunning)return;
  const dupMode=$("#importDupIsbn").value||"skip";
  if(!ImportCovers.classifyImportRowAction||!ImportCovers.pairInsertedRows||!ImportCovers.mapPool){
    status($("#importStatus"),"admin-import-covers.js يوق.","error");
    return;
  }
  const actionable=importRows.filter(r=>ImportCovers.classifyImportRowAction(r,dupMode)!=="exclude");
  if(!actionable.length){status($("#importStatus"),"كىرگۈزۈشكە تەييار قۇر يوق.","error");return}
  if(!confirm((CoverRepair.formatPlanText?CoverRepair.formatPlanText(CoverRepair.summarizeImportPlan(importRows,dupMode,ImportCovers.classifyImportRowAction)):"")+`\nچوڭ كىرگۈزۈشتىن بۇرۇن ساندان زاپاس قىلىڭ؛ ساقلاش ئامبىرىدىكى رەسىملەر زاپاسقا كىرمەيدۇ.\nخاتا قۇرلار ئۆتكۈزۈلىدۇ. ئىسىم+ئاپتور تەكرار قۇرلار قوشۇلمايدۇ. مۇقاۋا رەسىملىرى پەقەت ماس كەلگەن قۇرلارغا يۈكلىنىدۇ. مۇقاۋا مەغلۇپ بولسا كىتاب ئۆچۈرۈلمەيدۇ — رېمونت بۆلىكىدىن قايتا باغلاڭ.`))return;
  importRunning=true;
  if(Idle.noteActivity&&!(Idle.readState&&Idle.readState().locked))Idle.noteActivity({force:true});
  $("#confirmImportBtn").disabled=true;
  $("#importFile").disabled=true;
  if($("#importCoverFiles"))$("#importCoverFiles").disabled=true;
  const progress=$("#importProgress");
  progress.hidden=false;
  let imported=0,skipped=0,failed=0,updated=0,coverOk=0,coverFailed=0,unmappedIds=0;
  const failedRows=[];
  const inserts=[];
  const updates=[];
  const coverJobs=[];
  const succeededRows=[];
  const coverOkByKey={};
  actionable.forEach(row=>{
    const action=ImportCovers.classifyImportRowAction(row,dupMode);
    if(action==="skip"){skipped++;row.result="skipped";return}
    if(action==="update"){updates.push(row);return}
    inserts.push(row);
  });
  const totalWork=inserts.length+updates.length;
  let done=0;
  const tick=()=>{progress.textContent=`${done} / ${totalWork||actionable.length} كىتاب بىر تەرەپ قىلىندى · كىرگۈزۈلدى ${imported} · يېڭىلاندى ${updated} · ئۆتكۈزۈلدى ${skipped} · مەغلۇپ ${failed} · مۇقاۋا ${coverOk} · مۇقاۋا مەغلۇپ ${coverFailed}`;};

  try{
    for(let i=0;i<inserts.length;i+=IMPORT_BATCH){
      const source=inserts.slice(i,i+IMPORT_BATCH);
      let chunk=source.map((row,idx)=>writeBookRow(rowToInsert(row,`book-imp-${Date.now().toString(36)}-${i}-${idx}`),{omitId:generatedAlwaysId}));
      if(generatedAlwaysId)chunk=chunk.map(r=>{const {id,...rest}=r;return rest});
      let {error,data}=await db.from("books").insert(chunk).select(importInsertSelectCols());
      if(error&&generatedIdError(error)){
        generatedAlwaysId=true;
        chunk=chunk.map(r=>{const {id,...rest}=r;return rest});
        ({error,data}=await db.from("books").insert(chunk).select(importInsertSelectCols()));
      }
      if(error){
        failed+=source.length;
        failedRows.push({rows:source.map(c=>c.title),message:uyError(error)});
        done+=source.length;
        tick();
      }else{
        imported+=source.length;
        const paired=ImportCovers.pairInsertedRows(chunk,data,{normalizeIsbn});
        source.forEach((row,idx)=>{
          const pair=paired.pairs[idx];
          if(pair&&pair.id!=null&&pair.id!==""){
            row.insertedId=pair.id;
            if(row.coverStatus==="matched"&&row.coverMatchFile){
              coverJobs.push({id:pair.id,file:row.coverMatchFile,title:row.title});
            }
          }else if(row.coverStatus==="matched"){
            unmappedIds++;
            failedRows.push({rows:[row.title],message:"كىتاب كىرگۈزۈلدى، ئەمما id نى بىخەتەر ماسلاشتۇرالمىدى — مۇقاۋا يۈكلەنمىدى"});
          }
          succeededRows.push(row);
        });
        done+=source.length;
        tick();
      }
    }
    for(const row of updates){
      if(row.isbnMatchCount!==1||!row.dbMatch?.id){skipped++;done++;tick();continue}
      const {error}=await db.from("books").update(writeBookRow(rowToUpdate(row))).eq("id",row.dbMatch.id);
      if(error){failed++;failedRows.push({rows:[row.title],message:uyError(error)})}
      else{
        updated++;
        succeededRows.push(row);
        if(row.coverStatus==="matched"&&row.coverMatchFile){
          coverJobs.push({id:row.dbMatch.id,file:row.coverMatchFile,title:row.title});
        }
      }
      done++;
      tick();
    }
    if(coverJobs.length){
      progress.textContent+=` · مۇقاۋا يۈكلىنىۋاتىدۇ (${coverJobs.length})`;
      const acceptedCoverJobs=[];
      const seenCoverSha=new Map();
      const seenCoverVisual=new Map();
      for(const job of coverJobs){
        try{
          const fp=await fingerprintSelectedCover(job.file,job.id);
          if(seenCoverSha.has(fp.hash)||seenCoverVisual.has(fp.visual)){
            throw new Error("بۇ مۇقاۋا ئاللىقاچان باشقا كىتابقا باغلانغان. ھەر كىتابقا ئۆزىنىڭ مۇقاۋىسىنى تاللاڭ.");
          }
          for(const [prevVisual,prev] of seenCoverVisual){
            const dist=dhashDistance(fp.visual,prevVisual);
            if(dist!=null&&dist>0&&dist<=COVER_DHASH_REVIEW_DISTANCE)await confirmNearCoverMatch([{id:prev.id,title:prev.title,distance:dist}]);
          }
          seenCoverSha.set(fp.hash,job.id);
          seenCoverVisual.set(fp.visual,{id:job.id,title:job.title});
          acceptedCoverJobs.push({id:job.id,file:job.file,title:job.title,hash:fp.hash,visual:fp.visual});
        }catch(err){
          coverFailed++;
          failedRows.push({rows:[job&&job.title],message:"مۇقاۋا يۈكلەنمىدى (كىتاب ئۆچۈرۈلمىدى؛ رېمونت بۆلىكىدىن قايتا باغلاڭ): "+uyError(err)});
        }
      }
      const coverResults=await ImportCovers.mapPool(acceptedCoverJobs,ImportCovers.COVER_UPLOAD_CONCURRENCY,async job=>{
        const hash=job.hash||"";
        const visualHash=job.visual||"";
        const url=await uploadCover(job.id,job.file);
        const patch={image_url:url};
        if(hash&&visualHash&&presentBookCols.has("cover_sha256")&&presentBookCols.has("cover_dhash")){patch.cover_sha256=hash;patch.cover_dhash=visualHash;}
        const {error}=await db.from("books").update(patch).eq("id",job.id);
        if(error){
          if(duplicateCoverShaError(error))throw new Error("بۇ مۇقاۋا ئاللىقاچان باشقا كىتابقا باغلانغان. باشقا مۇقاۋا تاللاڭ.");
          throw error;
        }
        return url;
      });
      coverResults.forEach((res,idx)=>{
        const job=acceptedCoverJobs[idx];
        if(res&&res.ok){
          coverOk++;
          if(job&&job.id!=null)coverOkByKey[String(job.id)]=true;
        }else{
          coverFailed++;
          const msg=uyError(res&&res.error);
          failedRows.push({rows:[job&&job.title],message:"مۇقاۋا يۈكلەنمىدى (كىتاب ئۆچۈرۈلمىدى؛ رېمونت بۆلىكىدىن قايتا باغلاڭ): "+msg});
        }
      });
    }
    const withoutImageUrl=CoverRepair.countWithoutImageUrl?CoverRepair.countWithoutImageUrl(succeededRows,null,coverOkByKey):0;
    const built=ImportIntake.buildMissingCoverQueue?ImportIntake.buildMissingCoverQueue(succeededRows,coverOkByKey):[];
    lastImportMissingQueue=ImportIntake.replaceLastImportQueue?ImportIntake.replaceLastImportQueue(lastImportMissingQueue,built):built;
    renderLastImportCoverQueue();
    const type=(failed||coverFailed||unmappedIds)&&(imported+updated)?"warn":(failed||coverFailed)?"error":"ok";
    let resultLine=CoverRepair.formatResultText?CoverRepair.formatResultText({imported,updated,skipped,failed,coverOk,coverFailed,withoutImageUrl}):`تاماملاندى: كىرگۈزۈلدى ${imported}، يېڭىلاندى ${updated}، ئۆتكۈزۈلدى ${skipped}، مەغلۇپ ${failed}، مۇقاۋا ${coverOk}، مۇقاۋا مەغلۇپ ${coverFailed}`;
    if(ImportIntake.appendQueueCount)resultLine=ImportIntake.appendQueueCount(resultLine,lastImportMissingQueue.length);
    status($("#importStatus"),resultLine+(failedRows.length? " — "+failedRows.map(f=>f.message).join("; "):""),type);
    if(failed&&!(imported||updated))progress.textContent+=" · پۈتۈن كىرگۈزۈش مۇۋەپپەقىيەتلىك دېيىلمىدى.";
    tick();
    await Promise.all([loadBooks(),loadStats()]);
  }catch(err){
    const built=ImportIntake.buildMissingCoverQueue?ImportIntake.buildMissingCoverQueue(succeededRows,coverOkByKey):[];
    lastImportMissingQueue=ImportIntake.replaceLastImportQueue?ImportIntake.replaceLastImportQueue(lastImportMissingQueue,built):built;
    renderLastImportCoverQueue();
    status($("#importStatus"),"كىرگۈزۈش توختىدى: "+uyError(err),"error");
  }finally{
    importRunning=false;
    $("#confirmImportBtn").disabled=false;
    $("#importFile").disabled=false;
    if($("#importCoverFiles"))$("#importCoverFiles").disabled=false;
  }
}

let adminSuggestLoadUid="";
let adminSuggestLoadGen=0;
let adminSuggestLoadPromise=null;
function suggestionCatalogRows(){
  return Array.isArray(window.__kutadguSuggestionRows)?window.__kutadguSuggestionRows:[];
}
function persistSavedId(result,fallback){
  const rows=result&&result.data;
  if(Array.isArray(rows)&&rows[0]&&rows[0].id!=null&&String(rows[0].id)!=="")return rows[0].id;
  if(fallback!=null&&String(fallback)!=="")return fallback;
  return "";
}
function rememberAdminSuggestionRow(book,savedId){
  const S=window.KutadguBookEntrySuggest;
  if(!S||typeof S.upsertSuggestionRow!=="function")return;
  if(savedId==null||String(savedId)==="")return;
  const next=S.upsertSuggestionRow(suggestionCatalogRows(),book,savedId);
  window.__kutadguSuggestionRows=next;
  if(typeof S.replaceSuggestionCache==="function")S.replaceSuggestionCache("admin",next);
  else if(typeof S.clearSuggestionCache==="function")S.clearSuggestionCache("admin");
  if(adminSuggestLoadUid)adminSuggestLoadPromise=Promise.resolve(next);
}
function clearAdminSuggestionState(){
  adminSuggestLoadGen++;
  adminSuggestLoadUid="";
  adminSuggestLoadPromise=null;
  const S=window.KutadguBookEntrySuggest;
  if(S&&typeof S.clearSuggestionCache==="function")S.clearSuggestionCache("admin");
  window.__kutadguSuggestionRows=[];
}
function loadAdminSuggestionRows(){
  const S=window.KutadguBookEntrySuggest;
  if(!S||typeof S.loadSuggestionRows!=="function")return Promise.resolve([]);
  if(window.__kutadguSkipSuggestFetch||window.__kutadguSkipAdminAuth){
    if(!Array.isArray(window.__kutadguSuggestionRows))window.__kutadguSuggestionRows=[];
    return Promise.resolve(suggestionCatalogRows());
  }
  const uid=user&&user.id?String(user.id):"";
  if(!uid||!db)return Promise.resolve([]);
  if(adminSuggestLoadUid===uid&&adminSuggestLoadPromise)return adminSuggestLoadPromise;
  const gen=++adminSuggestLoadGen;
  adminSuggestLoadUid=uid;
  if(S.clearSuggestionCache)S.clearSuggestionCache("admin");
  adminSuggestLoadPromise=S.loadSuggestionRows(db,{cacheKey:"admin"}).then(function(rows){
    if(gen!==adminSuggestLoadGen)return [];
    window.__kutadguSuggestionRows=rows||[];
    return window.__kutadguSuggestionRows;
  });
  return adminSuggestLoadPromise;
}
function bindBookEntrySuggestions(){
  const S=window.KutadguBookEntrySuggest;
  if(!S||window.__kutadguBookEntrySuggestBound)return;
  window.__kutadguBookEntrySuggestBound=true;
  if(!Array.isArray(window.__kutadguSuggestionRows))window.__kutadguSuggestionRows=[];
  const getRows=()=>suggestionCatalogRows();
  if($("#bookAuthor"))S.attachCombobox($("#bookAuthor"),()=>S.uniqueValuesFromRows(getRows(),"author"));
  if($("#bookTranslator"))S.attachCombobox($("#bookTranslator"),()=>S.uniqueValuesFromRows(getRows(),"translator"));
  if($("#bookPublisher"))S.attachCombobox($("#bookPublisher"),()=>S.uniqueValuesFromRows(getRows(),"publisher"));
  if($("#bookAuthorAdd"))$("#bookAuthorAdd").addEventListener("click",()=>addCreditInput("bookAuthorExtras","","author"));
  if($("#bookTranslatorAdd"))$("#bookTranslatorAdd").addEventListener("click",()=>addCreditInput("bookTranslatorExtras","","translator"));
  if($("#bookTitle"))S.attachTitleWarning($("#bookTitle"),getRows,{
    box:$("#bookTitleSimilarWarning"),
    getExcludeId:function(){
      if(editing&&editing.id!=null)return String(editing.id);
      return ($("#bookId")&&$("#bookId").value)||"";
    }
  });
}

function bindBookListUx(){
  renderSourceOptions();
  bindGalleryPicker();
  bindCoverPicker();
  bindBookEntrySuggestions();
  $("#newBookBtn")&&($("#newBookBtn").onclick=openNew);
  $("#closeBookModal")&&($("#closeBookModal").onclick=closeBookModal);
  $("#cancelBookEdit")&&($("#cancelBookEdit").onclick=closeBookModal);
  $("#bookForm")&&$("#bookForm").addEventListener("submit",saveBook);
  $("#bookStock")&&$("#bookStock").addEventListener("input",syncDerivedStockStatus);
  $("#quickStock")&&$("#quickStock").addEventListener("input",syncDerivedStockStatus);
  $("#bookOriginalPriceCorrectBtn")&&($("#bookOriginalPriceCorrectBtn").onclick=openOriginalPriceCorrectModal);
  $("#bookOriginalPriceResetBtn")&&($("#bookOriginalPriceResetBtn").onclick=openSingleOriginalResetModal);
  $("#bookPriceHistoryBtn")&&($("#bookPriceHistoryBtn").onclick=openPriceHistoryModal);
  $("#closePriceHistory")&&($("#closePriceHistory").onclick=closePriceHistoryModal);
  $("#priceHistoryCloseBtn")&&($("#priceHistoryCloseBtn").onclick=closePriceHistoryModal);
  $("#priceHistoryMoreBtn")&&($("#priceHistoryMoreBtn").onclick=()=>loadPriceHistory({reset:false}));
  $("#priceHistoryModal")&&$("#priceHistoryModal").addEventListener("click",e=>{if(priceRollbackInFlight)return;if(e.target===$("#priceHistoryModal"))closePriceHistoryModal()});
  $("#closePriceRollback")&&($("#closePriceRollback").onclick=closePriceRollbackModal);
  $("#priceRollbackCancelBtn")&&($("#priceRollbackCancelBtn").onclick=closePriceRollbackModal);
  $("#priceRollbackSaveBtn")&&($("#priceRollbackSaveBtn").onclick=savePriceRollback);
  $("#priceRollbackModal")&&$("#priceRollbackModal").addEventListener("click",e=>{if(priceRollbackInFlight)return;if(e.target===$("#priceRollbackModal"))closePriceRollbackModal()});
  $("#closeOriginalPriceCorrect")&&($("#closeOriginalPriceCorrect").onclick=closeOriginalPriceCorrectModal);
  $("#originalPriceCorrectCancelBtn")&&($("#originalPriceCorrectCancelBtn").onclick=closeOriginalPriceCorrectModal);
  $("#originalPriceCorrectSaveBtn")&&($("#originalPriceCorrectSaveBtn").onclick=saveOriginalPriceCorrection);
  $("#originalPriceCorrectModal")&&$("#originalPriceCorrectModal").addEventListener("click",e=>{if(originalCorrectInFlight)return;if(e.target===$("#originalPriceCorrectModal"))closeOriginalPriceCorrectModal()});
  $("#closeSingleOriginalReset")&&($("#closeSingleOriginalReset").onclick=closeSingleOriginalResetModal);
  $("#singleOriginalResetCancelBtn")&&($("#singleOriginalResetCancelBtn").onclick=closeSingleOriginalResetModal);
  $("#singleOriginalResetSaveBtn")&&($("#singleOriginalResetSaveBtn").onclick=saveSingleOriginalReset);
  $("#singleOriginalResetModal")&&$("#singleOriginalResetModal").addEventListener("click",e=>{if(originalResetInFlight)return;if(e.target===$("#singleOriginalResetModal"))closeSingleOriginalResetModal()});
  $("#adminSearch")&&$("#adminSearch").addEventListener("input",scheduleSearch);
  $("#adminFilterSource")&&($("#adminFilterSource").onchange=()=>{listFilters.source=$("#adminFilterSource").value;listPage=0;refreshBookList()});
  $("#adminFilterActive")&&($("#adminFilterActive").onchange=()=>{listFilters.active=$("#adminFilterActive").value;listPage=0;refreshBookList()});
  $("#adminFilterRecommended")&&($("#adminFilterRecommended").onchange=()=>{listFilters.recommended=$("#adminFilterRecommended").value;listPage=0;syncStatusFilterUi();refreshBookList()});
  $("#adminFilterNew")&&($("#adminFilterNew").onchange=()=>{listFilters.isNew=$("#adminFilterNew").value;listPage=0;syncStatusFilterUi();refreshBookList()});
  $("#adminFilterKids")&&($("#adminFilterKids").onchange=()=>{listFilters.kids=$("#adminFilterKids").value;listPage=0;refreshBookList()});
  document.querySelectorAll("[data-status-filter]").forEach(btn=>{
    btn.onclick=()=>applyStatusChip(btn.dataset.statusFilter);
  });
  syncStatusFilterUi();
  $("#adminFilterQuality")&&($("#adminFilterQuality").onchange=()=>{listFilters.quality=$("#adminFilterQuality").value;listPage=0;refreshBookList()});
  document.querySelectorAll("[data-problem-filter]").forEach(btn=>{
    btn.onclick=()=>applyProblemChip(btn.dataset.problemFilter);
  });
  syncProblemFilterUi();
  $("#adminSort")&&($("#adminSort").onchange=()=>{listFilters.sort=$("#adminSort").value;listPage=0;refreshBookList()});
  $("#selectPageBtn")&&($("#selectPageBtn").onclick=()=>{books.forEach(b=>selectedIds.add(String(b.id)));renderBooks()});
  $("#clearSelectionBtn")&&($("#clearSelectionBtn").onclick=()=>{selectedIds.clear();renderBooks()});
  $("#bulkAction")&&($("#bulkAction").onchange=updateBulkValueUi);
  $("#bulkApplyBtn")&&($("#bulkApplyBtn").onclick=applyBulk);
  $("#quickEditForm")&&$("#quickEditForm").addEventListener("submit",saveQuickEdit);
  $("#quickEditCancel")&&($("#quickEditCancel").onclick=()=>{if(!quickSaveInFlight)closeQuickEdit()});
  $("#closeQuickEdit")&&($("#closeQuickEdit").onclick=()=>{if(!quickSaveInFlight)closeQuickEdit()});
  $("#quickEditModal")&&$("#quickEditModal").addEventListener("click",e=>{if(quickSaveInFlight)return;if(e.target===$("#quickEditModal"))closeQuickEdit()});
  $("#bulkConfirmOk")&&($("#bulkConfirmOk").onclick=()=>closeBulkConfirm(true));
  $("#bulkConfirmCancel")&&($("#bulkConfirmCancel").onclick=()=>closeBulkConfirm(false));
  $("#closeBulkConfirm")&&($("#closeBulkConfirm").onclick=()=>closeBulkConfirm(false));
  $("#bulkConfirmModal")&&$("#bulkConfirmModal").addEventListener("click",e=>{if(e.target===$("#bulkConfirmModal"))closeBulkConfirm(false)});
  $("#bulkPriceOpenBtn")&&($("#bulkPriceOpenBtn").onclick=openBulkPriceModal);
  $("#closeBulkPrice")&&($("#closeBulkPrice").onclick=closeBulkPriceModal);
  $("#bulkPriceCancelBtn")&&($("#bulkPriceCancelBtn").onclick=closeBulkPriceModal);
  $("#bulkPricePreviewBtn")&&($("#bulkPricePreviewBtn").onclick=runBulkPricePreview);
  $("#bulkPriceConfirmBtn")&&($("#bulkPriceConfirmBtn").onclick=confirmBulkPrice);
  $("#closeBulkPriceHighRisk")&&($("#closeBulkPriceHighRisk").onclick=closeBulkPriceHighRiskModal);
  $("#bulkPriceHighRiskCancelBtn")&&($("#bulkPriceHighRiskCancelBtn").onclick=closeBulkPriceHighRiskModal);
  $("#bulkPriceHighRiskConfirmBtn")&&($("#bulkPriceHighRiskConfirmBtn").onclick=finalizeBulkPriceHighRisk);
  $("#bulkPriceHighRiskCount")&&$("#bulkPriceHighRiskCount").addEventListener("input",syncBulkPriceHighRiskFinal);
  $("#bulkPriceHighRiskModal")&&$("#bulkPriceHighRiskModal").addEventListener("click",e=>{if(bulkPriceInFlight)return;if(e.target===$("#bulkPriceHighRiskModal"))closeBulkPriceHighRiskModal()});
  $("#bulkPriceModal")&&$("#bulkPriceModal").addEventListener("click",e=>{if(bulkPriceInFlight)return;if(e.target===$("#bulkPriceModal"))closeBulkPriceModal()});
  document.querySelectorAll('input[name="bulkPriceScope"]').forEach(radio=>{
    radio.addEventListener("change",()=>{invalidateBulkPricePreview();syncBulkPriceScopeUi()});
  });
  $("#bulkPriceCategory")&&$("#bulkPriceCategory").addEventListener("change",()=>{invalidateBulkPricePreview();syncBulkPriceScopeUi()});
  $("#bulkPriceOperation")&&$("#bulkPriceOperation").addEventListener("change",()=>{invalidateBulkPricePreview();syncBulkPriceScopeUi()});
  $("#bulkPriceAmount")&&$("#bulkPriceAmount").addEventListener("input",()=>{invalidateBulkPricePreview();syncBulkPriceScopeUi()});
  $("#bulkResetOpenBtn")&&($("#bulkResetOpenBtn").onclick=openBulkResetModal);
  $("#closeBulkReset")&&($("#closeBulkReset").onclick=closeBulkResetModal);
  $("#bulkResetCancelBtn")&&($("#bulkResetCancelBtn").onclick=closeBulkResetModal);
  $("#bulkResetPreviewBtn")&&($("#bulkResetPreviewBtn").onclick=runBulkResetPreview);
  $("#bulkResetConfirmBtn")&&($("#bulkResetConfirmBtn").onclick=confirmBulkReset);
  $("#closeBulkResetHighRisk")&&($("#closeBulkResetHighRisk").onclick=closeBulkResetHighRiskModal);
  $("#bulkResetHighRiskCancelBtn")&&($("#bulkResetHighRiskCancelBtn").onclick=closeBulkResetHighRiskModal);
  $("#bulkResetHighRiskConfirmBtn")&&($("#bulkResetHighRiskConfirmBtn").onclick=finalizeBulkResetHighRisk);
  $("#bulkResetHighRiskCount")&&$("#bulkResetHighRiskCount").addEventListener("input",syncBulkResetHighRiskFinal);
  $("#bulkResetHighRiskModal")&&$("#bulkResetHighRiskModal").addEventListener("click",e=>{if(bulkResetInFlight)return;if(e.target===$("#bulkResetHighRiskModal"))closeBulkResetHighRiskModal()});
  $("#bulkResetModal")&&$("#bulkResetModal").addEventListener("click",e=>{if(bulkResetInFlight)return;if(e.target===$("#bulkResetModal"))closeBulkResetModal()});
  document.querySelectorAll('input[name="bulkResetScope"]').forEach(radio=>{
    radio.addEventListener("change",()=>{invalidateBulkResetPreview();syncBulkResetScopeUi()});
  });
  $("#bulkResetCategory")&&$("#bulkResetCategory").addEventListener("change",()=>{invalidateBulkResetPreview();syncBulkResetScopeUi()});
  document.addEventListener("keydown",e=>{
    if(e.key!=="Escape")return;
    if($("#priceRollbackModal")&&!$("#priceRollbackModal").hidden){e.preventDefault();closePriceRollbackModal();return}
    if($("#priceHistoryModal")&&!$("#priceHistoryModal").hidden){e.preventDefault();closePriceHistoryModal();return}
    if($("#singleOriginalResetModal")&&!$("#singleOriginalResetModal").hidden){e.preventDefault();closeSingleOriginalResetModal();return}
    if($("#originalPriceCorrectModal")&&!$("#originalPriceCorrectModal").hidden){e.preventDefault();closeOriginalPriceCorrectModal();return}
    if($("#bulkResetHighRiskModal")&&!$("#bulkResetHighRiskModal").hidden){e.preventDefault();closeBulkResetHighRiskModal();return}
    if($("#bulkResetModal")&&!$("#bulkResetModal").hidden){e.preventDefault();closeBulkResetModal();return}
    if($("#bulkPriceHighRiskModal")&&!$("#bulkPriceHighRiskModal").hidden){e.preventDefault();closeBulkPriceHighRiskModal();return}
    if($("#bulkPriceModal")&&!$("#bulkPriceModal").hidden){e.preventDefault();closeBulkPriceModal();return}
    if($("#bulkConfirmModal")&&!$("#bulkConfirmModal").hidden){e.preventDefault();closeBulkConfirm(false);return}
    if($("#quickEditModal")&&!$("#quickEditModal").hidden&&!quickSaveInFlight){e.preventDefault();closeQuickEdit()}
  });
}

function scheduleSearch(){
  clearTimeout(searchTimer);
  searchTimer=setTimeout(()=>{
    listFilters.q=$("#adminSearch").value||"";
    listPage=0;
    refreshBookList();
  },300);
}

function init(){
  if(window.__kutadguAdminInit)return;
  window.__kutadguRefreshCategoryOptions=renderSourceOptions;
  if(window.KutadguBookCategories&&typeof window.KutadguBookCategories.boot==="function")window.KutadguBookCategories.boot();
  window.__kutadguAdminInit=true;
  if(window.__kutadguCreditFormTest){
    if(window.__kutadguAnalyticsDb)db=window.__kutadguAnalyticsDb;
    applyBooksSchema();
    renderSourceOptions();
    const creditForm=$("#bookForm");
    if(creditForm)creditForm.addEventListener("submit",saveBook);
    bindBookEntrySuggestions();
    return;
  }
  applyBooksSchema();
  applyFieldDirections();
  bindAdminNavigation();
  bindPendingSubmissionActions();
  bindBookStaffUi();
  bindMfaGate();
  if(window.__kutadguSkipAdminAuth){
    if(window.__kutadguAnalyticsDb&&typeof window.__kutadguAnalyticsDb.rpc==="function"){
      db=window.__kutadguAnalyticsDb;
    }
    if(window.__kutadguAdminAalTest){
      bindBookListUx();
      bindMfaCard();
      bindIdleLock();
      startAdminIdleWatch();
      routeSession();
      return;
    }
    if(adminShouldHoldIdleLock()){
      enforceAdminIdleLock();
      return;
    }
    show("dashboardPanel");
    applyDashboardSectionFromLocation({replace:true});
    bindMemberDirectory();
    previewBooksMaster=(Array.isArray(window.__kutadguAdminPreviewBooks)?window.__kutadguAdminPreviewBooks:[]).map(b=>({...b}));
    if(Array.isArray(window.__kutadguAdminPreviewMembers)){
      members=window.__kutadguAdminPreviewMembers.map(row=>({...row}));
      renderMembers();
    }
    bindBookListUx();
    refreshPreviewBooks();
    $("#importCsvBtn")&&($("#importCsvBtn").onclick=openImport);
    $("#closeImportModal")&&($("#closeImportModal").onclick=closeImport);
    $("#cancelImportBtn")&&($("#cancelImportBtn").onclick=closeImport);
    bindAnnouncementAdmin();
    bindHeroAdminUi();
    bindMfaCard();
    if(mfaCtl&&typeof mfaCtl.refresh==="function")mfaCtl.refresh();
    return;
  }
  if(!configured()){
    show("setupPanel");
    return;
  }
  if(!window.supabase?.createClient){
    show("setupPanel");
    $("#setupPanel .admin-status").textContent="Supabase JavaScript كۈتۈپخانىسى يۈكلەنمىدى. تور ئۇلىنىشىنى تەكشۈرۈڭ.";
    return;
  }
  db=window.supabase.createClient(cfg.url,cfg.anonKey||cfg.publishableKey,{
    auth:(typeof window.kutadguAdminAuthOptions==="function"?window.kutadguAdminAuthOptions():{persistSession:true,detectSessionInUrl:false,flowType:"pkce",storageKey:String(window.KUTADGU_ADMIN_AUTH_STORAGE_KEY||"kutadgu-admin-auth-v1")})
  });
  window.__kutadguAdminDb=db;
  if(window.KutadguAdminVolumeGroups&&typeof window.KutadguAdminVolumeGroups.init==="function")window.KutadguAdminVolumeGroups.init({db,suggestionRows:()=>books});
  if(window.KutadguAdminReading&&typeof window.KutadguAdminReading.init==="function")window.KutadguAdminReading.init({db});
  if(window.KutadguAdminCommunity)window.KutadguAdminCommunity.init({db});
  if(window.KutadguAdminAuthors)window.KutadguAdminAuthors.init({db});
  if(typeof window.kutadguForgetLegacySharedAuthStorage==="function")window.kutadguForgetLegacySharedAuthStorage();
  bindBookListUx();
  $("#loginForm").addEventListener("submit",login);
  $("#forgotPasswordBtn").onclick=requestPasswordReset;
  $("#adminLogout").onclick=logout;
  $("#maintenanceToggleBtn")&&($("#maintenanceToggleBtn").onclick=toggleMaintenanceMode);
  bindAnnouncementAdmin();
  bindHeroAdminUi();
  bindMfaCard();
  bindMfaGate();
  $("#createDuplicateConfirm")&&($("#createDuplicateConfirm").onchange=()=>{createConflictAck=!!$("#createDuplicateConfirm").checked});
  $("#bookIsbn")&&$("#bookIsbn").addEventListener("blur",()=>{$("#bookIsbn").value=formatIsbn($("#bookIsbn").value)});
  $("#importCsvBtn").onclick=openImport;
  $("#closeImportModal").onclick=closeImport;
  $("#cancelImportBtn").onclick=closeImport;
  $("#confirmImportBtn").onclick=confirmImport;
  document.addEventListener("click",e=>{
    const btn=e.target&&e.target.closest&&e.target.closest(".last-import-repair-btn");
    if(!btn)return;
    e.preventDefault();
    openCoverRepairFromQueue(btn.getAttribute("data-repair-id"));
  });
  $("#importFile").addEventListener("change",()=>{
    refreshImportPreviewFromInputs();
  });
  $("#importCoverFiles")&&$("#importCoverFiles").addEventListener("change",()=>{
    refreshImportPreviewFromInputs();
  });
  $("#importDupIsbn")&&$("#importDupIsbn").addEventListener("change",refreshImportPlanSummary);
  $("#coverRepairPreviewBtn")&&($("#coverRepairPreviewBtn").onclick=previewCoverRepair);
  $("#coverRepairConfirmBtn")&&($("#coverRepairConfirmBtn").onclick=confirmCoverRepair);
  $("#coverRepairCancelBtn")&&($("#coverRepairCancelBtn").onclick=cancelCoverRepair);
  $("#coverRepairLookup")&&$("#coverRepairLookup").addEventListener("input",()=>{
    invalidateCoverRepairOnLookupChange();
  });
  $("#coverRepairFile")&&$("#coverRepairFile").addEventListener("change",()=>{
    const file=selectedCoverRepairFile();
    if(coverRepairDraft)coverRepairDraft.file=file;
    if(coverRepairDraft&&coverRepairDraft.book){
      renderCoverRepairPreview(coverRepairDraft.book,file);
      if(file)status($("#coverRepairStatus"),"رەسىم تاللاندى. جەزملەشتۈرمىگۈچە يېزىلمايدۇ.","ok");
    }else if($("#coverRepairConfirmBtn")){
      $("#coverRepairConfirmBtn").disabled=true;
    }
  });
  bindMemberDirectory();
  $("#reloadAdminOrders")&&($("#reloadAdminOrders").onclick=()=>loadAdminOrders());
  $("#adminOrderSearch")&&$("#adminOrderSearch").addEventListener("input",()=>{
    adminOrderPage=0;
    clearTimeout(adminOrderSearchTimer);
    adminOrderSearchTimer=setTimeout(()=>loadAdminOrders(),250);
  });
  $("#adminOrderStatusFilter")&&$("#adminOrderStatusFilter").addEventListener("change",()=>{
    adminOrderPage=0;
    loadAdminOrders();
  });
  $("#bookModal").addEventListener("click",e=>{if(priceRollbackInFlight)return;if(e.target===$("#bookModal"))closeBookModal()});
  $("#importModal").addEventListener("click",e=>{if(e.target===$("#importModal")&&!importRunning)closeImport()});
  db.auth.onAuthStateChange(()=>setTimeout(routeSession,0));
  startAdminIdleWatch();
  routeSession();
}
if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",init);else init();

function reloadAnalyticsView(){
  loadAnalytics();
  resetActivityAndLoad();
}
$("#reloadAnalytics")?.addEventListener("click",reloadAnalyticsView);
$("#analyticsVisitCountryToggle")?.addEventListener("click",()=>{
  const button=$("#analyticsVisitCountryToggle");
  setVisitCountryOpen(!button||button.getAttribute("aria-expanded")!=="true");
});
$("#analyticsVisitCountryRetry")?.addEventListener("click",retryVisitCountryRead);
$("#analyticsVisitHistoryPrev")?.addEventListener("click",()=>{
  if(!visitHistorySession||visitHistorySession.mode!=="history"||visitHistoryFlight)return;
  loadVisitCountryHistory({
    kind:"page",
    days:visitHistorySession.days,
    offset:Math.max(0, visitHistorySession.offset-visitHistorySession.limit)
  });
});
$("#analyticsVisitHistoryNext")?.addEventListener("click",()=>{
  if(!visitHistorySession||visitHistorySession.mode!=="history"||!visitHistorySession.hasMore||visitHistoryFlight)return;
  loadVisitCountryHistory({
    kind:"page",
    days:visitHistorySession.days,
    offset:visitHistorySession.offset+visitHistorySession.limit
  });
});
$("#analyticsVisitCountrySearch")?.addEventListener("input",()=>{
  visitCountryPage=0;
  repaintVisitCountryTables();
});
$("#analyticsVisitCountryPrev")?.addEventListener("click",()=>{
  visitCountryPage=Math.max(0, visitCountryPage-1);
  repaintVisitCountryTables();
});
$("#analyticsVisitCountryNext")?.addEventListener("click",()=>{
  visitCountryPage+=1;
  repaintVisitCountryTables();
});
$("#analyticsRange")?.addEventListener("change",reloadAnalyticsView);
document.querySelectorAll("[data-activity-scope]").forEach(button=>{
  button.addEventListener("click",()=>{
    document.querySelectorAll("[data-activity-scope]").forEach(item=>item.setAttribute("aria-pressed", item===button?"true":"false"));
    resetActivityAndLoad();
  });
});
document.querySelectorAll("[data-activity-category]").forEach(button=>{
  button.addEventListener("click",()=>{
    document.querySelectorAll("[data-activity-category]").forEach(item=>item.setAttribute("aria-selected", item===button?"true":"false"));
    resetActivityAndLoad();
  });
});
$("#analyticsActivitySort")?.addEventListener("change",resetActivityAndLoad);
$("#analyticsActivityPreset")?.addEventListener("change",()=>{
  showActivityCustom($("#analyticsActivityPreset").value);
  resetActivityAndLoad();
});
$("#analyticsActivityStart")?.addEventListener("change",resetActivityAndLoad);
$("#analyticsActivityEnd")?.addEventListener("change",resetActivityAndLoad);
$("#analyticsActivityQuery")?.addEventListener("input",()=>{
  clearTimeout(activityQueryTimer);
  activityOffset=0;
  const filters=activityFilters();
  activityRequests.begin();
  if(!activityRangeReady(filters))paintActivityRangePrompt(filters);
  else if(!activityShown||activityShown.contextKey!==activityContextKey(filters))paintActivity(null);
  activityQueryTimer=setTimeout(loadAnalyticsActivity,250);
});
$("#analyticsActivityPrev")?.addEventListener("click",()=>{
  activityOffset=Math.max(0, activityOffset-ACTIVITY_PAGE);
  loadAnalyticsActivity();
});
$("#analyticsActivityNext")?.addEventListener("click",()=>{
  if(!activityShown||activityShown.total==null)return;
  if(activityOffset+ACTIVITY_PAGE>=activityShown.total)return;
  activityOffset+=ACTIVITY_PAGE;
  loadAnalyticsActivity();
});
paintAnalyticsPending();
const bookDescriptionField=$("#bookDescription");
if(bookDescriptionField)bookDescriptionField.addEventListener("input",syncBookDescriptionCount);
syncBookDescriptionCount();
if(window.__kutadguExposeAnalyticsRender){
  window.__kutadguRenderAnalytics=renderAnalytics;
  window.__kutadguLogoutAnalytics=logout;
}

window.__kutadguAdminTest={
  reloadBooks:()=>loadBooks(),
  loadAdminSuggestionRows,clearAdminSuggestionState,rememberAdminSuggestionRow,persistSavedId,suggestionCatalogRows,parseCsvText,rowsToObjects,mapImportRow,normalizeIsbn,isbnLooksValid,formatIsbn,parseBoolCell,parseNumberCell,resolveCategory,searchSafe,searchOrFilter,bookSearchIds,postgrestIlike,selectedIdList,assertSelectedIds,writeBookRow,applyBooksSchema,ignoredImportColumns,PAGE_SIZE,IMPORT_BATCH,presentBookCols,OPTIONAL_BOOK_COLS,rowToInsert,rowToUpdate,normalizeGalleryField,planGallerySelection:()=>(window.KutadguGallery||{}).planGallerySelection,canonicalBookId,persistBookRow,persistPendingSubmission,pendingEditPayload,readPendingReviewFields,fillPendingReviewFields,applyPendingEditChrome,openPendingSubmissionEdit,isPendingSubmissionRow,restoreBookSaveBtnLabel,planCurrentSave,logSavePlan,findCreateConflicts,renderCreateConflict,applyListFilters,listFilters,matchedStatusChip,STATUS_CHIP_PRESETS,statusBadgesHtml,loadExistingForImport,selectedImportCoverFiles,ImportCovers,CoverRepair,lookupCoverRepairBook,coverOnlyPayload:()=>CoverRepair.coverOnlyPayload,ImportIntake,openCoverRepairFromQueue,parseMaintenanceFlag,renderMaintenanceCard,  clampAnnounceInterval,isMissingAnnounceTable,toDatetimeLocal,fromDatetimeLocal,loadHeroAdminCard,bindHeroAdminUi,ADMIN_SECTIONS,DEFAULT_ADMIN_SECTION,parseAdminSectionHash,showAdminSection,dashboardAuthorized,openQuickEdit,closeQuickEdit,saveQuickEdit,applyBulk,applyProblemChip,refreshPreviewBooks,Prod,Price,Orig,Hist,selectedIds,Mfa,loadMfaCard,bindMfaCard,bindMfaGate,openAuthorizedDashboard,routeSession,Idle,showIdleLock,tickAdminIdle,headerPresent,mapCanonicalImportField,openBulkPriceModal,runBulkPricePreview,confirmBulkPrice,readBulkPriceSettings,fetchBulkPriceTargetBooks,finalizeBulkPriceHighRisk,openBulkResetModal,runBulkResetPreview,confirmBulkReset,readBulkResetSettings,fetchBulkResetTargetBooks,finalizeBulkResetHighRisk,orderStatusKey,countsTowardOrderStats,COUNTED_ORDER_STATUSES,orderStatsCount,orderStatsRevenue,memberOrderSummary,ORDER_STATUSES,ORDER_STATUS_LABELS,ADMIN_ORDER_PAGE_SIZE,ADMIN_ORDER_SELECT,isAllowedOrderStatus,orderStatusLabel,shouldConfirmOrderStatus,orderUpdateSucceeded,isAal2OrderUpdateError,formatOrderUpdateError,aal2RequiredOrderUpdateMessage,aalUnknownOrderUpdateMessage,orderUpdateEmptyMessage,isInsufficientStockError,insufficientStockOrderUpdateMessage,isBookHasCommittedStockError,isOrderStockCommitted,orderStockCommittedLabel,normalizeAdminAal,isAdminAal2,isBelowAal2,knownAdminAal,readAdminAalFromInspect,readAdminAalFromMfaResult,resolveAdminOrderAal,decideAdminOrderStatusUpdate,orderBelongsToStatusFilter,parseOrderItems,patchOrdersStatus,esc,money,detectOptionalColorPrintColumn,enableColorPrintColumn,disableColorPrintColumn,isMissingColorPrintColumnError,detectOptionalInteriorPrintTypeColumn,enableInteriorPrintTypeColumn,disableInteriorPrintTypeColumn,isMissingInteriorPrintTypeColumnError,PENDING_SUBMISSION_SELECT,loadPendingSubmissions,renderPendingSubmissions,reviewStaffSubmission,logout,clearPendingSubmissionPrivate,formatStaffSubmissionError,pendingSubmissionCountLabel,BOOK_STAFF_PROFILE_SELECT,loadBookStaffAccounts,renderBookStaffAccounts,addBookStaffAccount,setBookStaffActive,formatBookStaffError,normalizeBookStaffEmail,openEdit,openNew,galleryDraftFiles:()=>galleryDraft.filter(x=>x&&x.file).map(x=>x.file),removeGalleryDraft,clearNewGalleryDraft,currentCreditPlan,creditFieldValues,bookDescriptionSavePlan,setEditingBookForTest,bookSaveValidationPending:()=>!!bookDescriptionValidation
};
})();
// Custom file pickers: show the chosen file name (or the Uyghur "not chosen" text) next to the Uyghur button.
document.addEventListener("change",function(e){
  var input=e.target;
  if(!input||!input.getAttribute||!input.getAttribute("data-file-status"))return;
  var status=document.getElementById(input.getAttribute("data-file-status"));
  if(!status)return;
  var files=input.files;
  status.textContent=files&&files.length?(files.length===1?files[0].name:files.length+" ھۆججەت تاللاندى"):"ھۆججەت تاللانمىدى";
});

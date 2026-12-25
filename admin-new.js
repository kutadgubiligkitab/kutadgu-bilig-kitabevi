/*
  admin-new.js: the new, simple admin page (admin-new.html).

  The page keeps the previous admin's controls in a hidden area and drives them, so login,
  two-step login, the idle lock and every read and save run through admin.js exactly as on
  admin.html. This file only draws the new screens: the six-section menu, the books list and
  the in-page Uyghur confirmation box that replaces browser pop-ups.
*/
(function(){
"use strict";

const $=s=>document.querySelector(s);
const $$=s=>Array.from(document.querySelectorAll(s));

function esc(v){return String(v??"").replace(/[&<>"']/g,m=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[m]))}
function money(n){
  if(n===null||n===undefined||n==="")return "";
  const num=Number(n);
  if(!Number.isFinite(num))return "";
  return num.toLocaleString("tr-TR")+" ₺";
}

/* ---------- In-page dialog (replaces alert and confirm) ---------- */

const dialogQueue=[];
let dialogOpen=null;

function openDialog(opts){
  return new Promise(resolve=>{
    dialogQueue.push({opts:opts||{},resolve});
    if(!dialogOpen)nextDialog();
  });
}

function nextDialog(){
  const item=dialogQueue.shift();
  const host=$("#knDialog");
  if(!item||!host){dialogOpen=null;return}
  dialogOpen=item;
  const o=item.opts;
  $("#knDialogTitle").textContent=o.title||"";
  $("#knDialogTitle").hidden=!o.title;
  $("#knDialogText").textContent=o.text||"";
  $("#knDialogText").hidden=!o.text;
  const actions=$("#knDialogActions");
  actions.innerHTML="";
  const list=o.actions&&o.actions.length?o.actions:[{label:"بولدى",value:true,kind:"primary"}];
  list.forEach((a,i)=>{
    const b=document.createElement("button");
    b.type="button";
    b.className="kn-btn kn-btn-block"+(a.kind==="primary"?" kn-btn-primary":a.kind==="danger"?" kn-btn-danger":"");
    b.textContent=a.label;
    b.dataset.knDialogValue=String(i);
    b.addEventListener("click",()=>closeDialog(a.value));
    actions.appendChild(b);
  });
  const oldInput=document.getElementById("knDialogInput");
  if(oldInput)oldInput.remove();
  if(o.input){
    const wrap=document.createElement("label");
    wrap.className="kn-field kn-dialog-input";
    wrap.id="knDialogInput";
    wrap.innerHTML='<span></span><input type="text" inputmode="numeric" autocomplete="off">';
    wrap.firstChild.textContent=o.input.label||"";
    actions.parentNode.insertBefore(wrap,actions);
    const field=wrap.querySelector("input");
    const gate=()=>{
      const ok=normalizeDigitsLocal(field.value)===String(o.input.expect);
      actions.querySelectorAll(".kn-btn-primary,.kn-btn-danger").forEach(b=>{b.disabled=!ok});
    };
    field.addEventListener("input",gate);
    gate();
    setTimeout(()=>{try{field.focus()}catch(e){}},0);
  }
  host.hidden=false;
  item.cancelValue=Object.prototype.hasOwnProperty.call(o,"cancelValue")?o.cancelValue:false;
  const first=o.input?null:(actions.querySelector(".kn-btn-primary,.kn-btn-danger")||actions.querySelector("button"));
  if(first)setTimeout(()=>{try{first.focus()}catch(e){}},0);
}

function normalizeDigitsLocal(v){
  return String(v==null?"":v).replace(/[\u0660-\u0669]/g,d=>String(d.charCodeAt(0)-0x660)).replace(/[\u06f0-\u06f9]/g,d=>String(d.charCodeAt(0)-0x6f0)).trim();
}

function closeDialog(value){
  const gone=document.getElementById("knDialogInput");
  if(gone)gone.remove();
  const item=dialogOpen;
  const host=$("#knDialog");
  if(host)host.hidden=true;
  dialogOpen=null;
  if(item)item.resolve(value);
  nextDialog();
}

document.addEventListener("keydown",e=>{
  if(e.key==="Escape"&&dialogOpen){
    e.preventDefault();
    e.stopPropagation();
    closeDialog(dialogOpen.cancelValue);
  }
},true);

// Informational messages from admin.js become an in-page box.
function showMessage(text){
  return openDialog({text:String(text==null?"":text),actions:[{label:"بولدى",value:true,kind:"primary"}],cancelValue:true});
}
window.alert=function(text){showMessage(text)};
window.KnUi={openDialog,showMessage};

/*
  confirm(): admin.js asks synchronously before it changes anything. On this page the first call
  answers "no" and opens the in-page box instead; when the owner agrees, the same button or form
  is pressed again and that repeated call is answered "yes". The approval only matches the same
  question, and it expires after a few seconds.
*/
let lastTrigger=null;
let approved=null;
document.addEventListener("click",e=>{
  const t=e.target&&e.target.closest?e.target.closest("button,a,input,[role='button']"):null;
  if(t&&!t.closest("#knDialog"))lastTrigger={el:t,kind:"click"};
},true);
document.addEventListener("submit",e=>{
  if(e.target&&e.target.tagName==="FORM")lastTrigger={el:e.target,kind:"submit",submitter:e.submitter||null};
},true);

function confirmTextParts(message){
  const lines=String(message==null?"":message).split("\n").map(s=>s.trim()).filter(Boolean);
  return {title:lines[0]||"جەزملەمسىز؟",text:lines.slice(1).join("\n")};
}

const confirmLabels=[];
function confirmLabelFor(message){
  for(const rule of confirmLabels){
    if(rule.match(message))return rule;
  }
  return null;
}

// The owner already agreed in one of this page's own boxes: let the next old-code question through once.
let approveOnce=0;
function approveNext(){approveOnce=Date.now()+8000}

window.confirm=function(message){
  const text=String(message==null?"":message);
  if(approveOnce&&Date.now()<approveOnce){
    approveOnce=0;
    return true;
  }
  approveOnce=0;
  if(approved&&approved.text===text&&Date.now()<approved.until){
    approved=null;
    return true;
  }
  approved=null;
  const trigger=lastTrigger;
  const parts=confirmTextParts(text);
  const rule=confirmLabelFor(text)||{};
  openDialog({
    title:rule.title||parts.title,
    text:rule.text!=null?rule.text:parts.text,
    actions:[
      {label:rule.yes||"ھەئە",value:true,kind:rule.danger?"danger":"primary"},
      {label:rule.no||"بىكار قىلىش",value:false}
    ],
    cancelValue:false
  }).then(ok=>{
    if(!ok||!trigger||!trigger.el||!trigger.el.isConnected)return;
    approved={text,until:Date.now()+8000};
    if(trigger.kind==="submit"&&typeof trigger.el.requestSubmit==="function"){
      if(trigger.submitter&&trigger.submitter.isConnected)trigger.el.requestSubmit(trigger.submitter);
      else trigger.el.requestSubmit();
    }else{
      trigger.el.click();
    }
  });
  return false;
};

window.KutadguAdminNew={
  openDialog,
  showMessage,
  approveNext,
  addConfirmLabel(rule){if(rule&&typeof rule.match==="function")confirmLabels.push(rule)}
};

// «بىكار قىلىش» under the question «cancel this order?» would read as «yes, cancel it», so that one answers «ياق».
confirmLabels.push({match:m=>/زاكازنى بىكار قىلىشنى/.test(m),no:"ياق"});

/* ---------- No emojis and no stars anywhere on this page ---------- */

const PICTURE_MARKS=/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{2B50}\u{2B06}\u{2B07}\u{FE0F}\u{200D}]\s?/gu;
function cleanText(node){
  if(node.nodeType===3){
    const v=node.nodeValue;
    if(v&&PICTURE_MARKS.test(v)){PICTURE_MARKS.lastIndex=0;node.nodeValue=v.replace(PICTURE_MARKS,"")}
    PICTURE_MARKS.lastIndex=0;
    return;
  }
  if(node.nodeType!==1||/^(SCRIPT|STYLE|TEXTAREA|INPUT)$/.test(node.tagName))return;
  const w=document.createTreeWalker(node,NodeFilter.SHOW_TEXT);
  let n;
  while((n=w.nextNode()))cleanText(n);
}
function watchPictureMarks(){
  cleanText(document.body);
  new MutationObserver(list=>{
    for(const m of list){
      if(m.type==="characterData")cleanText(m.target);
      else m.addedNodes.forEach(cleanText);
    }
  }).observe(document.body,{childList:true,subtree:true,characterData:true});
}

// The old code relabels the cover button each time the editor opens. Here it always says the same plain thing.
function keepCoverButtonLabel(){
  const btn=$("#bookCoverPickBtn");
  if(!btn)return;
  const LABEL="مۇقاۋىنى ئالماشتۇرۇش";
  const fix=()=>{if(btn.textContent!==LABEL)btn.textContent=LABEL};
  fix();
  new MutationObserver(fix).observe(btn,{childList:true,characterData:true,subtree:true});
}

/* ---------- Sections and tabs ---------- */

const SECTIONS={
  books:{title:"كىتابلار",tabs:["books","categories","volume-groups","submissions","reading","quotes","authors"]},
  orders:{title:"زاكازلار",tabs:["orders"]},
  members:{title:"ئەزالار",tabs:["customers","reviews","forum","community","feedback"]},
  site:{title:"تور بەت مەزمۇنى",tabs:["storefront"]},
  stats:{title:"ستاتىستىكا",tabs:["insights"]},
  settings:{title:"تەڭشەكلەر",tabs:["system"]}
};
// Old admin sections that no longer have their own place open the books list.
const RETIRED={overview:"books","import-covers":"books"};

function sectionOf(oldId){
  for(const [key,s] of Object.entries(SECTIONS)){
    if(s.tabs.includes(oldId))return key;
  }
  return "books";
}

function bridge(){return window.__kutadguAdminTest||{}}

function currentOldSection(){
  const b=bridge();
  const raw=String(location.hash||"").replace(/^#/,"").trim().toLowerCase();
  if(RETIRED[raw])return RETIRED[raw];
  if(typeof b.parseAdminSectionHash==="function")return b.parseAdminSectionHash(raw);
  return raw||"books";
}

function paintSection(oldId){
  const key=sectionOf(oldId);
  const section=SECTIONS[key];
  $$("[data-kn-screen]").forEach(el=>{el.hidden=el.getAttribute("data-kn-screen")!==key});
  $$("[data-kn-nav]").forEach(btn=>{
    const on=btn.getAttribute("data-kn-nav")===key;
    btn.classList.toggle("is-on",on);
    if(on)btn.setAttribute("aria-current","page");else btn.removeAttribute("aria-current");
  });
  const screen=document.querySelector(`[data-kn-screen="${key}"]`);
  if(screen){
    screen.querySelectorAll("[data-kn-tab]").forEach(tab=>{
      const on=tab.getAttribute("data-kn-tab")===oldId;
      tab.classList.toggle("is-on",on);
      tab.setAttribute("aria-selected",on?"true":"false");
      // keep the open tab fully visible in the sideways tab strip on a phone
      if(on&&tab.parentNode.scrollWidth>tab.parentNode.clientWidth)tab.scrollIntoView({block:"nearest",inline:"nearest"});
    });
    screen.querySelectorAll("[data-kn-pane]").forEach(p=>{p.hidden=p.getAttribute("data-kn-pane")!==oldId});
  }
  if(key==="stats")ensureStats();
  if(oldId==="reading"){setupReading();loadReading()}
  const title=$("#knTitle");
  if(title)title.textContent=section.title;
  document.body.setAttribute("data-kn-section",key);
}

function goTo(oldId){
  const b=bridge();
  if(typeof b.showAdminSection==="function"&&(typeof b.dashboardAuthorized!=="function"||b.dashboardAuthorized())){
    b.showAdminSection(oldId);
  }
  paintSection(oldId);
  const main=$("#knMain");
  if(main&&typeof main.scrollTo==="function")main.scrollTo(0,0);
  window.scrollTo(0,0);
}

function bindNavigation(){
  $$("[data-kn-nav]").forEach(btn=>{
    btn.addEventListener("click",()=>{
      const key=btn.getAttribute("data-kn-nav");
      const section=SECTIONS[key];
      if(section)goTo(section.tabs[0]);
    });
  });
  $$("[data-kn-tab]").forEach(tab=>{
    tab.addEventListener("click",()=>goTo(tab.getAttribute("data-kn-tab")));
  });
  window.addEventListener("hashchange",()=>{
    const raw=String(location.hash||"").replace(/^#/,"").trim().toLowerCase();
    if(RETIRED[raw]){goTo(RETIRED[raw]);return}
    paintSection(currentOldSection());
  });
}

function watchDashboard(){
  const panel=$("#dashboardPanel");
  if(!panel)return;
  let wasOpen=!panel.hidden;
  const onOpen=()=>{
    const raw=String(location.hash||"").replace(/^#/,"").trim().toLowerCase();
    if(RETIRED[raw])goTo(RETIRED[raw]);
    else paintSection(currentOldSection());
  };
  new MutationObserver(()=>{
    const open=!panel.hidden;
    document.body.classList.toggle("kn-in",open);
    if(!open&&wasOpen)wipePrivateScreens();
    if(open&&!wasOpen)onOpen();
    wasOpen=open;
  }).observe(panel,{attributes:true,attributeFilter:["hidden"]});
  document.body.classList.toggle("kn-in",wasOpen);
  if(wasOpen)onOpen();
}

/* ---------- Books list (read only) ---------- */

let bookState={books:[],total:0,page:0,pageSize:40,stockColumn:false};
let selectMode=false;
const picked=new Set();

function stockText(book){
  if(!bookState.stockColumn)return {text:"",out:false};
  const raw=book&&book.stock;
  if(raw===null||raw===undefined||raw==="")return {text:"",out:false};
  const qty=Number(raw);
  if(!Number.isFinite(qty))return {text:"",out:false};
  if(qty<=0)return {text:"تۈگەپ كەتتى",out:true};
  return {text:qty+" دانە",out:false};
}

function coverHtml(book){
  const safe=window.KutadguSafeUrl&&typeof window.KutadguSafeUrl.isSafeCoverUrl==="function"?window.KutadguSafeUrl.isSafeCoverUrl(book.image_url):false;
  if(safe)return `<img class="kn-cover" src="${esc(book.image_url)}" alt="" loading="lazy" decoding="async">`;
  return `<div class="kn-cover kn-cover-empty" aria-hidden="true"></div>`;
}

function dotsIcon(){return '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="5" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="12" cy="19" r="2"/></svg>'}

function renderBookRows(){
  const host=$("#knBookList");
  if(!host)return;
  const rows=bookState.books;
  if(!rows.length){
    host.innerHTML=`<div class="kn-empty">${$("#knBookSearch")&&$("#knBookSearch").value.trim()?"بۇ ئىزدەشكە ماس كىتاب تېپىلمىدى.":"كىتاب يوق."}</div>`;
  }else{
    host.innerHTML=rows.map(b=>{
      const hidden=b.is_active===false;
      const stock=stockText(b);
      const meta=[esc(b.author||""),hidden?"يوشۇرۇلغان":""].filter(Boolean).join(" · ");
      const check=selectMode?`<label class="kn-pick"><input type="checkbox" data-kn-pick="${esc(b.id)}" ${picked.has(String(b.id))?"checked":""} aria-label="${esc(b.title||"")}"></label>`:"";
      return `<div class="kn-row${hidden?" is-hidden":""}${selectMode&&picked.has(String(b.id))?" is-picked":""}" data-kn-book="${esc(b.id)}">${check}
        <button type="button" class="kn-row-tap" data-kn-edit="${esc(b.id)}" aria-label="${esc(b.title||"")}">
          ${coverHtml(b)}
          <span class="kn-row-text"><b>${esc(b.title||"")}</b><small>${meta}</small></span>
          <span class="kn-row-num"><b>${esc(money(b.price))}</b>${stock.text?`<small class="${stock.out?"is-out":""}">${esc(stock.text)}</small>`:""}</span>
        </button>
        ${selectMode?"":`<button type="button" class="kn-row-more" data-kn-more="${esc(b.id)}" aria-label="تېخىمۇ كۆپ">${dotsIcon()}</button>`}
      </div>`;
    }).join("");
    host.querySelectorAll("img.kn-cover").forEach(img=>{
      const fail=()=>{img.replaceWith(Object.assign(document.createElement("div"),{className:"kn-cover kn-cover-empty"}))};
      img.addEventListener("error",fail,{once:true});
      if(img.complete&&!img.naturalWidth)fail();
    });
  }
  const pages=Math.max(1,Math.ceil((bookState.total||0)/(bookState.pageSize||40)));
  const pager=$("#knBookPager");
  if(pager){
    pager.hidden=pages<=1;
    const prev=pager.querySelector('[data-kn-page="prev"]');
    const next=pager.querySelector('[data-kn-page="next"]');
    if(prev)prev.disabled=bookState.page<=0;
    if(next)next.disabled=bookState.page>=pages-1;
    const text=$("#knBookPageText");
    if(text)text.textContent=`${bookState.page+1} / ${pages}`;
  }
  const summary=$("#knBookSummary");
  if(summary)summary.textContent=`جەمئىي ${Number(bookState.total||0).toLocaleString("tr-TR")} كىتاب`;
}

function legacyBookButton(kind,id){
  const list=$("#adminBookList");
  if(!list)return null;
  return Array.from(list.querySelectorAll(`[data-${kind}]`)).find(el=>el.getAttribute(`data-${kind}`)===String(id))||null;
}

function findBook(id){
  return bookState.books.find(b=>String(b.id)===String(id))||null;
}

function openEditor(id){
  const btn=legacyBookButton("edit",id);
  if(btn)btn.click();
}

async function deleteFlow(book){
  const name=book.title||"";
  const hidden=book.is_active===false;
  const actions=[];
  if(!hidden)actions.push({label:"يوشۇرۇش",value:"hide"});
  actions.push({label:"ئۆچۈرۈش",value:"delete",kind:"danger"});
  actions.push({label:"بىكار قىلىش",value:"cancel"});
  const pick=await openDialog({
    title:`«${name}» نى ئۆچۈرەمسىز؟`,
    text:"بۇ كىتاب تور بەتتىن ۋە ساندىن پۈتۈنلەي ئۆچىدۇ. قايتۇرغىلى بولمايدۇ."+(hidden?"":" پەقەت كۆرۈنمەس قىلماقچى بولسىڭىز «يوشۇرۇش» نى تاللاڭ."),
    actions,
    cancelValue:"cancel"
  });
  if(pick==="hide"){const b=legacyBookButton("hide",book.id);if(b)b.click()}
  if(pick==="delete"){
    const b=legacyBookButton("delete",book.id);
    if(b){approveNext();b.click()}
  }
}

async function moreFlow(id){
  const book=findBook(id);
  if(!book)return;
  const hidden=book.is_active===false;
  const pick=await openDialog({
    title:book.title||"",
    actions:[
      {label:"تەھرىرلەش",value:"edit",kind:"primary"},
      {label:hidden?"قايتا كۆرسىتىش":"يوشۇرۇش",value:"toggle"},
      {label:"ئۆچۈرۈش",value:"delete",kind:"danger"},
      {label:"بىكار قىلىش",value:"cancel"}
    ],
    cancelValue:"cancel"
  });
  if(pick==="edit")openEditor(id);
  if(pick==="toggle"){const b=legacyBookButton("hide",id);if(b)b.click()}
  if(pick==="delete")deleteFlow(book);
}

function bindBooks(){
  document.addEventListener("kutadgu:admin-books-rendered",e=>{
    const d=e.detail||{};
    bookState={
      books:Array.isArray(d.books)?d.books:[],
      total:Number(d.total)||0,
      page:Number(d.page)||0,
      pageSize:Number(d.pageSize)||40,
      stockColumn:!!d.stockColumn
    };
    picked.clear();
    (Array.isArray(d.selected)?d.selected:[]).forEach(id=>picked.add(String(id)));
    renderBookRows();
    paintSelection();
  });
  const list=$("#knBookList");
  if(list)list.addEventListener("change",e=>{
    const box=e.target.closest("[data-kn-pick]");
    if(!box)return;
    const id=box.getAttribute("data-kn-pick");
    const legacy=legacyBookButton("select",id);
    if(legacy&&legacy.checked!==box.checked)legacy.click();
    if(box.checked)picked.add(String(id));else picked.delete(String(id));
    const row=box.closest(".kn-row");
    if(row)row.classList.toggle("is-picked",box.checked);
    paintSelection();
  });
  if(list)list.addEventListener("click",e=>{
    if(selectMode){
      const tap=e.target.closest("[data-kn-edit]");
      if(tap){
        const id=tap.getAttribute("data-kn-edit");
        const box=list.querySelector(`[data-kn-pick="${CSS.escape(id)}"]`);
        if(box){box.checked=!box.checked;box.dispatchEvent(new Event("change",{bubbles:true}))}
      }
      return;
    }
    const more=e.target.closest("[data-kn-more]");
    if(more){moreFlow(more.getAttribute("data-kn-more"));return}
    const edit=e.target.closest("[data-kn-edit]");
    if(edit)openEditor(edit.getAttribute("data-kn-edit"));
  });
  const add=$("#knNewBook");
  if(add)add.addEventListener("click",()=>{const b=$("#newBookBtn");if(b)b.click()});
  const search=$("#knBookSearch");
  const legacySearch=$("#adminSearch");
  if(search&&legacySearch){
    search.addEventListener("input",()=>{
      legacySearch.value=search.value;
      legacySearch.dispatchEvent(new Event("input",{bubbles:true}));
    });
  }
  $$("[data-kn-page]").forEach(btn=>{
    btn.addEventListener("click",()=>{
      const dir=btn.getAttribute("data-kn-page");
      const legacy=document.querySelector(`#adminPager [data-page="${dir}"]`);
      if(legacy&&!legacy.disabled)legacy.click();
    });
  });
}

/* ---------- Filters, select mode, bulk actions, import ---------- */

function paintSelection(){
  const bar=$("#knSelBar");
  if(bar)bar.hidden=!selectMode;
  document.body.classList.toggle("kn-selecting",selectMode);
  const count=$("#knSelCount");
  if(count)count.textContent=String(picked.size);
  const btn=$("#knSelectBtn");
  if(btn){btn.setAttribute("aria-pressed",selectMode?"true":"false");btn.classList.toggle("is-on",selectMode)}
  const doBtn=$("#knSelDo");
  if(doBtn)doBtn.disabled=picked.size===0;
}

function setSelectMode(on){
  selectMode=!!on;
  if(!selectMode){
    const clear=$("#clearSelectionBtn");
    if(clear&&picked.size)clear.click();
    picked.clear();
  }
  renderBookRows();
  paintSelection();
}

function legacyClick(id){const el=document.getElementById(id);if(el&&!el.disabled)el.click()}

async function bulkMenu(){
  if(!picked.size)return;
  const pick=await openDialog({
    title:picked.size+" كىتاب ئۈچۈن",
    text:"قايسى ئىشنى قىلىشنى تاللاڭ.",
    actions:[
      {label:"باھانى ئۆزگەرتىش",value:"price",kind:"primary"},
      {label:"ئەسلى باھاغا قايتۇرۇش",value:"reset"},
      {label:"تور بەتتە كۆرسىتىش",value:"activate"},
      {label:"تور بەتتىن يوشۇرۇش",value:"deactivate"},
      {label:"تەۋسىيە قىلىش",value:"recommended_on"},
      {label:"تەۋسىيەنى ئېلىۋېتىش",value:"recommended_off"},
      {label:"يېڭى دەپ بەلگە قويۇش",value:"new_on"},
      {label:"يېڭى بەلگىسىنى ئېلىۋېتىش",value:"new_off"},
      {label:"بىكار قىلىش",value:"cancel"}
    ],
    cancelValue:"cancel"
  });
  if(pick==="price"){if(window.KnPrice)return window.KnPrice.open({ids:Array.from(picked)});return legacyClick("bulkPriceOpenBtn")}
  if(pick==="reset")return legacyClick("bulkResetOpenBtn");
  if(!pick||pick==="cancel")return;
  const sel=$("#bulkAction");
  if(!sel)return;
  sel.value=pick;
  sel.dispatchEvent(new Event("change",{bubbles:true}));
  legacyClick("bulkApplyBtn");
}

const FILTER_FIELDS=[
  ["adminFilterSource","تۈر"],
  ["adminFilterActive","كۆرۈنۈش ھالىتى"],
  ["adminFilterRecommended","تەۋسىيە"],
  ["adminFilterNew","يېڭى بەلگىسى"],
  ["adminFilterKids","بالىلار كىتابى"],
  ["adminFilterQuality","مەزمۇن تولۇقلۇقى"],
  ["adminSort","تەرتىپ"]
];
let filtersMoved=false;
function moveFilters(){
  if(filtersMoved)return;
  const host=$("#knFilterHost");
  if(!host)return;
  FILTER_FIELDS.forEach(([id,label])=>{
    const el=document.getElementById(id);
    if(!el)return;
    const wrap=document.createElement("label");
    wrap.className="kn-field";
    const span=document.createElement("span");
    span.textContent=label;
    wrap.appendChild(span);
    wrap.appendChild(el);
    host.appendChild(wrap);
  });
  const groups=[["bu","[data-status-filter]","تېز سۈزگۈچ"],["pr","#adminProblemFilters","تولۇقلانمىغان ئۇچۇرلار"]];
  const status=document.querySelector(".admin-status-filters");
  if(status){
    const box=document.createElement("div");box.className="kn-chips-box";
    const t=document.createElement("strong");t.textContent="تېز سۈزگۈچ";
    box.appendChild(t);box.appendChild(status);host.appendChild(box);
  }
  const prob=$("#adminProblemFilters");
  if(prob){
    const lab=prob.querySelector(".admin-problem-label");
    if(lab)lab.remove();
    const box=document.createElement("div");box.className="kn-chips-box";
    const t=document.createElement("strong");t.textContent="تولۇقلانمىغان ئۇچۇرلار";
    box.appendChild(t);box.appendChild(prob);host.appendChild(box);
  }
  filtersMoved=true;
}

function activeFilterCount(){
  let n=0;
  ["adminFilterSource","adminFilterActive","adminFilterRecommended","adminFilterNew","adminFilterKids","adminFilterQuality"].forEach(id=>{
    const el=document.getElementById(id);
    if(el&&el.value)n++;
  });
  const st=document.querySelector("[data-status-filter].is-active");
  if(st&&st.getAttribute("data-status-filter")!=="all")n++;
  const pr=document.querySelector("[data-problem-filter].is-active");
  if(pr&&pr.getAttribute("data-problem-filter"))n++;
  return n;
}
function paintFilterCount(){
  const el=$("#knFilterCount");
  if(!el)return;
  const n=activeFilterCount();
  el.hidden=n<=0;
  el.textContent=String(n);
}

function bindBookTools(){
  moveFilters();
  const open=$("#knFilterBtn"),sheet=$("#knFilterSheet");
  const close=()=>{if(sheet)sheet.hidden=true;paintFilterCount()};
  if(open&&sheet)open.addEventListener("click",()=>{sheet.hidden=false});
  const done=$("#knFilterDone");
  if(done)done.addEventListener("click",close);
  if(sheet)sheet.addEventListener("click",e=>{if(e.target===sheet)close()});
  document.addEventListener("keydown",e=>{if(e.key==="Escape"&&sheet&&!sheet.hidden&&!dialogOpen)close()});
  const clear=$("#knFilterClear");
  if(clear)clear.addEventListener("click",()=>{
    FILTER_FIELDS.forEach(([id])=>{
      const el=document.getElementById(id);
      if(!el||id==="adminSort")return;
      if(el.value!==""){el.value="";el.dispatchEvent(new Event("change",{bubbles:true}))}
    });
    const all=document.querySelector('[data-status-filter="all"]');
    if(all&&!all.classList.contains("is-active"))all.click();
    const none=document.querySelector('[data-problem-filter=""]');
    if(none&&!none.classList.contains("is-active"))none.click();
    paintFilterCount();
  });
  if(sheet)sheet.addEventListener("click",()=>setTimeout(paintFilterCount,0));
  const selBtn=$("#knSelectBtn");
  if(selBtn)selBtn.addEventListener("click",()=>setSelectMode(!selectMode));
  const selDone=$("#knSelDone");
  if(selDone)selDone.addEventListener("click",()=>setSelectMode(false));
  const selPage=$("#knSelPage");
  if(selPage)selPage.addEventListener("click",()=>legacyClick("selectPageBtn"));
  const selClear=$("#knSelClear");
  if(selClear)selClear.addEventListener("click",()=>legacyClick("clearSelectionBtn"));
  const selDo=$("#knSelDo");
  if(selDo)selDo.addEventListener("click",bulkMenu);
  const imp=$("#knImportBtn");
  if(imp)imp.addEventListener("click",()=>legacyClick("importCsvBtn"));
  paintSelection();
}

// The category, set and waiting-approval screens are the same working panels as before, shown inside the new tabs.
function adoptPanels(){
  // sets have their own screen (admin-new-sets.js); the older set editor stays with the hidden controls
  const map={categories:"#bookCategoryManager",submissions:"#submissionsCard"};
  Object.entries(map).forEach(([tab,sel])=>{
    const pane=document.querySelector(`[data-kn-pane="${tab}"]`);
    const node=$(sel);
    if(pane&&node){pane.textContent="";pane.appendChild(node)}
  });
}

/* ---------- Orders ---------- */

function dateText(v){
  if(!v)return "";
  const d=new Date(v);
  if(Number.isNaN(d.getTime()))return "";
  return d.toLocaleString("tr-TR",{day:"2-digit",month:"2-digit",year:"numeric",hour:"2-digit",minute:"2-digit"});
}
function dayText(v){
  if(!v)return "";
  const d=new Date(v);
  if(Number.isNaN(d.getTime()))return "";
  return d.toLocaleDateString("tr-TR",{day:"2-digit",month:"2-digit",year:"numeric"});
}

function adoptInto(hostSel,nodeSel){
  const host=$(hostSel),node=$(nodeSel);
  if(host&&node&&node.parentNode!==host)host.appendChild(node);
}

let orderState={orders:[],total:0,page:0,pageSize:40,detailId:"",note:""};
let orderDetailOpen=false;

function paintOrderViews(){
  const list=$("#knOrderListView"),detail=$("#knOrderDetailView");
  if(list)list.hidden=orderDetailOpen;
  if(detail)detail.hidden=!orderDetailOpen;
}

function renderOrderRows(){
  const host=$("#knOrderList");
  if(!host)return;
  const rows=orderState.orders;
  if(!rows.length){
    host.innerHTML=`<div class="kn-empty">${esc(orderState.note||"ماس زاكاز تېپىلمىدى.")}</div>`;
  }else{
    host.innerHTML=rows.map(o=>`<button type="button" class="kn-row kn-row-btn" data-kn-order="${esc(o.id)}">
      <span class="kn-row-text"><b>${esc(o.customer_name||"—")}</b><small>${esc([o.order_no,o.customer_city].filter(Boolean).join(" · "))}</small><small>${esc(dateText(o.created_at))}</small></span>
      <span class="kn-row-num"><b>${esc(money(o.total))}</b><span class="kn-chip is-${esc(o.status_key)}">${esc(o.status_label)}</span></span>
    </button>`).join("");
  }
  const pages=Math.max(1,Math.ceil((orderState.total||0)/(orderState.pageSize||40)));
  const pager=$("#knOrderPager");
  if(pager){
    pager.hidden=pages<=1;
    const prev=pager.querySelector('[data-kn-order-page="prev"]'),next=pager.querySelector('[data-kn-order-page="next"]');
    if(prev)prev.disabled=orderState.page<=0;
    if(next)next.disabled=orderState.page>=pages-1;
    const t=$("#knOrderPageText");if(t)t.textContent=`${orderState.page+1} / ${pages}`;
  }
  const sum=$("#knOrderSummary");
  if(sum)sum.textContent=rows.length||orderState.total?`جەمئىي ${Number(orderState.total||0).toLocaleString("tr-TR")} زاكاز`:"";
}

function bindOrders(){
  adoptInto("#knOrderFilters","#adminOrderFilters");
  const ofilters=$("#knOrderFilters");
  if(ofilters){
    const refresh=document.createElement("button");
    refresh.type="button";refresh.className="kn-btn kn-btn-block";refresh.id="knOrderRefresh";refresh.textContent="يېڭىلاش";
    refresh.addEventListener("click",()=>{const r=$("#reloadAdminOrders");if(r)r.click()});
    ofilters.appendChild(refresh);
  }
  adoptInto("#knOrderDetailHost","#adminOrderDetail");
  document.addEventListener("kutadgu:admin-orders-rendered",e=>{
    const d=e.detail||{};
    orderState={orders:Array.isArray(d.orders)?d.orders:[],total:Number(d.total)||0,page:Number(d.page)||0,pageSize:Number(d.pageSize)||40,detailId:String(d.detailId||""),note:String(d.note||"")};
    if(orderDetailOpen&&!orderState.detailId)orderDetailOpen=false;
    renderOrderRows();
    paintOrderViews();
  });
  const list=$("#knOrderList");
  if(list)list.addEventListener("click",e=>{
    const row=e.target.closest("[data-kn-order]");
    if(!row)return;
    orderDetailOpen=true;
    const legacy=document.querySelector(`#adminOrderList [data-open-order="${CSS.escape(row.getAttribute("data-kn-order"))}"]`);
    if(legacy)legacy.click();
    paintOrderViews();
    window.scrollTo(0,0);
  });
  const back=$("#knOrderBack");
  if(back)back.addEventListener("click",()=>{orderDetailOpen=false;paintOrderViews();window.scrollTo(0,0)});
  $$("[data-kn-order-page]").forEach(btn=>btn.addEventListener("click",()=>{
    const dir=btn.getAttribute("data-kn-order-page");
    const legacy=document.querySelector(`#adminOrderPager [data-order-page="${dir}"]`);
    if(legacy&&!legacy.disabled)legacy.click();
  }));
  paintOrderViews();
}

/* ---------- Members (no countries are shown) ---------- */

let memberState={members:[],total:0,page:0,pageSize:20,share:{loaded:false,error:false,globalEnabled:false,pendingKey:"",grants:[]}};
let openMemberId="";

function memberByid(id){return memberState.members.find(m=>String(m.id)===String(id))||null}
function legacyMemberButton(kind,id){
  const host=$("#adminMemberList");
  if(!host)return null;
  return Array.from(host.querySelectorAll(`[data-${kind}]`)).find(el=>el.getAttribute(`data-${kind}`)===String(id))||null;
}

function paintMemberViews(){
  const list=$("#knMemberListView"),detail=$("#knMemberDetailView");
  if(list)list.hidden=!!openMemberId;
  if(detail)detail.hidden=!openMemberId;
}

function renderMemberRows(){
  const host=$("#knMemberList");
  if(!host)return;
  const rows=memberState.members;
  if(!rows.length){
    const legacy=$("#adminMemberList .admin-empty");
    const text=legacy?legacy.textContent:"ماس ئەزا تېپىلمىدى.";
    const retry=$("#memberDirectoryRetry");
    host.innerHTML=`<div class="kn-empty">${esc(text)}</div>${retry?'<div class="kn-pad"><button type="button" class="kn-btn kn-btn-block" id="knMemberRetry">قايتا سىناش</button></div>':""}`;
  }else{
    host.innerHTML=rows.map(m=>{
      const susp=m.status==="suspended";
      return `<button type="button" class="kn-row kn-row-btn${susp?" is-hidden":""}" data-kn-member="${esc(m.id)}">
        <span class="kn-row-text"><b>${esc(m.full_name||"ئىسمى كىرگۈزۈلمىگەن")}</b><small>${esc(m.email||"")}</small><small>${esc(m.phone||"")}</small></span>
        <span class="kn-row-num">${susp?'<span class="kn-chip is-cancelled">توختىتىلغان</span>':""}<small>${Number(m.order_count)||0} زاكاز</small></span>
      </button>`;
    }).join("");
  }
  const pages=Math.max(1,Math.ceil((memberState.total||0)/(memberState.pageSize||20)));
  const pager=$("#knMemberPager");
  if(pager){
    pager.hidden=pages<=1;
    const prev=pager.querySelector('[data-kn-member-page="prev"]'),next=pager.querySelector('[data-kn-member-page="next"]');
    if(prev)prev.disabled=memberState.page<=0;
    if(next)next.disabled=memberState.page>=pages-1;
    const t=$("#knMemberPageText");if(t)t.textContent=`${memberState.page+1} / ${pages}`;
  }
  const sum=$("#knMemberSummary");
  if(sum)sum.textContent=rows.length?`جەمئىي ${Number(memberState.total||0).toLocaleString("tr-TR")} ئەزا`:"";
}

function shareBlock(m){
  const sh=memberState.share;
  if(sh.error)return `<p class="kn-hint">سېۋەت ئۇلانمىسى ئىجازىتىنى ئوقۇيالمىدۇق. بەتنى يېڭىلاپ قايتا سىناڭ.</p>`;
  if(!sh.loaded)return `<p class="kn-hint">يۈكلىنىۋاتىدۇ...</p>`;
  const granted=sh.grants.includes(String(m.id));
  if(sh.globalEnabled){
    return `<p class="kn-hint">ئومۇمىي ئىجازەت ئوچۇق، بارلىق نورمال ئەزالار سېۋەت ئۇلانمىسى ياسىيالايدۇ. بۇ ئەزانىڭ ئايرىم ئىجازىتى: ${granted?"ئوچۇق":"تاقاق"}.</p>`;
  }
  const busy=!!sh.pendingKey;
  return `<label class="kn-switch"><span>بۇ ئەزا سېۋەت ئۇلانمىسى ياسىيالايدۇ</span><input type="checkbox" id="knShareSwitch" ${granted?"checked":""} ${busy?"disabled":""}></label>
    <p class="kn-hint">${busy?"ساقلاۋاتىدۇ...":"ئۇلانما ئارقىلىق باشقىلار بۇ ئەزانىڭ سېۋىتىنى كۆرەلەيدۇ."}</p>`;
}

function renderMemberDetail(){
  const host=$("#knMemberDetailHost");
  if(!host)return;
  const m=memberByid(openMemberId);
  if(!m){host.innerHTML="";return}
  const susp=m.status==="suspended";
  const info=[["تېلېفون",m.phone],["شەھەر",m.city],["تىزىملاتقان ۋاقتى",dayText(m.created_at)],["ئاخىرقى كىرىش",dateText(m.last_login_at)],["ئاخىرقى زىيارەت",dateText(m.last_seen_at)],["زىيارەت سانى",String(Number(m.visit_count)||0)],["زاكاز سانى",String(Number(m.order_count)||0)],["زاكاز سوممىسى",money(m.order_total)||"0 ₺"]].filter(r=>r[1]);
  host.innerHTML=`<div class="kn-card">
      <h2>${esc(m.full_name||"ئىسمى كىرگۈزۈلمىگەن")}</h2>
      <p class="kn-hint">${esc(m.email||"")}</p>
      ${susp?'<p class="kn-warnbox">بۇ ئەزانىڭ ھېسابى توختىتىلغان.</p>':""}
      <dl class="kn-facts">${info.map(r=>`<div><dt>${esc(r[0])}</dt><dd>${esc(r[1])}</dd></div>`).join("")}</dl>
    </div>
    <div class="kn-card kn-switches">${shareBlock(m)}</div>
    <div class="kn-card"><button type="button" class="kn-btn kn-btn-block${susp?"":" kn-btn-danger"}" id="knMemberStatusBtn">${susp?"ھېسابنى قايتا ئېچىش":"ھېسابنى توختىتىش"}</button></div>`;
  const sw=$("#knShareSwitch");
  if(sw)sw.addEventListener("change",()=>{
    const legacy=legacyMemberButton("cart-share",m.id);
    if(legacy&&!legacy.disabled)legacy.click();
    else sw.checked=!sw.checked;
  });
  const st=$("#knMemberStatusBtn");
  if(st)st.addEventListener("click",()=>{
    const legacy=legacyMemberButton("member-status",m.id);
    if(legacy)legacy.click();
  });
}

function openMember(id){
  openMemberId=String(id);
  const panel=$("#memberCartPanel");
  const cartHost=$("#knMemberCartHost");
  if(panel&&cartHost&&panel.parentNode!==cartHost)cartHost.appendChild(panel);
  renderMemberDetail();
  paintMemberViews();
  const cart=legacyMemberButton("member-cart",id);
  if(cart)cart.click();
  window.scrollTo(0,0);
}
function closeMember(){
  openMemberId="";
  const close=$("#closeMemberCart");
  if(close&&$("#memberCartPanel")&&!$("#memberCartPanel").hidden)close.click();
  const host=$("#knMemberDetailHost");if(host)host.innerHTML="";
  paintMemberViews();
}

function moveMemberFilters(){
  const host=$("#knMemberFilters");
  if(!host)return;
  const search=$("#memberSearch");
  if(search){
    search.classList.remove("admin-search");
    search.placeholder="ئىسىم، ئېلخەت ياكى تېلېفون";
    search.setAttribute("aria-label","ئەزا ئىزدەش");
    const wrap=document.createElement("div");wrap.className="kn-search";wrap.appendChild(search);host.appendChild(wrap);
  }
  const refresh=document.createElement("button");
  refresh.type="button";refresh.className="kn-btn kn-btn-block";refresh.id="knMemberRefresh";refresh.textContent="يېڭىلاش";
  refresh.addEventListener("click",()=>{const r=$("#reloadMembers");if(r)r.click()});
  [["memberStatusFilter","ھېساب ھالىتى"],["memberCartFilter","سېۋەت"]].forEach(([id,label])=>{
    const el=document.getElementById(id);
    if(!el)return;
    const w=document.createElement("label");w.className="kn-field";
    const sp=document.createElement("span");sp.textContent=label;
    w.appendChild(sp);w.appendChild(el);host.appendChild(w);
  });
  host.appendChild(refresh);
}

function bindMembers(){
  moveMemberFilters();
  document.addEventListener("kutadgu:admin-members-rendered",e=>{
    const d=e.detail||{};
    memberState={
      members:Array.isArray(d.members)?d.members:[],
      total:Number(d.total)||0,page:Number(d.page)||0,pageSize:Number(d.pageSize)||20,
      share:Object.assign({loaded:false,error:false,globalEnabled:false,pendingKey:"",grants:[]},d.share||{})
    };
    if(openMemberId&&!memberByid(openMemberId))closeMember();
    renderMemberRows();
    if(openMemberId)renderMemberDetail();
  });
  const list=$("#knMemberList");
  if(list)list.addEventListener("click",e=>{
    if(e.target.closest("#knMemberRetry")){const r=$("#memberDirectoryRetry");if(r)r.click();return}
    const row=e.target.closest("[data-kn-member]");
    if(row)openMember(row.getAttribute("data-kn-member"));
  });
  const back=$("#knMemberBack");
  if(back)back.addEventListener("click",closeMember);
  $$("[data-kn-member-page]").forEach(btn=>btn.addEventListener("click",()=>{
    const dir=btn.getAttribute("data-kn-member-page");
    const legacy=document.querySelector(`#adminMemberPager [data-member-page="${dir}"]`);
    if(legacy&&!legacy.disabled)legacy.click();
  }));
  const notice=$("#adminMemberNotice");
  if(notice){
    const mirror=()=>{
      const t=$("#knMemberNotice");
      if(!t)return;
      const text=notice.hidden?"":notice.textContent.trim();
      t.hidden=!text;t.textContent=text;
    };
    new MutationObserver(mirror).observe(notice,{childList:true,characterData:true,subtree:true,attributes:true,attributeFilter:["hidden"]});
  }
  // the reviews, reports and feedback screens are the same working panels as before
  adoptInto('[data-kn-pane="reviews"]',"#bookReviewsCard");
  adoptInto('[data-kn-pane="reviews"]',"#contentReportsCard");
  adoptInto('[data-kn-pane="feedback"]',"#websiteFeedbackCard");
  paintMemberViews();
}

// When the page locks or signs out, nothing private stays drawn.
function wipePrivateScreens(){
  orderState={orders:[],total:0,page:0,pageSize:40,detailId:"",note:""};
  orderDetailOpen=false;
  memberState.members=[];
  openMemberId="";
  const o=$("#knOrderList");if(o)o.innerHTML="";
  const m=$("#knMemberList");if(m)m.innerHTML="";
  const md=$("#knMemberDetailHost");if(md)md.innerHTML="";
  const b=$("#knBookList");if(b)b.innerHTML="";
  bookState.books=[];picked.clear();
  paintOrderViews();paintMemberViews();
}

/* ---------- Site content, statistics and settings (the same working panels, arranged for a phone) ---------- */

function fold(title,node,open){
  if(!node||node.closest("details.kn-fold"))return null;
  const d=document.createElement("details");
  d.className="kn-fold kn-card";
  if(open)d.open=true;
  const sum=document.createElement("summary");
  sum.textContent=title;
  d.appendChild(sum);
  node.parentNode&&node.parentNode.removeChild(node);
  d.appendChild(node);
  return d;
}

let siteReady=false;
function setupSite(){
  const host=$("#knSiteHost");
  if(!host)return;
  const parts=[["ئېلان بالدىقى","#announcementCard",true],["باش بەت رەسىملىرى","#heroAdminCard",false],["بىز ھەققىدە","#aboutAdminCard",false],["دۇكان ۋاقتى","#shopHoursCard",false],["ئەپ چۈشۈرۈش بالدىقى","#appBannerCard",false]];
  parts.forEach(([title,sel,open])=>{
    const node=$(sel);
    if(!node||node.closest("details.kn-fold"))return;
    const d=fold(title,node,open);
    if(d)host.appendChild(d);
  });
  // the About card is added by the homepage-pictures code after it starts; keep it in order when it appears
  if(!siteReady){
    siteReady=true;
    const legacyPanel=document.querySelector('[data-admin-section-panel="storefront"]');
    if(legacyPanel)new MutationObserver(()=>setupSite()).observe(legacyPanel,{childList:true});
    new MutationObserver(()=>{if($("#aboutAdminCard")&&!$("#aboutAdminCard").closest("details.kn-fold"))setupSite()}).observe(document.body,{childList:true,subtree:true});
  }
  const about=$("#aboutAdminCard");
  if(about&&!about.closest("details.kn-fold")){
    const d=fold("بىز ھەققىدە",about,false);
    const hero=$("#heroAdminCard");
    const heroFold=hero&&hero.closest("details.kn-fold");
    if(d){if(heroFold&&heroFold.nextSibling)host.insertBefore(d,heroFold.nextSibling);else host.appendChild(d)}
  }
}
// The free-reading card (upload form, book list and the reading notice) lives under the books screen.
function setupReading(){
  const host=$("#knReadingHost"),card=$("#readingCard");
  if(!host||!card||card.parentNode===host)return;
  card.removeAttribute("data-admin-section-panel");
  card.hidden=false;
  host.appendChild(card);
}
function loadReading(){
  const r=window.KutadguAdminReading;
  if(r&&typeof r.load==="function"){try{r.load()}catch(e){}}
}

let statsStarted=false;
let statsDays=30;
const PRESET_OF={1:"today",7:"last_7",30:"last_30"};
function applyPeriod(days){
  statsDays=days;
  $$("[data-kn-period]").forEach(b=>{
    const on=Number(b.getAttribute("data-kn-period"))===days;
    b.classList.toggle("is-on",on);
    b.setAttribute("aria-pressed",on?"true":"false");
  });
  const preset=$("#analyticsActivityPreset");
  if(preset&&preset.value!==PRESET_OF[days])preset.value=PRESET_OF[days];
  const sort=$("#analyticsActivitySort");
  if(sort)sort.value="count_desc";
  const range=$("#analyticsRange");
  if(range){
    range.value=String(days);
    range.dispatchEvent(new Event("change",{bubbles:true}));
  }
}
function setupStats(){
  const host=$("#knStatsHost");
  const card=$("#analyticsManagement");
  if(!host||!card)return;
  if(card.parentNode!==host)host.appendChild(card);
  const labels={analyticsVisitorsPeriod:"زىيارەت قېتىمى",analyticsBookViews:"كىتاب كۆرۈلدى",analyticsCartAdds:"سېۋەتكە قوشۇلدى",analyticsWhatsapp:"WhatsApp ئارقىلىق زاكاز"};
  Object.entries(labels).forEach(([id,text])=>{
    const el=document.getElementById(id);
    const span=el&&el.nextElementSibling;
    if(span)span.textContent=text;
  });
  const act=$("#analyticsActivity");
  if(act&&!$("#knStatLists")){
    const tabs=document.createElement("div");
    tabs.id="knStatLists";
    tabs.className="kn-tabs";
    tabs.innerHTML='<button type="button" class="kn-tab is-on" data-kn-statlist="book_view">ئەڭ كۆپ كۆرۈلگەن كىتابلار</button><button type="button" class="kn-tab" data-kn-statlist="zero_search">تاپالمىغان ئىزدەشلەر</button>';
    act.insertBefore(tabs,act.firstChild);
    tabs.addEventListener("click",e=>{
      const b=e.target.closest("[data-kn-statlist]");
      if(!b)return;
      tabs.querySelectorAll("[data-kn-statlist]").forEach(x=>x.classList.toggle("is-on",x===b));
      const legacy=document.querySelector(`[data-activity-category="${b.getAttribute("data-kn-statlist")}"]`);
      if(legacy)legacy.click();
    });
  }
  $$("[data-kn-period]").forEach(b=>b.addEventListener("click",()=>applyPeriod(Number(b.getAttribute("data-kn-period")))));
  const refresh=$("#knStatsRefresh");
  if(refresh)refresh.addEventListener("click",()=>{const r=$("#reloadAnalytics");if(r)r.click()});
}
function ensureStats(){
  if(statsStarted)return;
  statsStarted=true;
  applyPeriod(statsDays);
}

function setupSettings(){
  const host=$("#knSettingsHost");
  if(!host)return;
  [["تور بەتنى ئاسراش","#maintenanceCard",true],["ئىككى باسقۇچلۇق كىرىش","#mfaCard",false],["كىتاب قوشۇش خادىملىرى","#bookStaffCard",false]].forEach(([t,sel,open])=>{
    const node=$(sel);
    const d=fold(t,node,open);
    if(d)host.appendChild(d);
  });
  const share=$("#cartShareControls"),slot=$("#knShareHost");
  if(share&&slot&&share.parentNode!==slot)slot.appendChild(share);
}

/* ---------- Waiting items: small numbers on the menu (they replace the old bell) ---------- */

function setBadge(name,count){
  $$(`[data-kn-badge="${name}"]`).forEach(el=>{
    const n=Number(count)||0;
    el.hidden=n<=0;
    el.textContent=n>99?"99+":String(n);
  });
}
function bindBadges(){
  // the members menu counts what waits there: book reviews, their replies and reported reading comments
  let approvals=0,reports=0;
  const paint=()=>{setBadge("members",approvals+reports);setBadge("community",reports)};
  document.addEventListener("kutadgu:admin-approval-counts",e=>{
    const d=e.detail;
    setBadge("submissions",d?d.submissions:0);
    setBadge("books",d?d.submissions:0);
    approvals=d?(Number(d.reviews)||0)+(Number(d.replies)||0):0;
    if(!d)reports=0;
    paint();
  });
  document.addEventListener("kutadgu:admin-community-counts",e=>{reports=Number(e.detail&&e.detail.openReports)||0;paint()});
}

function init(){
  keepCoverButtonLabel();
  watchPictureMarks();
  bindBadges();
  bindNavigation();
  bindBooks();
  setupSite();
  setupReading();
  setupStats();
  setupSettings();
  bindBookTools();
  bindOrders();
  bindMembers();
  adoptPanels();
  watchDashboard();
}

if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",init);else init();
})();

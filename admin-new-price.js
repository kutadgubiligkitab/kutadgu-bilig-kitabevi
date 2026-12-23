/*
  admin-new-price.js: the bulk price screen of the new admin (admin-new.html).
  Choose books, preview, save as one batch after the in-page confirmation, and undo a batch.
  Saving and undo go through the database functions apply_book_price_batch and undo_book_price_batch.
*/
(function(){
"use strict";
const Core=window.KutadguPriceBatch;
if(!Core)return;
const $=(s,r)=>(r||document).querySelector(s);
const esc=v=>String(v==null?"":v).replace(/[&<>"']/g,m=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[m]));

const COLOR_LABEL={yes:"رەڭلىك",no:"رەڭلىك ئەمەس"};
const COVER_LABEL={hardcover:"قاتتىق مۇقاۋا",paperback:"يۇمشاق مۇقاۋا"};
const NOT_SET="بەلگىلەنمىگەن";
const PREVIEW_FIRST=30;

const S={
  books:[],loaded:false,loading:false,error:"",
  mode:"filters",
  filters:{source:"",cover:"",color:"",size:"",publisher:"",visibility:""},
  hand:new Set(),handQuery:"",
  direction:"up",percentText:"",fixedText:"",
  showAll:false,
  tab:"change",
  reqKey:"",reqId:"",saving:false,
  history:[],historyLoaded:false,historyError:"",undoing:false
};
let root=null;

function db(){return window.__kutadguAdminDb||null}

async function loadBooks(){
  if(S.loading)return;
  if(Array.isArray(window.__kutadguPriceBooks)){S.books=window.__kutadguPriceBooks.slice();S.loaded=true;render();return}
  const client=db();
  if(!client){S.error="دېتالار تېخى تەييار ئەمەس. بىر ئاز تۇرۇپ قايتا ئاچىڭ.";render();return}
  S.loading=true;S.error="";render();
  try{
    const all=[];
    for(let from=0;;from+=1000){
      const {data,error}=await client.from("books").select("*").order("id",{ascending:true}).range(from,from+999);
      if(error)throw error;
      all.push(...(data||[]));
      if(!data||data.length<1000)break;
    }
    S.books=all;S.loaded=true;
  }catch(e){S.error="كىتابلار يۈكلەنمىدى. تورنى تەكشۈرۈپ قايتا سىناڭ."}
  S.loading=false;render();
}

function selectedBooks(){
  if(S.mode==="hand")return S.books.filter(b=>S.hand.has(String(b.id)));
  return Core.filterBooks(S.books,S.filters);
}
function currentRule(){return Core.parseRule({direction:S.direction,percentText:S.percentText,fixedText:S.fixedText})}

function options(map,labelFor,emptyLabel){
  const items=[...map.entries()].filter(([k])=>k!==Core.EMPTY).sort((a,b)=>b[1]-a[1]||String(a[0]).localeCompare(String(b[0])));
  let html='<option value="">ھەممىسى</option>';
  items.forEach(([k,n])=>{html+=`<option value="${esc(k)}">${esc(labelFor(k))} (${n})</option>`});
  if(map.has(Core.EMPTY))html+=`<option value="${Core.EMPTY}">${esc(emptyLabel||NOT_SET)} (${map.get(Core.EMPTY)})</option>`;
  return html;
}

function filterFields(){
  const f=Core.facetCounts(S.books);
  const color={yes:S.books.filter(b=>b.is_color_print===true).length,no:S.books.filter(b=>b.is_color_print!==true).length};
  const vis={visible:S.books.filter(b=>b.is_active!==false).length,hidden:S.books.filter(b=>b.is_active===false).length};
  const sel=(id,label,inner)=>`<label class="kn-field"><span>${label}</span><select id="${id}">${inner}</select></label>`;
  return `<div class="kn-g2">`+
    sel("knPrSource","تۈر",options(f.source,k=>f.sourceLabel.get(k)||k))+
    sel("knPrCover","مۇقاۋا",options(f.cover,k=>COVER_LABEL[k]||k))+
    sel("knPrColor","بېسىلىشى",`<option value="">ھەممىسى</option><option value="yes">${COLOR_LABEL.yes} (${color.yes})</option><option value="no">${COLOR_LABEL.no} (${color.no})</option>`)+
    sel("knPrSize","چوڭلۇقى",options(f.size,k=>k))+
    sel("knPrPublisher","نەشرىيات",options(f.publisher,k=>k,"نەشرىياتى يوق"))+
    sel("knPrVis","كۆرۈنۈش ھالىتى",`<option value="">ھەممىسى</option><option value="visible">تور بەتتە كۆرۈنىدۇ (${vis.visible})</option><option value="hidden">يوشۇرۇنغان (${vis.hidden})</option>`)+
  `</div>`;
}

function handFields(){
  const key=window.KutadguAdminSuggest&&window.KutadguAdminSuggest.matchKey?window.KutadguAdminSuggest.matchKey:(s=>String(s||"").toLowerCase());
  const needle=key(S.handQuery);
  let list=S.books;
  if(needle)list=list.filter(b=>key(b.title).includes(needle)||key(b.author).includes(needle));
  const shown=list.slice(0,60);
  let rows=shown.map(b=>{
    const on=S.hand.has(String(b.id));
    return `<label class="kn-pr-pick"><input type="checkbox" data-pr-pick="${esc(b.id)}"${on?" checked":""}><span class="kn-pr-pick-t">${esc(b.title||"")}</span><span class="kn-pr-pick-p">${esc(Core.centsText(Core.toCents(b.price)))}</span></label>`;
  }).join("");
  if(!rows)rows='<div class="kn-empty">ھېچ كىتاب تېپىلمىدى</div>';
  const more=list.length>shown.length?`<p class="kn-hint">يەنە ${list.length-shown.length} كىتاب بار. ئىزدەپ ئازايتىڭ.</p>`:"";
  return `<label class="kn-field"><span>كىتاب ئىزدەش</span><input id="knPrSearch" type="search" value="${esc(S.handQuery)}" placeholder="كىتاب نامى ياكى ئاپتور" autocomplete="off"></label>
    <div class="kn-pr-picklist">${rows}</div>${more}`;
}

function previewHtml(books,rule){
  if(!books.length)return '<div class="kn-empty">ھېچ كىتاب تاللانمىدى</div>';
  if(!rule.ok){
    const msg=rule.error==="percent"?"پىرسەنت خاتا. مەسىلەن: 10 ياكى 12,5":rule.error==="fixed"?"سومما خاتا. مەسىلەن: 20 ياكى 12,50":"پىرسەنت ياكى مەلۇم سومما كىرگۈزۈڭ.";
    return `<p class="kn-hint">${msg}</p>`;
  }
  const p=Core.buildPreview(books,rule);
  const parts=[`<p class="kn-pr-sum"><b>${p.count}</b> كىتاب · ئۆزگىرىدىغىنى <b>${p.changed}</b></p>`];
  if(p.blocked.length){
    parts.push(`<div class="kn-pr-block" role="alert"><b>بۇ كىتابلار ئۈچۈن باھا نۆل ياكى نۆلدىن تۆۋەن بولىدۇ. ساقلىغىلى بولمايدۇ:</b><ul>`+
      p.blocked.slice(0,20).map(r=>`<li>${esc(r.title)} — ${esc(Core.centsText(r.oldCents))} ← ${r.newCents==null?"باھا يوق":esc(Core.centsText(r.newCents))}</li>`).join("")+
      (p.blocked.length>20?`<li>يەنە ${p.blocked.length-20} كىتاب</li>`:"")+`</ul></div>`);
  }
  const rows=S.showAll?p.rows:p.rows.slice(0,PREVIEW_FIRST);
  parts.push('<div class="kn-pr-table" role="table">'+rows.map(r=>`<div class="kn-pr-row${r.blocked?" is-bad":""}" role="row"><span class="kn-pr-t">${esc(r.title)}</span><span class="kn-pr-old">${esc(Core.centsText(r.oldCents))}</span><span class="kn-pr-new">${r.newCents==null?"—":esc(Core.centsText(r.newCents))}</span></div>`).join("")+'</div>');
  if(!S.showAll&&p.rows.length>PREVIEW_FIRST)parts.push(`<button type="button" class="kn-btn kn-btn-block" id="knPrMore">ھەممىنى كۆرسىتىش (${p.rows.length})</button>`);
  parts.push(`<button type="button" class="kn-btn kn-btn-primary kn-btn-block" id="knPrSave"${p.canSave&&!S.saving?"":" disabled"}>${S.saving?"ساقلىنىۋاتىدۇ...":"ساقلاش"}</button>`);
  if(!p.canSave&&!p.blocked.length&&p.count&&!p.changed)parts.push('<p class="kn-hint">بۇ ھېسابتا باھا ئۆزگەرمەيدۇ.</p>');
  parts.push('<p class="kn-hint">كونا باھا (ئەسلى باھا) ئۆزگەرمەيدۇ. توپلام باھاسى بىرىكمىلەرنىڭ باھاسى بىلەن ئاپتوماتىك ئۆزگىرىدۇ.</p>');
  return parts.join("");
}


function scopeText(){
  if(S.mode==="hand")return "ئۆزەم تاللىغان كىتابلار";
  const f=S.filters,bits=[];
  const fac=Core.facetCounts(S.books);
  if(f.source)bits.push(fac.sourceLabel.get(f.source)||f.source);
  if(f.cover)bits.push(f.cover===Core.EMPTY?NOT_SET:(COVER_LABEL[f.cover]||f.cover));
  if(f.color)bits.push(COLOR_LABEL[f.color]);
  if(f.size)bits.push(f.size===Core.EMPTY?NOT_SET:f.size);
  if(f.publisher)bits.push(f.publisher===Core.EMPTY?"نەشرىياتى يوق":f.publisher);
  if(f.visibility)bits.push(f.visibility==="hidden"?"يوشۇرۇنغان":"كۆرۈنىدىغان");
  return bits.length?bits.join("، "):"بارلىق كىتابلار";
}
function uuid(){
  if(window.crypto&&crypto.randomUUID)return crypto.randomUUID();
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g,c=>{const r=Math.random()*16|0;return (c==="x"?r:(r&3|8)).toString(16)});
}
async function rpc(name,args){
  if(typeof window.__kutadguPriceRpc==="function")return window.__kutadguPriceRpc(name,args);
  const client=db();
  if(!client)throw new Error("NO_CLIENT");
  const {data,error}=await client.rpc(name,args);
  if(error)throw error;
  return data;
}
function errText(e){
  const m=String((e&&(e.message||e.details))||e||"");
  if(m.includes("PRICE_CHANGED"))return "بەزى كىتابلارنىڭ باھاسى باشقا يەردە ئۆزگىرىپ بولغان. ھېچ نەرسە ساقلانمىدى. كىتابلار يېڭىلاندى، قايتا ئالدىن كۆرۈڭ.";
  if(m.includes("NON_POSITIVE_PRICE"))return "بەزى كىتابلارنىڭ باھاسى نۆل ياكى نۆلدىن تۆۋەن بولۇپ قالىدۇ. ھېچ نەرسە ساقلانمىدى.";
  if(m.includes("RULE_MISMATCH"))return "ھېسابلاش نەتىجىسى ماس كەلمىدى. ھېچ نەرسە ساقلانمىدى. بەتنى يېڭىلاپ قايتا سىناڭ.";
  if(m.includes("ALREADY_UNDONE"))return "بۇ ئۆزگەرتىش ئاللىبۇرۇن قايتۇرۇلغان.";
  if(m.includes("NOTHING_RESTORABLE"))return "بۇ ئۆزگەرتىشتىن كېيىن كىتابلارنىڭ باھاسى يەنە ئۆزگەرگەن، شۇڭا قايتۇرۇلمىدى.";
  if(m.includes("BATCH_NOT_FOUND"))return "بۇ ئۆزگەرتىش تېپىلمىدى.";
  if(m.includes("Admin permission")||m.includes("42501"))return "بۇ ئىشنى قىلىش ئىجازىتىڭىز يوق. قايتا كىرىپ سىناڭ.";
  return "ساقلانمىدى. ھېچ باھا ئۆزگەرمىدى. تورنى تەكشۈرۈپ قايتا سىناڭ.";
}
function dateText(v){
  const d=new Date(v);
  return isNaN(d)?"":d.toLocaleString("tr-TR",{day:"2-digit",month:"2-digit",year:"numeric",hour:"2-digit",minute:"2-digit"});
}

async function save(){
  if(S.saving)return;
  const ui=window.KnUi;
  const books=selectedBooks();
  const rule=currentRule();
  if(!rule.ok||!books.length)return;
  const preview=Core.buildPreview(books,rule);
  if(!preview.canSave)return;
  const text=Core.ruleText(rule,scopeText());
  const n=preview.changed;
  const rows=preview.rows.filter(r=>r.newCents!==r.oldCents);
  const dlg={
    title:`${n} كىتابنىڭ باھاسى ئۆزگىرىدۇ`,
    text:`${text}\nساقلىغاندىن كېيىن "ئالدىنقى ئۆزگەرتىشلەر" بەتتىن قايتۇرالايسىز.`,
    actions:[{label:"ساقلاش",value:true,kind:"primary"},{label:"بىكار قىلىش",value:false}],
    cancelValue:false
  };
  if(Core.needsTypedCount(n))dlg.input={label:`جەزملەش ئۈچۈن كىتاب سانىنى (${n}) يېزىڭ`,expect:n};
  const yes=ui?await ui.openDialog(dlg):false;
  if(yes!==true)return;
  // the same request id is kept for the same choice, so a retry after a lost answer cannot save twice
  const items=Core.buildItems({rows});
  const rulePayload=Core.buildRulePayload(rule,text);
  const key=JSON.stringify([rulePayload,items]);
  if(S.reqKey!==key){S.reqKey=key;S.reqId=uuid()}
  S.saving=true;renderLive();
  try{
    const res=await rpc("apply_book_price_batch",{p_request_id:S.reqId,p_rule:rulePayload,p_items:items});
    S.reqKey="";S.reqId="";
    S.saving=false;
    S.percentText="";S.fixedText="";S.hand=new Set();S.historyLoaded=false;
    S.loaded=false;
    const count=(res&&res.book_count)||items.length;
    await ui.showMessage(`${count} كىتابنىڭ باھاسى ساقلاندى.`);
    S.tab="history";
    render();
    loadBooks();
    loadHistory();
  }catch(e){
    S.saving=false;
    const msg=String((e&&e.message)||"");
    if(msg.includes("PRICE_CHANGED")||msg.includes("RULE_MISMATCH")||msg.includes("NON_POSITIVE")){S.reqKey="";S.reqId=""}
    renderLive();
    await ui.showMessage(errText(e));
    if(msg.includes("PRICE_CHANGED")){S.loaded=false;loadBooks()}
  }
}

async function loadHistory(){
  S.historyError="";
  try{
    if(typeof window.__kutadguPriceHistory==="function")S.history=await window.__kutadguPriceHistory();
    else{
      const client=db();
      if(!client)throw new Error("NO_CLIENT");
      const {data,error}=await client.from("book_price_batches").select("id,created_at,rule_text,book_count,status,undone_at,undo_skipped").order("created_at",{ascending:false}).limit(40);
      if(error)throw error;
      S.history=data||[];
    }
    S.historyLoaded=true;
  }catch(e){S.historyError="تارىخ يۈكلەنمىدى. قايتا سىناڭ."}
  render();
}

function historyHtml(){
  if(S.historyError)return `<div class="kn-empty">${esc(S.historyError)}</div><button type="button" class="kn-btn kn-btn-block" id="knPrHistRetry">قايتا سىناش</button>`;
  if(!S.historyLoaded)return '<div class="kn-empty">يۈكلىنىۋاتىدۇ...</div>';
  if(!S.history.length)return '<div class="kn-empty">ئۆزگەرتىش تارىخى يوق</div>';
  return S.history.map(h=>{
    const undone=h.status==="undone";
    return `<section class="kn-card kn-pr-batch${undone?" is-undone":""}">
      <div class="kn-pr-batch-t">${esc(h.rule_text||"")}</div>
      <div class="kn-hint">${esc(dateText(h.created_at))} · ${esc(h.book_count)} كىتاب</div>
      ${undone?`<div class="kn-pr-status">قايتۇرۇلغان${h.undo_skipped?` · ${esc(h.undo_skipped)} كىتاب قالدى`:""}</div>`
        :`<button type="button" class="kn-btn kn-btn-block" data-pr-undo="${esc(h.id)}" data-pr-undo-n="${esc(h.book_count)}"${S.undoing?" disabled":""}>كونا باھاغا قايتۇرۇش</button>`}
    </section>`;
  }).join("");
}

async function undo(id,n){
  if(S.undoing)return;
  const ui=window.KnUi;
  const yes=await ui.openDialog({
    title:"كونا باھاغا قايتۇرامسىز؟",
    text:`${n} كىتابنىڭ باھاسى ئۆزگىرىشتىن ئىلگىرىكى ھالىتىگە قايتىدۇ. بۇ ئارىلىقتا باھاسى يەنە ئۆزگەرگەن كىتابلارغا تېگىلمەيدۇ.`,
    actions:[{label:"قايتۇرۇش",value:true,kind:"danger"},{label:"بىكار قىلىش",value:false}],
    cancelValue:false
  });
  if(yes!==true)return;
  S.undoing=true;render();
  try{
    const res=await rpc("undo_book_price_batch",{p_batch_id:id});
    S.undoing=false;
    const skipped=res&&Array.isArray(res.skipped)?res.skipped.length:0;
    const restored=res&&res.restored!=null?res.restored:n;
    await ui.showMessage(`${restored} كىتابنىڭ باھاسى قايتۇرۇلدى.`+(skipped?` ${skipped} كىتابنىڭ باھاسى كېيىن يەنە ئۆزگەرگەنلىكى ئۈچۈن تېگىلمىدى.`:""));
    S.loaded=false;
    await loadHistory();
    loadBooks();
  }catch(e){
    S.undoing=false;render();
    await ui.showMessage(errText(e));
    loadHistory();
  }
}

function render(){
  if(!root)return;
  const body=$("#knPrBody",root);
  if(!body)return;
  root.querySelectorAll("[data-pr-tab]").forEach(b=>b.classList.toggle("is-on",b.dataset.prTab===S.tab));
  const safe=$(".kn-pr-safe",root);
  if(safe)safe.hidden=S.tab!=="change";
  if(S.tab==="history"){body.innerHTML=historyHtml();return}
  if(S.loading||(!S.loaded&&!S.error)){body.innerHTML='<div class="kn-empty">كىتابلار يۈكلىنىۋاتىدۇ...</div>';return}
  if(S.error){body.innerHTML=`<div class="kn-empty">${esc(S.error)}</div><button type="button" class="kn-btn kn-btn-block" id="knPrRetry">قايتا سىناش</button>`;return}
  const active=document.activeElement&&document.activeElement.id;
  const caret=document.activeElement&&document.activeElement.selectionStart;
  const books=selectedBooks();
  const rule=currentRule();
  body.innerHTML=`
  <section class="kn-card">
    <h2>قايسى كىتابلار</h2>
    <div class="kn-seg" role="tablist">
      <button type="button" class="kn-seg-b${S.mode==="filters"?" is-on":""}" data-pr-mode="filters">سۈزۈش بويىچە</button>
      <button type="button" class="kn-seg-b${S.mode==="hand"?" is-on":""}" data-pr-mode="hand">ئۆزەم تاللايمەن</button>
    </div>
    ${S.mode==="filters"?filterFields():handFields()}
    <div class="kn-pr-count" id="knPrCount" aria-live="polite"><b>${books.length}</b> كىتاب تاللاندى</div>
  </section>
  <section class="kn-card">
    <h2>قانچىلىك ئۆزگەرتىمىز</h2>
    <div class="kn-seg">
      <button type="button" class="kn-seg-b${S.direction==="up"?" is-on":""}" data-pr-dir="up">ئۆستۈرۈش</button>
      <button type="button" class="kn-seg-b${S.direction==="down"?" is-on":""}" data-pr-dir="down">تۆۋەنلىتىش</button>
    </div>
    <div class="kn-g2 kn-short">
      <label class="kn-field"><span>پىرسەنت (%)</span><input id="knPrPercent" inputmode="decimal" autocomplete="off" placeholder="مەسىلەن 10" value="${esc(S.percentText)}"></label>
      <label class="kn-field"><span>مەلۇم سومما (₺)</span><input id="knPrFixed" inputmode="decimal" autocomplete="off" placeholder="مەسىلەن 20" value="${esc(S.fixedText)}"></label>
    </div>
    <p class="kn-hint">ئىككىسىنى بىرلا ۋاقىتتا كىرگۈزسىڭىز بولىدۇ. ئىككىسى ئوخشاش يۆنىلىشتە ھېسابلىنىدۇ. نەتىجە ئەڭ يېقىن كۇرۇشقا يۇمىلاقلىنىدۇ.</p>
  </section>
  <section class="kn-card" id="knPrPreview">
    <h2>ئالدىن كۆرۈش</h2>
    ${previewHtml(books,rule)}
  </section>`;
  if(active){
    const el=document.getElementById(active);
    if(el){try{el.focus();if(typeof caret==="number"&&el.setSelectionRange&&el.type!=="search")el.setSelectionRange(caret,caret)}catch(e){}}
  }
  // set the select values after the HTML is in place
  const set=(id,v)=>{const el=document.getElementById(id);if(el)el.value=v};
  set("knPrSource",S.filters.source);set("knPrCover",S.filters.cover);set("knPrColor",S.filters.color);
  set("knPrSize",S.filters.size);set("knPrPublisher",S.filters.publisher);set("knPrVis",S.filters.visibility);
}

// Only the changing numbers are redrawn while typing, so the keyboard stays open.
function renderLive(){
  const books=selectedBooks();
  const c=$("#knPrCount",root);
  if(c)c.innerHTML=`<b>${books.length}</b> كىتاب تاللاندى`;
  const p=$("#knPrPreview",root);
  if(p)p.innerHTML='<h2>ئالدىن كۆرۈش</h2>'+previewHtml(books,currentRule());
}

function onInput(e){
  const t=e.target;
  if(t.id==="knPrPercent"){S.percentText=t.value;S.showAll=false;renderLive()}
  else if(t.id==="knPrFixed"){S.fixedText=t.value;S.showAll=false;renderLive()}
  else if(t.id==="knPrSearch"){S.handQuery=t.value;rerenderHand()}
}
function rerenderHand(){
  // redraw only the pick list, keep the search box
  const tmp=document.createElement("div");
  tmp.innerHTML=handFields();
  const list=$(".kn-pr-picklist",root),newList=tmp.querySelector(".kn-pr-picklist");
  if(list&&newList)list.replaceWith(newList);
  const more=$(".kn-pr-picklist + .kn-hint",root);
  if(more)more.remove();
  const extra=tmp.querySelector(".kn-pr-picklist + .kn-hint");
  const nl=$(".kn-pr-picklist",root);
  if(extra&&nl)nl.after(extra);
}
function onChange(e){
  const t=e.target;
  const map={knPrSource:"source",knPrCover:"cover",knPrColor:"color",knPrSize:"size",knPrPublisher:"publisher",knPrVis:"visibility"};
  if(map[t.id]){S.filters[map[t.id]]=t.value;S.showAll=false;renderLive();return}
  if(t.dataset&&t.dataset.prPick!==undefined){
    const id=String(t.dataset.prPick);
    if(t.checked)S.hand.add(id);else S.hand.delete(id);
    S.showAll=false;renderLive();
  }
}
function onClick(e){
  const t=e.target.closest("button");
  if(!t||t.disabled)return;
  if(t.dataset.prMode){S.mode=t.dataset.prMode;S.showAll=false;render();return}
  if(t.dataset.prDir){S.direction=t.dataset.prDir;S.showAll=false;render();return}
  if(t.id==="knPrMore"){S.showAll=true;renderLive();return}
  if(t.id==="knPrRetry"){S.error="";loadBooks();return}
  if(t.dataset.prTab){S.tab=t.dataset.prTab;render();if(S.tab==="history")loadHistory();return}
  if(t.id==="knPrSave"){save();return}
  if(t.id==="knPrHistRetry"){loadHistory();return}
  if(t.dataset.prUndo){undo(t.dataset.prUndo,t.dataset.prUndoN);return}
}

function build(){
  root=document.createElement("div");
  root.id="knPrice";
  root.className="kn-editor kn-price";
  root.hidden=true;
  root.innerHTML=`<div class="kn-editor-card" role="dialog" aria-modal="false" aria-labelledby="knPrTitle">
    <header class="kn-top">
      <button id="knPrBack" type="button" class="kn-icon-btn kn-back" aria-label="قايتىش"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg></button>
      <h2 id="knPrTitle">باھا ئۆزگەرتىش</h2>
    </header>
    <div class="kn-editor-body">
      <div class="kn-seg kn-pr-tabs" role="tablist"><button type="button" class="kn-seg-b is-on" data-pr-tab="change">باھا ئۆزگەرتىش</button><button type="button" class="kn-seg-b" data-pr-tab="history">ئالدىنقى ئۆزگەرتىشلەر</button></div>
      <p class="kn-hint kn-pr-safe">ساقلاشتىن ئىلگىرى ئالدىن كۆرۈشنى تەكشۈرۈڭ. ساقلاشتىن ئىلگىرى سوراق چىقىدۇ.</p>
      <div id="knPrBody"></div>
    </div>
  </div>`;
  document.body.appendChild(root);
  $("#knPrBack",root).addEventListener("click",close);
  root.addEventListener("input",onInput);
  root.addEventListener("change",onChange);
  root.addEventListener("click",onClick);
  document.addEventListener("keydown",e=>{
    if(e.key==="Escape"&&root&&!root.hidden){
      const dlg=document.getElementById("knDialog");
      if(dlg&&!dlg.hidden)return;
      close();
    }
  });
}

function open(opts){
  if(!root)build();
  S.showAll=false;S.tab="change";
  const ids=opts&&Array.isArray(opts.ids)?opts.ids:null;
  if(ids&&ids.length){S.mode="hand";S.hand=new Set(ids.map(String))}
  root.hidden=false;
  document.body.classList.add("kn-price-open");
  render();
  if(!S.loaded)loadBooks();
  const body=root.querySelector(".kn-editor-body");
  if(body)body.scrollTop=0;
  root.scrollTop=0;
}
function close(){
  if(root)root.hidden=true;
  document.body.classList.remove("kn-price-open");
}

window.KnPrice={open,close,state:S};

function bind(){
  const btn=document.getElementById("knPriceBtn");
  if(btn)btn.addEventListener("click",()=>open());
}
if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",bind);else bind();
})();

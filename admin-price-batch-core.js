/*
  Pure helpers for the new admin's bulk price screen (no page, no network).
  Money is handled in whole kuruş (integers) so a result never has a floating-point error.
  newCents() is the same formula as the database function book_price_batch_new_cents():
    new = round_half_up( old * (100 +/- percent) / 100 +/- fixed )
  The percent is kept in basis points (1% = 100) and the fixed amount in kuruş.
*/
(function(root){
"use strict";

// "12", "12,5", "12.50" -> units at scale 2 (12 -> 1200). No floats. Returns {ok,units} or {ok:false}.
function parseDecimalUnits(raw,maxUnits){
  const s=String(raw==null?"":raw).trim().replace(/\s+/g,"").replace(",",".");
  if(!s)return {ok:true,units:0,empty:true};
  if(!/^\d{1,9}(\.\d{1,2})?$/.test(s))return {ok:false};
  const [whole,frac=""]=s.split(".");
  const units=Number(whole)*100+Number((frac+"00").slice(0,2));
  if(maxUnits!=null&&units>maxUnits)return {ok:false};
  return {ok:true,units};
}

function toCents(price){
  if(price===null||price===undefined||price==="")return null;
  const n=Number(price);
  if(!Number.isFinite(n))return null;
  return Math.round(n*100);
}

function newCents(oldCents,direction,percentBp,fixedCents){
  const up=direction==="up";
  const base=oldCents*(10000+(up?percentBp:-percentBp))+(up?fixedCents:-fixedCents)*10000;
  // round half up on a non-negative number; a negative result is reported as such
  return base>=0?Math.floor((base+5000)/10000):-Math.floor((-base+5000)/10000);
}

function centsText(cents){
  if(cents===null||cents===undefined||!Number.isFinite(cents))return "—";
  const neg=cents<0;
  const abs=Math.abs(cents);
  const whole=Math.floor(abs/100);
  const frac=String(abs%100).padStart(2,"0");
  const grouped=String(whole).replace(/\B(?=(\d{3})+(?!\d))/g,".");
  return (neg?"-":"")+grouped+","+frac+" ₺";
}

// Rule from the form: {direction, percentText, fixedText}
function parseRule(input){
  const direction=input&&input.direction==="down"?"down":"up";
  const pct=parseDecimalUnits(input&&input.percentText,100000);
  const fixed=parseDecimalUnits(input&&input.fixedText,100000000);
  if(!pct.ok)return {ok:false,error:"percent"};
  if(!fixed.ok)return {ok:false,error:"fixed"};
  if(pct.units===0&&fixed.units===0)return {ok:false,error:"empty"};
  return {ok:true,direction,percentBp:pct.units,fixedCents:fixed.units,
    percent:pct.units/100,fixed:fixed.units/100};
}

// Same wording the database stores for the batch.
function ruleText(rule,scopeText){
  const sign=rule.direction==="down"?"-":"+";
  const parts=[];
  if(rule.percentBp)parts.push(sign+(rule.percentBp/100).toString().replace(".",",")+" %");
  if(rule.fixedCents)parts.push(sign+(rule.fixedCents/100).toFixed(2).replace(".",",")+" ₺");
  return parts.join(" ")+(scopeText?" — "+scopeText:"");
}

// ---- who is included ----
function splitPublishers(value){
  return String(value==null?"":value).split(/[،,]/).map(s=>s.replace(/[\u200b-\u200f\u202a-\u202e\u2060\ufeff]/g,"").replace(/\s+/g," ").trim()).filter(Boolean);
}
function samePublisher(a,b){
  return String(a).replace(/\s+/g," ").trim()===String(b).replace(/\s+/g," ").trim();
}
function isHidden(book){return book&&book.is_active===false}

const EMPTY="__empty__";

// filters: {source, cover, color, size, publisher, visibility}; "" means "do not filter".
function matchesFilters(book,f){
  if(!book)return false;
  const flt=f||{};
  if(flt.source&&String(book.source||"")!==flt.source)return false;
  if(flt.cover){
    const v=String(book.cover_type||"");
    if(flt.cover===EMPTY?v!=="":v!==flt.cover)return false;
  }
  if(flt.color){
    const on=book.is_color_print===true;
    if(flt.color==="yes"&&!on)return false;
    if(flt.color==="no"&&on)return false;
  }
  if(flt.size){
    const v=String(book.book_size||"");
    if(flt.size===EMPTY?v!=="":v!==flt.size)return false;
  }
  if(flt.publisher){
    if(flt.publisher===EMPTY){if(splitPublishers(book.publisher).length)return false}
    else if(!splitPublishers(book.publisher).some(p=>samePublisher(p,flt.publisher)))return false;
  }
  if(flt.visibility==="visible"&&isHidden(book))return false;
  if(flt.visibility==="hidden"&&!isHidden(book))return false;
  return true;
}

function filterBooks(books,f){return (Array.isArray(books)?books:[]).filter(b=>matchesFilters(b,f))}

// Distinct values with the number of books, for the filter choices.
function facetCounts(books){
  const out={source:new Map(),cover:new Map(),size:new Map(),publisher:new Map(),sourceLabel:new Map()};
  const bump=(m,k)=>m.set(k,(m.get(k)||0)+1);
  const labelVotes=new Map();
  (Array.isArray(books)?books:[]).forEach(b=>{
    if(b.source){
      bump(out.source,String(b.source));
      const lab=String(b.category||"").trim();
      if(lab){const key=b.source+"\u0000"+lab;labelVotes.set(key,(labelVotes.get(key)||0)+1)}
    }
    bump(out.cover,String(b.cover_type||"")||EMPTY);
    bump(out.size,String(b.book_size||"")||EMPTY);
    const pubs=splitPublishers(b.publisher);
    if(!pubs.length)bump(out.publisher,EMPTY);
    pubs.forEach(p=>bump(out.publisher,p));
  });
  const best=new Map();
  labelVotes.forEach((n,key)=>{
    const [src,lab]=key.split("\u0000");
    const cur=best.get(src);
    if(!cur||n>cur.n)best.set(src,{lab,n});
  });
  best.forEach((v,src)=>out.sourceLabel.set(src,v.lab));
  return out;
}

// rows: one per matched book. blocked = would become zero or negative (or has no valid price).
function buildPreview(books,rule){
  const rows=[];
  const blocked=[];
  (Array.isArray(books)?books:[]).forEach(book=>{
    const oldC=toCents(book.price);
    if(oldC===null||oldC<=0){
      const row={id:book.id,title:book.title||"",oldCents:oldC,newCents:null,blocked:true,reason:"no_price"};
      rows.push(row);blocked.push(row);return;
    }
    const nc=newCents(oldC,rule.direction,rule.percentBp,rule.fixedCents);
    const row={id:book.id,title:book.title||"",oldCents:oldC,newCents:nc,blocked:nc<=0,reason:nc<=0?"not_positive":""};
    rows.push(row);
    if(row.blocked)blocked.push(row);
  });
  const changed=rows.filter(r=>!r.blocked&&r.newCents!==r.oldCents);
  return {rows,blocked,count:rows.length,unchanged:rows.filter(r=>!r.blocked&&r.newCents===r.oldCents).length,changed:changed.length,
    canSave:rows.length>0&&!blocked.length&&changed.length>0};
}

// What is sent to the database function: numbers with two decimals, built from whole kuruş.
function centsToNumber(c){return Number((c/100).toFixed(2))}
function buildItems(preview){
  return preview.rows.map(r=>({book_id:r.id,old_price:centsToNumber(r.oldCents),new_price:centsToNumber(r.newCents)}));
}
function buildRulePayload(rule,text){
  return {direction:rule.direction,percent:rule.percent,fixed:rule.fixed,text:String(text||"")};
}
// Same digits in Uyghur/Arabic/Latin forms, for the typed count box.
function normalizeDigits(v){
  return String(v==null?"":v).replace(/[\u0660-\u0669]/g,d=>String(d.charCodeAt(0)-0x660)).replace(/[\u06f0-\u06f9]/g,d=>String(d.charCodeAt(0)-0x6f0)).trim();
}
const COUNT_CONFIRM_ABOVE=20;
function needsTypedCount(n){return n>COUNT_CONFIRM_ABOVE}

const api={centsToNumber,buildItems,buildRulePayload,normalizeDigits,COUNT_CONFIRM_ABOVE,needsTypedCount,EMPTY,parseDecimalUnits,toCents,newCents,centsText,parseRule,ruleText,splitPublishers,matchesFilters,filterBooks,facetCounts,buildPreview};
if(typeof module!=="undefined"&&module.exports)module.exports=api;
root.KutadguPriceBatch=api;
})(typeof window!=="undefined"?window:typeof globalThis!=="undefined"?globalThis:{});

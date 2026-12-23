(function(root){
"use strict";

const BIB_OPTIONAL_COLS=["translator","publisher","publish_year","pages"];
const COVER_SIZE_OPTIONAL_COLS=["cover_type","book_size"];
const COVER_TYPE_VALUES=["hardcover","paperback","other"];
const BOOK_SIZE_VALUES=["A4","A5","B5","other"];
const COVER_TYPE_LABELS={hardcover:"قاتتىق مۇقاۋىلىق",paperback:"يۇمشاق مۇقاۋىلىق",other:"باشقا"};
const BOOK_SIZE_LABELS={A4:"A4",A5:"A5",B5:"B5",other:"باشقا"};

function schemaOptional(spec,col){
  const optional=(spec&&spec.optionalColumns)||{};
  return optional[col]!==false;
}

function parsePublishYear(value){
  const raw=String(value??"").trim();
  if(!raw)return {ok:true,value:null,empty:true};
  if(!/^\d+$/.test(raw))return {ok:false,error:"نەشر يىلى پۈتۈن سان بولسۇن"};
  const n=Number(raw);
  if(!Number.isInteger(n)||n<1000||n>2100){
    return {ok:false,error:"نەشر يىلى 1000–2100 ئارىسىدا بولسۇن"};
  }
  return {ok:true,value:n,empty:false};
}

function parsePages(value){
  const raw=String(value??"").trim();
  if(!raw)return {ok:true,value:null,empty:true};
  if(!/^\d+$/.test(raw))return {ok:false,error:"بەت سانى پۈتۈن سان بولسۇن"};
  const n=Number(raw);
  if(!Number.isInteger(n)||n<1)return {ok:false,error:"بەت سانى 1 ياكى ئۇنىڭدىن چوڭ بولسۇن"};
  return {ok:true,value:n,empty:false};
}

function normalizeIsbnDigits(value){
  return String(value??"").trim().replace(/[\s-]+/g,"").replace(/[^0-9Xx]/g,"").toUpperCase();
}

/* The same book can be written with its old 10-digit ISBN or its 13-digit one.
   Matching only: stored numbers are never rewritten. A number with a wrong
   check digit has no second form. Only 978 numbers have a 10-digit form. */
function isbnCheck13(core){
  let sum=0;
  for(let i=0;i<12;i++)sum+=Number(core[i])*(i%2?3:1);
  return String((10-sum%10)%10);
}
function isbnCheck10(core){
  let sum=0;
  for(let i=0;i<9;i++)sum+=Number(core[i])*(10-i);
  const check=(11-sum%11)%11;
  return check===10?"X":String(check);
}
function isbnForms(value){
  const digits=normalizeIsbnDigits(value);
  if(!digits)return [];
  if(/^\d{9}[\dX]$/.test(digits)&&isbnCheck10(digits)===digits[9]){
    const core="978"+digits.slice(0,9);
    return [digits,core+isbnCheck13(core)];
  }
  if(/^978\d{10}$/.test(digits)&&isbnCheck13(digits)===digits[12]){
    const core=digits.slice(3,12);
    return [digits,core+isbnCheck10(core)];
  }
  return [digits];
}
/* one key for both forms, for duplicate maps */
function isbnMatchKey(value){
  const forms=isbnForms(value);
  return forms.find(form=>form.length===13)||forms[0]||"";
}
/* true when the two numbers name the same book */
function sameIsbn(a,b){
  const key=isbnMatchKey(a);
  return !!key&&key===isbnMatchKey(b);
}

function storefrontSearchColumns(spec){
  const cols=["title","author","category"];
  if(schemaOptional(spec,"translator"))cols.push("translator");
  if(schemaOptional(spec,"publisher"))cols.push("publisher");
  if(schemaOptional(spec,"isbn"))cols.push("isbn");
  return cols;
}

function adminSearchColumns(present){
  const has=col=>present&&typeof present.has==="function"?present.has(col):!!(present&&present[col]);
  const cols=["title","author"];
  if(has("translator"))cols.push("translator");
  if(has("publisher"))cols.push("publisher");
  return cols;
}

function staticSearchHaystack(book){
  const isbn=normalizeIsbnDigits(book&&(book.isbn||book.ISBN));
  return [
    book&&book.title,
    book&&book.author,
    book&&book.translator,
    book&&book.publisher,
    book&&book.category,
    book&&book.isbn,
    isbn
  ].filter(Boolean).join(" ");
}

const INTERIOR_PRINT_VALUES=["color","bw"];
const INTERIOR_PRINT_LABELS={color:"رەڭلىك",bw:"رەڭسىز"};

function normalizeInteriorPrintType(value){
  if(value==null)return null;
  const s=String(value).trim();
  if(!s)return null;
  const key=s.toLowerCase().replace(/[\s_-]+/g,"");
  if(key==="color"||key==="colour")return "color";
  if(key==="bw"||key==="blackandwhite"||key==="blackwhite")return "bw";
  return null;
}

function interiorPrintTypeLabel(value){
  const n=normalizeInteriorPrintType(value);
  return n?INTERIOR_PRINT_LABELS[n]:"";
}

function resolveInteriorPrintType(book){
  const n=normalizeInteriorPrintType(book&&(book.interiorPrintType??book.interior_print_type));
  if(n)return n;
  if(book&&(book.isColorPrint===true||book.is_color_print===true))return "color";
  return null;
}

function interiorPrintDetailValue(book){
  return interiorPrintTypeLabel(resolveInteriorPrintType(book));
}

function normalizeCoverType(value){
  if(value==null)return null;
  const s=String(value).trim();
  if(!s)return null;
  const key=s.toLowerCase().replace(/[\s_-]+/g,"");
  if(key==="hardcover"||key==="hard"||key==="hardback")return "hardcover";
  if(key==="paperback"||key==="softcover"||key==="soft")return "paperback";
  if(key==="other")return "other";
  return null;
}

function normalizeBookSize(value){
  if(value==null)return null;
  const s=String(value).trim();
  if(!s)return null;
  const u=s.toUpperCase();
  if(u==="A4"||u==="A5"||u==="B5")return u;
  if(s.toLowerCase()==="other")return "other";
  return null;
}

function coverTypeLabel(value){
  const n=normalizeCoverType(value);
  return n?COVER_TYPE_LABELS[n]:"";
}

function bookSizeLabel(value){
  const n=normalizeBookSize(value);
  return n?BOOK_SIZE_LABELS[n]:"";
}

function detailMetaVisible(value){
  if(value===null||value===undefined)return false;
  const s=String(value).trim();
  if(!s)return false;
  if(/^(undefined|null|unknown)$/i.test(s))return false;
  return true;
}

function canonicalOptionalForSave(selectValue,previous,isEdit,normalize){
  const fn=typeof normalize==="function"?normalize:function(){return null};
  const n=fn(selectValue);
  if(n)return {include:true,value:n};
  const prev=previous==null?"":String(previous);
  if(isEdit&&prev.trim()&&!fn(prev))return {include:false};
  return {include:true,value:null};
}

function missingColumnsFromError(error){
  const msg=String(error&&error.message||error||"");
  const code=error&&error.code;
  const hit=code==="42703"||code==="PGRST204"||/does not exist/i.test(msg)||/schema cache/i.test(msg);
  if(!hit)return [];
  const found=BIB_OPTIONAL_COLS.filter(col=>new RegExp(`\\b${col}\\b`,"i").test(msg));
  if(found.length)return found;
  if(COVER_SIZE_OPTIONAL_COLS.some(col=>new RegExp(`\\b${col}\\b`,"i").test(msg)))return [];
  return BIB_OPTIONAL_COLS.slice();
}

function missingCoverSizeColumnsFromError(error){
  const msg=String(error&&error.message||error||"");
  const code=error&&error.code;
  const hit=code==="42703"||code==="PGRST204"||/does not exist/i.test(msg)||/schema cache/i.test(msg);
  if(!hit)return [];
  return COVER_SIZE_OPTIONAL_COLS.filter(col=>new RegExp(`\\b${col}\\b`,"i").test(msg));
}

function disableOptionalColumns(spec,cols){
  const next=spec&&typeof spec==="object"?spec:{optionalColumns:{}};
  next.optionalColumns=Object.assign({},next.optionalColumns||{});
  (cols||[]).forEach(col=>{next.optionalColumns[col]=false});
  return next;
}

function qualityIgnoresOptionalBibliography(){
  return true;
}

const api={
  BIB_OPTIONAL_COLS,
  COVER_SIZE_OPTIONAL_COLS,
  COVER_TYPE_VALUES,
  BOOK_SIZE_VALUES,
  COVER_TYPE_LABELS,
  BOOK_SIZE_LABELS,
  INTERIOR_PRINT_VALUES,
  INTERIOR_PRINT_LABELS,
  schemaOptional,
  parsePublishYear,
  parsePages,
  normalizeCoverType,
  normalizeBookSize,
  normalizeInteriorPrintType,
  coverTypeLabel,
  bookSizeLabel,
  interiorPrintTypeLabel,
  resolveInteriorPrintType,
  interiorPrintDetailValue,
  detailMetaVisible,
  canonicalOptionalForSave,
  normalizeIsbnDigits,
  isbnForms,
  isbnMatchKey,
  sameIsbn,
  storefrontSearchColumns,
  adminSearchColumns,
  staticSearchHaystack,
  missingColumnsFromError,
  missingCoverSizeColumnsFromError,
  disableOptionalColumns,
  qualityIgnoresOptionalBibliography
};
if(typeof module!=="undefined"&&module.exports)module.exports=api;
root.KutadguBibliography=api;
})(typeof window!=="undefined"?window:typeof globalThis!=="undefined"?globalThis:{});

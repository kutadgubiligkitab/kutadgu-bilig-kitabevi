/*
  admin-new-sets-core.js: the rules of the multi-volume book screen, without any page code.
   - which fields are shared by all volumes and which volume has its own value
   - how volume titles and labels follow the set title and the order
   - what is sent to admin_save_book_set: for a saved book only the fields that changed
*/
(function(root,factory){
  const api=factory();
  if(typeof module!=="undefined"&&module.exports)module.exports=api;
  else root.KnSetCore=api;
})(typeof self!=="undefined"?self:this,function(){
"use strict";

// shared fields that are columns of books, in the order they appear on the screen
const BOOK_FIELDS=["source","publish_year","cover_type","book_size","interior_print_type","description","is_recommended","is_new"];
// shared fields written through the author / translator / publisher links
const CREDIT_FIELDS=["authors","translators","publisher"];
const SHARED_FIELDS=CREDIT_FIELDS.concat(BOOK_FIELDS);

const latin=v=>String(v==null?"":v)
  .replace(/[\u0660-\u0669]/g,d=>String(d.charCodeAt(0)-0x660))
  .replace(/[\u06f0-\u06f9]/g,d=>String(d.charCodeAt(0)-0x6f0));
const trim=v=>String(v==null?"":v).trim();

function money(v){
  const s=latin(v).replace(/[\u066b\u060c,]/g,".").replace(/\s/g,"");
  if(!/^\d{1,9}(\.\d{0,2})?$/.test(s))return null;
  return Math.round(Number(s)*100)/100;
}
function whole(v){
  const s=latin(v).replace(/\s/g,"");
  return /^\d{1,7}$/.test(s)?Number(s):null;
}
function isbnDigits(v){return latin(v).replace(/[^0-9Xx]/g,"").toUpperCase()}

function cleanNames(list){
  const out=[];
  (list||[]).forEach(n=>{const s=trim(n).normalize("NFC");if(s&&!out.includes(s))out.push(s)});
  return out;
}
function same(a,b){return JSON.stringify(a==null?null:a)===JSON.stringify(b==null?null:b)}

/* ---------- titles and labels ---------- */

const SUFFIX=/^(\s*[.\-]?\s*(?:قىسىم|كىتاب)?\s*\)?)$/;

// "{t} {n}. قىسىم" for a title that carries its volume number, "" for a title of its own
function titleTemplate(title,setTitle,position){
  const text=trim(title);
  const m=/^([\s\S]*?)(\d+)([^\d]*)$/.exec(text);
  if(!m||Number(m[2])!==Number(position)||!SUFFIX.test(m[3]))return "";
  const set=trim(setTitle);
  const head=set&&m[1].includes(set)?m[1].replace(set,"{t}"):m[1];
  return head+"{n}"+m[3];
}
function labelTemplate(label,position){
  const text=trim(label);
  if(!text)return "{n}-قىسىم";
  const re=new RegExp("(^|\\D)"+Number(position)+"(?!\\d)");
  return re.test(text)?text.replace(re,"$1{n}"):"";
}
function fill(template,setTitle,position){
  return String(template).replace("{t}",()=>trim(setTitle)).replace("{n}",()=>String(position));
}
const NEW_TITLE="{t} {n}. قىسىم";
// the style a new volume of a saved set should use
function setTemplate(volumes){
  for(let i=volumes.length-1;i>=0;i--){
    const t=volumes[i].titleTemplate;
    if(t&&t.includes("{t}"))return t;
  }
  return NEW_TITLE;
}

function volumeTitle(volume,setTitle,position){
  if(trim(volume.customTitle))return trim(volume.customTitle);
  if(volume.titleTemplate)return fill(volume.titleTemplate,setTitle,position).slice(0,500);
  if(volume.fixedTitle)return volume.fixedTitle;
  return fill(NEW_TITLE,setTitle,position).slice(0,500);
}
function volumeLabel(volume,position){
  if(volume.labelTemplate)return fill(volume.labelTemplate,"",position);
  return volume.fixedLabel||position+"-قىسىم";
}

/* ---------- shared values ---------- */

function emptyShared(){
  return {title:"",authors:[],translators:[],publisher:"",source:"",publish_year:"",cover_type:"",
    book_size:"",interior_print_type:"",description:"",is_recommended:false,is_new:false};
}
function has(volume,key){return Object.prototype.hasOwnProperty.call(volume.over,key)}
function effective(volume,shared,key){return has(volume,key)?volume.over[key]:shared[key]}

// the fields of one saved book in the shape the screen uses
function bookValues(book,credits){
  const rows=(credits||[]).slice().sort((a,b)=>(a.position||0)-(b.position||0));
  const names=role=>cleanNames(rows.filter(r=>r.role===role).map(r=>r.name));
  const authors=names("author"),translators=names("translator"),publisher=names("publisher");
  return {
    authors:authors.length?authors:cleanNames([book.author]),
    translators:translators.length?translators:cleanNames([book.translator]),
    publisher:publisher[0]||trim(book.publisher),
    source:trim(book.source),
    publish_year:book.publish_year==null?"":String(book.publish_year),
    cover_type:trim(book.cover_type),
    book_size:trim(book.book_size),
    interior_print_type:trim(book.interior_print_type),
    description:trim(book.description),
    is_recommended:!!book.is_recommended,
    is_new:!!book.is_new
  };
}
// the value most volumes share; the first volume wins a tie
function common(values){
  let best=values[0],count=0;
  values.forEach(v=>{
    const n=values.filter(o=>same(o,v)).length;
    if(n>count){best=v;count=n}
  });
  return best;
}
// splits saved books into the shared values and each volume's own values
function splitShared(allValues,setTitle){
  const shared=emptyShared();
  shared.title=trim(setTitle);
  if(!allValues.length)return {shared,overs:[]};
  SHARED_FIELDS.forEach(key=>{shared[key]=common(allValues.map(v=>v[key]))});
  const overs=allValues.map(v=>{
    const over={};
    SHARED_FIELDS.forEach(key=>{if(!same(v[key],shared[key]))over[key]=v[key]});
    return over;
  });
  return {shared,overs};
}

/* ---------- what is sent ---------- */

function columnValue(key,value,categoryOf){
  if(key==="source")return {source:value,category:categoryOf(value)};
  if(key==="publish_year"){const n=whole(value);return {publish_year:n}}
  if(key==="cover_type"||key==="book_size"||key==="interior_print_type")return {[key]:value||null};
  if(key==="description")return {description:trim(value)};
  return {[key]:!!value};
}

/*
  One volume of the request.
  volume: {bookId, attached, over, customTitle, titleTemplate, labelTemplate, original,
           price, pages, stock, isbn, cover:{url,sha,dhash,changed}, gallery:[{url}], galleryChanged}
*/
function volumePayload(volume,shared,position,categoryOf){
  const label=volumeLabel(volume,position);
  if(volume.attached)return {book_id:Number(volume.bookId),label};
  const original=volume.original||null;
  const fields={},credits={};
  const title=volumeTitle(volume,shared.title,position);
  if(!original||title!==trim(original.title))fields.title=title;

  BOOK_FIELDS.forEach(key=>{
    const value=effective(volume,shared,key);
    if(original&&same(value,original.values[key]))return;
    Object.assign(fields,columnValue(key,value,categoryOf));
  });
  CREDIT_FIELDS.forEach(key=>{
    const value=effective(volume,shared,key);
    const next=key==="publisher"?trim(value):cleanNames(value);
    if(original&&same(next,original.values[key]))return;
    credits[key]=next;
  });

  const price=money(volume.price),stock=whole(volume.stock),pages=whole(volume.pages),isbn=isbnDigits(volume.isbn);
  if(!original||price!==original.price)fields.price=price;
  if(!original||stock!==original.stock)fields.stock=stock;
  if(!original||pages!==original.pages){if(original||pages!==null)fields.pages=pages||null}
  if(!original||isbn!==isbnDigits(original.isbn))fields.isbn=isbn;
  if(volume.cover&&volume.cover.changed){
    fields.image_url=volume.cover.url;
    if(volume.cover.sha)fields.cover_sha256=volume.cover.sha;
    if(volume.cover.dhash)fields.cover_dhash=volume.cover.dhash;
  }
  if(!original||volume.galleryChanged)fields.gallery_images=(volume.gallery||[]).map(g=>g.url);

  const out={label,fields};
  if(Object.keys(credits).length)out.credits=credits;
  if(volume.bookId)out.book_id=Number(volume.bookId);
  return out;
}

function groupPayload(shared,originalGroup){
  const next={title:trim(shared.title),author:cleanNames(shared.authors).join("، "),
    source:shared.source,description:trim(shared.description)};
  if(!originalGroup)return next;
  const out={};
  Object.keys(next).forEach(k=>{if(!same(next[k],originalGroup[k]))out[k]=next[k]});
  return out;
}

/*
  state: {groupId, revision, original:{group,isPublic,soldWhole,memberIds}, visible, soldWhole, shared, volumes}
  Returns the request for admin_save_book_set, or null when a saved set has no change.
*/
function buildPayload(state,categoryOf){
  const volumes=state.volumes.map((v,i)=>volumePayload(v,state.shared,i+1,categoryOf));
  const original=state.original;
  const group=groupPayload(state.shared,original&&original.group);
  if(group.source!==undefined)group.category=categoryOf(group.source);
  // soldWhole is «ئايرىم سېتىلمايدۇ»; off is the default, so it is only sent when it says something
  if(!original)return Object.assign({visible:!!state.visible,group,volumes},state.soldWhole?{sold_as_set_only:true}:{});
  const out={group_id:Number(state.groupId),expected_revision:Number(state.revision),group,volumes};
  if(!!state.visible!==original.isPublic)out.visible=!!state.visible;
  if(!!state.soldWhole!==!!original.soldWhole)out.sold_as_set_only=!!state.soldWhole;
  const ids=state.volumes.map(v=>v.bookId?Number(v.bookId):0);
  const unchanged=out.visible===undefined&&out.sold_as_set_only===undefined&&!Object.keys(group).length&&same(ids,original.memberIds)
    &&volumes.every((v,i)=>v.label===original.labels[i]&&!v.credits&&!Object.keys(v.fields||{}).length);
  return unchanged?null:out;
}

/* ---------- checks before anything is uploaded ---------- */

// returns "" or the first problem, in Uyghur
function problem(state){
  const s=state.shared,list=state.volumes;
  if(!trim(s.title))return "كىتاب نامىنى يېزىڭ.";
  if(!cleanNames(s.authors).length)return "ئاپتور ئىسمىنى يېزىڭ.";
  if(!s.source)return "تۈرىنى تاللاڭ.";
  if(list.length<2)return "قىسىملىق كىتاب ئۈچۈن كەم دېگەندە 2 قىسىم كېرەك.";
  if(list.length>100)return "ئەڭ كۆپ 100 قىسىم قوشقىلى بولىدۇ.";
  if(trim(s.publish_year)&&!/^(1\d{3}|20\d{2}|2100)$/.test(latin(s.publish_year)))return "نەشر يىلى توغرا ئەمەس.";
  for(let i=0;i<list.length;i++){
    const v=list[i],n=(i+1)+"-قىسىم: ";
    if(v.attached)continue;
    const saved=!!v.original;
    if(!saved&&!(v.cover&&(v.cover.file||v.cover.url)))return n+"مۇقاۋا رەسىمىنى قوشۇڭ.";
    if(money(v.price)===null)return n+"باھاسىنى يېزىڭ.";
    if(whole(v.stock)===null)return n+"ئامبار سانىنى يېزىڭ (0 بولسىمۇ بولىدۇ).";
    if(trim(v.pages)&&!(whole(v.pages)>0))return n+"بەت سانى توغرا ئەمەس.";
    const isbn=isbnDigits(v.isbn);
    if(isbn&&isbn.length!==10&&isbn.length!==13)return n+"ISBN 10 ياكى 13 خانىلىق بولۇشى كېرەك.";
    const year=latin(effective(v,s,"publish_year"));
    if(year&&!/^(1\d{3}|20\d{2}|2100)$/.test(year))return n+"نەشر يىلى توغرا ئەمەس.";
    if(!cleanNames(effective(v,s,"authors")).length)return n+"ئاپتور ئىسمىنى يېزىڭ.";
  }
  return "";
}

function totalPrice(volumes){
  return volumes.reduce((sum,v)=>sum+(money(v.price)||0),0);
}

// the message of a refused save, in Uyghur
function saveError(error){
  const message=String(error&&error.message||error||"");
  const at=/position=(\d+)/.exec(String(error&&error.details||""));
  const where=at?at[1]+"-قىسىم: ":"";
  const table=[
    ["stale_volume_group_revision","بۇ يۈرۈشلۈك باشقا يەردە ئۆزگەرتىلگەن. ئېكراننى يېپىپ قايتا ئېچىڭ."],
    ["volume_cover_already_used","بۇ مۇقاۋا رەسىمى باشقا كىتابتا ئىشلىتىلگەن. باشقا رەسىم تاللاڭ."],
    ["volume_already_grouped","تاللانغان كىتاب باشقا يۈرۈشلۈكتە بار."],
    ["volume_book_hidden","يوشۇرۇن كىتابنى كۆرۈنىدىغان يۈرۈشلۈككە قوشقىلى بولمايدۇ. ئاۋۋال كىتابنى كۆرسىتىڭ."],
    ["volume_book_not_approved","تاللانغان كىتاب تېخى تەستىقلانمىغان."],
    ["volume_book_not_found","تاللانغان كىتاب تېپىلمىدى."],
    ["category_retired","بۇ تۈر ئەمدى ئىشلىتىلمەيدۇ. باشقا تۈر تاللاڭ."],
    ["duplicate credit name","ئوخشاش ئىسىم ئىككى قېتىم يېزىلغان."],
    ["too many credit names","ئەڭ كۆپ 8 ئىسىم يېزىشقا بولىدۇ."],
    ["invalid_volume_isbn","ISBN توغرا ئەمەس."],
    ["invalid_volume_price","باھا توغرا ئەمەس."],
    ["invalid_volume_cover","مۇقاۋا رەسىمىنىڭ ئادرېسى توغرا ئەمەس."],
    ["Admin AAL2 required","كىرىش ۋاقتى توشتى. قايتا كىرىڭ."]
  ];
  const hit=table.find(([key])=>message.includes(key));
  if(hit)return where+hit[1];
  return where+"ساقلانمىدى: "+message;
}
// true when the server answered: nothing was saved. false when the answer never came.
function refused(error){
  return !!(error&&typeof error.code==="string"&&/^[0-9A-Z]{5}$/.test(error.code));
}

return {BOOK_FIELDS,CREDIT_FIELDS,SHARED_FIELDS,NEW_TITLE,money,whole,isbnDigits,cleanNames,titleTemplate,labelTemplate,
  setTemplate,volumeTitle,volumeLabel,emptyShared,bookValues,splitShared,effective,volumePayload,buildPayload,
  problem,totalPrice,saveError,refused};
});

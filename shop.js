(function(){
"use strict";
const Legacy=window.KutadguLegacyIds||{};
function sanitizeQty(raw){return Legacy.sanitizeCartQty?Legacy.sanitizeCartQty(raw):Math.max(1,Math.min(99,parseInt(String(raw??1),10)||1))}
function isCanonicalBookId(value){return Legacy.isCanonicalBookId?Legacy.isCanonicalBookId(value):/^\d+$/.test(String(value||"").trim())}
function uniqueVisibleBooks(books){return Legacy.uniqueVisibleBooks?Legacy.uniqueVisibleBooks(books):[...new Map((books||[]).filter(b=>b&&b.id).map(b=>[String(b.id),b])).values()]}
function splitLookupIds(ids){return Legacy.splitLookupIds?Legacy.splitLookupIds(ids):{numeric:(ids||[]).map(String).filter(isCanonicalBookId),legacy:(ids||[]).map(String).filter(id=>id&&!isCanonicalBookId(id))}}
function quotePostgrestValue(value){return Legacy.quotePostgrestValue?Legacy.quotePostgrestValue(value):`"${String(value).replace(/["\\]/g,"")}"`}
function legacyIdSupported(){return bibliographicColumnEnabled("legacy_id")}
function bibliographicLib(){return window.KutadguBibliography||{}}
function creditLib(){return window.KutadguCredits||{}}
function bibliographicColumnEnabled(col){
  const lib=bibliographicLib();
  if(lib.schemaOptional)return lib.schemaOptional(window.KUTADGU_BOOKS_SCHEMA,col);
  return window.KUTADGU_BOOKS_SCHEMA?.optionalColumns?.[col]!==false;
}
function disableBibliographicColumns(cols){
  const lib=bibliographicLib();
  if(lib.disableOptionalColumns){
    window.KUTADGU_BOOKS_SCHEMA=lib.disableOptionalColumns(window.KUTADGU_BOOKS_SCHEMA||{optionalColumns:{}},cols);
  }else{
    window.KUTADGU_BOOKS_SCHEMA=window.KUTADGU_BOOKS_SCHEMA||{optionalColumns:{}};
    window.KUTADGU_BOOKS_SCHEMA.optionalColumns=window.KUTADGU_BOOKS_SCHEMA.optionalColumns||{};
    (cols||[]).forEach(col=>{window.KUTADGU_BOOKS_SCHEMA.optionalColumns[col]=false});
  }
}

function normalizeGalleryImages(value,coverUrl){
  const fn=window.KutadguGallery?.normalizeGalleryImages;
  if(fn)return fn(value,{coverUrl});
  if(!Array.isArray(value))return [];
  const cover=String(coverUrl||"").trim();
  const seen=new Set();
  const out=[];
  value.forEach(item=>{
    const url=String(item||"").trim();
    if(!url||url.startsWith("data:")||/[<>"']/.test(url))return;
    if(safeUrlApi()&&safeUrlApi().isSafeCoverUrl&&!safeUrlApi().isSafeCoverUrl(url))return;
    if(/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(url)&&!/^https?:\/\//i.test(url))return;
    if((cover&&url===cover)||seen.has(url))return;
    seen.add(url);
    out.push(url);
  });
  return out.slice(0,4);
}
function normalizeCatalogBook(book,index=0,isRemote=false){
  const price=(book.price===null||book.price===undefined||book.price==="")?null:Number(book.price);
  const value=(camel,snake,defaultValue="")=>book[camel]??book[snake]??defaultValue;
  const flag=(camel,snake,defaultValue=false)=>value(camel,snake,defaultValue)===true;
  const id=String(book.id||"").trim();
  const legacyId=String(value("legacyId","legacy_id","")||"").trim();
  const catalogKind=String(value("catalogKind","kind","book"))==="group"?"group":"book";
  const groupId=String(value("groupId","group_id","")||"").trim();
  const groupSlug=String(value("groupSlug","group_slug","")||"").trim();
  const groupHref=String(book.href||"").trim();
  const explicitUnitKey=String(book.unitKey??book.unit_key??"").trim();
  const unitKey=explicitUnitKey||(catalogKind==="group"&&groupId?`g:${groupId}`:"");
  const setPriceRaw=value("completeSetPrice","complete_set_price",null);
  const effectiveSetPriceRaw=value("effectiveSetPrice","effective_set_price",null);
  return {
    id,
    legacyId,
    catalogKind,
    unitKey,
    groupId,
    groupSlug,
    representativeBookId:String(value("representativeBookId","representative_book_id",id)||id),
    memberBookIds:(Array.isArray(value("memberBookIds","member_book_ids",[]))?value("memberBookIds","member_book_ids",[]):[]).map(String),
    memberCount:Number(value("memberCount","member_count",0))||0,
    memberPrices:(Array.isArray(book.memberPrices)?book.memberPrices:(Array.isArray(book.member_prices)?book.member_prices:[])).map(finiteSeriesAmount),
    completeSetPrice:finiteSeriesAmount(setPriceRaw),
    effectiveSetPrice:finiteSeriesAmount(effectiveSetPriceRaw),
    title:book.title||"",
    author:book.author||"",
    isbn:String(value("isbn","isbn","")||"").trim(),
    price:Number.isFinite(price)?price:null,
    priceText:Number.isFinite(price)?money(price):"باھا تېخى بېكىتىلمىگەن",
    category:book.category||"",
    subcategory:book.subcategory||"",
    source:book.source||"universal.html",
    image:value("image","image_url","")||"",
    galleryImages:normalizeGalleryImages(value("galleryImages","gallery_images",[]),value("image","image_url","")||""),
    href:catalogKind==="group"&&groupHref?groupHref:bookDetailHref(id,isRemote?"":book.href),
    pages:book.pages??null,
    translator:book.translator||"",
    language:book.language||"",
    publishDate:value("publishDate","publish_date","")||"",
    publishYear:value("publishYear","publish_year","")||"",
    publisher:book.publisher||"",
    coverType:(bibliographicLib().normalizeCoverType?bibliographicLib().normalizeCoverType(value("coverType","cover_type","")):String(value("coverType","cover_type","")||"").trim())||"",
    bookSize:(bibliographicLib().normalizeBookSize?bibliographicLib().normalizeBookSize(value("bookSize","book_size","")):String(value("bookSize","book_size","")||"").trim())||"",
    dimensions:value("dimensions","dimensions","")||"",
    description:book.description||"",
    stock:book.stock??null,
    stockStatus:value("stockStatus","stock_status","")||"",
    isNew:flag("isNew","is_new",false),
    isFeatured:flag("isFeatured","is_featured",false),
    // is_featured is retained as legacy data, but new collection logic uses is_recommended only.
    isRecommended:flag("isRecommended","is_recommended",false),
    isColorPrint:flag("isColorPrint","is_color_print",false),
    interiorPrintType:(bibliographicLib().normalizeInteriorPrintType?bibliographicLib().normalizeInteriorPrintType(value("interiorPrintType","interior_print_type","")):String(value("interiorPrintType","interior_print_type","")||"").trim())||"",
    isBestSeller:flag("isBestSeller","is_bestseller",false),
    salesCount:Number(value("salesCount","sales_count",book.sold_count??0))||0,
    isActive:value("isActive","is_active",true)!==false,
    createdAt:value("createdAt","created_at","")||"",
    updatedAt:value("updatedAt","updated_at","")||"",
    isRemote,
    catalogOrder:index,
    credits:Array.isArray(book.credits)?book.credits:(Array.isArray(book.book_credits)?book.book_credits:null)
  };
}
const STATIC_CATALOG=[...(window.KITAP_CATALOG||[])].map((book,index)=>normalizeCatalogBook(book,index,false)).filter(book=>book.id);
const catalogCache=new Map(STATIC_CATALOG.map(book=>[book.id,book]));
const bookLookupFallback=new Map(STATIC_CATALOG.flatMap(book=>book.legacyId&&book.legacyId!==book.id?[[book.id,book],[book.legacyId,book]]:[[book.id,book]]));
const ALIAS_KEY="kutadgu-id-aliases-v1";
let remoteVisible=false;
let inactiveRemoteKeys=new Set();
let C=uniqueVisibleBooks([...catalogCache.values()]);
let catalogStatus={source:"static",remoteCount:0,total:STATIC_CATALOG.length,migrated:false,error:""};
const QUERY_DEFAULTS=Object.freeze({
  offset:0,pageSize:24,category:"",source:"",sources:null,search:"",sort:"new",
  minPrice:null,maxPrice:null,featured:false,recommended:false,bestseller:false,newOnly:false,allowZeroSales:false,
  ids:null,includeInactive:false,creditId:"",creditRole:""
});
const ADABIYAT_HUB_SUBS=Object.freeze([
  {sub:"",source:"",label:"ھەممىسى"},
  {sub:"romanlar",source:"romanlar.html",label:"رومان"},
  {sub:"tarikhiy-romanlar",source:"tarikhiy-romanlar.html",label:"تارىخىي رومان"},
  {sub:"sheirlar",source:"sheirlar.html",label:"شېئىر"},
  {sub:"hekayiler",source:"hekayiler.html",label:"ھېكايە"},
  {sub:"dastanlar",source:"dastanlar.html",label:"داستان"},
  {sub:"dunya-edebiyati",source:"dunya-edebiyati.html",label:"دۇنيا ئەدەبىياتى"}
]);
const ADABIYAT_HUB_SOURCES=Object.freeze(ADABIYAT_HUB_SUBS.map(item=>item.source).filter(Boolean));
function normalizeAdabiyatSub(value){
  const raw=String(value||"").trim().toLowerCase().replace(/\.html$/,"");
  if(!raw||raw==="all"||raw==="hemmisi")return "";
  return ADABIYAT_HUB_SUBS.some(item=>item.sub===raw)?raw:"";
}
function adabiyatListingQuery(sub){
  const key=normalizeAdabiyatSub(sub);
  const hit=ADABIYAT_HUB_SUBS.find(item=>item.sub===key);
  if(hit&&hit.source)return {source:hit.source,sources:null};
  return {source:"",sources:[...ADABIYAT_HUB_SOURCES]};
}
function normalizeSourceList(input){
  const raw=input&&input.sources!=null?input.sources:"";
  const list=Array.isArray(raw)?raw:String(raw||"").split(",");
  return [...new Set(list.map(value=>String(value||"").trim()).filter(value=>/^[a-z0-9.-]+\.html$/i.test(value)))];
}
const catalogQueryState={
  search:{...QUERY_DEFAULTS},
  listing:{...QUERY_DEFAULTS},
  carousel:{...QUERY_DEFAULTS,pageSize:8},
  detail:{...QUERY_DEFAULTS,pageSize:1}
};
const remoteCatalog={configured:false,available:false,total:null};
const CATALOG_BOOT_TIMEOUT_MS=8000;
const CATALOG_RECOVERY_COOLDOWN_MS=2000;
let catalogRecoveryBlockedUntil=0;
const CART_KEY="kutadgu-cart-v1", SET_CART_KEY="kutadgu-set-cart-v1", CART_DISPLAY_KEY="kutadgu-cart-display-v1", CART_DISPLAY_VERSION=1, CART_DISPLAY_MAX_ITEMS=80, FAV_KEY="kutadgu-favorites-v1", REC_KEY="kutadgu-recent-v1", CUSTOMER_KEY="kutadgu-customer-v1";
const SHOP_OWNER_KEY="kutadgu-shop-owner-v1", SHOP_OWNER_GUEST="guest", SHOP_OWNER_STALE="stale";
function isPreviewShopDebug(){
  try{
    const host=String(location.hostname||"").toLowerCase();
    if(host==="www.kutadgubilik.com"||host==="kutadgubilik.com")return false;
    if(typeof window.kutadguIsProductionAuthHost==="function"&&window.kutadguIsProductionAuthHost(host))return false;
    return host.endsWith(".vercel.app")||host==="localhost"||host==="127.0.0.1";
  }catch(e){return false}
}
const FALLBACK_COVER="/sample-book-cover.png";
const COVER_LAYOUT_TEST_MODE=window.KUTADGU_COVER_LAYOUT_TEST_MODE===true;
function safeUrlApi(){return window.KutadguSafeUrl||null}
function escapeHtml(v){
  const api=safeUrlApi();
  if(api&&api.escapeHtml)return api.escapeHtml(v);
  return String(v??"").replace(/[&<>"']/g,ch=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[ch]));
}
function escapeAttr(v){return escapeHtml(v)}
function isSafeCoverUrl(raw){
  const api=safeUrlApi();
  if(api&&api.isSafeCoverUrl)return api.isSafeCoverUrl(raw);
  const t=String(raw||"").trim();
  if(!t||hasUnsafeAddress(t)||/^(?:javascript|data|vbscript|file|blob)\s*:/i.test(t)||/[<>"'\s]/.test(t)||t.startsWith("//"))return false;
  if(/^https?:\/\//i.test(t))return true;
  if(t.startsWith("/")&&!t.startsWith("//"))return true;
  return !/^[a-z][a-z0-9+.-]*:/i.test(t);
}
// the same refusals as kutadgu-safe-url.js, for when it did not load
function hasUnsafeAddress(t){
  if(/[\u0000-\u001F\u007F-\u009F\\]/.test(t))return true;
  try{const protocol=new URL(t,"https://relative.invalid/").protocol;return protocol!=="https:"&&protocol!=="http:"}
  catch(error){return true}
}
function safeCoverUrl(raw,opts){
  const api=safeUrlApi();
  if(api&&api.safeCoverUrl)return api.safeCoverUrl(raw,opts&&typeof opts==="object"?opts:{fallback:FALLBACK_COVER});
  const t=String(raw||"").trim();
  if(!t)return FALLBACK_COVER;
  return isSafeCoverUrl(t)?t:FALLBACK_COVER;
}
function safeHref(raw,fallback){
  const api=safeUrlApi();
  if(api&&api.safeHref)return api.safeHref(raw,fallback);
  const t=String(raw||"").trim();
  if(!t)return fallback==null?"#":fallback;
  if(hasUnsafeAddress(t)||/^(?:javascript|data|vbscript|file|blob)\s*:/i.test(t)||t.startsWith("//"))return fallback==null?"#":fallback;
  if(/^https?:\/\//i.test(t)||t.startsWith("#")||t.startsWith("?")||t.startsWith("/")||t.startsWith("./")||t.startsWith("../"))return t;
  if(!/^[a-z][a-z0-9+.-]*:/i.test(t))return t;
  return fallback==null?"#":fallback;
}
function coverSrc(book){
  if(COVER_LAYOUT_TEST_MODE)return FALLBACK_COVER;
  const raw=String(book&&(book.image||book.image_url)||"").trim();
  if(!raw||isSampleDemoCover(raw))return "";
  const safe=safeCoverUrl(raw,{fallback:""});
  if(!safe||isSampleDemoCover(safe))return "";
  return storefrontAssetPath(safe);
}
function isSampleDemoCover(src){
  return /(?:^|\/)(?:sample-book-cover(?:\(\d+\))?|carousel-sample-cover)\.png(?:$|\?)/i.test(String(src||"").trim());
}
const COVER_RETRY_MAX=2;
const COVER_RETRY_DELAYS=[300,900];
const COVER_RETRY_CONCURRENCY=3;
const coverRetryStates=new WeakMap();
let coverRetryQueue=[];
let coverRetryInFlight=0;
let coverRetryGenerationSeq=0;
function isRetryableCoverUrl(src){
  const t=String(src||"").trim();
  if(!t||isSampleDemoCover(t)||!isSafeCoverUrl(t))return false;
  return true;
}
function coverRetryState(img){
  let state=coverRetryStates.get(img);
  if(!state){
    state={generation:0,failures:0,timer:0,queued:false,src:"",release:null,replaying:false};
    coverRetryStates.set(img,state);
  }
  return state;
}
function approvedCoverSrc(img){
  return String(img&&(img.getAttribute("data-cover-src")||img.getAttribute("src"))||"").trim();
}
function isCoverJobCurrent(img,generation,src){
  if(!img||img.isConnected===false)return false;
  const state=coverRetryStates.get(img);
  if(!state)return false;
  if(state.generation!==generation)return false;
  if(src&&state.src!==src)return false;
  if(src&&approvedCoverSrc(img)!==src)return false;
  if(state.bookId){
    const bound=img.getAttribute&&img.getAttribute("data-cover-book");
    if(bound&&bound!==state.bookId)return false;
  }
  return true;
}
function releaseCoverRetrySlot(state){
  if(!state||typeof state.release!=="function")return;
  const fn=state.release;
  state.release=null;
  fn();
}
function beginCoverAssignment(img,src,bookId){
  const prev=img?coverRetryStates.get(img):null;
  if(prev){
    if(prev.timer){clearTimeout(prev.timer);prev.timer=0}
    prev.queued=false;
    prev.replaying=false;
    releaseCoverRetrySlot(prev);
  }
  if(img){
    img.onload=null;
    img.onerror=null;
  }
  const state={generation:++coverRetryGenerationSeq,failures:0,timer:0,queued:false,src:String(src||""),bookId:bookId==null?"":String(bookId),release:null,replaying:false};
  if(img){
    if(state.bookId&&img.setAttribute)img.setAttribute("data-cover-book",state.bookId);
    coverRetryStates.set(img,state);
    if(img.classList)img.classList.remove("is-cover-retrying");
    if(img.removeAttribute)img.removeAttribute("aria-busy");
  }
  return state;
}
function clearCoverRetry(img){
  const state=img?coverRetryStates.get(img):null;
  if(!state)return;
  if(state.timer){clearTimeout(state.timer);state.timer=0}
  state.queued=false;
  state.replaying=false;
  releaseCoverRetrySlot(state);
  if(img&&img.classList)img.classList.remove("is-cover-retrying");
  if(img&&img.removeAttribute)img.removeAttribute("aria-busy");
}
function markCoverUnavailable(img){
  if(!img||!img.parentNode)return;
  const box=img.closest?img.closest(".book-cover-box"):null;
  const src=String((img.getAttribute&&(img.getAttribute("data-cover-src")||img.getAttribute("src")))||"").trim();
  const bookId=String((img.getAttribute&&img.getAttribute("data-cover-book"))||"");
  beginCoverAssignment(img,"");
  img.onload=null;
  img.onerror=null;
  const span=document.createElement("span");
  span.className="book-cover-unavailable";
  span.setAttribute("aria-hidden","true");
  img.replaceWith(span);
  if(box)scheduleDetailHeroRecovery(box,src,bookId);
}
function ensureDetailCoverImage(){
  const box=document.querySelector(".book-cover-box");
  if(!box)return null;
  const current=box.querySelector("img");
  if(current)return current;
  const img=document.createElement("img");
  img.alt="";
  const placeholder=box.querySelector(".book-cover-unavailable");
  if(placeholder)placeholder.replaceWith(img);
  else box.prepend(img);
  return img;
}
let detailHeroRecoveryGen=0;
function bumpDetailHeroRecovery(box){
  detailHeroRecoveryGen+=1;
  if(box){
    box.dataset.coverHeroGeneration=String(detailHeroRecoveryGen);
    delete box.dataset.coverHeroSrc;
  }
  return detailHeroRecoveryGen;
}
function scheduleDetailHeroRecovery(box,src,bookId){
  if(!box||box.dataset.coverHeroRecovered==="1")return;
  if(pageBookAuthority==="hidden")return;
  const known=getDetailBook();
  if(known&&!isStorefrontVisible(known))return;
  if(!isRetryableCoverUrl(src)||isSampleDemoCover(src))return;
  const generation=bumpDetailHeroRecovery(box);
  box.dataset.coverHeroRecovered="1";
  box.dataset.coverHeroBook=String(bookId||"");
  box.dataset.coverHeroSrc=src;
  const expected=String(bookId||(document.body&&document.body.dataset&&document.body.dataset.bookId)||"");
  setTimeout(()=>{
    if(!box.isConnected||pageBookAuthority==="hidden")return;
    if(box.dataset.coverHeroGeneration!==String(generation))return;
    if(box.dataset.coverHeroSrc!==src)return;
    const current=String((document.body&&document.body.dataset&&document.body.dataset.bookId)||pageBookBoot.id||"");
    if(expected&&current&&expected!==current)return;
    const book=getDetailBook();
    if(book&&!isStorefrontVisible(book))return;
    const live=box.querySelector("img");
    const shown=String((live&&(live.getAttribute("data-cover-src")||live.getAttribute("src")))||"").trim();
    if(live&&shown&&shown!==src)return;
    const img=ensureDetailCoverImage();
    if(!img)return;
    assignCoverImage(img,src,{loading:"eager",fetchpriority:"high",bookId:expected});
    if(book){
      setupCoverZoom(book);
      if(!document.querySelector(".book-gallery-thumbs"))renderBookGallery(book);
    }
  },1200);
}
function trustworthyDetailCover(img){
  const src=String((img&&(img.getAttribute("src")||img.getAttribute("data-cover-src")))||"").trim();
  if(!src||src==="#"||isSampleDemoCover(src)||!isRetryableCoverUrl(src))return false;
  const bound=String((img.getAttribute&&img.getAttribute("data-cover-book"))||"");
  const current=String((document.body&&document.body.dataset&&document.body.dataset.bookId)||pageBookBoot.id||"");
  if(bound&&current&&bound!==current)return false;
  return true;
}
function keepDecodedDetailCover(img){
  return !!(img&&img.complete&&img.naturalWidth>0&&trustworthyDetailCover(img));
}
function handleCoverLoad(img){
  if(!img)return;
  const state=coverRetryStates.get(img);
  if(state&&state.replaying)return;
  clearCoverRetry(img);
}
function sameCoverUrl(a,b){
  const left=String(a||"").trim();
  const right=String(b||"").trim();
  if(!left||!right)return false;
  if(left===right)return true;
  try{
    const origin=typeof location!=="undefined"&&location.origin?location.origin:"https://www.kutadgubilik.com";
    return new URL(left,origin).href===new URL(right,origin).href;
  }catch(e){return false}
}
function dropFailedDeliveryCandidate(img){
  if(!img||!img.getAttribute||!img.getAttribute("srcset"))return false;
  const original=(img.getAttribute("data-cover-src")||"").trim();
  img.removeAttribute("srcset");
  img.removeAttribute("sizes");
  if(original&&img.dataset)img.dataset.coverDeliveryDropped=original;
  if(!original||!isRetryableCoverUrl(original))return true;
  img.removeAttribute("src");
  try{void img.offsetWidth}catch(e){}
  img.src=original;
  return true;
}
function coverDeliveryApi(){
  return typeof window!=="undefined"?window.KutadguCoverVariants:null;
}
function coverDeliverySizes(img,opts){
  if(opts&&opts.sizes)return opts.sizes;
  if(img&&img.closest&&img.closest(".cover-zoom-overlay"))return "";
  if(img&&img.closest&&img.closest(".book-cover-box"))return coverDeliveryApi()?.DETAIL_SIZES||"(max-width: 700px) min(92vw, 560px), 560px";
  if(img&&img.closest&&(img.closest(".volume-member-option")||img.closest(".book-gallery-thumb")))return coverDeliveryApi()?.THUMB_SIZES||"48px";
  if(img&&img.closest&&img.closest(".cart-item-cover"))return coverDeliveryApi()?.CART_SIZES||"108px";
  return coverDeliveryApi()?.CARD_SIZES||"(max-width: 650px) 46vw, (max-width: 900px) 30vw, 240px";
}
function applyCoverDelivery(img,url,opts){
  if(!img)return;
  if(img.dataset&&sameCoverUrl(img.dataset.coverDeliveryDropped,url)){
    img.removeAttribute("srcset");
    img.removeAttribute("sizes");
    return;
  }
  const sizes=coverDeliverySizes(img,opts);
  const set=sizes&&coverDeliveryApi()?coverDeliveryApi().srcsetFor(url,sizes):"";
  if(!set){
    img.removeAttribute("srcset");
    img.removeAttribute("sizes");
    return;
  }
  img.setAttribute("srcset",set);
  img.setAttribute("sizes",sizes);
}
function coverDeliveryAttributeHtml(url,sizes){
  const api=coverDeliveryApi();
  if(!api||!url)return "";
  return api.deliveryAttributes(url,sizes||api.CARD_SIZES);
}
function handleCoverError(img){
  if(!img)return;
  if(dropFailedDeliveryCandidate(img))return;
  const boundBook=img.getAttribute&&img.getAttribute("data-cover-book");
  const stateBook=coverRetryStates.get(img);
  if(boundBook&&stateBook&&stateBook.bookId&&boundBook!==stateBook.bookId)return;
  if(COVER_LAYOUT_TEST_MODE){
    img.onerror=null;
    img.src=FALLBACK_COVER;
    return;
  }
  const state=coverRetryStates.get(img);
  if(state&&state.replaying)return;
  const src=state&&state.src?state.src:approvedCoverSrc(img);
  if(!isRetryableCoverUrl(src)){
    markCoverUnavailable(img);
    return;
  }
  if(!state){
    beginCoverAssignment(img,src);
  }
  const current=coverRetryState(img);
  if(current.src!==src)return;
  if(current.timer||current.queued)return;
  current.failures=(current.failures||0)+1;
  if(current.failures>COVER_RETRY_MAX){
    markCoverUnavailable(img);
    return;
  }
  img.classList.add("is-cover-retrying");
  img.setAttribute("aria-busy","true");
  const generation=current.generation;
  const delay=COVER_RETRY_DELAYS[Math.min(current.failures-1,COVER_RETRY_DELAYS.length-1)];
  current.timer=setTimeout(()=>{
    current.timer=0;
    if(!isCoverJobCurrent(img,generation,src))return;
    enqueueCoverRetry(img,generation,src);
  },delay);
}
function enqueueCoverRetry(img,generation,src){
  const state=coverRetryStates.get(img);
  if(!state||state.generation!==generation||state.src!==src)return;
  if(state.queued)return;
  state.queued=true;
  coverRetryQueue.push({img,generation,src});
  pumpCoverRetryQueue();
}
function pumpCoverRetryQueue(){
  while(coverRetryInFlight<COVER_RETRY_CONCURRENCY&&coverRetryQueue.length){
    const job=coverRetryQueue.shift();
    if(!job)continue;
    const state=job.img?coverRetryStates.get(job.img):null;
    if(state&&state.generation===job.generation)state.queued=false;
    if(!isCoverJobCurrent(job.img,job.generation,job.src))continue;
    replayApprovedCover(job);
  }
}
function replayApprovedCover(job){
  const img=job&&job.img;
  const generation=job&&job.generation;
  const src=job&&job.src;
  if(!isCoverJobCurrent(img,generation,src)||!isRetryableCoverUrl(src)){
    if(img&&img.isConnected!==false&&coverRetryStates.get(img)&&coverRetryStates.get(img).generation===generation)markCoverUnavailable(img);
    return;
  }
  const state=coverRetryState(img);
  let released=false;
  const release=()=>{
    if(released)return;
    released=true;
    if(state.release===release)state.release=null;
    coverRetryInFlight=Math.max(0,coverRetryInFlight-1);
    pumpCoverRetryQueue();
  };
  state.release=release;
  coverRetryInFlight++;
  img.onload=function(){
    release();
    if(!isCoverJobCurrent(img,generation,src))return;
    handleCoverLoad(img);
  };
  img.onerror=function(){
    release();
    if(!isCoverJobCurrent(img,generation,src))return;
    handleCoverError(img);
  };
  state.replaying=true;
  img.removeAttribute("srcset");
  img.removeAttribute("sizes");
  img.removeAttribute("src");
  try{void img.offsetWidth}catch(e){}
  img.src=src;
  state.replaying=false;
}
function assignCoverImage(img,src,opts={}){
  if(!img)return;
  const bookId=opts&&opts.bookId!=null?opts.bookId:(img.getAttribute&&img.getAttribute("data-cover-book"));
  const approved=isRetryableCoverUrl(src)?src:"";
  const state=beginCoverAssignment(img,approved,bookId);
  if(!approved){
    if(COVER_LAYOUT_TEST_MODE){img.src=FALLBACK_COVER;return}
    markCoverUnavailable(img);
    return;
  }
  img.setAttribute("data-cover-src",approved);
  if(img.dataset&&img.dataset.coverDeliveryDropped&&!sameCoverUrl(img.dataset.coverDeliveryDropped,approved))delete img.dataset.coverDeliveryDropped;
  const generation=state.generation;
  img.onload=()=>{if(!isCoverJobCurrent(img,generation,approved))return;handleCoverLoad(img)};
  img.onerror=()=>{if(!isCoverJobCurrent(img,generation,approved))return;handleCoverError(img)};
  if(opts.loading)img.loading=opts.loading;
  if(opts.fetchpriority)img.setAttribute("fetchpriority",opts.fetchpriority);
  const decodedOriginal=img.complete&&img.naturalWidth>0&&sameCoverUrl(img.currentSrc||img.src,approved);
  if(decodedOriginal){
    if(img.dataset&&sameCoverUrl(img.dataset.coverDeliveryDropped,approved)){
      img.removeAttribute("srcset");
      img.removeAttribute("sizes");
    }
    return;
  }
  applyCoverDelivery(img,approved,opts);
  state.replaying=true;
  img.src=approved;
  state.replaying=false;
}
function getCoverRetryDebug(){
  return {inFlight:coverRetryInFlight,queued:coverRetryQueue.length};
}
window.kutadguMarkCoverUnavailable=markCoverUnavailable;
window.kutadguHandleCoverError=handleCoverError;
window.kutadguHandleCoverLoad=handleCoverLoad;
function isDelegatedCoverImg(img){
  return !!(img&&img.tagName==="IMG"&&img.getAttribute&&img.getAttribute("data-cover-src"));
}
function coverPropertyHandlerSet(img,type){
  const handler=type==="error"?img.onerror:img.onload;
  return typeof handler==="function";
}
function onDelegatedCoverEvent(type,event){
  const img=event&&event.target;
  if(!isDelegatedCoverImg(img))return;
  if(coverPropertyHandlerSet(img,type))return;
  if(type==="error")handleCoverError(img);
  else handleCoverLoad(img);
}
function shouldUseHistoryBack(){
  if(typeof history==="undefined"||history.length<=1)return false;
  const ref=typeof document!=="undefined"?String(document.referrer||"").trim():"";
  if(!ref)return false;
  try{
    return new URL(ref).origin===location.origin;
  }catch(err){
    return false;
  }
}
function onHistoryBackClick(event){
  const link=event.target&&event.target.closest&&event.target.closest("a[data-kutadgu-history-back]");
  if(!link)return;
  if(event.defaultPrevented||event.button!==0||event.metaKey||event.ctrlKey||event.shiftKey||event.altKey)return;
  if(!shouldUseHistoryBack())return;
  event.preventDefault();
  history.back();
}
if(typeof document!=="undefined"&&document.documentElement&&document.documentElement.dataset.kutadguCspListeners!=="1"){
  document.documentElement.dataset.kutadguCspListeners="1";
  document.addEventListener("error",(event)=>onDelegatedCoverEvent("error",event),true);
  document.addEventListener("load",(event)=>onDelegatedCoverEvent("load",event),true);
  document.addEventListener("click",onHistoryBackClick);
}
function coverImgHtml(book,opts={}){
  const src=coverSrc(book);
  const alt=escapeAttr(`${book&&book.title||"كىتاب"} كىتاب مۇقاۋىسى`);
  const width=opts.width||320;
  const height=opts.height||460;
  const loading=opts.loading||"lazy";
  const prio=opts.fetchpriority?` fetchpriority="${escapeAttr(opts.fetchpriority)}"`:"";
  if(!src)return `<span class="book-cover-unavailable" aria-hidden="true"></span>`;
  const bookId=book&&book.id!=null?String(book.id):"";
  const bookAttr=bookId?` data-cover-book="${escapeAttr(bookId)}"`:"";
  return `<img src="${escapeAttr(src)}"${coverDeliveryAttributeHtml(src,opts.sizes)} alt="${alt}" width="${width}" height="${height}" loading="${loading}" decoding="async" data-cover-src="${escapeAttr(src)}"${bookAttr}${prio}>`;
}
function listingCardSkeletonMarkup(){
  return `<article class="book-card is-skeleton" aria-hidden="true">
    <div class="book-image"><span class="listing-skel-cover" aria-hidden="true"></span></div>
    <div class="book-info">
      <div class="home-skel-line home-skel-line-title"></div>
      <div class="home-skel-line home-skel-line-meta"></div>
      <div class="home-skel-line listing-skel-price"></div>
    </div>
  </article>`;
}
function listingBootSkeletonMarkup(count=6){
  const n=Math.max(3,Math.min(12,Number(count)||6));
  return Array.from({length:n},listingCardSkeletonMarkup).join("");
}
function liveListingGrid(){
  return document.querySelector(".books-grid[data-catalog-source]");
}
function liveListingWaiting(){
  const grid=liveListingGrid();
  if(!grid)return false;
  if(grid.getAttribute("data-ssr-catalog")==="1"&&!grid.hasAttribute("data-catalog-client"))return true;
  return !grid.hasAttribute("data-catalog-ready");
}
function ssrListingPresent(grid){
  const node=grid||liveListingGrid();
  if(!node||node.getAttribute("data-ssr-catalog")!=="1")return false;
  return !!node.querySelector('a[href^="/book/"]');
}
function paintListingBootState(){
  const grid=liveListingGrid();
  if(!grid)return;
  if(ssrListingPresent(grid)){
    grid.setAttribute("data-catalog-ready","");
    grid.setAttribute("aria-busy","false");
    return;
  }
  grid.setAttribute("aria-busy","true");
  grid.removeAttribute("data-catalog-ready");
  const hasDemo=!!grid.querySelector(".book-card:not(.is-skeleton), img[src*='sample-book-cover']");
  const hasSkeleton=!!grid.querySelector(".book-card.is-skeleton");
  if(hasDemo||!hasSkeleton)grid.innerHTML=listingBootSkeletonMarkup(6);
}
function listingErrorMarkup(){
  return `<div class="catalog-error-state" role="alert"><p>كىتابلارنى يۈكلەشتە خاتالىق كۆرۈلدى. قايتا سىناڭ.</p><button type="button" class="catalog-retry-btn">قايتا سىناش</button></div>`;
}
function supabaseStorefrontConfigured(){
  const cfg=supabasePublicConfig();
  return !!(cfg.url&&cfg.key);
}
let catalogBootSettled=false;
function markCatalogBootSettled(){
  refreshCartDisplaySnapshotsFromCatalog();
  catalogBootSettled=true;
}
function isCartDocument(){
  return !!document.querySelector("#cartItems");
}
function cartWaitingForRemoteBooks(){
  if(!isCartDocument())return false;
  if(catalogBootSettled)return false;
  if(!supabaseStorefrontConfigured())return false;
  return cart().length>0;
}
function cartHydrationPending(){
  return cartWaitingForRemoteBooks();
}
function emptyCartDisplayStore(){
  return {v:CART_DISPLAY_VERSION,items:{}};
}
function clipCartDisplayText(raw,max){
  return String(raw??"").replace(/[\u0000-\u001f\u007f]/g," ").replace(/\s+/g," ").trim().slice(0,Math.max(1,Number(max)||1));
}
function sanitizeCartDisplaySnapshot(raw,fallbackId){
  if(!raw||typeof raw!=="object"||Array.isArray(raw))return null;
  const id=clipCartDisplayText(raw.id||fallbackId,64);
  if(!id||/[<>"'`]/.test(id))return null;
  const title=clipCartDisplayText(raw.title,300);
  if(!title)return null;
  const author=clipCartDisplayText(raw.author,200);
  let price=raw.price;
  price=price===""||price==null?null:Number(price);
  if(!Number.isFinite(price)||price<0)price=null;
  let image=String(raw.image||"").trim();
  if(!image||isSampleDemoCover(image)||!isSafeCoverUrl(image))image="";
  let stock=raw.stock===""||raw.stock==null?null:Number(raw.stock);
  if(!Number.isFinite(stock)||stock<0)stock=null;
  const statusRaw=clipCartDisplayText(raw.stockStatus||raw.stock_status,32).toLowerCase();
  const allowed=new Set(["in","in_stock","available","low","low_stock","out","out_of_stock","soldout","sold-out"]);
  const stockStatus=allowed.has(statusRaw)?statusRaw:"";
  return {id,title,author,price,image,stock,stockStatus};
}
function readCartDisplayStore(){
  if(!shopOwnerAllowsLocalDisplay())return emptyCartDisplayStore();
  try{
    const raw=JSON.parse(localStorage.getItem(CART_DISPLAY_KEY)||"null");
    if(!raw||typeof raw!=="object"||Array.isArray(raw))return emptyCartDisplayStore();
    const items=raw.items&&typeof raw.items==="object"&&!Array.isArray(raw.items)?raw.items:{};
    const clean={};
    for(const [key,value] of Object.entries(items)){
      const snap=sanitizeCartDisplaySnapshot(value,key);
      if(snap)clean[snap.id]=snap;
    }
    return {v:CART_DISPLAY_VERSION,items:clean};
  }catch(e){return emptyCartDisplayStore()}
}
function writeCartDisplayStore(store){
  if(!shopOwnerAllowsLocalDisplay())return;
  try{
    const items=store&&store.items&&typeof store.items==="object"&&!Array.isArray(store.items)?store.items:{};
    const bounded={};
    const ids=Object.keys(items).slice(0,CART_DISPLAY_MAX_ITEMS);
    for(const id of ids){
      const snap=sanitizeCartDisplaySnapshot(items[id],id);
      if(snap)bounded[snap.id]=snap;
    }
    localStorage.setItem(CART_DISPLAY_KEY,JSON.stringify({v:CART_DISPLAY_VERSION,items:bounded}));
  }catch(e){}
}
function snapshotFromBook(book){
  if(!book||!book.id)return null;
  return sanitizeCartDisplaySnapshot({
    id:book.id,
    title:book.title,
    author:book.author,
    price:book.price,
    image:book.image||book.image_url||"",
    stock:book.stock,
    stockStatus:book.stockStatus||book.stock_status||""
  });
}
function cartDisplayBookFromSnapshot(snap){
  if(!snap)return null;
  return {
    id:snap.id,
    title:snap.title,
    author:snap.author||"",
    category:"",
    price:snap.price,
    image:snap.image||"",
    href:bookDetailHref(snap.id),
    stock:snap.stock,
    stockStatus:snap.stockStatus||"",
    isActive:true,
    __cartDisplayPreview:true
  };
}
function pruneCartDisplaySnapshots(store){
  const allowed=new Set(cart().map(item=>String(item.id)));
  const src=store||readCartDisplayStore();
  const next=emptyCartDisplayStore();
  for(const id of allowed){
    if(src.items[id])next.items[id]=src.items[id];
  }
  writeCartDisplayStore(next);
  return next;
}
function upsertCartDisplaySnapshot(book){
  const snap=snapshotFromBook(book);
  if(!snap)return;
  const store=readCartDisplayStore();
  store.items[snap.id]=snap;
  pruneCartDisplaySnapshots(store);
}
function refreshCartDisplaySnapshotsFromCatalog(){
  const store=readCartDisplayStore();
  const next=emptyCartDisplayStore();
  for(const item of cart()){
    const live=find(item.id);
    const snap=live?snapshotFromBook(live):store.items[String(item.id)];
    if(snap)next.items[String(snap.id)]=snap;
  }
  writeCartDisplayStore(next);
}
function migrateCartDisplaySnapshots(prevItems){
  const store=readCartDisplayStore();
  const next=emptyCartDisplayStore();
  const current=cart();
  for(const item of current){
    const id=String(item.id);
    let snap=store.items[id];
    if(!snap&&Array.isArray(prevItems)){
      const prev=prevItems.find(p=>String(resolveStoredBookId(p.id))===id||canonicalId(p.id)===canonicalId(id)||String(p.id)===id);
      if(prev)snap=store.items[String(prev.id)];
    }
    if(snap){
      const clean=sanitizeCartDisplaySnapshot({...snap,id},id);
      if(clean)next.items[id]=clean;
    }
  }
  writeCartDisplayStore(next);
}
function cartHasUsableDisplayPreview(){
  const items=cart();
  if(!items.length)return false;
  const store=readCartDisplayStore();
  return items.every(item=>{
    const snap=store.items[String(item.id)];
    return !!(snap&&snap.title&&snap.title!==String(item.id));
  });
}
function cartItemSkeletonMarkup(){
  return `<div class="cart-item is-skeleton" aria-hidden="true">
      <div class="cart-item-cover"><span class="cart-skel-cover"></span></div>
      <div class="cart-item-body">
        <div class="home-skel-line home-skel-line-title"></div>
        <div class="home-skel-line home-skel-line-meta"></div>
        <div class="cart-item-toolbar">
          <span class="home-skel-line cart-skel-chip"></span>
          <span class="home-skel-line cart-skel-chip"></span>
        </div>
      </div>
    </div>`;
}
function showCartBootSkeleton(count){
  const host=document.querySelector("#cartItems");
  if(!host)return;
  const n=Math.max(1,Math.min(8,Number(count)||1));
  host.innerHTML=Array.from({length:n},cartItemSkeletonMarkup).join("");
  host.setAttribute("aria-busy","true");
  const layout=document.querySelector("#cartLayout");
  if(layout)layout.setAttribute("data-empty","false");
  const aside=document.querySelector("#cartAside");
  if(aside)aside.hidden=true;
  const checkout=document.querySelector("#checkoutCard");
  if(checkout)checkout.hidden=true;
  const summaryHost=document.querySelector("#cartSummaryHost");
  if(summaryHost)summaryHost.innerHTML="";
}
function paintCartBootState(){
  if(!isCartDocument())return;
  if(cartWaitingForRemoteBooks()){
    if(cartHasUsableDisplayPreview())cartPage();
    else showCartBootSkeleton(cart().length);
    updateBadge();
    return;
  }
  cartPage();
}
function homepageVisibleBooks(result){
  const items=(result&&result.items||[]).filter(isStorefrontVisible);
  if(remoteCatalog.configured&&result&&result.source==="static"){
    return items.filter(book=>!isSampleDemoCover(book.image));
  }
  return items;
}
function homeCarouselSkeletonMarkup(count=4){
  const n=Math.max(1,Number(count)||4);
  return Array.from({length:n},()=>`<article class="home-carousel-card is-skeleton" aria-hidden="true">
      <div class="home-carousel-cover"><span class="home-skel-cover"></span></div>
      <div class="home-carousel-info">
        <div class="home-skel-line home-skel-line-title"></div>
        <div class="home-skel-line home-skel-line-meta"></div>
      </div>
    </article>`).join("");
}
function homeFeatureCardSkeletonMarkup(){
  return `<article class="home-feature-card is-skeleton" aria-hidden="true">
      <div class="home-feature-cover"><span class="home-skel-cover"></span></div>
      <div class="home-feature-info">
        <div class="home-skel-line home-skel-line-title"></div>
        <div class="home-skel-line home-skel-line-meta"></div>
      </div>
    </article>`;
}
function homeFeaturedSkeletonTrack(count){
  return `<div class="home-featured-row"><div class="home-featured-track">${Array.from({length:count},homeFeatureCardSkeletonMarkup).join("")}</div></div>`;
}
function readShopOwner(){
  try{return String(localStorage.getItem(SHOP_OWNER_KEY)||"").trim()}catch(e){return ""}
}
function writeShopOwner(owner){
  try{
    if(owner)localStorage.setItem(SHOP_OWNER_KEY,owner);
    else localStorage.removeItem(SHOP_OWNER_KEY);
  }catch(e){}
}
function stampShopOwner(){
  const current=readShopOwner();
  if(current===SHOP_OWNER_STALE){
    writeShopOwner(SHOP_OWNER_GUEST);
    return;
  }
  const uid=liveShopUserId();
  if(uid){writeShopOwner(String(uid));return}
  if(current&&current!==SHOP_OWNER_GUEST)return;
  if(typeof console!=="undefined"&&isPreviewShopDebug()){
    console.info("[kutadgu-shop-debug]",{event:"stamp-owner",from:current||"(empty)",to:"guest",hadUser:false});
  }
  writeShopOwner(SHOP_OWNER_GUEST);
}
function peekPersistedShopUserId(){
  try{
    const key=String((window.KUTADGU_MEMBER_AUTH_STORAGE_KEY)||"kutadgu-member-auth-v1");
    if(typeof window.kutadguPeekPersistedAuthUserId==="function"){
      return String(window.kutadguPeekPersistedAuthUserId(key)||"");
    }
    const raw=localStorage.getItem(key);
    if(!raw)return "";
    const parsed=JSON.parse(raw);
    if(!parsed||typeof parsed!=="object"||Array.isArray(parsed))return "";
    const session=parsed.currentSession&&typeof parsed.currentSession==="object"&&!Array.isArray(parsed.currentSession)
      ?parsed.currentSession
      :parsed;
    if(!session||typeof session!=="object"||Array.isArray(session))return "";
    const token=String(session.access_token||"").trim();
    const uid=String(session.user&&session.user.id||"").trim();
    if(!token||!uid)return "";
    const rawExp=session.expires_at!=null?session.expires_at
      :(session.expiresAt!=null?session.expiresAt
      :(parsed.expiresAt!=null?parsed.expiresAt:null));
    if(rawExp===""||rawExp==null)return "";
    const expiresAt=Number(rawExp);
    if(!Number.isFinite(expiresAt)||expiresAt<=0)return "";
    const expiresAtMs=expiresAt>1e12?expiresAt:expiresAt*1000;
    if(expiresAtMs<=Date.now())return "";
    return uid;
  }catch(err){}
  return "";
}
function liveShopUserId(){
  return String(window.KutadguMember&&window.KutadguMember.getUser&&window.KutadguMember.getUser()?.id||"").trim();
}
function currentShopUserId(){
  const live=liveShopUserId();
  if(live)return live;
  return peekPersistedShopUserId();
}
function shopOwnerAllowsLocalDisplay(owner,uid){
  const currentOwner=owner==null?readShopOwner():String(owner||"").trim();
  if(!currentOwner||currentOwner===SHOP_OWNER_GUEST)return true;
  if(currentOwner===SHOP_OWNER_STALE)return false;
  const currentUid=uid==null?currentShopUserId():String(uid||"").trim();
  if(!currentUid)return false;
  return currentUid===currentOwner;
}
function isShopOwnerUuid(owner){
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(owner||"").trim());
}
function identityBootstrapPending(){
  const owner=readShopOwner();
  if(!isShopOwnerUuid(owner))return false;
  if(currentShopUserId())return false;
  const member=window.KutadguMember;
  if(member&&typeof member.sessionBootDone==="function"&&member.sessionBootDone())return false;
  return true;
}
function shopStateWriteAllowed(){
  if(shopOwnerAllowsLocalDisplay())return true;
  const owner=readShopOwner();
  if(owner===SHOP_OWNER_STALE)return true;
  if(liveShopUserId())return false;
  if(identityBootstrapPending())return false;
  return !owner;
}
const pendingShopIntents=[];
function dropPendingShopIntents(){pendingShopIntents.length=0}
function canRecoverOrphanedOwnerForGuestWrite(){
  if(liveShopUserId())return false;
  if(currentShopUserId())return false;
  if(identityBootstrapPending())return false;
  const owner=readShopOwner();
  if(owner===SHOP_OWNER_STALE)return true;
  if(!isShopOwnerUuid(owner))return false;
  const member=window.KutadguMember;
  if(!member||typeof member.sessionBootDone!=="function")return false;
  return member.sessionBootDone()===true;
}
function recoverOrphanedOwnerForGuestWrite(){
  if(!canRecoverOrphanedOwnerForGuestWrite())return false;
  try{localStorage.removeItem(CART_KEY)}catch(e){}
  try{localStorage.removeItem(SET_CART_KEY)}catch(e){}
  try{localStorage.removeItem(FAV_KEY)}catch(e){}
  try{localStorage.removeItem(CART_DISPLAY_KEY)}catch(e){}
  writeShopOwner(SHOP_OWNER_GUEST);
  dropPendingShopIntents();
  return true;
}
function recoverStaleOwnerForGuestWrite(){
  return recoverOrphanedOwnerForGuestWrite();
}
function enqueueShopIntent(kind,payload){
  const owner=readShopOwner();
  if(!identityBootstrapPending()||!isShopOwnerUuid(owner))return false;
  if(pendingShopIntents.length>=20)return false;
  pendingShopIntents.push({owner,kind,payload});
  return true;
}
function replayPendingShopIntents(){
  const uid=currentShopUserId();
  if(!uid){
    if(!identityBootstrapPending())dropPendingShopIntents();
    return;
  }
  const replay=pendingShopIntents.filter(item=>item.owner===uid);
  dropPendingShopIntents();
  for(const intent of replay){
    if(intent.kind==="add")add(intent.payload.id,intent.payload.qty||1);
    else if(intent.kind==="fav"||intent.kind==="fav-add"){
      if(!favHas(intent.payload.id))toggleFav(intent.payload.id);
    }
  }
}
function alignCartDisplayAfterMemberSync(prevItems){
  if(!shopOwnerAllowsLocalDisplay())return;
  migrateCartDisplaySnapshots(prevItems);
  if(catalogBootSettled)refreshCartDisplaySnapshotsFromCatalog();
}
const get=(k,d=[])=>{try{return JSON.parse(localStorage.getItem(k))||d}catch(e){return d}};
const set=(k,v)=>{
  try{
    if((k===CART_KEY||k===SET_CART_KEY||k===FAV_KEY)&&!shopStateWriteAllowed())return false;
    const ownerBefore=readShopOwner();
    localStorage.setItem(k,JSON.stringify(v));
    if(k===CART_KEY||k===SET_CART_KEY||k===FAV_KEY)stampShopOwner();
    if(ownerBefore!==SHOP_OWNER_STALE)window.KutadguMember?.syncKey?.(k,v);
    return true;
  }catch(error){
    console.warn("Local storage is unavailable; the current action was not saved.",error);
    toast("ساقلاش مۇمكىن بولمىدى؛ تور كۆرگۈچ ساقلاش ئىجازىتىنى تەكشۈرۈڭ.");
    return false;
  }
};
function isProductionStorefront(){
  try{
    const host=String(location.hostname||"").toLowerCase();
    if(host==="www.kutadgubilik.com"||host==="kutadgubilik.com")return true;
    if(typeof window.kutadguIsProductionAuthHost==="function")return !!window.kutadguIsProductionAuthHost(host);
  }catch(e){}
  return false;
}
function requiresRemoteProductAuthority(){
  if(window.KUTADGU_REQUIRE_REMOTE_PRODUCT_AUTHORITY===true)return true;
  if(window.KUTADGU_REQUIRE_REMOTE_PRODUCT_AUTHORITY===false)return false;
  return isProductionStorefront()||!!remoteCatalog.available;
}
function visibilityContext(){
  return {
    remoteAvailable:!!remoteCatalog.available,
    remoteConfigured:!!remoteCatalog.configured,
    requireRemoteAuthority:requiresRemoteProductAuthority(),
    production:isProductionStorefront(),
    inactiveKeys:inactiveRemoteKeys
  };
}
function isStorefrontVisible(book){
  const fn=window.KutadguVisibility?.isStorefrontVisible;
  if(fn)return fn(book,visibilityContext());
  if(!book||!String(book.id||"").trim())return false;
  if(book.isActive===false)return false;
  if(remoteCatalog.available){
    if(inactiveRemoteKeys.has(String(book.id||"")))return false;
    if(book.legacyId&&inactiveRemoteKeys.has(String(book.legacyId)))return false;
  }
  if(requiresRemoteProductAuthority()){
    if(book.isRemote!==true)return false;
    if(!isCanonicalBookId(book.id))return false;
  }
  return true;
}
function indexCatalogBook(book){
  if(!book?.id)return;
  const key=String(book.id);
  // select=* does not embed book_credits. Keep identities already loaded for this id.
  if(book.credits==null){
    const previous=catalogCache.get(key)||bookLookupFallback.get(key);
    if(previous&&previous!==book&&Array.isArray(previous.credits))book.credits=previous.credits;
  }
  catalogCache.set(key,book);
  bookLookupFallback.set(String(book.id),book);
  persistBookAliases(book);
  if(book.legacyId){
    catalogCache.set(String(book.legacyId),book);
    bookLookupFallback.set(String(book.legacyId),book);
  }
}
function persistedAliases(){
  const raw=get(ALIAS_KEY,{});
  return raw&&typeof raw==="object"&&!Array.isArray(raw)?raw:{};
}
function persistBookAliases(book){
  if(!book?.id||!book.legacyId||String(book.id)===String(book.legacyId))return;
  const current=persistedAliases();
  const next=Legacy.rememberBookAliases?Legacy.rememberBookAliases(book,current):{...current,[String(book.id)]:String(book.legacyId),[String(book.legacyId)]:String(book.id)};
  if(JSON.stringify(next)===JSON.stringify(current))return;
  try{localStorage.setItem(ALIAS_KEY,JSON.stringify(next))}catch(error){}
}
function isUnauthorizedStaticDemoId(id){
  const raw=String(id||"").trim();
  if(!raw)return false;
  if(isCanonicalBookId(raw))return false;
  const resolved=String(resolveStoredBookId(raw)||raw);
  if(isCanonicalBookId(resolved))return false;
  const book=find(raw);
  if(book&&book.isRemote===true&&isCanonicalBookId(book.id))return false;
  return true;
}
function pruneUnauthorizedLocalShopItems(){
  if(!requiresRemoteProductAuthority())return;
  try{
    const cartItems=get(CART_KEY,[]);
    if(Array.isArray(cartItems)){
      const next=cartItems.filter(item=>item&&item.id&&!isUnauthorizedStaticDemoId(item.id));
      if(next.length!==cartItems.length)localStorage.setItem(CART_KEY,JSON.stringify(next));
    }
    const favItems=get(FAV_KEY,[]);
    if(Array.isArray(favItems)){
      const next=favItems.filter(id=>id&&!isUnauthorizedStaticDemoId(id));
      if(next.length!==favItems.length)localStorage.setItem(FAV_KEY,JSON.stringify(next));
    }
  }catch(e){}
}
function rebuildVisibleCatalog(){
  C=uniqueVisibleBooks([...catalogCache.values()]).filter(isStorefrontVisible);
  window.KUTADGU_LIVE_CATALOG=C;
  pruneUnauthorizedLocalShopItems();
  return C;
}
function beginRemoteVisibleCatalog(){
  if(remoteVisible)return;
  catalogCache.clear();
  remoteVisible=true;
}
function refreshStorefrontVisibility(){
  rebuildVisibleCatalog();
  syncStaticCards();
  decorateDetail();
  renderFavoritesPage();
  cartPage();
}
function restoreStaticVisibleCatalog(){
  catalogCache.clear();
  remoteVisible=false;
  inactiveRemoteKeys=new Set();
  STATIC_CATALOG.forEach(indexCatalogBook);
  rebuildVisibleCatalog();
}
const find=id=>{
  const key=String(id||"").trim();
  if(!key)return;
  if(Legacy.lookupBook){
    return Legacy.lookupBook(key,{
      cache:catalogCache,
      fallback:bookLookupFallback,
      staticBooks:STATIC_CATALOG,
      aliases:persistedAliases()
    })||undefined;
  }
  return catalogCache.get(key)||bookLookupFallback.get(key)||STATIC_CATALOG.find(book=>String(book.id)===key||String(book.legacyId)===key);
};
function canonicalId(id){
  const book=find(id);
  return book?.id||String(id||"");
}
function storefrontPreviewHost(){
  const host=String(location.hostname||"");
  return /\.pages\.dev$/i.test(host)||host==="localhost"||host==="127.0.0.1";
}
function catalogBooksHref(){
  return storefrontPreviewHost()?"books.html":"/books";
}
function cartBookHref(id){
  const raw=String(id||"").trim();
  if(storefrontPreviewHost()&&/^\d+$/.test(raw))return `/book-shell.html?id=${encodeURIComponent(raw)}`;
  return bookDetailHref(raw,"");
}
const HOMEPAGE_DOCUMENT_TITLE="قۇتادغۇبىلىك كىتابخانىسى";
function bookDetailHref(id, fallbackHref){
  const Seo=window.KutadguBookSeo||{};
  const raw=String(id||"").trim();
  if(Seo.bookPath){
    const path=Seo.bookPath(raw);
    if(path)return path;
  }
  if(/^\d+$/.test(raw))return `/book/${raw}`;
  const fallback=String(fallbackHref||"").trim();
  if(fallback)return fallback;
  return raw?`book.html?id=${encodeURIComponent(raw)}`:"/book.html";
}
function storefrontAssetPath(src){
  const value=String(src||"").trim();
  if(!value||value==="#")return value;
  if(/^(javascript|data|vbscript|file|blob):/i.test(value))return "";
  if(/^(https?:)?\/\//i.test(value)||value.startsWith("/"))return value;
  return "/"+value.replace(/^\.\//,"");
}
const STOREFRONT_CATEGORY_HUBS={
  "adabiyat.html":"/books",
  "adabiyat-roman.html":"/books/adabiyat-roman",
  "children.html":"/books/children",
  "dastanlar.html":"/books/dastanlar",
  "derslik.html":"/books/derslik",
  "dini.html":"/books/dini",
  "dunya-edebiyati.html":"/books/dunya-edebiyati",
  "hekayiler.html":"/books/hekayiler",
  "romanlar.html":"/books/romanlar",
  "sheirlar.html":"/books/sheirlar",
  "tarikhiy-romanlar.html":"/books/tarikhiy-romanlar",
  "terbiye.html":"/books/terbiye",
  "tibb.html":"/books/tibb",
  "universal.html":"/books/universal",
  "uyghur-adabiyati.html":"/books/uyghur-adabiyati",
  "dictionary.html":"/books/dictionary",
  "grammar.html":"/books/grammar",
  "iqtisad.html":"/books/iqtisad",
  "taamlar.html":"/books/taamlar"
};
const STOREFRONT_APP_PAGES={
  "account.html":"/account",
  "books.html":"/books",
  "cart.html":"/cart",
  "favorites.html":"/favorites",
  "index.html":"/",
  "my-books.html":"/my-books",
  "order-info.html":"/order-info",
  "privacy.html":"/privacy",
  "returns.html":"/returns"
};
function storefrontKnownPageParts(raw){
  const t=String(raw||"").trim();
  if(!t||/^(?:javascript|data|vbscript|file|blob)\s*:/i.test(t)||t.startsWith("//")||/[<>"'`]/.test(t))return null;
  let path=t;
  let hash="";
  const hashAt=t.indexOf("#");
  if(hashAt>=0){hash=t.slice(hashAt);path=t.slice(0,hashAt)}
  path=path.split("?")[0].replace(/^\.\//,"");
  if(/^https?:\/\//i.test(path)){
    try{
      const url=new URL(path);
      if(typeof location==="undefined"||url.origin!==location.origin)return null;
      path=url.pathname||"/";
    }catch(e){return null}
  }
  const file=String(path.split("/").pop()||"").toLowerCase();
  return {file,hash,path};
}
function storefrontCategoryHref(source){
  const parts=storefrontKnownPageParts(source);
  if(!parts||!parts.file)return "/#books";
  if(STOREFRONT_CATEGORY_HUBS[parts.file])return STOREFRONT_CATEGORY_HUBS[parts.file]+parts.hash;
  const numbered=parts.file.match(/^([a-z0-9-]+)-\d+\.html$/);
  if(numbered&&STOREFRONT_CATEGORY_HUBS[numbered[1]+".html"])return STOREFRONT_CATEGORY_HUBS[numbered[1]+".html"]+parts.hash;
  return "/#books";
}
function storefrontAppHref(page,fallback="/"){
  const parts=storefrontKnownPageParts(page);
  if(!parts||!parts.file)return fallback;
  if(parts.file==="index.html"&&parts.hash==="#books")return "/#books";
  const dest=STOREFRONT_APP_PAGES[parts.file];
  if(!dest)return fallback;
  if(dest==="/")return "/"+parts.hash;
  return dest+parts.hash;
}
function storefrontPageFile(){
  if(window.KutadguRoutes)return window.KutadguRoutes.pageFile(location.pathname);
  return (location.pathname||"/").split("/").pop().split(/[?#]/)[0]||"";
}
function isStorefrontHomepage(){
  const file=storefrontPageFile();
  return file===""||file==="index.html";
}
function isBookDetailDocument(){
  if(isStorefrontHomepage())return false;
  if(document.body.hasAttribute("data-dynamic-book"))return true;
  const Seo=window.KutadguBookSeo||{};
  if(Seo.isBookDetailPath&&Seo.isBookDetailPath(location.pathname))return true;
  if(storefrontPageFile()==="book.html")return true;
  return !!document.querySelector(".book-detail-page,.book-detail-info");
}
function maybeRedirectLegacyBookUrl(){
  const Seo=window.KutadguBookSeo||{};
  const next=Seo.legacyBookRedirectPath?Seo.legacyBookRedirectPath(location):"";
  if(!next)return false;
  location.replace(next+(location.hash||""));
  return true;
}
function applyHomepageDocumentTitle(){
  document.title=HOMEPAGE_DOCUMENT_TITLE;
}
const appConfig=()=>window.KUTADGU_APP_CONFIG||{};
/* Best sellers are hidden from readers for now. true brings back the home carousel tab, the sort and «تاللانما» choices
   and the card badge (premium-ux.js reads it from window.kutadguShop). */
const SHOW_BEST_SELLERS=false;
const featureEnabled=name=>appConfig().featureFlags?.[name]!==false;
const trackEvent=(name,data={})=>{try{window.KutadguAnalytics?.track?.(name,data)}catch(err){}};
function noteStorefrontEngagement(action,bookId){
  try{
    const id=String(bookId||"").trim();
    if(action!=="cart"&&action!=="detail")return;
    if(!/^[1-9][0-9]*$/.test(id))return;
    const api=window.KutadguBookViews;
    if(api&&typeof api.recordEngagement==="function"){api.recordEngagement(action,id);return}
    const q=window.__kutadguEngagementQueue||(window.__kutadguEngagementQueue=[]);
    q.push({action,bookId:id,at:Date.now()});
  }catch(err){}
}
function ensureBookViewCounts(){
  try{
    if(document.querySelector('script[src*="kutadgu-book-views.js"]'))return;
    loadAssetScript("/kutadgu-book-views.js?v=7","kutadguBookViewsScript").catch(()=>{});
  }catch(err){}
}
const trackedBookViews=new Set();
function trackBookViewOnce(book){
  try{
    if(!book)return;
    const id=String(book.id||"").trim();
    const canonical=/^\d+$/.test(id)?id:(window.KutadguLegacyIds?.isCanonicalBookId?.(id)?id:"");
    if(!canonical)return;
    if(trackedBookViews.has(canonical))return;
    trackedBookViews.add(canonical);
    trackEvent("book_view",{bookId:canonical,legacyId:book.legacyId||"",category:book.category||""});
  }catch(err){}
}
function confirmedCatalogTotal(result){
  try{
    const fn=window.KutadguAnalyticsCore&&window.KutadguAnalyticsCore.confirmedResultCount;
    if(typeof fn==="function")return fn(result);
  }catch(err){}
  if(!result||typeof result!=="object")return null;
  if(result.discovery)return null;
  if(result.source==="static"){
    const total=Number(result.total);
    return Number.isFinite(total)&&total>=0?total:null;
  }
  const header=result.contentRange!=null?String(result.contentRange):"";
  const match=header.match(/\/(\d+|\*)$/);
  if(match&&match[1]!=="*"){
    const exact=Number(match[1]);
    if(Number.isFinite(exact)&&exact>=0)return exact;
  }
  const status=Number(result.status);
  const offset=Number(result.offset);
  const rowCount=Number(result.rowCount);
  if(status===200&&offset===0&&rowCount===0)return 0;
  if(result.source==="supabase"&&!Object.prototype.hasOwnProperty.call(result,"status")&&!Object.prototype.hasOwnProperty.call(result,"contentRange")){
    const ranked=Number(result.total);
    if(Number.isFinite(ranked)&&ranked>=0)return ranked;
  }
  return null;
}
function trackSearchQuery(query,resultCount){
  try{
    const events=window.KutadguAnalyticsCore?.searchEvents
      ?window.KutadguAnalyticsCore.searchEvents(query,resultCount)
      :(String(query||"").trim()?[{name:"search",data:{query:String(query).trim().slice(0,80),results:(resultCount===null||resultCount===undefined||resultCount===""||!Number.isFinite(Number(resultCount))?null:Math.max(0,Number(resultCount)))}}]:[]);
    events.forEach(ev=>trackEvent(ev.name,ev.data));
  }catch(err){}
}
// A search is logged when it is submitted (Enter or the button) or after a pause of about 1.5 seconds,
// and only once: half-typed words are replaced by the next result before they are sent.
let searchSubmitMark=false;
let searchLogger=null;
function markSearchSubmitted(){searchSubmitMark=true}
function getSearchLogger(){
  if(searchLogger)return searchLogger;
  const core=window.KutadguAnalyticsCore;
  if(!core||typeof core.createSearchLogger!=="function")return null;
  searchLogger=core.createSearchLogger(trackSearchQuery);
  const flushPending=()=>{try{searchLogger.flush()}catch(err){}};
  window.addEventListener("pagehide",flushPending);
  document.addEventListener("visibilitychange",()=>{if(document.visibilityState==="hidden")flushPending()});
  return searchLogger;
}
function askBookMarkup(query){
  const rank=window.KutadguSearchRank;
  if(rank&&typeof rank.askBookHtml==="function")return rank.askBookHtml(String(query||"").trim());
  return '<div class="kt-ask-book"><p class="kt-ask-msg">بۇ كىتاب تور بېتىمىزدە يوق. كىتابخانىمىزدىن سوراڭ.</p></div>';
}
function trackCompletedSearch(query,result){
  const total=confirmedCatalogTotal(result);
  const submitted=searchSubmitMark;
  searchSubmitMark=false;
  const logger=getSearchLogger();
  if(!logger){trackSearchQuery(query,total);return}
  logger.record(query,total,submitted);
}

function supabasePublicConfig(){
  const c=window.KUTADGU_SUPABASE_CONFIG||{};
  return {
    url:String(c.url||"").replace(/\/+$/,""),
    key:String(c.anonKey||c.publishableKey||"")
  };
}

function normalizeRemoteBook(row,index=0){return normalizeCatalogBook(row,index,true)}

function refreshCatalogCache(books=[]){
  const list=(books||[]).filter(book=>book?.id);
  if(remoteCatalog.available&&list.length)beginRemoteVisibleCatalog();
  list.forEach(indexCatalogBook);
  rebuildVisibleCatalog();
  return list;
}

function isPlaceholderAuthor(value){
  const author=String(value||"").replace(/\s+/g," ").trim();
  return !author||author==="—"||author==="ئاپتور ئىسمى";
}
function storefrontAuthor(book){
  const author=book&&book.author;
  return isPlaceholderAuthor(author)?"":String(author).trim();
}
function storefrontIsbn(book){
  return String(book&&book.isbn||"").replace(/[\s-]+/g,"").trim();
}
function cleanSearchTerm(value){
  return String(value||"").replace(/[%_*,()]/g," ").replace(/\s+/g," ").trim().slice(0,120);
}

function pageSize(){return window.innerWidth<=700?12:24}

function normalizeQueryState(input={}){
  const requested=Number(input.pageSize);
  const sources=normalizeSourceList(input);
  const source=String(input.source||"").trim();
  return {
    ...QUERY_DEFAULTS,
    ...input,
    offset:Math.max(0,Number(input.offset)||0),
    pageSize:Math.max(1,Math.min(100,Number.isFinite(requested)?requested:pageSize())),
    search:cleanSearchTerm(input.search),
    creditId:creditLib().normalizeCreditId?creditLib().normalizeCreditId(input.creditId):"",
    creditRole:creditLib().normalizeRole?creditLib().normalizeRole(input.creditRole):"",
    source:source||(sources.length===1?sources[0]:""),
    sources:source?null:(sources.length>1?sources:null),
    minPrice:input.minPrice===""||input.minPrice===null||input.minPrice===undefined?null:Number(input.minPrice),
    maxPrice:input.maxPrice===""||input.maxPrice===null||input.maxPrice===undefined?null:Number(input.maxPrice),
    includeInactive:!!input.includeInactive
  };
}

function staticQueryPage(input={}){
  const state=normalizeQueryState(input),Rank=window.KutadguSearchRank||{},searchNormalize=Rank.normalizeText||normalizeText,q=searchNormalize(state.search);
  let rows=STATIC_CATALOG.filter(isStorefrontVisible);
  if(state.ids?.length){const ids=new Set(state.ids.map(String));rows=rows.filter(book=>ids.has(book.id)||(book.legacyId&&ids.has(book.legacyId)))}
  if(state.source)rows=rows.filter(book=>book.source===state.source);
  else if(state.sources&&state.sources.length){
    const allowed=new Set(state.sources);
    rows=rows.filter(book=>allowed.has(book.source));
  }
  if(state.category)rows=rows.filter(book=>book.category===state.category);
  if(state.creditId||state.creditRole){
    rows=rows.filter(book=>creditLib().sameCredit&&creditLib().sameCredit(book,state.creditRole,state.creditId));
  }
  if(q)rows=rows.filter(book=>{
    const shape=searchDigitShape(state.search);
    const hay=storefrontStaticSearchHaystack(book,state.search);
    if(searchNormalize(hay).includes(q))return true;
    if(!shape.isbnLike&&Rank.variantMatch&&Rank.variantMatch(storefrontStaticSearchHaystack(book,state.search)+" "+(book&&book.translator||"")+" "+(book&&book.publisher||""),state.search))return true;
    if(!shape.isbnLike||!shape.digits)return false;
    const digitsFn=bibliographicLib().normalizeIsbnDigits||(value=>String(value??"").replace(/[\s-]+/g,"").replace(/[^0-9Xx]/g,""));
    const stored=searchNormalize(digitsFn(book&&book.isbn));
    return isbnSearchForms(shape.digits).some(form=>stored.includes(searchNormalize(form)));
  });
  if(Number.isFinite(state.minPrice))rows=rows.filter(book=>Number.isFinite(Number(book.price))&&Number(book.price)>=state.minPrice);
  if(Number.isFinite(state.maxPrice))rows=rows.filter(book=>Number.isFinite(Number(book.price))&&Number(book.price)<=state.maxPrice);
  if(state.newOnly)rows=rows.filter(book=>book.isNew===true);
  if(state.featured||state.recommended)rows=rows.filter(book=>book.isRecommended===true);
  if(state.bestseller&&!state.allowZeroSales)rows=rows.filter(book=>Number(book.salesCount)>0);
  if(isGlobalBooksDiscoveryState(state))return staticDiscoveryPage(state);
  if(Rank.usesSearchRelevance&&Rank.usesSearchRelevance(state)&&Rank.rankHits)rows=Rank.rankHits(rows,state.search);
  else rows=sortBooks(rows,state.sort);
  const total=rows.length,items=rows.slice(state.offset,state.offset+state.pageSize);
  return {items,total,hasMore:state.offset+items.length<total,offset:state.offset,pageSize:state.pageSize,source:"static"};
}

function remoteOrder(mode){
  if(mode==="priceLow")return "price.asc.nullslast,id.asc";
  if(mode==="priceHigh")return "price.desc.nullslast,id.asc";
  if(mode==="title")return "title.asc,id.asc";
  if(mode==="author")return "author.asc,id.asc";
  if(mode==="bestseller")return "sales_count.desc,created_at.desc.nullslast,id.asc";
  if(mode==="recommended")return "is_recommended.desc,created_at.desc.nullslast,id.asc";
  return "created_at.desc.nullslast,id.asc";
}

function searchRankApi(){
  return window.KutadguSearchRank||{};
}
function usesSearchRelevance(state){
  const Rank=searchRankApi();
  return !!(Rank.usesSearchRelevance&&Rank.usesSearchRelevance(state));
}
function searchRankKey(state){
  return JSON.stringify({
    grouped:!!volumeStorefront(),
    search:state.search||"",
    category:state.category||"",
    source:state.source||"",
    sources:state.sources||null,
    minPrice:state.minPrice,
    maxPrice:state.maxPrice,
    newOnly:!!state.newOnly,
    recommended:!!state.recommended,
    bestseller:!!state.bestseller,
    includeInactive:!!state.includeInactive,
    ids:state.ids||null,
    creditId:state.creditId||"",
    creditRole:state.creditRole||""
  });
}
function rankSelectList(){
  const cols=bibliographicLib().storefrontSearchColumns
    ?bibliographicLib().storefrontSearchColumns(window.KUTADGU_BOOKS_SCHEMA)
    :["title","author","category","isbn"];
  const select=["id"].concat(cols.filter(col=>col&&col!=="id"));
  if(select.indexOf("created_at")<0)select.push("created_at");
  return select.join(",");
}

let searchRankCache={key:"",ids:[],total:0};

function searchDigitShape(search){
  const digitsFn=bibliographicLib().normalizeIsbnDigits||(value=>String(value??"").trim().replace(/[\s-]+/g,"").replace(/[^0-9Xx]/g,"").toUpperCase());
  const digits=digitsFn(search);
  const raw=String(search??"").trim();
  const digitShaped=!!raw&&!/[^0-9Xx\s-]/.test(raw);
  return {
    digits,
    isbnLike:digitShaped&&(digits.length===10||digits.length===13),
    shortDigit:digitShaped&&digits.length>0&&digits.length<10
  };
}
/* a whole ISBN also finds the book stored under its other (10 or 13 digit) form */
function isbnSearchForms(digits){
  const forms=bibliographicLib().isbnForms?bibliographicLib().isbnForms(digits):[];
  return forms.length?forms:[digits];
}
function storefrontSearchMatchParts(columns, term, search){
  const shape=searchDigitShape(search);
  const cols=(columns||[]).filter(col=>col!=="isbn"||shape.isbnLike);
  const parts=cols.map(col=>`${col}.ilike.${term}`);
  if(shape.isbnLike&&shape.digits){
    isbnSearchForms(shape.digits).forEach(form=>{
      parts.push(`isbn.ilike.*${form}*`);
      if(/^[0-9X]+$/i.test(form))parts.push(`isbn.eq.${form}`);
    });
  }
  return parts;
}
function storefrontStaticSearchHaystack(book, search){
  const shape=searchDigitShape(search);
  if(shape.isbnLike&&bibliographicLib().staticSearchHaystack)return bibliographicLib().staticSearchHaystack(book);
  const fields=[book&&book.title,book&&book.author,book&&book.category,book&&book.translator,book&&book.publisher];
  if(shape.isbnLike)fields.push(book&&book.isbn);
  return fields.filter(Boolean).join(" ");
}
function remoteBooksUrl(input={},flags={}){
  const cfg=supabasePublicConfig(),state=normalizeQueryState(input);
  const params=new URLSearchParams({select:flags.rankFields?rankSelectList():"*"});
  if(flags.discoveryIndex)params.set("select",flags.discoveryIdOnly?"id":"id,is_active");
  if(!state.includeInactive)params.set("is_active","eq.true");
  const logic=[];
  if(state.ids?.length){
    const {numeric,legacy}=splitLookupIds(state.ids);
    const idParts=[];
    if(numeric.length)idParts.push(`id.in.(${numeric.join(",")})`);
    if(legacy.length&&legacyIdSupported())idParts.push(`legacy_id.in.(${legacy.map(quotePostgrestValue).join(",")})`);
    if(idParts.length===1&&numeric.length&&!legacy.length)params.set("id",`in.(${numeric.join(",")})`);
    else if(idParts.length===1&&legacy.length)params.set("legacy_id",`in.(${legacy.map(quotePostgrestValue).join(",")})`);
    else if(idParts.length>1)logic.push(`or(${idParts.join(",")})`);
    else params.set("id","eq.-1");
  }
  if(state.source)params.set("source",`eq.${state.source}`);
  else if(state.sources&&state.sources.length)params.set("source",`in.(${state.sources.map(quotePostgrestValue).join(",")})`);
  if(state.category)params.set("category",`eq.${state.category}`);
  if(Number.isFinite(state.minPrice))params.set("price",`gte.${state.minPrice}`);
  if(Number.isFinite(state.maxPrice))params.append("price",`lte.${state.maxPrice}`);
  if(state.bestseller&&!state.allowZeroSales)params.set("sales_count","gt.0");

  if(state.search){
    const Rank=searchRankApi();
    const term=Rank.postgrestPattern?Rank.postgrestPattern(state.search):`*${state.search.replace(/\s+/g,"*")}*`;
    const cols=bibliographicLib().storefrontSearchColumns
      ?bibliographicLib().storefrontSearchColumns(window.KUTADGU_BOOKS_SCHEMA)
      :["title","author","category"];
    const parts=storefrontSearchMatchParts(cols,term,state.search);
    logic.push(`or(${parts.join(",")})`);
  }
  if(state.newOnly)params.set("is_new","eq.true");
  if(state.featured||state.recommended)params.set("is_recommended","eq.true");
  if(logic.length===1){
    const expression=logic[0];
    params.set("or",`(${expression.slice(3,-1)})`);
  }  else if(logic.length>1)params.set("and",`(${logic.join(",")})`);
  params.set("order",flags.discoveryIndex||flags.rankFields?"id.asc":remoteOrder(state.sort));
  if(creditLib().applyCreditFilter)creditLib().applyCreditFilter(params,state);
  return {url:`${cfg.url}/rest/v1/books?${params.toString()}`,state,cfg};
}

function totalFromContentRange(value){
  const match=String(value||"").match(/\/(\d+|\*)$/);
  return match&&match[1]!=="*"?Number(match[1]):null;
}

async function loadSearchRankIndex(state,options={}){
  const Rank=searchRankApi();
  const key=searchRankKey(state);
  if(searchRankCache.key===key&&Array.isArray(searchRankCache.ids))return searchRankCache;
  const grouped=volumeStorefront();
  if(grouped&&!state.includeInactive){
    const pageSize=grouped.MAX_PAGE_SIZE||100;
    let from=0,rows=[],total=null,near=false;
    for(;;){
      const page=await grouped.queryCatalog({...state,offset:from,pageSize,sort:"title"},{signal:options.signal});
      const chunk=Array.isArray(page.items)?page.items:[];
      if(page.near)near=true;
      rows=rows.concat(chunk);
      if(Number.isFinite(page.total))total=page.total;
      if(chunk.length<pageSize||(Number.isFinite(total)&&rows.length>=total))break;
      from+=pageSize;
    }
    const ranked=(Rank.rankHits?Rank.rankHits(rows,state.search):rows)
      .map(row=>String(row&&row.unit_key||""))
      .filter(value=>/^(?:book|group):[1-9][0-9]*$/.test(value));
    searchRankCache={key,ids:ranked,total:ranked.length,near};
    return searchRankCache;
  }
  const pageSize=1000;
  let from=0,rows=[],total=null;
  for(;;){
    const {url,cfg}=remoteBooksUrl({...state,offset:from,pageSize,sort:"title"},{rankFields:true});
    const to=from+pageSize-1;
    const response=await fetch(url,{
      signal:options.signal,
      headers:{
        apikey:cfg.key,Authorization:`Bearer ${cfg.key}`,Prefer:"count=exact",
        "Range-Unit":"items",Range:`${from}-${to}`
      }
    });
    if(!response.ok&&response.status!==416){
      let body="";
      try{body=await response.text()}catch(err){body=""}
      const missing=bibliographicLib().missingColumnsFromError
        ?bibliographicLib().missingColumnsFromError({message:body})
        :[];
      if(missing.length&&!options._rankBibRetry){
        disableBibliographicColumns(bibliographicLib().BIB_OPTIONAL_COLS||missing);
        searchRankCache={key:"",ids:[],total:0};
        return loadSearchRankIndex(state,{...options,_rankBibRetry:true});
      }
      throw new Error(`Catalog query failed (HTTP ${response.status})`);
    }
    const chunk=response.status===416?[]:await response.json();
    if(!Array.isArray(chunk))throw new Error("Catalog query returned invalid data");
    rows=rows.concat(chunk);
    const exactTotal=totalFromContentRange(response.headers.get("content-range"));
    if(Number.isFinite(exactTotal))total=exactTotal;
    if(chunk.length<pageSize||(Number.isFinite(total)&&rows.length>=total))break;
    from+=pageSize;
  }
  const ranked=(Rank.rankHits?Rank.rankHits(rows,state.search):rows).map(row=>String(row&&row.id||"")).filter(Boolean);
  searchRankCache={key,ids:ranked,total:ranked.length};
  return searchRankCache;
}

async function fetchRankedRemotePage(state,options={}){
  const index=await loadSearchRankIndex(state,options);
  const slice=index.ids.slice(state.offset,state.offset+state.pageSize);
  if(!slice.length){
    return {items:[],total:index.total,hasMore:false,offset:state.offset,pageSize:state.pageSize,source:"supabase"};
  }
  const page=await fetchRemotePage({
    ids:slice,
    pageSize:slice.length,
    offset:0,
    sort:"new",
    includeInactive:state.includeInactive
  },{...options,_rankedPage:true});
  const grouped=volumeStorefront();
  const byId=new Map((page.items||[]).map(book=>[
    grouped?String(book.unitKey||""):String(book.id),
    book
  ]));
  const items=slice.map(id=>byId.get(String(id))).filter(Boolean);
  return {
    items,
    total:index.total,
    near:!!index.near,
    hasMore:state.offset+slice.length<index.total,
    offset:state.offset,
    pageSize:state.pageSize,
    source:"supabase"
  };
}

function visitOrderApi(){return window.KutadguVisitOrder||null}
function isGlobalBooksDiscoveryState(state){
  if(state&&(state.creditId||state.creditRole))return false;
  const api=visitOrderApi();
  return !!(api&&api.isDiscoveryListing&&api.isDiscoveryListing(state));
}
function visitSessionStorage(){
  try{
    if(typeof sessionStorage==="undefined")return null;
    const probe="kutadgu-books-visit-probe";
    sessionStorage.setItem(probe,"1");
    sessionStorage.removeItem(probe);
    return sessionStorage;
  }catch(e){return null}
}
function abortError(){
  const error=new Error("The operation was aborted");
  error.name="AbortError";
  return error;
}
function discoveryPageResult(page,source){
  return {
    items:page.items,
    total:page.snapshotTotal,
    hasMore:page.hasMore,
    offset:page.offset,
    nextOffset:page.nextOffset,
    examined:page.examined,
    snapshotTotal:page.snapshotTotal,
    pageSize:page.pageSize,
    source,
    discovery:true
  };
}
function staticDiscoveryPage(state){
  const api=visitOrderApi();
  const store=api.visitStore(visitSessionStorage());
  let visit=store.load();
  if(!visit||!Array.isArray(visit.ids)){
    const ids=api.canonicalIds(STATIC_CATALOG.filter(isStorefrontVisible).map(book=>({id:book.id,is_active:book.isActive!==false})),{allowNonCanonical:true});
    const seed=api.newSeed();
    visit={seed,ids:api.permuteIds(ids,seed),cursor:0};
    store.save(visit);
    visit=store.load()||visit;
  }
  const page=api.walkSnapshot(visit.ids,state.offset,state.pageSize,id=>{
    const book=find(id)||STATIC_CATALOG.find(row=>String(row.id)===String(id));
    return book&&isStorefrontVisible(book)?book:null;
  },state.discoveryMaxCursor);
  return discoveryPageResult(page,"static");
}
async function loadDiscoveryIdIndexOnce(options,idOnly){
  const api=visitOrderApi();
  return api.collectIdIndex(async(from,requested)=>{
    if(options.signal?.aborted)throw abortError();
    const {url,cfg}=remoteBooksUrl({
      offset:from,pageSize:requested,sort:"new",search:"",category:"",source:"",sources:null,ids:null,
      includeInactive:false,minPrice:null,maxPrice:null,featured:false,recommended:false,bestseller:false,newOnly:false
    },{discoveryIndex:true,discoveryIdOnly:!!idOnly});
    const to=from+requested-1;
    const response=await fetch(url,{
      signal:options.signal,
      headers:{
        apikey:cfg.key,Authorization:`Bearer ${cfg.key}`,Prefer:"count=exact",
        "Range-Unit":"items",Range:`${from}-${to}`
      }
    });
    if(!response.ok&&response.status!==416){
      let body="";
      try{body=await response.text()}catch(err){body=""}
      if(!idOnly&&/is_active/i.test(body)){
        const error=new Error("retry-id-only");
        error.code="retry-id-only";
        throw error;
      }
      throw new Error(`Catalog query failed (HTTP ${response.status})`);
    }
    const chunk=response.status===416?[]:await response.json();
    if(!Array.isArray(chunk))throw new Error("Catalog query returned invalid data");
    return {rows:chunk,status:response.status,contentRange:response.headers.get("content-range")};
  });
}
async function loadDiscoveryIdIndex(options={}){
  const grouped=volumeStorefront();
  if(grouped){
    const ids=await grouped.listUnitIds({signal:options.signal});
    return {rows:ids.map(id=>({id})),total:ids.length};
  }
  try{return await loadDiscoveryIdIndexOnce(options,false)}
  catch(error){
    if(error?.code==="retry-id-only")return loadDiscoveryIdIndexOnce(options,true);
    throw error;
  }
}
async function ensureDiscoveryVisit(options={}){
  const api=visitOrderApi();
  const store=api.visitStore(visitSessionStorage());
  let visit=store.load();
  if(visit&&Array.isArray(visit.ids))return visit;
  const index=await loadDiscoveryIdIndex(options);
  if(options.signal?.aborted)throw abortError();
  visit=store.load();
  if(visit&&Array.isArray(visit.ids))return visit;
  const ids=api.canonicalIds(index.rows,{allowNonCanonical:!!volumeStorefront()});
  const seed=api.newSeed();
  visit={seed,ids:api.permuteIds(ids,seed),cursor:0};
  store.save(visit);
  return store.load()||visit;
}
async function fetchDiscoveryRemotePage(state,options={}){
  const api=visitOrderApi();
  if(!api)throw new Error("Discovery order is unavailable");
  const visit=await ensureDiscoveryVisit(options);
  const maxCursor=Number(state.discoveryMaxCursor);
  const page=await api.collectVisiblePage(visit.ids,state.offset,state.pageSize,async(windowIds)=>{
    if(!windowIds.length)return [];
    return api.resolveIdWindow(windowIds,async(from,pageSize)=>{
      if(options.signal?.aborted)throw abortError();
      const fetched=await fetchRemotePage({
        ids:windowIds,
        pageSize,
        offset:from,
        sort:"new",
        includeInactive:false
      },{...options,_discoveryPage:true});
      return {
        rows:(fetched.items||[]).filter(isStorefrontVisible),
        count:Number.isFinite(fetched.rowCount)?fetched.rowCount:(fetched.items||[]).length,
        status:fetched.status,
        contentRange:fetched.contentRange||""
      };
    });
  },Number.isFinite(maxCursor)?maxCursor:undefined);
  return discoveryPageResult(page,"supabase");
}
function widenDiscoveryPage(input,state){
  if(!isGlobalBooksDiscoveryState(state))return state;
  const requested=Number(input&&input.pageSize);
  if(!Number.isFinite(requested))return state;
  state.pageSize=Math.max(1,Math.min(5000,requested));
  return state;
}

async function fetchRemotePage(input={},options={}){
  if(!remoteCatalog.available&&!remoteCatalog.configured)throw new Error("Supabase catalog is unavailable");
  const state=widenDiscoveryPage(input,normalizeQueryState(input));
  if(isGlobalBooksDiscoveryState(state)&&!options._discoveryPage)return fetchDiscoveryRemotePage(state,options);
  const grouped=volumeStorefront();
  if(grouped&&usesSearchRelevance(state)&&!options._rankedPage)return fetchRankedRemotePage(state,options);
  if(grouped&&!state.includeInactive){
    const page=await grouped.queryCatalog(state,{signal:options.signal});
    if(typeof options.accept==="function"&&options.accept()===false){
      return {...page,items:[],total:0,hasMore:false,rowCount:0,stale:true};
    }
    if(!remoteCatalog.available){
      remoteCatalog.available=true;
      beginRemoteVisibleCatalog();
    }
    const items=(page.items||[]).map((row,index)=>normalizeRemoteBook(row,state.offset+index)).filter(book=>book.id);
    items.filter(book=>book.catalogKind!=="group").forEach(indexCatalogBook);
    rebuildVisibleCatalog();
    const reportedTotal=page.total;
    const exactTotal=reportedTotal==null||reportedTotal===""?null:Number(reportedTotal);
    const knownTotal=Number.isFinite(exactTotal)?exactTotal:null;
    catalogStatus={source:"supabase",remoteCount:C.length,total:knownTotal,migrated:true,error:""};
    window.KUTADGU_CATALOG_STATUS=catalogStatus;
    const end=Math.max(state.offset,state.offset+items.length-1);
    return {
      ...page,
      items,
      status:200,
      contentRange:knownTotal==null?"":`${state.offset}-${end}/${knownTotal}`,
      rowCount:items.length
    };
  }
  if(usesSearchRelevance(state)&&!options._rankedPage)return fetchRankedRemotePage(state,options);
  const {url,cfg}=remoteBooksUrl(state),from=state.offset,to=from+state.pageSize-1;
  const response=await fetch(url,{
    signal:options.signal,
    headers:{
      apikey:cfg.key,Authorization:`Bearer ${cfg.key}`,Prefer:"count=exact",
      "Range-Unit":"items",Range:`${from}-${to}`
    }
  });
  if(!response.ok&&response.status!==416){
    let body="";
    try{body=await response.text()}catch(err){body=""}
    const missing=bibliographicLib().missingColumnsFromError
      ?bibliographicLib().missingColumnsFromError({message:body})
      :[];
    if(missing.length&&!options._bibRetry){
      disableBibliographicColumns(bibliographicLib().BIB_OPTIONAL_COLS||missing);
      return fetchRemotePage(input,{...options,_bibRetry:true});
    }
    throw new Error(`Catalog query failed (HTTP ${response.status})`);
  }
  const rows=response.status===416?[]:await response.json();
  if(!Array.isArray(rows))throw new Error("Catalog query returned invalid data");
  if(typeof options.accept==="function"&&options.accept()===false){
    return {items:[],total:0,hasMore:false,offset:from,pageSize:state.pageSize,source:"supabase",status:response.status,contentRange:response.headers.get("content-range")||"",rowCount:0,stale:true};
  }
  if(!remoteCatalog.available){
    remoteCatalog.available=true;
    beginRemoteVisibleCatalog();
  }
  const creditRows=state.creditId&&creditLib().dedupeCreditRows?creditLib().dedupeCreditRows(rows):rows;
  const fetched=refreshCatalogCache(creditRows.map((row,index)=>normalizeRemoteBook(row,from+index)).filter(book=>book.id));
  const items=state.includeInactive?fetched:fetched.filter(isStorefrontVisible);
  const exactTotal=totalFromContentRange(response.headers.get("content-range"));
  const received=rows.length;
  const total=Number.isFinite(exactTotal)?exactTotal:from+received+(received===state.pageSize?1:0);
  catalogStatus={source:"supabase",remoteCount:C.length,total:exactTotal,migrated:true,error:""};
  window.KUTADGU_CATALOG_STATUS=catalogStatus;
  return {
    items,total,hasMore:Number.isFinite(exactTotal)?from+received<exactTotal:received===state.pageSize,
    offset:from,pageSize:state.pageSize,source:"supabase",
    status:response.status,contentRange:response.headers.get("content-range")||"",rowCount:received
  };
}

async function queryCatalog(input={},options={}){
  const state=widenDiscoveryPage(input,normalizeQueryState(input));
  if(options.forceRecovery===true)catalogRecoveryBlockedUntil=0;
  if(remoteCatalog.configured&&!remoteCatalog.available&&Date.now()<catalogRecoveryBlockedUntil){
    throw new Error(catalogStatus.error||"كىتابلارنى يۈكلەشتە خاتالىق كۆرۈلدى.");
  }
  if((state.creditId||state.creditRole)&&!remoteCatalog.available&&!remoteCatalog.configured){
    throw new Error(catalogStatus.error||"كىتابلارنى يۈكلەشتە خاتالىق كۆرۈلدى.");
  }
  if(remoteCatalog.available||remoteCatalog.configured){
    const recovering=remoteCatalog.configured&&!remoteCatalog.available;
    try{return await fetchRemotePage(state,options)}
    catch(error){
      if(error?.name==="AbortError")throw error;
      if(remoteCatalog.configured){
        if(recovering&&!remoteCatalog.available)catalogRecoveryBlockedUntil=Date.now()+CATALOG_RECOVERY_COOLDOWN_MS;
        catalogStatus={...catalogStatus,source:"error",error:String(error?.message||error)};
        window.KUTADGU_CATALOG_STATUS=catalogStatus;
        throw error;
      }
      console.error("Supabase catalog query failed; static fallback is being used.",error);
      restoreStaticVisibleCatalog();
      catalogStatus={...catalogStatus,source:"static",error:String(error?.message||error)};
      window.KUTADGU_CATALOG_STATUS=catalogStatus;
    }
  }
  if(remoteCatalog.configured){
    throw new Error(catalogStatus.error||"كىتابلارنى يۈكلەشتە خاتالىق كۆرۈلدى.");
  }
  if(state.creditId||state.creditRole){
    throw new Error(catalogStatus.error||"كىتابلارنى يۈكلەشتە خاتالىق كۆرۈلدى.");
  }
  return staticQueryPage(state);
}

const CATALOG_PROBE_TTL_MS=10*60*1000;

function readCatalogProbe(key){
  try{
    if(typeof sessionStorage==="undefined")return null;
    const raw=sessionStorage.getItem(key);
    if(!raw)return null;
    const parsed=JSON.parse(raw);
    if(!parsed||typeof parsed!=="object")return null;
    const at=Number(parsed.at);
    if(!Number.isFinite(at)||Date.now()-at>CATALOG_PROBE_TTL_MS)return null;
    return parsed;
  }catch(e){return null}
}
function writeCatalogProbe(key,value){
  try{
    if(typeof sessionStorage==="undefined")return;
    sessionStorage.setItem(key,JSON.stringify({...value,at:Date.now()}));
  }catch(e){}
}

async function loadInactiveRemoteIndex(){
  // The storefront sends the anon/publishable key. RLS "public can read active
  // books" only returns is_active = true, so this index is always empty here.
  // Admin hide/show uses admin.js and is not this function.
  inactiveRemoteKeys=new Set();
  rebuildVisibleCatalog();
}

async function loadRemoteCatalog(){
  const cfg=supabasePublicConfig();
  remoteCatalog.configured=!!(cfg.url&&cfg.key);
  if(!remoteCatalog.configured){window.KUTADGU_CATALOG_STATUS=catalogStatus;return}
  const cachedActive=readCatalogProbe("kutadgu-catalog-active-count-v1");
  const cachedTotal=cachedActive?Number(cachedActive.total):NaN;
  if(Number.isFinite(cachedTotal)&&cachedTotal>0){
    remoteCatalog.available=true;
    remoteCatalog.total=cachedTotal;
    beginRemoteVisibleCatalog();
    rebuildVisibleCatalog();
    await loadInactiveRemoteIndex();
    catalogStatus={source:"supabase",remoteCount:C.length,total:cachedTotal,migrated:true,error:""};
    window.KUTADGU_CATALOG_STATUS=catalogStatus;
    return;
  }
  const controller=new AbortController();
  const timeoutId=setTimeout(()=>controller.abort(),CATALOG_BOOT_TIMEOUT_MS);
  try{
    const response=await fetch(`${cfg.url}/rest/v1/books?select=id&is_active=eq.true`,{
      method:"HEAD",
      signal:controller.signal,
      headers:{apikey:cfg.key,Authorization:`Bearer ${cfg.key}`,Prefer:"count=exact","Range-Unit":"items",Range:"0-0"}
    });
    if(!response.ok)throw new Error(`Catalog availability check failed (HTTP ${response.status})`);
    const total=totalFromContentRange(response.headers.get("content-range"));
    remoteCatalog.available=true;
    remoteCatalog.total=Number.isFinite(total)?total:null;
    if(Number.isFinite(total)&&total>0)writeCatalogProbe("kutadgu-catalog-active-count-v1",{total});
    beginRemoteVisibleCatalog();
    rebuildVisibleCatalog();
    if(Number(total)>0)await loadInactiveRemoteIndex();
    catalogStatus={source:"supabase",remoteCount:C.length,total:Number.isFinite(total)?total:0,migrated:true,error:""};
    window.KUTADGU_CATALOG_STATUS=catalogStatus;
  }catch(err){
    console.warn("Remote catalog load failed.",err);
    if(remoteCatalog.available){
      window.KUTADGU_CATALOG_STATUS=catalogStatus;
      return;
    }
    remoteCatalog.available=false;
    if(!remoteCatalog.configured){
      restoreStaticVisibleCatalog();
      catalogStatus={source:"static",remoteCount:0,total:C.length,migrated:false,error:String(err?.message||err)};
    }else{
      catalogStatus={source:"error",remoteCount:0,total:0,migrated:false,error:String(err?.message||err)};
    }
    window.KUTADGU_CATALOG_STATUS=catalogStatus;
  }finally{clearTimeout(timeoutId)}
}

async function hydrateBooksByIds(ids=[]){
  const unique=[...new Set(ids.map(String).filter(Boolean))];
  if(!unique.length||(!remoteCatalog.available&&!remoteCatalog.configured))return;
  for(let index=0;index<unique.length;index+=100){
    const chunk=unique.slice(index,index+100);
    try{await fetchRemotePage({ids:chunk,pageSize:chunk.length,offset:0,sort:"new",includeInactive:true})}
    catch(error){if(error?.name!=="AbortError")console.warn("Saved book data could not be refreshed.",error)}
  }
}

let pageBookHydrationDone=false;
let pageBookAuthority="idle";
let pageBookBoot={seq:0,id:"",controller:null};
let detailBootReady=false;
let creditBootController=null;
let appConfigState="pending";
let activeVolumeGroup=null;
let activeVolumeBookId="";
function volumeGroupSlugFromLocation(){
  const match=String(location&&location.pathname||"").match(/^\/(?:series|volume-group)\/([^/?#]+)\/?$/i);
  if(!match)return "";
  try{return decodeURIComponent(match[1])}catch(error){return ""}
}
function settleBoot(work,ms=CATALOG_BOOT_TIMEOUT_MS){
  return new Promise(resolve=>{
    let settled=false;
    const timer=setTimeout(()=>{
      if(settled)return;
      settled=true;
      resolve({timedOut:true});
    },ms);
    Promise.resolve(work).then(value=>{
      if(settled)return;
      settled=true;
      clearTimeout(timer);
      resolve({timedOut:false,value});
    },error=>{
      if(settled)return;
      settled=true;
      clearTimeout(timer);
      resolve({timedOut:false,error});
    });
  });
}
function currentPageBook(id,payload){
  const items=payload&&Array.isArray(payload.items)?payload.items:[];
  const want=String(id||"");
  if(!want)return null;
  return items.find(book=>book&&String(book.id)===want)
    ||items.find(book=>book&&String(book.legacyId||"")===want)
    ||null;
}
function pageBookReadFailureAuthority(id){
  const numericBook=isCanonicalBookId(id);
  if(isBookDetailDocument()&&(requiresRemoteProductAuthority()||numericBook))return "unavailable";
  return "idle";
}
function applyPageBookResult(seq,id,result){
  if(seq!==pageBookBoot.seq)return;
  if(result?.error?.name==="AbortError"||result?.result?.stale)return;
  if(!result?.ok||!Array.isArray(result.result?.items))pageBookAuthority=pageBookReadFailureAuthority(id);
  else{
    const book=currentPageBook(id,result.result);
    if(!book)pageBookAuthority="hidden";
    else{
      pageBookAuthority="ready";
      if(isStorefrontVisible(book))void attachPublicBookCredits(id,{seq});
    }
  }
  if(detailBootReady&&isBookDetailDocument())decorateDetail();
}
async function attachPublicBookCredits(bookId,options={}){
  const lib=creditLib();
  const id=String(bookId||"").trim();
  const book=find(id);
  const cfg=supabasePublicConfig();
  if(!book||!cfg.url||!cfg.key||!/^\d+$/.test(id))return;
  if(creditBootController)creditBootController.abort();
  const controller=new AbortController();
  creditBootController=controller;
  const seq=Number.isFinite(options.seq)?options.seq:pageBookBoot.seq;
  const select="role,position,identity_id,catalog_identities(id,display_name)";
  const url=`${cfg.url}/rest/v1/book_credits?select=${encodeURIComponent(select)}&book_id=eq.${encodeURIComponent(id)}&order=position.asc`;
  let response;
  try{
    response=await fetch(url,{signal:controller.signal,headers:{apikey:cfg.key,Authorization:`Bearer ${cfg.key}`,Accept:"application/json"}});
  }catch(error){
    if(error?.name!=="AbortError")console.warn("Book credits could not be loaded.",error);
    return;
  }
  if(seq!==pageBookBoot.seq||creditBootController!==controller)return;
  if(!response.ok)return;
  let rows;
  try{rows=await response.json()}
  catch(error){
    if(error?.name!=="AbortError")console.warn("Book credits could not be loaded.",error);
    return;
  }
  if(seq!==pageBookBoot.seq||creditBootController!==controller)return;
  if(!Array.isArray(rows))return;
  if(rows.length&&!rows.every(row=>row&&row.role&&(row.identity_id||row.catalog_identities)))return;
  const current=find(id);
  if(!current)return;
  current.credits=rows;
  if(lib.roleEntries)indexCatalogBook(current);
  paintDetailCreditText(current);
}
async function hydratePageBook(){
  const seq=++pageBookBoot.seq;
  if(pageBookBoot.controller)pageBookBoot.controller.abort();
  const controller=new AbortController();
  pageBookBoot.controller=controller;
  try{
    if(isStorefrontHomepage())return;
    const Seo=window.KutadguBookSeo||{};
    const grouped=volumeStorefront();
    const groupSlug=grouped?volumeGroupSlugFromLocation():"";
    let context=null;
    if(groupSlug){
      const group=await grouped.getGroupBySlug(groupSlug,{signal:controller.signal});
      if(seq!==pageBookBoot.seq)return;
      if(!group){
        activeVolumeGroup=null;
        pageBookAuthority="hidden";
        if(detailBootReady&&isBookDetailDocument())decorateDetail();
        return;
      }
      const requested=new URLSearchParams(location.search).get("volume");
      const selected=group.members.some(member=>member.book_id===String(requested))
        ?String(requested)
        :group.representative_book_id;
      context={group,selected_book_id:selected};
    }
    const id=context?.selected_book_id||(Seo.parseBookIdFromLocation?Seo.parseBookIdFromLocation(location):"")||new URLSearchParams(location.search).get("id")||document.body.dataset.bookId;
    if(context&&context.group){
      activeVolumeGroup=context.group;
      activeVolumeBookId=String(context.selected_book_id||id||"");
      volumeGroupCache.set(String(context.group.id),context.group);
    }
    pageBookBoot.id=String(id||"");
    if(!id){
      pageBookAuthority="idle";
      return;
    }
    if(!remoteCatalog.available&&!remoteCatalog.configured){
      const numericBook=isCanonicalBookId(id);
      pageBookAuthority=remoteCatalog.configured&&isBookDetailDocument()&&(requiresRemoteProductAuthority()||numericBook)?"unavailable":"idle";
      if(detailBootReady&&isBookDetailDocument())decorateDetail();
      return;
    }
    pageBookAuthority="pending";
    if(isBookDetailDocument())paintDetailBootNotice("pending");
    const hydrateIds=context&&context.group
      ?context.group.members.map(member=>member.book_id)
      :[id];
    const promise=fetchRemotePage({ids:hydrateIds,pageSize:Math.max(1,hydrateIds.length),offset:0,sort:"new",includeInactive:true},{signal:controller.signal,accept:()=>seq===pageBookBoot.seq}).then(result=>({ok:true,result})).catch(error=>({ok:false,error}));
    const settled=await settleBoot(promise);
    if(seq!==pageBookBoot.seq)return;
    if(settled.timedOut){
      pageBookAuthority="pending";
      promise.then(result=>{applyPageBookResult(seq,id,result)});
      return;
    }
    if(grouped&&!context&&/^\d+$/.test(String(id))){
      try{context=await grouped.resolveBook(id,{signal:controller.signal})}catch(error){
        if(error?.name==="AbortError")return;
      }
      if(context&&context.group){
        const siblingIds=context.group.members.map(member=>member.book_id).filter(bookId=>String(bookId)!==String(id));
        if(siblingIds.length){
          try{await fetchRemotePage({ids:siblingIds,pageSize:siblingIds.length,offset:0,sort:"new",includeInactive:true},{signal:controller.signal,accept:()=>seq===pageBookBoot.seq})}
          catch(error){if(error?.name==="AbortError")return}
        }
      }
    }
    if(seq!==pageBookBoot.seq)return;
    activeVolumeGroup=context&&context.group||null;
    activeVolumeBookId=context&&context.selected_book_id?String(context.selected_book_id):String(id||"");
    if(activeVolumeGroup)volumeGroupCache.set(String(activeVolumeGroup.id),activeVolumeGroup);
    applyPageBookResult(seq,id,settled.error?{ok:false,error:settled.error}:settled.value);
  }finally{
    pageBookHydrationDone=true;
  }
}

function resolveStoredBookId(id){
  const raw=String(id||"");
  if(Legacy.bindResolve)return Legacy.bindResolve(value=>{
    const book=find(value);
    return book?.id&&isCanonicalBookId(book.id)?String(book.id):value;
  },aliasMap())(raw);
  const book=find(raw);
  if(!book||!book.id)return raw;
  const canonical=String(book.id);
  if(!isCanonicalBookId(canonical))return isCanonicalBookId(raw)?raw:canonical;
  if(!find(canonical))return raw;
  return canonical;
}
function aliasMap(){
  return Legacy.readPersistedAliasMap?Legacy.readPersistedAliasMap(localStorage):persistedAliases();
}
function migratePersistedBookIds(){
  if(!shopOwnerAllowsLocalDisplay())return;
  const resolve=resolveStoredBookId;
  const aliases=aliasMap();
  const prevCart=cart();
  const nextCart=Legacy.repairCapPollutedCartItems
    ?Legacy.repairCapPollutedCartItems(prevCart,resolve,aliases)
    :(Legacy.migrateCartItems?Legacy.migrateCartItems(prevCart,resolve):prevCart);
  const nextFav=Legacy.migrateIdList?Legacy.migrateIdList(favs(),resolve):favs().map(String);
  const nextRec=Legacy.migrateIdList?Legacy.migrateIdList(get(REC_KEY,[]),resolve,{limit:12}):get(REC_KEY,[]).map(String).slice(0,12);
  if(JSON.stringify(nextCart)!==JSON.stringify(prevCart)){
    set(CART_KEY,nextCart);
    migrateCartDisplaySnapshots(prevCart);
  }else pruneCartDisplaySnapshots();
  if(JSON.stringify(nextFav)!==JSON.stringify((favs()||[]).map(String)))set(FAV_KEY,nextFav);
  if(JSON.stringify(nextRec)!==JSON.stringify((get(REC_KEY,[])||[]).map(String)))set(REC_KEY,nextRec);
}

function money(n){return n!=null&&n!==""?`${Number(n).toLocaleString("tr-TR")} ₺`:"باھا تېخى بېكىتىلمىگەن"}
function finiteSeriesAmount(value){
  if(value==null)return null;
  if(typeof value==="string"){
    const text=value.trim();
    if(!text)return null;
    const amount=Number(text);
    return Number.isFinite(amount)?amount:null;
  }
  const amount=Number(value);
  return Number.isFinite(amount)?amount:null;
}
function seriesMemberPriceList(book){
  const raw=book&&(Array.isArray(book.memberPrices)?book.memberPrices:(Array.isArray(book.member_prices)?book.member_prices:[]));
  return (raw||[]).map(finiteSeriesAmount);
}
function seriesMemberPricesComplete(book,parts){
  const expected=seriesPartCount(book);
  return expected>0&&parts.length===expected&&parts.every(amount=>amount!=null);
}
function seriesPriceLines(book){
  const explicit=finiteSeriesAmount(book&&(book.completeSetPrice!=null?book.completeSetPrice:book.complete_set_price));
  const effective=finiteSeriesAmount(book&&(book.effectiveSetPrice!=null?book.effectiveSetPrice:book.effective_set_price));
  const parts=seriesMemberPriceList(book);
  let full=null;
  if(explicit!=null)full=explicit;
  else if(effective!=null)full=effective;
  else if(seriesMemberPricesComplete(book,parts))full=parts.reduce((sum,amount)=>sum+amount,0);
  return {explicit:explicit!=null,full,parts};
}
function seriesPriceText(book){
  return money(seriesPriceLines(book).full);
}
function seriesPriceMarkup(book){
  return escapeHtml(seriesPriceText(book));
}
function seriesPartCount(book){
  if(!book)return 0;
  const raw=book.memberCount!=null&&book.memberCount!==""?book.memberCount:(book.member_count!=null&&book.member_count!==""?book.member_count:null);
  const direct=raw==null?NaN:Number(raw);
  if(Number.isInteger(direct)&&direct>0)return direct;
  const ids=Array.isArray(book.memberBookIds)?book.memberBookIds:(Array.isArray(book.member_book_ids)?book.member_book_ids:[]);
  if(ids.length)return ids.length;
  const prices=Array.isArray(book.memberPrices)?book.memberPrices:(Array.isArray(book.member_prices)?book.member_prices:[]);
  return prices.length||0;
}
function seriesCardLabel(book){
  const title=String(book&&book.title||"").trim();
  const count=seriesPartCount(book);
  if(!(count>0))return title;
  return title?`${title} ${count} قىسىم`:`${count} قىسىم`;
}
const SERIES_CARD_DETAIL="تەپسىلاتى";
function seriesTitleMarkup(book,tag,className,attrs=""){
  const label=seriesCardLabel(book);
  return `<${tag} class="${className}" title="${escapeAttr(label)}"${attrs}>${escapeHtml(label)}</${tag}>`;
}
function isStockEnforcementEnabled(){
  const helper=window.KutadguStock;
  if(helper&&typeof helper.isStockEnforcementEnabled==="function")return helper.isStockEnforcementEnabled();
  if(window.KUTADGU_STOCK_ENFORCEMENT===true)return true;
  const cfg=window.KUTADGU_APP_CONFIG||{};
  const flags=cfg.featureFlags||{};
  return flags.stockEnforcement===true||cfg.stockEnforcement===true;
}
function stockInfo(book){
  const helper=window.KutadguStock;
  if(helper&&typeof helper.storefrontStockInfo==="function")return helper.storefrontStockInfo(book);
  if(!isStockEnforcementEnabled())return {key:"unknown",label:"",canBuy:true,qty:null};
  const raw=normalizeText(book?.stockStatus||"");
  const text=book?.stock===null||book?.stock===undefined||book?.stock===""?"":String(book.stock).trim();
  const qty=/^(0|[1-9]\d*)$/.test(text)?Number(text):null;
  if(Number.isInteger(qty)){
    if(qty<=0)return {key:"out",label:"تۈگەپ كەتتى",canBuy:false,qty:0};
    if(qty<=3)return {key:"low",label:"ئاز قالدى",canBuy:true,qty};
    return {key:"in",label:"ئامباردا بار",canBuy:true,qty};
  }
  if(["out","out_of_stock","soldout","sold-out","تۈگەپ كەتتى"].includes(raw))return {key:"out",label:"تۈگەپ كەتتى",canBuy:false,qty:0};
  if(["low","low_stock","ئاز قالدى"].includes(raw))return {key:"low",label:"ئاز قالدى",canBuy:true,qty:null};
  if(["in","in_stock","available","ئامباردا بار"].includes(raw))return {key:"in",label:"ئامباردا بار",canBuy:true,qty:null};
  return {key:"unknown",label:"",canBuy:true,qty:null};
}
function stockStateClass(book){
  const key=stockInfo(book).key;
  if(key==="out")return "is-stock-out";
  if(key==="low")return "is-stock-low";
  return "";
}
function stockBadge(book){
  const s=stockInfo(book);
  if(!s.label||s.key==="in"||s.key==="unknown")return "";
  return `<span class="stock-badge stock-${s.key}">${escapeHtml(s.label)}</span>`;
}
function coverStockOverlayHtml(){
  return "";
}
function wrapCoverHtml(book,inner){
  const state=stockStateClass(book);
  return `<span class="cover-stock-wrap${state?" "+state:""}">${inner}</span>`;
}
function applyCoverStockState(coverEl,book){
  if(!coverEl)return;
  coverEl.classList.remove("is-stock-out","is-stock-low");
  coverEl.querySelectorAll(".cover-stock-overlay").forEach(node=>node.remove());
  if(!book)return;
  const state=stockStateClass(book);
  if(state)coverEl.classList.add(state);
}
function clampCartQuantitiesToStock(){
  if(!isStockEnforcementEnabled())return false;
  if(typeof cartHydrationPending==="function"&&cartHydrationPending())return false;
  const a=cart();
  if(!Array.isArray(a)||!a.length)return false;
  let changed=false;
  a.forEach(line=>{
    const book=find(line.id);
    if(!book||!isStorefrontVisible(book))return;
    const stock=stockInfo(book);
    if(!Number.isFinite(stock.qty)||stock.qty<=0)return;
    const current=sanitizeQty(line.qty);
    const next=Math.min(current,stock.qty);
    if(next!==current){
      line.qty=next;
      changed=true;
    }
  });
  if(changed)set(CART_KEY,a);
  return changed;
}
/* Sets sold only as a whole («ئايرىم سېتىلمايدۇ»): their volumes get no cart button here, and the
   database refuses them too (Stage 160). The list is kept so buttons do not flash on the next page. */
var SET_ONLY_KEY="kutadgu-set-only-v1";
var SET_ONLY_NOTE="بۇ قىسىم ئايرىم سېتىلمايدۇ، پۈتۈن يۈرۈش بىلەن سېتىلىدۇ";
var setOnlyRows=[];
var setOnlyByBook=new Map();
var setOnlyReady=null;
function applySetOnlyRows(rows){
  setOnlyRows=(Array.isArray(rows)?rows:[]).filter(row=>row&&/^[1-9][0-9]*$/.test(String(row.book_id))&&/^[1-9][0-9]*$/.test(String(row.group_id)));
  setOnlyByBook=new Map(setOnlyRows.map(row=>[String(row.book_id),{
    groupId:String(row.group_id),
    slug:/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(String(row.public_slug||""))?String(row.public_slug):""
  }]));
}
/* {groupId, slug} for a volume that may not be bought on its own, otherwise null. */
function setOnlyInfo(id){
  if(!setOnlyByBook.size)return null;
  const raw=String(id==null?"":id);
  return setOnlyByBook.get(raw)||setOnlyByBook.get(String(find(raw)?.id??""))||null;
}
function isSetOnlyGroup(groupId){
  const want=String(groupId||"");
  return setOnlyRows.some(row=>String(row.group_id)===want);
}
/* The one quiet line in plain text, with a button to the set page under it. */
function setOnlyNote(info){
  const box=document.createElement("div");
  box.className="set-only-box";
  const note=document.createElement("p");
  note.className="set-only-note";
  note.textContent="بۇ قىسىم ئايرىم سېتىلمايدۇ، پۈتۈن يۈرۈش بىلەن سېتىلىدۇ";
  box.append(note);
  if(info&&info.slug){
    const link=document.createElement("a");
    link.className="kt-btn kt-btn--outline set-only-go";
    link.href="/series/"+info.slug;
    link.textContent="پۈتۈن يۈرۈشنى كۆرۈش";
    box.append(link);
  }
  return box;
}
function paintSetOnlyButtons(){
  document.querySelectorAll("[data-cart-id]").forEach(btn=>{
    if(setOnlyInfo(btn.getAttribute("data-cart-id"))){
      btn.hidden=true;btn.disabled=true;btn.style.display="none";btn.setAttribute("data-set-only","");
    }else if(btn.hasAttribute("data-set-only")){
      btn.hidden=false;btn.disabled=false;btn.style.removeProperty("display");btn.removeAttribute("data-set-only");
    }
  });
}
function repaintSetOnly(){
  paintSetOnlyButtons();
  document.dispatchEvent(new CustomEvent("kutadgu:set-only-changed"));
  if(document.querySelector("#cartItems"))cartPage();
  if(detailBootReady&&isBookDetailDocument())decorateDetail();
}
function loadSetOnly(){
  const cfg=window.KUTADGU_SUPABASE_CONFIG||{};
  const url=String(cfg.url||"").replace(/\/+$/,""),key=String(cfg.anonKey||cfg.publishableKey||"");
  if(!url||!key||typeof fetch!=="function")return Promise.resolve(false);
  const control=typeof AbortController==="function"?new AbortController():null;
  const timer=control?setTimeout(()=>control.abort(),6000):0;
  return fetch(url+"/rest/v1/rpc/list_public_set_only_volumes",{
    method:"POST",
    headers:{apikey:key,Authorization:"Bearer "+key,"Content-Type":"application/json",Accept:"application/json"},
    body:"{}",
    signal:control?control.signal:undefined
  }).then(response=>response.ok?response.json():null).then(rows=>{
    if(!Array.isArray(rows))return false;
    const before=JSON.stringify(setOnlyRows);
    applySetOnlyRows(rows);
    if(JSON.stringify(setOnlyRows)===before)return false;
    try{localStorage.setItem(SET_ONLY_KEY,JSON.stringify(setOnlyRows))}catch(e){}
    repaintSetOnly();
    return true;
  }).catch(()=>false).finally(()=>{if(timer)clearTimeout(timer)});
}
try{applySetOnlyRows(JSON.parse(localStorage.getItem(SET_ONLY_KEY)||"[]"))}catch(e){}
setOnlyReady=loadSetOnly();
/* The shelf bridge pages start without the set-cart code; load it when a set is involved. */
async function ensureVolumeGroups(){
  if(volumeGroups())return volumeGroups();
  if(!window.KUTADGU_APP_CONFIG)await settleBoot(trackAppConfig(loadAssetScript("/app-config.js?v=6","kutadguAppConfigScript")));
  await settleBoot(loadAssetScript("/kutadgu-volume-groups.js?v=2","kutadguVolumeGroupsScript").catch(error=>console.warn(error)));
  return volumeGroups();
}
/* Complete sets already in the cart: counted in the header badge and marked on their set cards. */
async function showSetCartOnBridge(){
  let stored=[];
  try{stored=JSON.parse(localStorage.getItem(SET_CART_KEY)||"[]")}catch(e){}
  if(!Array.isArray(stored)||!stored.length||!await ensureVolumeGroups())return;
  await hydrateSetCartGroups();
  updateBadge();
  document.dispatchEvent(new CustomEvent("kutadgu:set-only-changed"));
}
async function addWholeSet(groupId){
  const api=await ensureVolumeGroups();
  const id=String(groupId||"");
  if(!api||!id)return false;
  if(setCartState().lines.some(line=>String(line.group_id)===id)){toast("تولۇق يۈرۈشلۈك سېۋەتتە بار");return false}
  let group=volumeGroupCache.get(id);
  if(!group){
    try{group=await api.getPublicGroup(id)}catch(e){group=null}
    if(group)volumeGroupCache.set(id,group);
  }
  if(!group){toast("يۈرۈشلۈك ئۇچۇرى يۈكلەنمىدى");return false}
  return addCompleteSet(id,1,group.quote_revision);
}
/* Cart lines that can be priced and ordered: a set-only volume left in an old cart is not one. */
function sellableCart(){return cart().filter(line=>!setOnlyInfo(line.id))}
function cartButton(book,label="سېۋەتكە سېلىش",className="add-to-cart"){
  if(book&&setOnlyInfo(book.id)){
    return `<button type="button" class="${escapeAttr(className)}" data-cart-id="${escapeAttr(book.id)}" data-set-only hidden disabled style="display:none"></button>`;
  }
  if(!isStorefrontVisible(book)){
    return `<button type="button" class="${escapeAttr(className)} is-cart-unavailable" data-cart-id="${escapeAttr(book.id)}" disabled aria-disabled="true">ھازىرچە تەمىنلەنمەيدۇ</button>`;
  }
  const s=stockInfo(book);
  const compact=String(label||"").replace(/\s+/g,"")==="";
  if(s.canBuy){
    const title=String(book.title||"").trim();
    const named=compact?` aria-label="${escapeAttr(title?`${title} — سېۋەتكە سېلىش`:"سېۋەتكە سېلىش")}"`:"";
    return `<button type="button" class="${escapeAttr(className)}" data-cart-id="${escapeAttr(book.id)}"${named}>${escapeHtml(label)}</button>`;
  }
  const mark=`<span class="cart-blocked-mark" aria-hidden="true">×</span>`;
  const text=compact?`${mark}`:`${mark} تۈگەپ كەتتى`;
  return `<button type="button" class="${escapeAttr(className)} is-cart-unavailable" data-cart-id="${escapeAttr(book.id)}" disabled aria-disabled="true" aria-label="تۈگەپ كەتتى">${text}</button>`;
}
function volumeGroups(){
  const api=window.KutadguVolumeGroups;
  return api&&api.featureEnabled&&api.featureEnabled()?api:null;
}
function volumeStorefront(){
  const api=window.KutadguVolumeStorefront;
  return api&&api.enabled&&api.enabled()?api:null;
}
/* The server quote prices every order, books only too; unlike the set features it does not depend on the multi-volume switch. */
function quoteApi(){return window.KutadguVolumeGroups||null}
async function ensureQuoteApi(){
  if(!quoteApi())await ensureVolumeGroups();
  return quoteApi();
}
const QUOTE_TIMEOUT_MS=15000;
/* The quote behind the figures on screen. Kept after it expires: every send asks the server again and compares with it. */
let shownQuote=null;
function quoteBookLines(){
  return cartLines().filter(line=>!setOnlyInfo(line.id)).map(line=>({id:String(line.id),qty:line.qty}));
}
/* A line the quote cannot take would silently drop out of the order, so such a cart is not quoted at all. */
function quoteCovers(lines){return lines.every(line=>/^[1-9]\d*$/.test(line.id)&&line.qty>=1&&line.qty<=99)}
function quoteSignature(bookLines,setLines){
  return JSON.stringify([bookLines.map(line=>[String(line.id),line.qty]),setLines.map(line=>[String(line.group_id),line.qty])]);
}
function rememberShownQuote(signature,quote){if(quote)shownQuote={signature,quote}}
function shownQuoteFor(signature){return shownQuote&&shownQuote.signature===signature?shownQuote.quote:null}
/* The quote to show or to build a message from for this cart, if there is one. */
function currentQuote(bookLines,setLines){
  const signature=quoteSignature(bookLines,setLines);
  rememberShownQuote(signature,quoteApi()?.cachedQuoteFor(bookLines,setLines));
  return shownQuoteFor(signature);
}
function forgetQuote(){
  shownQuote=null;
  quoteApi()?.invalidateQuote?.();
}
function quoteErrorCode(error){
  const blob=String(error&&[error.message,error.details,error.hint].filter(Boolean).join(" ")||error||"");
  const known=["insufficient_stock","volume_sold_as_set_only","too_many_items","book_not_found"].find(code=>blob.includes(code));
  return known||"unavailable";
}
function quoteErrorMessage(code){
  if(code==="insufficient_stock")return "ئامبار يېتىشمىدى. سانىنى ئازايتىپ ياكى كىتابنى ئۆچۈرۈپ قايتا سىناڭ.";
  if(code==="too_many_items")return "سېۋەتكە كۆپ بولغاندا 50 خىل كىتاب سالغىلى بولىدۇ.";
  if(code==="book_not_found")return "سېۋەتتە ھازىرچە تەمىنلەنمەيدىغان كىتاب بار";
  if(code==="volume_sold_as_set_only")return SET_ONLY_NOTE;
  return "باھانى جەزملەشتۈرەلمىدۇق. قايتا سىناڭ.";
}
/* The server knows something newer about stock or visibility than this page: read the cart books again and repaint. */
function refreshCartBooks(){
  return hydrateBooksByIds(quoteBookLines().map(line=>line.id)).then(()=>{if(document.querySelector("#cartItems"))cartPage()});
}
const volumeGroupCache=new Map();
const volumeGroupReadFailed=new Set();
let volumeGroupHydration=null;
let volumeGroupHydrationGen=0;
let volumeCartPrime=null;
let volumeCartPrimeGen=0;
let volumeCartPaintQueued=false;
let volumeQuoteFailureSignature="";
let volumeQuoteFailureCode="";
function volumeGroupState(groupId){
  const id=String(groupId||"");
  if(!id)return "failed";
  if(volumeGroupCache.get(id))return "ready";
  if(volumeGroupReadFailed.has(id))return "failed";
  return "pending";
}
function clearVolumeCartReadFailures(){
  volumeQuoteFailureSignature="";
  volumeGroupReadFailed.clear();
  volumeGroupHydrationGen+=1;
  volumeCartPrimeGen+=1;
  volumeGroupHydration=null;
  volumeCartPrime=null;
  volumeCartPaintQueued=false;
}
function retryVolumeCartReads(){
  clearVolumeCartReadFailures();
  forgetQuote();
  if(!document.querySelector("#cartItems"))return;
  volumeCartPaintQueued=true;
  primeVolumeCart().finally(()=>{volumeCartPaintQueued=false}).then(()=>{if(document.querySelector("#cartItems"))cartPage()});
}
function setCartState(){
  const api=volumeGroups();
  if(!api||!shopOwnerAllowsLocalDisplay())return {lines:[],unsupported:[]};
  return api.splitSetCart(localStorage);
}
function setCartLines(){
  return setCartState().lines.map(line=>({...line,group:volumeGroupCache.get(String(line.group_id))||null}));
}
function setCartUnsupported(){return setCartState().unsupported}
function setCartPhysicalQty(lines=setCartLines()){
  return lines.reduce((sum,line)=>{
    const count=Array.isArray(line.group?.members)?line.group.members.length:0;
    return sum+(count?count*line.qty:0);
  },0);
}
function persistSetCart(lines){
  const api=volumeGroups();
  if(!api||!shopStateWriteAllowed())return false;
  const state=setCartState();
  const normalized=api.normalizeSetLines(lines).lines;
  const payload=[...normalized,...state.unsupported];
  if(!set(SET_CART_KEY,payload))return false;
  api.invalidateQuote();
  preparedOrder=null;
  preparedOrderSignature="";
  return true;
}
function addCompleteSet(groupId,qty=1,quoteRevision=""){
  const api=volumeGroups();
  if(!api)return false;
  recoverOrphanedOwnerForGuestWrite();
  const group=volumeGroupCache.get(String(groupId));
  if(group&&!api.setAvailable(group,qty)){
    toast("تولۇق يۈرۈشلۈكنىڭ بەزى قىسىملىرى ھازىر تەمىنلەنمەيدۇ");
    return false;
  }
  const merged=api.mergeSetLines(setCartState().lines,[{kind:"set",group_id:groupId,qty,quote_revision:quoteRevision}]);
  if(!persistSetCart(merged.lines))return false;
  updateBadge();
  if(document.querySelector("#cartItems"))cartPage();
  toast("تولۇق يۈرۈشلۈك سېۋەتكە قوشۇلدى ");
  return true;
}
function removeCompleteSet(groupId){
  const id=String(groupId||"");
  if(!persistSetCart(setCartState().lines.filter(line=>String(line.group_id)!==id)))return;
  updateBadge();
}
function changeCompleteSetQty(groupId,delta){
  const id=String(groupId||"");
  const api=volumeGroups();
  if(!api)return;
  const lines=setCartState().lines;
  const line=lines.find(row=>String(row.group_id)===id);
  if(!line)return;
  const group=volumeGroupCache.get(id);
  const next=Math.max(1,Math.min(api.MAX_SET_QTY,line.qty+Number(delta||0)));
  if(group&&!api.setAvailable(group,next)&&delta>0){
    toast("تولۇق يۈرۈشلۈككە يېتەرلىك ئامبار يوق");
    return;
  }
  line.qty=next;
  if(persistSetCart(lines)){
    cartPage();
    updateBadge();
  }
}
async function hydrateSetCartGroups(){
  const api=volumeGroups();
  if(!api)return [];
  const missing=setCartState().lines.map(line=>String(line.group_id)).filter(id=>!volumeGroupCache.get(id)&&!volumeGroupReadFailed.has(id));
  if(!missing.length)return setCartLines();
  if(volumeGroupHydration)return volumeGroupHydration;
  const gen=++volumeGroupHydrationGen;
  volumeGroupHydration=(async()=>{
    await Promise.all([...new Set(missing)].map(async id=>{
      try{
        const group=await api.getPublicGroup(id);
        if(gen!==volumeGroupHydrationGen)return;
        if(group){
          volumeGroupCache.set(id,group);
          volumeGroupReadFailed.delete(id);
        }else{
          volumeGroupReadFailed.add(id);
          volumeGroupCache.delete(id);
        }
      }catch(error){
        if(gen!==volumeGroupHydrationGen)return;
        volumeGroupReadFailed.add(id);
        volumeGroupCache.delete(id);
      }
    }));
    return setCartLines();
  })().finally(()=>{if(gen===volumeGroupHydrationGen)volumeGroupHydration=null});
  return volumeGroupHydration;
}
function primeVolumeCart(){
  const sets=setCartState().lines;
  const books=quoteBookLines();
  if((!sets.length&&(!books.length||!quoteCovers(books)))||setCartUnsupported().length)return Promise.resolve(null);
  if(volumeCartPrime)return volumeCartPrime;
  const signature=quoteSignature(books,sets);
  const gen=++volumeCartPrimeGen;
  volumeCartPrime=hydrateSetCartGroups().then(async()=>{
    if(setCartState().lines.some(line=>volumeGroupState(line.group_id)==="failed")){
      const err=new Error("volume_group_unavailable");
      err.code="volume_group_unavailable";
      throw err;
    }
    if(setCartState().lines.some(line=>volumeGroupState(line.group_id)!=="ready")){
      const err=new Error("volume_group_pending");
      err.code="volume_group_pending";
      throw err;
    }
    if(setCartLines().some(line=>line.group&&!volumeGroups()?.setAvailable(line.group,line.qty)))return null;
    const api=await ensureQuoteApi();
    if(!api)throw new Error("volume_quote_unavailable");
    return api.requestQuote(books,sets);
  }).then(quote=>{
    if(gen!==volumeCartPrimeGen)return quote;
    volumeQuoteFailureSignature="";
    volumeQuoteFailureCode="";
    rememberShownQuote(signature,quote);
    return quote;
  }).catch(error=>{
    if(gen!==volumeCartPrimeGen)return null;
    if(error&&(error.code==="volume_group_unavailable"||error.code==="volume_group_pending"))return null;
    volumeQuoteFailureSignature=signature;
    volumeQuoteFailureCode=quoteErrorCode(error);
    if(volumeQuoteFailureCode==="insufficient_stock"||volumeQuoteFailureCode==="book_not_found")void refreshCartBooks();
    else if(volumeQuoteFailureCode==="volume_sold_as_set_only")loadSetOnly();
    return null;
  }).finally(()=>{if(gen===volumeCartPrimeGen)volumeCartPrime=null});
  return volumeCartPrime;
}
function cart(){
  if(!shopOwnerAllowsLocalDisplay())return [];
  const items=get(CART_KEY,[]);
  if(!Array.isArray(items))return [];
  return items
    .filter(item=>item&&item.id)
    .map(item=>({...item,id:String(item.id),qty:sanitizeQty(item.qty)}));
}
function cartLookup(id){return find(id)||null}
function cartLines(){
  const items=cart();
  if(Legacy.visibleCartLines)return Legacy.visibleCartLines(items,cartLookup);
  return items.map(item=>{
    const book=cartLookup(item.id);
    return {id:book?.id||item.id,qty:item.qty,book:book||null};
  });
}
function cartBookForLine(line){
  if(line?.book)return line.book;
  const book=find(line?.id);
  if(book)return book;
  const preview=cartDisplayBookFromSnapshot(readCartDisplayStore().items[String(line?.id||"")]);
  if(preview)return preview;
  const id=String(line?.id||"");
  return {
    id,
    title:id,
    author:"",
    category:"",
    price:null,
    image:"",
    href:bookDetailHref(id),
    isActive:true
  };
}
function cartHas(id){
  if(Legacy.cartHasBook)return Legacy.cartHasBook(cart(),id,cartLookup);
  const want=canonicalId(id);
  return cartLines().some(line=>canonicalId(line.id)===want);
}
function updateBadge(){
  const sets=setCartLines();
  const n=cartLines().reduce((s,x)=>s+(x.qty||1),0)+setCartPhysicalQty(sets);
  document.querySelectorAll(".cart-count").forEach(e=>{
    if(e.hasAttribute("data-cart-count")){
      /* Redesigned header badge: hidden at zero, like kt-home.js paints it. */
      e.hidden=n<=0;
    }else{
      e.hidden=false;
      e.removeAttribute("hidden");
      e.removeAttribute("aria-hidden");
    }
    e.textContent=n;
    e.setAttribute("data-kutadgu-count-state","ready");
  });
  if(sets.length)document.dispatchEvent(new CustomEvent("kutadgu:cart-count-changed"));
  if(sets.some(line=>volumeGroupState(line.group_id)==="pending")){
    hydrateSetCartGroups().then(()=>{
      updateBadge();
      if(document.querySelector("#cartItems"))cartPage();
    },()=>{});
  }
}
function add(id,qty=1){
  let b=find(id);if(!b)return;
  if(!isStorefrontVisible(b)){toast("بۇ كىتاب ھازىرچە تەمىنلەنمەيدۇ");return}
  const storeId=b.id;
  if(setOnlyInfo(storeId)){toast(SET_ONLY_NOTE);return}
  const stock=stockInfo(b);if(!stock.canBuy){toast("بۇ كىتاب ھازىر تۈگەپ كەتكەن");return}
  recoverOrphanedOwnerForGuestWrite();
  if(!shopOwnerAllowsLocalDisplay()){
    if(enqueueShopIntent("add",{id:storeId,qty:Math.max(1,sanitizeQty(qty))}))return;
    if(!shopStateWriteAllowed()){
      toast("كىتاب سېۋەتكە قوشۇلمىدى. بەتنى يېڭىلاپ قايتا سىناڭ.");
      return;
    }
  }
  let a=shopOwnerAllowsLocalDisplay()?cart():(Array.isArray(get(CART_KEY,[]))?get(CART_KEY,[]):[]);
  let x=a.find(i=>canonicalId(i.id)===storeId||canonicalId(i.id)===canonicalId(storeId)),next=sanitizeQty((x?.qty||0)+Math.max(1,sanitizeQty(qty)));
  if(Number.isFinite(stock.qty))next=Math.min(next,stock.qty);
  if(x){x.id=storeId;x.qty=next}else a.push({id:storeId,qty:next});
  if(set(CART_KEY,a)){
    upsertCartDisplaySnapshot(b);
    updateBadge();
    toast("كىتاب سېۋەتكە قوشۇلدى ");
    trackEvent("add_to_cart",{bookId:storeId,legacyId:b.legacyId||"",qty:Math.max(1,Number(qty)||1)});
    noteStorefrontEngagement("cart",storeId);
    if(document.querySelector("#cartItems"))cartPage();
  }
}
function remove(id){
  const resolve=resolveStoredBookId;
  const aliases=aliasMap();
  const next=Legacy.filterCartRemovingBook
    ?Legacy.filterCartRemovingBook(cart(),id,resolve,aliases)
    :cart().filter(x=>canonicalId(x.id)!==canonicalId(id));
  set(CART_KEY,next);
  pruneCartDisplaySnapshots();
  updateBadge();
}
function favs(){return shopOwnerAllowsLocalDisplay()?get(FAV_KEY,[]):[]}
function favHas(id){
  const want=canonicalId(id);
  const aliases=aliasMap();
  return favs().some(x=>Legacy.sameBookIdentity?Legacy.sameBookIdentity(x,want,resolveStoredBookId,aliases):canonicalId(x)===want);
}
function toggleFav(id){
  const b=find(id);
  if(!b)return
  const storeId=b.id;
  recoverOrphanedOwnerForGuestWrite();
  if(!shopOwnerAllowsLocalDisplay()){
    if(enqueueShopIntent("fav-add",{id:storeId}))return;
    if(!shopStateWriteAllowed()){
      toast("ياقتۇرغانلارغا قوشۇلمىدى. بەتنى يېڭىلاپ قايتا سىناڭ.");
      return;
    }
  }
  const resolve=resolveStoredBookId;
  const aliases=aliasMap();
  let a=(shopOwnerAllowsLocalDisplay()?favs():(Array.isArray(get(FAV_KEY,[]))?get(FAV_KEY,[]):[])).map(String);
  const added=!(Legacy.sameBookIdentity?a.some(x=>Legacy.sameBookIdentity(x,storeId,resolve,aliases)):a.some(x=>canonicalId(x)===storeId));
  if(!added){
    a=Legacy.filterFavsRemovingBook?Legacy.filterFavsRemovingBook(a,storeId,resolve,aliases):a.filter(x=>canonicalId(x)!==storeId);
    toast("ياقتۇرغانلاردىن چىقىرىلدى");
  }
  else if(!isStorefrontVisible(b)){toast("بۇ كىتاب ھازىرچە تەمىنلەنمەيدۇ");return}
  else{a.push(storeId);toast("ياقتۇرغانلارغا قوشۇلدى ")}
  if(set(FAV_KEY,a)){renderFavButtons();document.dispatchEvent(new CustomEvent("kutadgu:favorites-changed"));trackEvent(added?"add_to_favorite":"remove_from_favorite",{bookId:storeId,legacyId:b.legacyId||""})}
}
function recent(id){
  const b=find(id);if(!b)return;
  const storeId=b.id;
  let a=get(REC_KEY,[]).filter(x=>canonicalId(x)!==storeId);
  a.unshift(storeId);
  set(REC_KEY,a.slice(0,12));
}
function toast(msg){let t=document.querySelector(".shop-toast");if(!t){t=document.createElement("div");t.className="shop-toast";t.setAttribute("role","status");document.body.appendChild(t)}t.textContent=msg;t.style.opacity="1";clearTimeout(t._tm);t._tm=setTimeout(()=>t.style.opacity="0",1800)}
function isDesktopShopViewport(){
  return window.matchMedia("(min-width: 769px)").matches;
}
function ensureCartCount(link){
  if(!link||link.querySelector(".cart-count"))return link;
  const span=document.createElement("span");
  span.className="cart-count";
  span.textContent="0";
  link.appendChild(span);
  return link;
}
function ensureDesktopShopNav(){
  if(window.KutadguPublicHeader&&typeof window.KutadguPublicHeader.ensure==="function"){
    window.KutadguPublicHeader.ensure();
  }
  if(!isDesktopShopViewport()){
    document.documentElement.classList.remove("kutadgu-desktop-header-shop");
    return;
  }
  const headerNav=document.querySelector(".kutadgu-public-header nav, header.kutadgu-public-header nav, header nav");
  const altHost=document.querySelector(".detail-topbar, .cart-page-top");
  let host=headerNav;
  if(!host&&altHost){
    host=altHost.querySelector(".kutadgu-desktop-shop-links");
    if(!host){
      host=document.createElement("nav");
      host.className="kutadgu-desktop-shop-links";
      host.setAttribute("aria-label","سېۋەت ۋە ھېساب");
      altHost.appendChild(host);
    }
  }
  if(!host){
    document.documentElement.classList.remove("kutadgu-desktop-header-shop");
    return;
  }
  const scoped=selector=>[...host.querySelectorAll(selector),...document.querySelectorAll(`header nav ${selector}, .detail-topbar ${selector}, .cart-page-top ${selector}`)][0];
  const add=(file,label)=>{
    const href=storefrontAppHref(file,"/"+file);
    let link=scoped(`a[href="${file}"], a[href="${href}"]`);
    if(!link){
      link=document.createElement("a");
      link.textContent=label;
      if(!headerNav)link.dataset.kutadguDesktopShop="1";
      host.appendChild(link);
    }
    link.setAttribute("href",href);
    if(file==="cart.html")ensureCartCount(link);
    return link;
  };
  add("account.html","ھېسابىم");
  add("cart.html","سېۋەت");
  add("favorites.html","");
  document.documentElement.classList.add("kutadgu-desktop-header-shop");
}
function injectFloat(){
  if(document.querySelector("#cartItems,#favoritesList,#myBooksApp"))return;
  if(!document.querySelector(".shop-floating")){
    let d=document.createElement("div");
    d.className="shop-floating";
    d.innerHTML=`<button type="button" class="shop-float-btn" data-kutadgu-nav="cart.html">سېۋەت <span class="cart-count">0</span></button><button type="button" class="shop-float-btn" data-kutadgu-nav="favorites.html">ياقتۇرغانلىرىم</button>`;
    d.querySelectorAll("[data-kutadgu-nav]").forEach(btn=>{
      btn.addEventListener("click",()=>{
        const href=storefrontAppHref(String(btn.getAttribute("data-kutadgu-nav")||"").trim(),"");
        if(href)location.assign(href);
      });
    });
    document.body.appendChild(d);
  }
  ensureDesktopShopNav();
  updateBadge();
}
function cardIdentityKeys(card){
  const keys=new Set();
  const add=value=>{const v=String(value||"").trim();if(v)keys.add(v)};
  add(card.dataset.liveBookId);
  add(card.querySelector("[data-cart-id]")?.dataset.cartId);
  add(card.querySelector("[data-fav-id]")?.dataset.favId);
  add(card.querySelector("[data-share-id]")?.dataset.shareId);
  card.querySelectorAll("a[href]").forEach(anchor=>{
    const href=anchor.getAttribute("href")||"";
    try{
      const url=new URL(href,location.href);
      add(url.searchParams.get("id"));
      const parts=url.pathname.replace(/\/+$/,"").split("/").filter(Boolean);
      if(parts.length>=2&&parts[parts.length-2]==="book")add(parts[parts.length-1]);
      add((url.pathname.split("/").pop()||"").replace(/\.html$/i,""));
    }catch(error){
      add(href.replace(/\.html$/i,"").split("id=").pop());
    }
  });
  return [...keys];
}
function cardId(card){
  const keys=cardIdentityKeys(card);
  for(const key of keys){if(find(key))return find(key).id}
  const hrefs=[...card.querySelectorAll("a.book-image,a.book-cover,.detail-button,.book-button")].map(a=>a.getAttribute("href")).filter(Boolean);
  for(const href of hrefs){const b=C.find(x=>x.href===href);if(b)return b.id}
  const title=card.querySelector(".book-title")?.textContent.trim();
  if(title){const b=C.find(x=>x.title===title);if(b)return b.id}
  return keys[0]||null;
}
function syncStaticCards(){
  document.querySelectorAll(".book-card").forEach(card=>{
    if(card.classList.contains("is-skeleton"))return;
    if(liveListingWaiting()&&card.closest("[data-catalog-source]"))return;
    if(card.querySelector(".book-icon")&&!card.querySelector("a.book-image,a.book-cover,.book-title"))return;
    const keys=cardIdentityKeys(card);
    const id=cardId(card);
    const book=id&&find(id);
    const suppressed=!!(keys.some(key=>inactiveRemoteKeys.has(String(key)))||(book&&!isStorefrontVisible(book)));
    card.hidden=suppressed;
    if(suppressed){
      card.setAttribute("aria-hidden","true");
      return;
    }
    card.removeAttribute("aria-hidden");
    if(!book)return;
    const cover=card.querySelector("a.book-image,a.book-cover");
    const img=cover?.querySelector("img");
    if(cover&&book.href)cover.href=book.href;
    if(img){
      img.loading="lazy";img.decoding="async";
      if(!img.getAttribute("width"))img.setAttribute("width","320");
      if(!img.getAttribute("height"))img.setAttribute("height","460");
      const src=coverSrc(book);
      img.alt=`${book.title||"كىتاب"} كىتاب مۇقاۋىسى`;
      if(!src)markCoverUnavailable(img);
      else assignCoverImage(img,src,{bookId:book.id});
    }
    const detail=card.querySelector(".detail-button,.book-button");if(detail&&book.href)detail.href=book.href;
    const title=card.querySelector(".book-title");if(title)title.textContent=book.title||"كىتاب";
    const author=card.querySelector(".book-author");
    if(author){
      const name=storefrontAuthor(book);
      author.textContent=name?`ئاپتورى: ${name}`:"";
      author.hidden=!name;
    }
    const price=card.querySelector(".book-price,.price");if(price)price.textContent=money(book.price);
    card.classList.remove("is-stock-out","is-stock-low");
    const state=stockStateClass(book);
    if(state)card.classList.add(state);
    applyCoverStockState(cover,book);
    let badge=card.querySelector(".stock-badge");
    const nextBadge=stockBadge(book);
    if(nextBadge){
      if(badge)badge.outerHTML=nextBadge;
      else if(price)price.insertAdjacentHTML("beforebegin",nextBadge);
    }else if(badge&&(badge.classList.contains("stock-in")||badge.classList.contains("stock-low")||badge.classList.contains("stock-out"))){
      badge.remove();
    }
    const cartBtn=card.querySelector("[data-cart-id]");
    if(cartBtn){
      const replacement=document.createElement("div");
      replacement.innerHTML=cartButton(book);
      const nextBtn=replacement.firstElementChild;
      if(nextBtn){
        cartBtn.replaceWith(nextBtn);
        nextBtn.onclick=e=>{e.preventDefault();e.stopPropagation();add(nextBtn.dataset.cartId)};
      }
    }
  });
}
function applyStaticCoverFallbacks(scope=document){
  scope.querySelectorAll(".book-card:not(.is-skeleton) .book-cover, .book-card:not(.is-skeleton) .book-image").forEach(cover=>{
    let img=cover.matches("img")?cover:cover.querySelector("img");
    if(!img){
      if(!COVER_LAYOUT_TEST_MODE)return;
      img=document.createElement("img");
      const title=cover.closest(".book-card")?.querySelector(".book-title")?.textContent.trim()||"كىتاب";
      img.alt=`${title} كىتاب مۇقاۋىسى`;
      img.loading="lazy";
      cover.querySelectorAll(".dynamic-cover-placeholder,.cover-placeholder").forEach(el=>el.remove());
      cover.prepend(img);
    }
    img.onerror=function(){handleCoverError(this)};
    img.onload=function(){handleCoverLoad(this)};
    img.loading="lazy";
    img.decoding="async";
    if(!img.getAttribute("width"))img.setAttribute("width","320");
    if(!img.getAttribute("height"))img.setAttribute("height","460");
    const src=(img.getAttribute("src")||"").trim();
    if(COVER_LAYOUT_TEST_MODE&&(!src||src==="#"))img.src=coverSrc(null);
    else if(!src||src==="#"||isSampleDemoCover(src)||!isRetryableCoverUrl(src)){
      markCoverUnavailable(img);
    }else{
      img.setAttribute("data-cover-src",src);
    }
  });
}
function applyDetailCoverFallback(){
  const box=document.querySelector(".book-cover-box");
  if(!box)return;
  let img=box.querySelector("img");
  if(!img){
    img=document.createElement("img");
    box.prepend(img);
  }
  const book=getDetailBook();
  if(!book||!isStorefrontVisible(book)){
    if(book&&!isStorefrontVisible(book)){
      markCoverUnavailable(img);
      return;
    }
    if(trustworthyDetailCover(img)){
      const src=String(img.getAttribute("src")||img.getAttribute("data-cover-src")||"").trim();
      img.hidden=false;
      img.style.visibility="visible";
      box.classList.remove("no-cover");
      if(img.complete&&img.naturalWidth>0)return;
      assignCoverImage(img,src,{loading:"eager",fetchpriority:"high"});
      return;
    }
    markCoverUnavailable(img);
    return;
  }
  const current=(img.getAttribute("src")||"").trim();
  img.alt=img.alt||`${book.title||"كىتاب"} كىتاب مۇقاۋىسى`;
  img.loading="eager";
  img.decoding="async";
  img.hidden=false;
  img.style.visibility="visible";
  box.classList.remove("no-cover");
  if(COVER_LAYOUT_TEST_MODE){img.src=coverSrc(book);return}
  const src=coverSrc(book);
  if(!src||isSampleDemoCover(current)||!current||current==="#"){
    if(!src){markCoverUnavailable(img);return}
    assignCoverImage(img,src,{loading:"eager",fetchpriority:"high",bookId:book.id});
    return;
  }
  assignCoverImage(img,src,{loading:"eager",bookId:book.id});
}
function decorateCards(){
  document.querySelectorAll(".book-card").forEach(card=>{
    if(card.classList.contains("is-skeleton"))return;
    let id=cardId(card); if(!id||card.querySelector(".book-actions"))return;
    let info=card.querySelector(".book-info")||card;
    let detail=info.querySelector(".detail-button");
    let wrap=document.createElement("div");
    wrap.className="book-actions";
    wrap.innerHTML=`${detail?detail.outerHTML:""}${cartButton(find(id))}<button type="button" class="favorite-button" data-fav-id="${id}" aria-label="ياقتۇرۇش"></button><button type="button" class="share-button" data-share-id="${id}" aria-label="ھەمبەھىرلەش"></button>`;
    if(detail) detail.remove();
    info.appendChild(wrap);
  });
  document.querySelectorAll("[data-cart-id]").forEach(b=>b.onclick=e=>{e.preventDefault();e.stopPropagation();add(b.dataset.cartId)});
  document.querySelectorAll("[data-fav-id]").forEach(b=>b.onclick=e=>{e.preventDefault();e.stopPropagation();toggleFav(b.dataset.favId)});
  document.querySelectorAll("[data-share-id]").forEach(b=>b.onclick=e=>{e.preventDefault();e.stopPropagation();let book=find(b.dataset.shareId);if(book)shareBook(book)});
  renderFavButtons();
}
function renderFavButtons(){document.querySelectorAll("[data-fav-id]").forEach(b=>{let yes=favHas(b.dataset.favId);b.classList.toggle("is-favorite",yes);if(b.classList.contains("mini-heart")||b.classList.contains("home-feature-heart")){b.textContent=yes?"":"";b.setAttribute("aria-pressed",yes?"true":"false");b.setAttribute("aria-label",yes?"ياقتۇرۇلدى":"ياقتۇرۇش");}else if(b.textContent.includes("ياقتۇرۇش")||b.textContent.includes("")||b.textContent.includes(""))b.textContent=yes?"ياقتۇرۇلدى":"ياقتۇرۇش"})}
function getDetailBook(){
  const Seo=window.KutadguBookSeo||{};
  let id=document.body.dataset.bookId;
  let b=find(id); if(b)return b;
  if(activeVolumeBookId){b=find(activeVolumeBookId);if(b)return b}
  if(pageBookBoot.id){b=find(pageBookBoot.id);if(b)return b}
  let queryId=Seo.parseBookIdFromLocation?Seo.parseBookIdFromLocation(location):new URLSearchParams(location.search).get("id");
  if(queryId){b=find(queryId);if(b)return b}
  let file=(location.pathname.split("/").pop()||"").split("?")[0];
  const slug=file.replace(/\.html$/i,"");
  b=find(slug)||find(file);
  if(b)return b;
  const cached=[...catalogCache.values()];
  b=cached.find(x=>x.href===file||x.id===slug||x.legacyId===slug);
  if(b)return b;
  b=C.find(x=>x.href===file); if(b)return b;
  if(requiresRemoteProductAuthority())return null;
  let title=document.querySelector(".book-detail-info h1")?.textContent.trim();
  return title?(cached.find(x=>x.title===title)||C.find(x=>x.title===title)):null;
}

function colorPrintDetailValue(b){
  const lib=bibliographicLib();
  if(lib.interiorPrintDetailValue)return lib.interiorPrintDetailValue(b);
  if(b&&(b.interiorPrintType==="color"||b.interior_print_type==="color"))return "رەڭلىك";
  if(b&&(b.interiorPrintType==="bw"||b.interior_print_type==="bw"))return "رەڭسىز";
  return (b&&(b.isColorPrint===true||b.is_color_print===true))?"رەڭلىك":"";
}

function creditMetaRow(label,role,book){
  const lib=creditLib();
  if(lib.renderMetaRow)return lib.renderMetaRow(label,role,book);
  if(role==="author")return setDynamicMeta(label,storefrontAuthor(book));
  return setDynamicMeta(label,book&&book[role]);
}
function setDynamicMeta(label,value){
  const lib=bibliographicLib();
  if(lib.detailMetaVisible){
    if(!lib.detailMetaVisible(value))return "";
  }else if(value===null||value===undefined||String(value).trim()==="")return "";
  const shown=String(value).trim();
  if(/^(undefined|null|unknown)$/i.test(shown))return "";
  return `<div class="book-meta-row"><div class="book-meta-label">${escapeHtml(label)}</div><div class="book-meta-value">${escapeHtml(shown)}</div></div>`;
}

function setHeadMeta(selector,attributes){
  let node=document.head.querySelector(selector);
  if(!node){node=document.createElement(attributes.tag||"meta");document.head.appendChild(node)}
  Object.entries(attributes).forEach(([key,value])=>{if(key!=="tag")node.setAttribute(key,value)});
  return node;
}

function siteOrigin(){
  if(window.KutadguBookSeo&&window.KutadguBookSeo.productionOrigin)return window.KutadguBookSeo.productionOrigin();
  return "https://www.kutadgubilik.com";
}

function absoluteUrl(value){
  try{return new URL(value||"/",siteOrigin()+"/").href}catch(e){return siteOrigin()+"/"}
}

/* Detail SEO is generated only from known book data; missing facts stay omitted. */
function updateBookSeo(book){
  if(!book||!isBookDetailDocument())return;
  const Seo=window.KutadguBookSeo||{};
  const origin=siteOrigin();
  const groupPage=!!(activeVolumeGroup&&volumeGroupSlugFromLocation());
  const groupPath=groupPage&&volumeStorefront()?.groupPath(activeVolumeGroup);
  const canonical=groupPath?`${origin}${groupPath}`:(Seo.bookCanonicalUrl?Seo.bookCanonicalUrl(book.id,origin):`${origin}${bookDetailHref(book.id)}`);
  const title=`${book.title} - قۇتادغۇبىلىك كىتابخانىسى`;
  const authorName=storefrontAuthor(book);
  const description=Seo.metaDescription?Seo.metaDescription(book):(String(book.description||"").trim()||`${book.title} — قۇتادغۇبىلىك كىتابخانىسى`);
  const image=isStorefrontVisible(book)&&book.image?absoluteUrl(book.image):"";
  const indexable=isStorefrontVisible(book)&&/^\d+$/.test(String(book.id||"").trim());
  document.title=title;
  if(description)setHeadMeta('meta[name="description"]',{name:"description",content:description});
  setHeadMeta('meta[name="robots"]',{name:"robots",content:indexable?"index, follow":"noindex, follow"});
  setHeadMeta('link[rel="canonical"]',{tag:"link",rel:"canonical",href:canonical});
  setHeadMeta('meta[property="og:site_name"]',{property:"og:site_name",content:"قۇتادغۇبىلىك كىتابخانىسى"});
  setHeadMeta('meta[property="og:locale"]',{property:"og:locale",content:"ug"});
  setHeadMeta('meta[property="og:type"]',{property:"og:type",content:"book"});
  setHeadMeta('meta[property="og:title"]',{property:"og:title",content:book.title});
  if(description)setHeadMeta('meta[property="og:description"]',{property:"og:description",content:description});
  setHeadMeta('meta[property="og:url"]',{property:"og:url",content:canonical});
  if(image){
    setHeadMeta('meta[property="og:image"]',{property:"og:image",content:image});
    setHeadMeta('meta[property="og:image:alt"]',{property:"og:image:alt",content:`${book.title} كىتاب مۇقاۋىسى`});
  }
  setHeadMeta('meta[name="twitter:card"]',{name:"twitter:card",content:image?"summary_large_image":"summary"});
  setHeadMeta('meta[name="twitter:title"]',{name:"twitter:title",content:book.title});
  if(description)setHeadMeta('meta[name="twitter:description"]',{name:"twitter:description",content:description});
  if(image)setHeadMeta('meta[name="twitter:image"]',{name:"twitter:image",content:image});

  let schema=document.head.querySelector("#kutadguBookSchema");
  if(!schema){schema=document.createElement("script");schema.id="kutadguBookSchema";schema.type="application/ld+json";document.head.appendChild(schema)}
  const payload=groupPage
    ?{"@context":"https://schema.org","@type":"BookSeries",name:book.title,url:canonical,description:description||undefined,
      numberOfBooks:activeVolumeGroup.members.length,
      hasPart:activeVolumeGroup.members.map(member=>({"@type":"Book",name:member.title||member.volume_label||`${member.position}-قىسىم`,url:`${origin}/book/${member.book_id}`}))}
    :(Seo.buildBookJsonLd
      ?Seo.buildBookJsonLd(book,{origin,canonical,authorName,image,visible:isStorefrontVisible(book),stockKey:stockInfo(book).key})
      :{"@context":"https://schema.org","@graph":[{"@type":"Book",name:book.title,url:canonical}]});
  schema.textContent=JSON.stringify(payload).replace(/</g,"\\u003c");
}

function populateDynamicBookPage(b){
  if(isStorefrontHomepage()||!isBookDetailDocument()){
    if(isStorefrontHomepage())applyHomepageDocumentTitle();
    return;
  }
  const dynamic=document.body.hasAttribute("data-dynamic-book");
  const allowStaticFixture=!requiresRemoteProductAuthority()&&isStorefrontVisible(b);
  if(!dynamic&&!b.isRemote&&!allowStaticFixture)return;
  document.body.dataset.bookId=b.id;
  document.title=`${b.title} - قۇتادغۇبىلىك كىتابخانىسى`;

  const coverBox=document.querySelector(".book-cover-box");
  if(coverBox&&coverBox.dataset.coverHeroBook&&coverBox.dataset.coverHeroBook!==String(b.id)){
    bumpDetailHeroRecovery(coverBox);
    delete coverBox.dataset.coverHeroRecovered;
    delete coverBox.dataset.coverHeroBook;
  }
  const img=ensureDetailCoverImage();
  if(img){
    img.alt=`${b.title} كىتاب مۇقاۋىسى`;
    img.hidden=false;
    img.parentElement.classList.remove("no-cover");
    const src=coverSrc(b);
    if(!src){
      if(!keepDecodedDetailCover(img))markCoverUnavailable(img);
    }else{
      if(coverBox&&coverBox.dataset.coverHeroSrc&&coverBox.dataset.coverHeroSrc!==src){
        bumpDetailHeroRecovery(coverBox);
        delete coverBox.dataset.coverHeroRecovered;
      }
      assignCoverImage(img,src,{loading:"eager",fetchpriority:"high",bookId:b.id});
    }
  }

  const info=document.querySelector(".book-detail-info");
  if(!info)return;
  const h1=info.querySelector("h1");
  if(h1)h1.textContent=b.title;
  const author=info.querySelector(".book-author");
  const meta=info.querySelector(".book-meta");
  const keepServerCredits=!Array.isArray(b.credits)&&!!((author&&author.querySelector("a"))||(meta&&meta.querySelector("a")));
  if(!keepServerCredits)paintDetailCreditText(b);

  let desc=document.querySelector(".dynamic-book-description");
  // Book pages render the description through kt-book.js (4-line clamp); skip the legacy clamp there.
  if(desc&&!document.body.classList.contains("kt-book-body"))paintDetailDescription(desc,b.description||"");
}

const DETAIL_DESCRIPTION_BODY_ID="detail-description-body";
let detailDescriptionWatch=null;
let detailDescriptionFrame=0;

function detailDescriptionLines(){
  return window.matchMedia("(max-width:760px)").matches?5:7;
}
function detailDescriptionLineHeight(node){
  const style=getComputedStyle(node);
  const parsed=parseFloat(style.lineHeight);
  if(Number.isFinite(parsed)&&parsed>0)return parsed;
  const font=parseFloat(style.fontSize)||14;
  return font*2;
}
function detailDescriptionOverflows(node){
  return node.scrollHeight>detailDescriptionLineHeight(node)*detailDescriptionLines()+1;
}
function ensureDetailDescriptionBody(section){
  const paragraph=section.querySelector("p");
  if(!paragraph)return null;
  let body=section.querySelector(".detail-description-body");
  if(!body){
    body=document.createElement("div");
    body.className="detail-description-body";
    paragraph.replaceWith(body);
    body.appendChild(paragraph);
  }
  body.id=DETAIL_DESCRIPTION_BODY_ID;
  return body;
}
function ensureDetailDescriptionToggle(section,body){
  let button=section.querySelector(".detail-description-toggle");
  if(!button){
    button=document.createElement("button");
    button.type="button";
    button.className="detail-description-toggle";
    button.hidden=true;
    section.appendChild(button);
    button.addEventListener("click",()=>toggleDetailDescription(section));
  }
  button.setAttribute("aria-controls",body.id);
  return button;
}
function keepDescriptionControlInView(button){
  const rect=button.getBoundingClientRect();
  if(rect.top>=12&&rect.bottom<=window.innerHeight-12)return;
  button.scrollIntoView({block:"nearest",inline:"nearest"});
}
function toggleDetailDescription(section){
  const button=section.querySelector(".detail-description-toggle");
  const body=section.querySelector(".detail-description-body");
  if(!button||!body||button.hidden)return;
  const next=button.getAttribute("aria-expanded")!=="true";
  button.setAttribute("aria-expanded",next?"true":"false");
  button.textContent=next?"يىغىش":"تولۇق ئوقۇش";
  body.classList.toggle("is-clamped",!next);
  if(!next)keepDescriptionControlInView(button);
}
function measureDetailDescription(section){
  if(!section||section.hidden)return;
  const body=ensureDetailDescriptionBody(section);
  const paragraph=body&&body.querySelector("p");
  if(!body||!paragraph)return;
  const button=ensureDetailDescriptionToggle(section,body);
  const expanded=button.getAttribute("aria-expanded")==="true"&&!button.hidden;
  body.classList.remove("is-clamped");
  if(!detailDescriptionOverflows(paragraph)){
    button.hidden=true;
    button.setAttribute("aria-expanded","false");
    button.textContent="تولۇق ئوقۇش";
    return;
  }
  button.hidden=false;
  if(!button.hasAttribute("aria-expanded")||button.getAttribute("aria-expanded")==="")button.setAttribute("aria-expanded","false");
  if(!expanded){
    button.setAttribute("aria-expanded","false");
    button.textContent="تولۇق ئوقۇش";
  }
  body.classList.toggle("is-clamped",button.getAttribute("aria-expanded")!=="true");
}
function watchDetailDescription(section){
  if(detailDescriptionWatch)return;
  const refresh=()=>{
    const current=document.querySelector(".dynamic-book-description");
    if(current&&!current.hidden)measureDetailDescription(current);
  };
  detailDescriptionWatch={width:0};
  if(document.fonts&&document.fonts.ready)document.fonts.ready.then(refresh).catch(()=>{});
  if(document.fonts&&document.fonts.addEventListener)document.fonts.addEventListener("loadingdone",refresh);
  window.addEventListener("resize",()=>{
    cancelAnimationFrame(detailDescriptionFrame);
    detailDescriptionFrame=requestAnimationFrame(refresh);
  });
  if(typeof ResizeObserver==="function"){
    const observer=new ResizeObserver(entries=>{
      const width=Math.round(entries[0].contentRect.width);
      if(width===detailDescriptionWatch.width)return;
      detailDescriptionWatch.width=width;
      cancelAnimationFrame(detailDescriptionFrame);
      detailDescriptionFrame=requestAnimationFrame(refresh);
    });
    observer.observe(section);
  }
}
function paintDetailDescription(section,text){
  if(!section)return;
  const raw=String(text==null?"":text);
  let paragraph=section.querySelector("p");
  if(!paragraph){
    paragraph=document.createElement("p");
    section.appendChild(paragraph);
  }
  const changed=paragraph.textContent!==raw;
  paragraph.textContent=raw;
  if(!raw.trim()){
    section.hidden=true;
    const button=section.querySelector(".detail-description-toggle");
    if(button){
      button.hidden=true;
      button.setAttribute("aria-expanded","false");
      button.textContent="تولۇق ئوقۇش";
    }
    const body=section.querySelector(".detail-description-body");
    if(body)body.classList.remove("is-clamped");
    return;
  }
  section.hidden=false;
  if(changed){
    const button=section.querySelector(".detail-description-toggle");
    if(button){
      button.setAttribute("aria-expanded","false");
      button.textContent="تولۇق ئوقۇش";
    }
  }
  measureDetailDescription(section);
  watchDetailDescription(section);
}

function paintDetailCreditText(b){
  if(!b||!isBookDetailDocument())return;
  const info=document.querySelector(".book-detail-info");
  if(!info)return;
  const author=info.querySelector(".book-author");
  if(author){
    const line=creditLib().renderAuthorLine?creditLib().renderAuthorLine(b):"";
    if(creditLib().renderAuthorLine){
      author.innerHTML=line;
      author.hidden=!line;
    }else{
      const name=storefrontAuthor(b);
      author.textContent=name?`ئاپتورى: ${name}`:"";
      author.hidden=!name;
    }
  }
  const meta=info.querySelector(".book-meta");
  const dynamic=document.body.hasAttribute("data-dynamic-book");
  if(meta&&(dynamic||b.isRemote)){
    meta.innerHTML=[
      creditMetaRow("ئاپتورى","author",b),
      creditMetaRow("تەرجىمە قىلغۇچى","translator",b),
      creditMetaRow("نەشرىيات","publisher",b),
      setDynamicMeta("نەشر يىلى",b.publishYear),
      setDynamicMeta("ISBN",storefrontIsbn(b)),
      setDynamicMeta("بەت سانى",b.pages),
      setDynamicMeta("مۇقاۋا تۈرى",bibliographicLib().coverTypeLabel?bibliographicLib().coverTypeLabel(b.coverType):b.coverType),
      setDynamicMeta("كىتاب ئۆلچىمى",bibliographicLib().bookSizeLabel?bibliographicLib().bookSizeLabel(b.bookSize):b.bookSize),
      setDynamicMeta("ئىچكى بېسىلىشى",colorPrintDetailValue(b)),
      setDynamicMeta("كىتاب تۈرى",b.category)
    ].join("");
  }
}

const DETAIL_RELATED_LIMIT=4;
const DETAIL_RELATED_PAGE_SIZE=16;
let detailRelatedFetch={key:"",token:0,status:""};

function detailRelatedIdentity(book){
  return canonicalId(book&&book.id)+"|"+String(book&&book.category||"").trim();
}
function detailRelatedQueryInput(book){
  return {category:String(book&&book.category||"").trim(),pageSize:DETAIL_RELATED_PAGE_SIZE,offset:0,sort:"new"};
}
function detailRelatedShouldQuery(book,knownCount,state,recsEnabled){
  if(recsEnabled===false)return false;
  if(!book||!String(book.category||"").trim())return false;
  if((Number(knownCount)||0)>=DETAIL_RELATED_LIMIT)return false;
  const key=detailRelatedIdentity(book);
  if(state&&state.key===key&&(state.status==="loading"||state.status==="ready"))return false;
  return true;
}
function detailRecommendations(book,limit=DETAIL_RELATED_LIMIT,catalog){
  const max=Math.max(0,Number(limit)||0);
  if(!book||!max)return [];
  const category=String(book.category||"").trim();
  if(!category)return [];
  const self=canonicalId(book.id);
  const pool=(Array.isArray(catalog)?catalog:C).filter(item=>{
    if(!item||!isStorefrontVisible(item))return false;
    if(canonicalId(item.id)===self)return false;
    return String(item.category||"").trim()===category;
  });
  const subcategory=String(book.subcategory||"").trim();
  if(subcategory){
    const sameSub=pool.filter(item=>String(item.subcategory||"").trim()===subcategory);
    const rest=pool.filter(item=>String(item.subcategory||"").trim()!==subcategory);
    return [...sameSub,...rest].slice(0,max);
  }
  return pool.slice(0,max);
}

function detailGallerySlides(book){
  const main=coverSrc(book);
  const extras=normalizeGalleryImages(book?.galleryImages||[],book?.image||"")
    .map(src=>safeCoverUrl(src,{fallback:"",fallbackOnInvalid:false}))
    .filter(Boolean);
  return [main,...extras].filter(src=>src&&isSafeCoverUrl(src)&&!isSampleDemoCover(src));
}

function setDetailHeroImage(src,alt){
  const img=ensureDetailCoverImage();
  if(!img)return;
  const box=img.closest(".book-cover-box");
  if(box){
    bumpDetailHeroRecovery(box);
    delete box.dataset.coverHeroRecovered;
  }
  const safe=isSafeCoverUrl(src)&&!isSampleDemoCover(src)?src:"";
  img.alt=alt||img.alt||"";
  img.hidden=false;
  img.style.visibility="visible";
  if(!safe){if(COVER_LAYOUT_TEST_MODE){img.src=FALLBACK_COVER;return}markCoverUnavailable(img);return}
  assignCoverImage(img,safe,{bookId:document.body&&document.body.dataset&&document.body.dataset.bookId});
  const book=getDetailBook();
  if(book&&!img.classList.contains("detail-cover-zoomable"))setupCoverZoom(book);
}

function openCoverLightbox(slides,startIndex,alt,openerEl){
  if(document.body.classList.contains("kt-book-body")&&window.KutadguBookGallery){window.KutadguBookGallery.open(0,openerEl);return;}
  const list=(slides||[]).map(src=>isSafeCoverUrl(src)?src:"").filter(Boolean);
  if(!list.length)return;
  const opener=(openerEl&&typeof openerEl.focus==="function")?openerEl:document.activeElement;
  let index=Math.max(0,Math.min(startIndex||0,list.length-1));
  const overlay=document.createElement("div");
  overlay.className="cover-zoom-overlay";
  overlay.setAttribute("role","dialog");
  overlay.setAttribute("aria-modal","true");
  overlay.setAttribute("aria-label","كىتاب رەسىمىنى چوڭ كۆرۈش");
  const closeBtn=document.createElement("button");
  closeBtn.type="button";
  closeBtn.className="cover-zoom-close";
  closeBtn.setAttribute("aria-label","تاقاش");
  closeBtn.textContent="×";
  overlay.appendChild(closeBtn);
  let prevBtn=null,nextBtn=null,count=null;
  if(list.length>1){
    prevBtn=document.createElement("button");
    prevBtn.type="button";
    prevBtn.className="cover-zoom-prev";
    prevBtn.setAttribute("aria-label","ئالدىنقى رەسىم");
    prevBtn.textContent="›";
    nextBtn=document.createElement("button");
    nextBtn.type="button";
    nextBtn.className="cover-zoom-next";
    nextBtn.setAttribute("aria-label","كېيىنكى رەسىم");
    nextBtn.textContent="‹";
    count=document.createElement("div");
    count.className="cover-zoom-count";
    overlay.appendChild(prevBtn);
    overlay.appendChild(nextBtn);
    overlay.appendChild(count);
  }
  const picture=document.createElement("img");
  picture.alt=String(alt||"");
  overlay.appendChild(picture);
  document.body.appendChild(overlay);
  const show=()=>{
    const url=list[index];
    if(!url||!isSafeCoverUrl(url)||isSampleDemoCover(url))return;
    assignCoverImage(picture,url);
    if(count)count.textContent=`${index+1} / ${list.length}`;
  };
  show();
  const dialogFocusables=()=>[closeBtn,prevBtn,nextBtn].filter(Boolean);
  const close=()=>{
    overlay.remove();
    document.removeEventListener("keydown",onKey);
    if(opener&&opener.isConnected&&typeof opener.focus==="function")opener.focus();
  };
  const step=dir=>{
    index=(index+dir+list.length)%list.length;
    show();
  };
  function onKey(e){
    if(e.key==="Escape"){close();return}
    if(e.key==="Tab"){
      const nodes=dialogFocusables();
      if(!nodes.length)return;
      const first=nodes[0],last=nodes[nodes.length-1],active=document.activeElement;
      if(e.shiftKey){
        if(active===first||!overlay.contains(active)){e.preventDefault();last.focus()}
      }else if(active===last||!overlay.contains(active)){
        e.preventDefault();first.focus();
      }
      return;
    }
    if(list.length>1&&(e.key==="ArrowLeft"||e.key==="ArrowRight")){
      e.preventDefault();
      step(e.key==="ArrowLeft"?1:-1);
    }
  }
  closeBtn.onclick=close;
  prevBtn?.addEventListener("click",e=>{e.stopPropagation();step(-1)});
  nextBtn?.addEventListener("click",e=>{e.stopPropagation();step(1)});
  overlay.onclick=e=>{if(e.target===overlay)close()};
  document.addEventListener("keydown",onKey);
  closeBtn.focus();
}

function setupCoverZoom(book){
  const img=document.querySelector(".book-cover-box img");
  if(!img||img.style.display==="none")return;
  img.classList.add("detail-cover-zoomable");
  img.setAttribute("title","مۇقاۋىنى چوڭ كۆرۈش");
  img.tabIndex=0;
  img.setAttribute("role","button");
  img.setAttribute("aria-label","مۇقاۋىنى چوڭ كۆرۈش");
  const slides=detailGallerySlides(book||getDetailBook());
  const openCover=()=>{
    const current=img.getAttribute("src")||"";
    const start=Math.max(0,slides.indexOf(current));
    openCoverLightbox(slides.length?slides:[current],start,img.alt||"",img);
  };
  img.onclick=openCover;
  img.addEventListener("keydown",e=>{
    if(e.key==="Enter")openCover();
    else if(e.key===" "||e.code==="Space"){e.preventDefault();openCover()}
  });
}

function renderBookGallery(book){
  const col=document.querySelector(".book-cover-column");
  const existing=col?.querySelector(".book-gallery-thumbs");
  existing?.remove();
  const extras=normalizeGalleryImages(book?.galleryImages||[],book?.image||"");
  setupCoverZoom(book);
  if(!col||!extras.length)return;
  const slides=detailGallerySlides(book);
  const strip=document.createElement("div");
  strip.className="book-gallery-thumbs";
  strip.setAttribute("role","list");
  strip.setAttribute("aria-label","كىتاب رەسىملىرى");
  strip.innerHTML=slides.map((src,index)=>{
    if(!isSafeCoverUrl(src)||isSampleDemoCover(src))return "";
    return `<button type="button" class="book-gallery-thumb${index===0?" is-active":""}" role="listitem" data-gallery-index="${index}" aria-label="${index===0?"ئاساسىي مۇقاۋا":"قوشۇمچە رەسىم "+index}">
      <img src="${escapeAttr(src)}"${coverDeliveryAttributeHtml(src,coverDeliveryApi()?.THUMB_SIZES||"48px")} alt="" data-cover-src="${escapeAttr(src)}" ${index===0?"":'loading="lazy"'} decoding="async">
    </button>`;
  }).filter(Boolean).join("");
  col.appendChild(strip);
  strip.querySelectorAll(".book-gallery-thumb").forEach(btn=>{
    btn.onclick=()=>{
      const index=Number(btn.dataset.galleryIndex)||0;
      setDetailHeroImage(slides[index],`${book.title||"كىتاب"} ${index===0?"كىتاب مۇقاۋىسى":"رەسىم "+(index+1)}`);
      strip.querySelectorAll(".book-gallery-thumb").forEach(el=>el.classList.toggle("is-active",el===btn));
    };
  });
}

function detailRelatedMarkup(book,related){
  if(!featureEnabled("recommendations"))return "";
  const categoryCta=`<a href="${escapeAttr(storefrontCategoryHref(book.source))}" class="detail-section-link">بۇ بۆلۈمدىكى كىتابلار →</a>`;
  if(related&&related.length){
    return `<section class="detail-extra-section" data-detail-related="1">
         <div class="detail-section-heading">
           <div>
             <span class="detail-section-kicker">يەنە كۆرۈپ بېقىڭ</span>
             <h2>ئوخشاش كىتابلار</h2>
           </div>
           ${categoryCta}
         </div>
         <div class="shop-grid detail-related-grid">${related.map(miniCard).join("")}</div>
       </section>`;
  }
  return `<section class="detail-extra-section detail-category-cta-only" data-detail-related="1">
         <div class="detail-section-heading">${categoryCta}</div>
       </section>`;
}
function paintDetailRelated(book,related){
  if(!featureEnabled("recommendations"))return;
  const main=document.querySelector(".book-detail-page");
  if(!main)return;
  let wrap=main.querySelector(".detail-extra-sections");
  const html=detailRelatedMarkup(book,related||[]);
  if(!wrap){
    wrap=document.createElement("div");
    wrap.className="detail-extra-sections";
    main.appendChild(wrap);
  }
  const existing=wrap.querySelector("[data-detail-related]");
  if(existing){
    const tmp=document.createElement("div");
    tmp.innerHTML=html;
    const next=tmp.firstElementChild;
    if(next)existing.replaceWith(next);
    else existing.remove();
  }else if(html)wrap.insertAdjacentHTML("afterbegin",html);
  const painted=wrap.querySelector("[data-detail-related]");
  if(painted)bindDynamicActions(painted);
  if(!wrap.innerHTML.trim())wrap.remove();
}
function scheduleDetailRelated(book){
  if(!featureEnabled("recommendations")||!book)return;
  const known=detailRecommendations(book,DETAIL_RELATED_LIMIT);
  paintDetailRelated(book,known);
  if(!detailRelatedShouldQuery(book,known.length,detailRelatedFetch,true)){
    if(known.length>=DETAIL_RELATED_LIMIT)detailRelatedFetch={key:detailRelatedIdentity(book),token:detailRelatedFetch.token,status:"ready"};
    return;
  }
  const key=detailRelatedIdentity(book);
  const token=++detailRelatedFetch.token;
  detailRelatedFetch={key,token,status:"loading"};
  Promise.resolve(queryCatalog(detailRelatedQueryInput(book))).then(()=>{
    if(token!==detailRelatedFetch.token)return;
    const live=getDetailBook();
    if(live&&detailRelatedIdentity(live)!==key)return;
    detailRelatedFetch={key,token,status:"ready"};
    paintDetailRelated(book,detailRecommendations(book,DETAIL_RELATED_LIMIT));
  }).catch(()=>{
    if(token!==detailRelatedFetch.token)return;
    detailRelatedFetch={key,token,status:"error"};
    paintDetailRelated(book,detailRecommendations(book,DETAIL_RELATED_LIMIT));
  });
}
function detailRecentBooks(book){
  if(!book||!featureEnabled("recentlyViewed"))return [];
  return get(REC_KEY,[])
    .filter(id=>canonicalId(id)!==canonicalId(book.id))
    .map(find)
    .filter(item=>item&&isStorefrontVisible(item))
    .slice(0,4);
}
function detailRecentMarkup(books){
  if(!books.length)return "";
  return `<section class="detail-extra-section" data-recently-viewed="1">
           <div class="detail-section-heading">
             <div>
               <span class="detail-section-kicker">قايتا تېپىش ئاسان</span>
               <h2>يېقىندا كۆرگەنلىرىڭىز</h2>
             </div>
           </div>
           <div class="shop-grid detail-related-grid">${books.map(miniCard).join("")}</div>
         </section>`;
}
function paintDetailRecent(book){
  const main=document.querySelector(".book-detail-page");
  if(!main||!book)return;
  const html=detailRecentMarkup(detailRecentBooks(book));
  let wrap=main.querySelector(".detail-extra-sections");
  const existing=wrap?.querySelector("[data-recently-viewed]");
  if(!html)return;
  if(existing?.querySelector(".shop-mini-card"))return;
  if(!wrap){
    if(!main.querySelector(".detail-purchase-panel"))return;
    wrap=document.createElement("div");
    wrap.className="detail-extra-sections";
    main.appendChild(wrap);
  }
  if(existing)existing.remove();
  wrap.insertAdjacentHTML("beforeend",html);
  const added=wrap.querySelector("[data-recently-viewed]");
  if(added)bindDynamicActions(added);
}
function refreshDetailRecent(){
  if(!isBookDetailDocument()||pageBookAuthority!=="ready")return;
  const book=getDetailBook();
  if(book)paintDetailRecent(book);
}
function renderDetailExtras(book){
  let main=document.querySelector(".book-detail-page");
  if(!main)return;
  if(!main.querySelector(".detail-extra-sections")){
    let wrap=document.createElement("div");
    wrap.className="detail-extra-sections";
    wrap.innerHTML=detailRelatedMarkup(book,detailRecommendations(book,DETAIL_RELATED_LIMIT))+detailRecentMarkup(detailRecentBooks(book));
    if(wrap.innerHTML.trim()){
      main.appendChild(wrap);
      bindDynamicActions(wrap);
    }
  }else refreshDetailRecent();
  scheduleDetailRelated(book);
}

function paintUnauthorizedDetail(){
  const Seo=window.KutadguBookSeo||{};
  const applyUnresolved=Seo.shouldApplyUnresolvedDetailSeo?Seo.shouldApplyUnresolvedDetailSeo(location):!(Seo.numericCleanBookIdFromLocation&&Seo.numericCleanBookIdFromLocation(location));
  if(applyUnresolved){
    if(Seo.applyUnresolvedDetailDocument)Seo.applyUnresolvedDetailDocument(document);
    else{
      setHeadMeta('meta[name="robots"]',{name:"robots",content:"noindex, follow"});
      setHeadMeta('link[rel="canonical"]',{tag:"link",rel:"canonical",href:siteOrigin()+"/book"});
      document.head.querySelector("#kutadguBookSchema")?.remove();
    }
  }
  document.title="كىتاب تېپىلمىدى - قۇتادغۇبىلىك كىتابخانىسى";
  const img=document.querySelector(".book-cover-box img");
  if(img)markCoverUnavailable(img);
  const info=document.querySelector(".book-detail-info");
  if(!info)return;
  info.querySelector(".detail-actions")?.remove();
  info.querySelector(".detail-purchase-panel")?.remove();
  const h1=info.querySelector("h1");
  if(h1)h1.textContent="بۇ كىتاب ھازىرچە تەمىنلەنمەيدۇ.";
  const author=info.querySelector(".book-author");
  if(author){author.textContent="";author.hidden=true}
  const meta=info.querySelector(".book-meta");
  if(meta)meta.innerHTML="";
  const desc=document.querySelector(".dynamic-book-description");
  if(desc)desc.hidden=true;
  info.querySelectorAll(".detail-price,.add-to-cart,.favorite-button,.share-button").forEach(node=>node.remove());
  if(!info.querySelector(".detail-unavailable-panel")){
    const unavailable=document.createElement("div");
    unavailable.className="detail-purchase-panel detail-unavailable-panel";
    unavailable.innerHTML=`
      <p class="detail-order-tip">بۇ كىتاب تېخى سېتىلىشقا چىقىرىلمىغان ياكى ۋاقتىنچە يوشۇرۇلغان.</p>
      <p><a class="empty-state-button" href="/#books">كىتابلارنى كۆرۈش</a></p>
    `;
    info.appendChild(unavailable);
  }
}

function paintDetailBootNotice(kind){
  const info=document.querySelector(".book-detail-info");
  if(!info)return;
  info.querySelector(".detail-purchase-panel")?.remove();
  info.querySelector(".detail-actions")?.remove();
  let notice=info.querySelector("[data-detail-boot]");
  if(!notice){
    notice=document.createElement("div");
    notice.className="detail-boot-notice";
    info.appendChild(notice);
  }
  notice.dataset.detailBoot=kind;
  const message=kind==="pending"
    ?"كىتاب ئۇچۇرى يۈكلىنىۋاتىدۇ…"
    :"كىتاب ئۇچۇرىنى يۈكلەش ۋاقىتلىق مۇمكىن بولمىدى.";
  notice.innerHTML=`<p class="detail-order-tip">${message}</p><button type="button" class="catalog-retry-btn">قايتا سىناش</button>`;
  const retry=notice.querySelector("button");
  if(retry)retry.onclick=()=>{void retryDetailBoot()};
}
async function retryDetailBoot(){
  pageBookAuthority="pending";
  if(isBookDetailDocument())paintDetailBootNotice("pending");
  await hydratePageBook();
}

function volumeMemberBook(member){
  const book=find(member&&member.book_id);
  if(book)return book;
  return normalizeCatalogBook({
    id:member&&member.book_id,
    title:member&&member.title,
    author:member&&member.author,
    price:member&&member.price,
    image_url:member&&member.image_url,
    stock:member&&member.stock,
    stock_status:member&&member.stock_status,
    is_active:member&&member.is_active
  },0,true);
}
function volumeMemberAvailable(member){
  const api=volumeGroups();
  return api&&api.memberAvailable?api.memberAvailable(member,1):stockInfo(volumeMemberBook(member)).canBuy;
}
function volumeGroupSetPrice(group){
  const api=volumeGroups();
  if(api&&api.groupSetPrice)return api.groupSetPrice(group);
  const explicit=finiteSeriesAmount(group&&group.complete_set_price);
  if(explicit!=null)return explicit;
  const members=group&&Array.isArray(group.members)?group.members:[];
  if(!members.length)return null;
  const rawCount=group.member_count!=null?group.member_count:group.memberCount;
  const countText=typeof rawCount==="string"?rawCount.trim():rawCount;
  const expected=countText==null||countText===""?null:Number(countText);
  if(Number.isInteger(expected)&&expected>0&&members.length!==expected)return null;
  const prices=members.map(member=>finiteSeriesAmount(member&&member.price));
  if(prices.some(amount=>amount==null))return null;
  return prices.reduce((sum,value)=>sum+value,0);
}
function selectedVolumeMembers(group,panel){
  const ids=new Set([...panel.querySelectorAll("[data-volume-book-id]:checked")].map(input=>String(input.dataset.volumeBookId)));
  return (group&&group.members||[]).filter(member=>ids.has(String(member.book_id)));
}
function selectedVolumeTotal(members){
  const prices=(members||[]).map(member=>finiteSeriesAmount(member&&member.price));
  if(prices.some(amount=>amount==null))return null;
  return prices.reduce((sum,value)=>sum+value,0);
}
function updateVolumeSelectionSummary(group,panel){
  const summary=panel.querySelector("[data-volume-selection-summary]");
  if(!summary)return;
  const selected=selectedVolumeMembers(group,panel);
  const total=selectedVolumeTotal(selected);
  summary.innerHTML=`<span data-volume-selection-count>${escapeHtml(`تاللانغان: ${selected.length} قىسىم`)}</span>
    <strong data-volume-selection-total>${escapeHtml(`تاللانغان قىسىملار جەمئىي: ${total==null?"باھا تېخى بېكىتىلمىگەن":money(total)}`)}</strong>`;
}
function updateVolumeSelectionPreview(group,member,panel){
  if(!member)return;
  const book=volumeMemberBook(member);
  activeVolumeBookId=String(member.book_id);
  setDetailHeroImage(member.image_url||book.image,`${member.title||book.title||"كىتاب"} كىتاب مۇقاۋىسى`);
}
function volumeMemberPageLabel(member){
  const label=volumeStorefront()?.memberPageCountLabel?volumeStorefront().memberPageCountLabel(member):"";
  return label?`<small class="volume-member-pages">${escapeHtml(label)}</small>`:"";
}
function syncVolumePageMeta(member){
  const meta=document.querySelector(".book-detail-info .book-meta");
  if(!meta||!volumeStorefront()?.memberPageCount)return;
  const count=volumeStorefront().memberPageCount(member);
  const rows=[...meta.querySelectorAll(".book-meta-row")];
  let row=rows.find(node=>node.querySelector(".book-meta-label")&&node.querySelector(".book-meta-label").textContent==="بەت سانى");
  if(count==null){
    if(row)row.remove();
    return;
  }
  if(!row){
    row=document.createElement("div");
    row.className="book-meta-row";
    row.innerHTML='<div class="book-meta-label">بەت سانى</div><div class="book-meta-value"></div>';
    meta.appendChild(row);
  }
  const value=row.querySelector(".book-meta-value");
  if(value)value.textContent=String(count);
}
function renderVolumeGroupPurchasePanel(box,book,group){
  const panel=document.createElement("div");
  panel.className="detail-purchase-panel volume-group-purchase-panel";
  panel.dataset.volumeGroupId=group.id;
  const setPrice=volumeGroupSetPrice(group);
  const setAvailable=(group.members||[]).every(volumeMemberAvailable);
  const selectedId=String(activeVolumeBookId||book.id);
  const explicit=finiteSeriesAmount(group.complete_set_price)!=null;
  const groupUrl=volumeStorefront()?.groupPath(group)||"";
  const wholeOnly=group.sold_as_set_only===true||(group.members||[]).some(member=>setOnlyInfo(member.book_id));
  if(wholeOnly)panel.classList.add("is-set-only");
  panel.innerHTML=`
    <div class="volume-group-heading">
      <div class="volume-set-price">
        <span>${explicit?"بېكىتىلگەن يۈرۈشلۈك باھاسى":"تولۇق يۈرۈشلۈك (قىسىم باھالىرىنىڭ يىغىندىسى)"}</span>
        <strong>${money(setPrice)}</strong>
      </div>
    </div>
    ${groupUrl&&!volumeGroupSlugFromLocation()?`<a class="volume-group-stable-link" href="${escapeAttr(groupUrl)}">يۈرۈشلۈكنىڭ مۇقىم بېتىنى ئېچىش</a>`:""}
    <fieldset class="volume-member-picker">
      <legend>${wholeOnly?"قىسىملار":"بىر ياكى بىر نەچچە قىسىم تاللاڭ"}</legend>
      ${(group.members||[]).map(member=>{
        const memberBook=volumeMemberBook(member);
        const available=volumeMemberAvailable(member);
        const checked=String(member.book_id)===selectedId;
        return `<${wholeOnly?"div":"label"} class="volume-member-option${available?"":" is-unavailable"}">
          ${wholeOnly?"":`<input type="checkbox" data-volume-book-id="${escapeAttr(member.book_id)}"${checked?" checked":""}${available?"":" disabled"}>`}
          <img src="${escapeAttr(safeCoverUrl(member.image_url||memberBook.image))}"${coverDeliveryAttributeHtml(safeCoverUrl(member.image_url||memberBook.image),coverDeliveryApi()?.THUMB_SIZES||"48px")} alt="" loading="lazy" width="48" height="68" decoding="async" data-cover-src="${escapeAttr(safeCoverUrl(member.image_url||memberBook.image))}" data-cover-book="${escapeAttr(member.book_id)}">
          <a class="volume-member-copy" href="/book/${escapeAttr(member.book_id)}">
            <strong>${escapeHtml(member.volume_label||`${member.position}-قىسىم`)}</strong>
            <small>${escapeHtml(member.title||memberBook.title||"")}</small>
            ${volumeMemberPageLabel(member)}
          </a>
          <span class="volume-member-price" data-currency-estimate>${money(member.price)}</span>
          ${stockBadge(memberBook)}
        </${wholeOnly?"div":"label"}>`;
      }).join("")}
    </fieldset>
    ${wholeOnly?"":'<div class="volume-selection-summary" data-volume-selection-summary></div>'}
    <div class="volume-group-actions">
      ${wholeOnly?"":'<button type="button" class="add-to-cart detail-cart volume-add-selected">تاللانغان قىسىملارنى سېۋەتكە قوشۇش</button>'}
      <button type="button" class="add-to-cart detail-cart volume-add-set"${setAvailable&&setPrice!=null?"":" disabled aria-disabled=\"true\""}>تولۇق يۈرۈشلۈكنى سېۋەتكە قوشۇش</button>
    </div>
    ${setAvailable?"":`<p class="cart-stock-block-note">كەم بولغان قىسىم بار بولغاچقا تولۇق يۈرۈشلۈكنى سېتىۋالغىلى بولمايدۇ.${wholeOnly?"":" بار قىسىملارنى ئايرىم تاللىغىلى بولىدۇ."}</p>`}
    <div class="detail-secondary-actions">
      <button type="button" class="favorite-button" data-fav-id="${escapeAttr(book.id)}">ياقتۇرۇش</button>
      <button type="button" class="share-button" data-share-id="${escapeAttr(book.id)}">ھەمبەھىرلەش</button>
    </div>`;
  box.appendChild(panel);
  /* The server-rendered static list sits beside .book-detail-info (before the description), so search the page. */
  document.querySelectorAll(".volume-member-picker-static").forEach(node=>node.remove());
  const initial=group.members.find(member=>String(member.book_id)===selectedId)||group.members[0];
  if(initial)syncVolumePageMeta(initial);
  if(initial)updateVolumeSelectionPreview(group,initial,panel);
  updateVolumeSelectionSummary(group,panel);
  panel.querySelectorAll("[data-volume-book-id]").forEach(input=>{
    input.addEventListener("change",()=>{
      updateVolumeSelectionSummary(group,panel);
      if(!input.checked)return;
      const member=group.members.find(row=>String(row.book_id)===String(input.dataset.volumeBookId));
      if(member){
        updateVolumeSelectionPreview(group,member,panel);
        syncVolumePageMeta(member);
      }
    });
  });
  const addSelected=panel.querySelector(".volume-add-selected");
  if(addSelected)addSelected.onclick=()=>{
    const ids=[...panel.querySelectorAll("[data-volume-book-id]:checked")].map(input=>input.dataset.volumeBookId);
    if(!ids.length){toast("ئاز دېگەندە بىر قىسىم تاللاڭ");return}
    ids.forEach(id=>add(id,1));
  };
  const setButton=panel.querySelector(".volume-add-set");
  if(setButton&&!setButton.disabled)setButton.onclick=()=>addCompleteSet(group.id,1,group.quote_revision);
  panel.querySelector("[data-fav-id]").onclick=()=>toggleFav(book.id);
  panel.querySelector("[data-share-id]").onclick=()=>shareBook({...book,href:groupUrl||book.href,title:group.title||book.title});
  renderFavButtons();
}

function decorateDetail(){
  if(maybeRedirectLegacyBookUrl())return;
  if(isStorefrontHomepage()){
    applyHomepageDocumentTitle();
    return;
  }
  if(!isBookDetailDocument())return;
  const Seo=window.KutadguBookSeo||{};
  if(Seo.shouldDeferNumericCleanDetailSeo?Seo.shouldDeferNumericCleanDetailSeo(location,{pageBookHydrationDone}):(Seo.numericCleanBookIdFromLocation&&Seo.numericCleanBookIdFromLocation(location)&&!pageBookHydrationDone))return;
  if(pageBookAuthority==="pending"||pageBookAuthority==="unavailable"){
    paintDetailBootNotice(pageBookAuthority);
    return;
  }
  if(pageBookAuthority==="hidden"){
    paintUnauthorizedDetail();
    return;
  }
  document.querySelector("[data-detail-boot]")?.remove();
  let b=getDetailBook();
  if(!b||(!isStorefrontVisible(b)&&b.isRemote!==true)){
    paintUnauthorizedDetail();
    return;
  }
  const groupPage=!!(activeVolumeGroup&&volumeGroupSlugFromLocation());
  const displayBook=groupPage?{
    ...b,
    title:activeVolumeGroup.title||b.title,
    author:activeVolumeGroup.author||b.author,
    category:activeVolumeGroup.category||b.category,
    source:activeVolumeGroup.source||b.source,
    description:activeVolumeGroup.description||b.description
  }:b;
  populateDynamicBookPage(displayBook);
  updateBookSeo(displayBook);
  renderBookGallery(b);
  if(isStorefrontVisible(b))recent(b.id);
  trackBookViewOnce(b);

  const coverBox=document.querySelector(".book-cover-box");
  if(coverBox)applyCoverStockState(coverBox,isStorefrontVisible(b)?b:null);

  let box=document.querySelector(".book-detail-info");
  if(!box)return;
  box.classList.add("detail-info-upgraded");

  let title=box.querySelector("h1");
  if(title&&!box.querySelector(".detail-category-badge")){
    let badge=document.createElement("div");
    badge.className="detail-category-badge";
    badge.textContent=b.category||"كىتاب";
    title.before(badge);
  }

  let old=box.querySelector(".detail-actions");
  if(old)old.remove();
  box.querySelector(".detail-purchase-panel")?.remove();

  if(!isStorefrontVisible(b)){
    const unavailable=document.createElement("div");
    unavailable.className="detail-purchase-panel detail-unavailable-panel";
    unavailable.innerHTML=`
      <div class="detail-unavailable-title">بۇ كىتاب ھازىرچە تەمىنلەنمەيدۇ.</div>
      <p class="detail-order-tip">بۇ كىتاب تېخى سېتىلىشقا چىقىرىلمىغان ياكى ۋاقتىنچە يوشۇرۇلغان.</p>
      ${favHas(b.id)?`<button type="button" class="favorite-button" data-fav-id="${b.id}">ياقتۇرۇلدى</button>`:""}
    `;
    box.appendChild(unavailable);
    unavailable.querySelector("[data-fav-id]")?.addEventListener("click",()=>{toggleFav(b.id);decorateDetail()});
    renderDetailExtras(b);
    return;
  }

  if(activeVolumeGroup&&activeVolumeGroup.members.some(member=>String(member.book_id)===String(b.id))){
    renderVolumeGroupPurchasePanel(box,b,activeVolumeGroup);
    renderDetailExtras(b);
    return;
  }

  let panel=document.createElement("div");
  panel.className="detail-purchase-panel";
  const stockPolicyReady=appConfigState!=="pending";
  const detailStock=stockInfo(b);
  const qtyDisabled=stockPolicyReady&&detailStock.canBuy?"":" disabled aria-disabled=\"true\"";
  const cartMarkup=stockPolicyReady
    ?cartButton(b,"سېۋەتكە قوشۇش","add-to-cart detail-cart detail-main-cart")
    :`<button type="button" class="add-to-cart detail-cart detail-main-cart" disabled aria-disabled="true">كىتاب ئۇچۇرى يۈكلىنىۋاتىدۇ…</button>`;
  panel.innerHTML=`
    <div class="detail-price-line">
      <div>
        <span class="detail-price-label">كىتاب باھاسى</span>
        <div class="detail-price">${money(b.price)}</div>
        ${stockBadge(b)}
      </div>
      <div class="detail-quantity-wrap">
        <span class="detail-quantity-label">سانى</span>
        <div class="detail-quantity-control">
          <button type="button" class="detail-qty-minus" aria-label="سانىنى ئازايتىش"${qtyDisabled}>−</button>
          <span class="detail-qty-value">1</span>
          <button type="button" class="detail-qty-plus" aria-label="سانىنى كۆپەيتىش"${qtyDisabled}>+</button>
        </div>
      </div>
    </div>

    ${cartMarkup}

    <div class="detail-secondary-actions">
      <button type="button" class="favorite-button" data-fav-id="${b.id}">ياقتۇرۇش</button>
      <button type="button" class="share-button" data-share-id="${b.id}">ھەمبەھىرلەش</button>
    </div>

    <div class="detail-order-tip">سېۋەتكە قوشۇپ، WhatsApp ئارقىلىق زاكاز قىلىڭ.</div>
  `;
  box.appendChild(panel);

  let qty=1;
  const qtyText=panel.querySelector(".detail-qty-value");
  const stockCap=stockInfo(b);
  const maxQty=stockCap.canBuy&&Number.isFinite(stockCap.qty)?Math.max(1,stockCap.qty):99;
  panel.querySelector(".detail-qty-minus").onclick=()=>{
    if(!stockPolicyReady||!stockInfo(b).canBuy)return;
    qty=Math.max(1,qty-1);
    qtyText.textContent=qty;
  };
  panel.querySelector(".detail-qty-plus").onclick=()=>{
    if(!stockPolicyReady||!stockInfo(b).canBuy)return;
    qty=Math.min(maxQty,qty+1);
    qtyText.textContent=qty;
  };
  const cartBtn=panel.querySelector(".detail-main-cart");
  if(cartBtn&&stockPolicyReady&&stockInfo(b).canBuy)cartBtn.onclick=()=>add(b.id,qty);
  panel.querySelector("[data-fav-id]").onclick=()=>toggleFav(b.id);
  panel.querySelector("[data-share-id]").onclick=()=>shareBook(b);

  renderFavButtons();
  renderDetailExtras(b);
}

async function shareBook(b){
  let url=new URL(b.href,location.href).href;
  try{
    if(navigator.share){await navigator.share({title:b.title,text:`${b.title} — ${b.author}`,url});toast("ھەمبەھىرلەش تەييار")}
    else if(navigator.clipboard){await navigator.clipboard.writeText(url);toast("كىتاب ئۇلىنىشى كۆچۈرۈلدى ")}
    else{let ta=document.createElement("textarea");ta.value=url;document.body.appendChild(ta);ta.select();document.execCommand("copy");ta.remove();toast("كىتاب ئۇلىنىشى كۆچۈرۈلدى ")}
  }catch(e){}
}
function miniCover(b){
  return wrapCoverHtml(b,coverImgHtml(b,{width:320,height:460}));
}

function miniCard(b){
  const id=escapeAttr(b.id),href=escapeAttr(safeHref(b.href)),author=escapeHtml(b.author);
  const state=stockStateClass(b);
  const isGroup=b.catalogKind==="group"&&b.groupId;
  const title=isGroup?seriesTitleMarkup(b,"div","shop-mini-title"):`<div class="shop-mini-title">${escapeHtml(b.title)}</div>`;
  const price=isGroup?`<div class="shop-mini-price">${seriesPriceMarkup(b)}</div>`:`<div class="mini-card-status">${stockBadge(b)}</div><div class="shop-mini-price">${money(b.price)}</div>`;
  const actions=isGroup?`<a class="detail-button" href="${href}">${SERIES_CARD_DETAIL}</a>`:`${cartButton(b)}<button type="button" class="share-button" data-share-id="${id}" aria-label="ھەمبەھىرلەش"></button>`;
  return `<article class="shop-mini-card${state?" "+state:""}">${isGroup?"":`<button type="button" class="mini-heart" data-fav-id="${id}" aria-label="ياقتۇرۇش" aria-pressed="false"></button>`}<a href="${href}">${miniCover(b)}${title}<div class="shop-mini-meta">${author}</div>${price}</a><div class="mini-actions">${actions}</div></article>`;
}

/* My-books shelf card: the same walnut-shelf layout as favorites, with a favorite toggle and no cart button. */
function myBookCard(b){
  const id=escapeAttr(b.id),href=escapeAttr(safeHref(b.href)),title=escapeHtml(b.title),author=escapeHtml(b.author||"");
  const isGroup=b.catalogKind==="group"&&b.groupId;
  const state=stockStateClass(b);
  const cls=state?" "+state:"";
  const price=isGroup?seriesPriceMarkup(b):money(b.price);
  const liked=!isGroup&&favHas(b.id);
  const fav=isGroup?"":`<button type="button" class="favorite-button mini-heart${liked?" is-favorite":""}" data-fav-id="${id}" aria-label="ياقتۇرۇش" aria-pressed="${liked?"true":"false"}"></button>`;
  return `<article class="favorite-card mybook-card${cls}">
    <a class="favorite-cover${cls}" href="${href}">${miniCover(b)}</a>
    <div class="favorite-card-info">
      <a class="favorite-card-title" href="${href}">${title}</a>
      <div class="favorite-card-author">${author}</div>
      <div class="favorite-card-row"><strong>${price}</strong>${isGroup?"":stockBadge(b)}</div>
      <div class="favorite-card-actions">${fav}</div>
    </div>
  </article>`;
}

function favoriteCard(b){
  const id=escapeAttr(b.id),href=escapeAttr(safeHref(b.href)),title=escapeHtml(b.title),author=escapeHtml(b.author||"—");
  const state=stockStateClass(b);
  if(!isStorefrontVisible(b)){
    return `<article class="favorite-card favorite-card-unavailable">
    <a class="favorite-cover" href="${href}">${miniCover(b)}</a>
    <div class="favorite-card-info">
      <a class="favorite-card-title" href="${href}">${title}</a>
      <div class="favorite-card-author">${author}</div>
      <div class="favorite-card-row"><span class="stock-badge stock-out">ھازىرچە تەمىنلەنمەيدۇ</span></div>
      <div class="favorite-card-actions">
        <button type="button" class="favorite-remove" data-remove-favorite="${id}">ياقتۇرغانلاردىن چىقىرىش</button>
      </div>
    </div>
  </article>`;
  }
  return `<article class="favorite-card${state?" "+state:""}">
    <a class="favorite-cover${state?" "+state:""}" href="${href}">${miniCover(b)}</a>
    <div class="favorite-card-info">
      <a class="favorite-card-title" href="${href}">${title}</a>
      <div class="favorite-card-author">${author}</div>
      <div class="favorite-card-row"><strong>${money(b.price)}</strong>${stockBadge(b)}</div>
      <div class="favorite-card-actions">
        <button type="button" class="favorite-remove" data-remove-favorite="${id}">ياقتۇرغانلاردىن چىقىرىش</button>
      </div>
    </div>
  </article>`;
}

function renderFavoritesPage(){
  const host=document.querySelector("#favoritesList");if(!host||host.hasAttribute("data-shelf-kind"))return;
  const books=favs().map(id=>find(id)).filter(Boolean);
  host.innerHTML=books.length
    ? `<div class="favorites-grid">${books.map(favoriteCard).join("")}</div>`
    : `<div class="empty-state favorites-empty"><h2>ھازىرچە ياقتۇرغان كىتاب يوق</h2><p>كىتاب كارتىسىدىكى يۈرەك بەلگىسىنى بېسىپ بۇ يەرگە قوشالايسىز. مېھمان بولسىڭىز شۇ ئۈسكۈنىدە ساقلىنىدۇ؛ ھېسابقا كىرسىڭىز ھېسابىڭىزغا ماسلىشىدۇ.</p><a class="empty-state-button" href="${escapeAttr(catalogBooksHref())}">كىتابلارنى كۆرۈش</a></div>`;
  bindDynamicActions(host);
  host.querySelectorAll("[data-remove-favorite]").forEach(button=>button.onclick=()=>{toggleFav(button.dataset.removeFavorite);renderFavoritesPage()});
}

function recommendedBooks(limit=12){
  let pinned=C.filter(b=>b.isRecommended===true);
  let groups=new Map();
  C.forEach(b=>{
    let key=b.category||"باشقا";
    if(!groups.has(key))groups.set(key,[]);
    groups.get(key).push(b);
  });
  let lists=[...groups.values()];
  let out=[...pinned.slice(0,limit)],i=0;
  while(out.length<limit && lists.some(a=>i<a.length)){
    for(const a of lists){
      if(a[i] && !out.some(x=>x.id===a[i].id))out.push(a[i]);
      if(out.length>=limit)break;
    }
    i++;
  }
  return out;
}


function homeFeatureCard(b){
  const id=escapeAttr(b.id),href=escapeAttr(safeHref(b.href)),author=escapeHtml(b.author||"—");
  const isGroup=b.catalogKind==="group"&&b.groupId;
  const state=isGroup?"":stockStateClass(b);
  const title=isGroup?seriesTitleMarkup(b,"div","home-feature-title"):`<div class="home-feature-title">${escapeHtml(b.title)}</div>`;
  return `<article class="home-feature-card${state?" "+state:""}">
      ${isGroup?"":`<button type="button" class="home-feature-heart favorite-button mini-heart" data-fav-id="${id}" aria-label="ياقتۇرۇش" aria-pressed="false"></button>`}
      <a href="${href}">
        <div class="home-feature-cover${state?" "+state:""}">
          <div class="home-feature-cover-frame">
            ${wrapCoverHtml(b,coverImgHtml(b,{width:320,height:460}))}
          </div>
        </div>
        <div class="home-feature-info">
          ${title}
          <div class="home-feature-author">${author}</div>
          <div class="home-feature-bottom">
            <span class="home-feature-price">${isGroup?seriesPriceMarkup(b):money(b.price)}</span>
            ${isGroup?`<span class="home-feature-cart">${SERIES_CARD_DETAIL}</span>`:`${stockBadge(b)}
            ${cartButton(b,"سېۋەتكە","add-to-cart home-feature-cart")}`}
          </div>
        </div>
      </a>
    </article>`;
}

let homeFeaturedRequestId=0;
async function renderHomeFeaturedBooks(options={}){
  const host=document.querySelector("#homeFeaturedBooks");
  if(!host)return;
  if(!featureEnabled("newArrivals")){host.hidden=true;return}

  if(!host.querySelector("[data-home-featured-shell]")){
    host.innerHTML=`<section class="home-featured-section" data-home-featured-shell="1">
    <div class="home-featured-head">
      <div>
        <h3>يېقىندا قوشۇلغانلار</h3>
      </div>
      <a class="home-featured-all" href="/books">ھەممىسىنى كۆرۈش ←</a>
    </div>
    <div class="home-featured-grid is-skeleton-grid" data-catalog-state="loading" aria-busy="true">${homeFeaturedSkeletonTrack(5)}${homeFeaturedSkeletonTrack(5)}</div>
  </section>`;
  }
  const keptFeatured=host.dataset.catalogState==="ready"||host.dataset.catalogState==="empty"?host.dataset.catalogState:"";
  host.dataset.catalogState="loading";
  const featuredGrid=host.querySelector(".home-featured-grid");
  if(featuredGrid)featuredGrid.dataset.catalogState="loading";
  const token=++homeFeaturedRequestId;
  try{
    // This standalone section is independent from the Admin-controlled is_new tab.
    // Only the latest twenty rows are requested; remoteOrder("new") maps to created_at DESC.
    const result=await queryCatalog({offset:0,pageSize:20,sort:"new"},{forceRecovery:options.forceRecovery===true});
    if(token!==homeFeaturedRequestId)return;
    const books=homepageVisibleBooks(result);
    const grid=host.querySelector(".home-featured-grid");
    if(grid){
      if(!books.length){
        grid.classList.remove("is-marquee","is-skeleton-grid");
        grid.removeAttribute("aria-busy");
        host.dataset.catalogState="empty";
        grid.dataset.catalogState="empty";
        grid.innerHTML='<div class="empty-state shop-section-empty" data-catalog-state="empty">كىتابلار تېخى قوشۇلمىغان.</div>';
      }else{
        const split=splitFeaturedRows(books);
        const rowMarkup=(items,which)=>`<div class="home-featured-row" data-featured-row="${which}" data-direction="${featuredRowDirection(which)}"><div class="home-featured-track">${items.map(homeFeatureCard).join("")}</div></div>`;
        grid.classList.add("is-marquee");
        grid.classList.remove("is-skeleton-grid");
        grid.removeAttribute("aria-busy");
        host.dataset.catalogState="ready";
        grid.dataset.catalogState="ready";
        grid.innerHTML=`${rowMarkup(split.top,"top")}${split.bottom.length?rowMarkup(split.bottom,"bottom"):""}`;
        grid.classList.add("home-catalog-fade");
      }
    }
    bindDynamicActions(host);
    setupHomeFeaturedMarquee(host);
  }catch(error){
    if(token!==homeFeaturedRequestId)return;
    console.error("Recently added books query failed.",error);
    const grid=host.querySelector(".home-featured-grid");
    if(!grid)return;
    if(keptFeatured){
      host.dataset.catalogState=keptFeatured;
      grid.dataset.catalogState=keptFeatured;
      grid.classList.remove("is-skeleton-grid");
      grid.removeAttribute("aria-busy");
      return;
    }
    grid.classList.remove("is-marquee","is-skeleton-grid");
    grid.removeAttribute("aria-busy");
    host.dataset.catalogState="failed";
    grid.dataset.catalogState="failed";
    grid.innerHTML='<div class="catalog-error-state" role="alert" data-catalog-state="failed"><p>يېقىندا قوشۇلغان كىتابلارنى يۈكلەش ۋاقىتلىق مۇمكىن بولمىدى.</p><button type="button" class="catalog-retry-btn">قايتا سىناش</button></div>';
    grid.querySelector(".catalog-retry-btn")?.addEventListener("click",()=>{void renderHomeFeaturedBooks({forceRecovery:true})});
  }
}

function renderHomeSections(){
  let host=document.querySelector("#homeShopSections");if(!host)return;
  if(host.dataset.kutadguHomeSections==="1")return;
  host.dataset.kutadguHomeSections="1";
  let data={};
  if(featureEnabled("newArrivals"))data.newest="يېڭى قوشۇلغان كىتابلار";
  if(featureEnabled("recommendations"))data.recommended="تەۋسىيە قىلىنغان كىتابلار";
  if(featureEnabled("recentlyViewed"))data.recent="يېقىندا كۆرۈلگەن كىتابلار";
  data.favorites="ياقتۇرغان كىتابلار";
  const labels={newest:"يېڭى قوشۇلغان كىتابلار",recommended:"تەۋسىيە قىلىنغان كىتابلار",recent:"يېقىندا كۆرۈلگەن كىتابلار",favorites:"ياقتۇرغان كىتابلار"};
  host.innerHTML=`<div class="shop-selector"><button type="button" class="shop-selector-button" id="shopSelectorButton">كىتابلارنى تاللاش <span>⌄</span></button><div class="shop-selector-menu" id="shopSelectorMenu">${Object.keys(data).map(key=>`<button type="button" data-shop-tab="${key}">${labels[key]}</button>`).join("")}<a class="shop-selector-all-link" href="/my-books">مېنىڭ كىتابلىرىم — ھەممىسىنى بىر يەردە كۆرۈش</a></div></div><div id="shopSelectedContent" class="shop-selected-content"></div>`;
  const btn=host.querySelector("#shopSelectorButton"),menu=host.querySelector("#shopSelectorMenu"),content=host.querySelector("#shopSelectedContent");
  let requestId=0,controller=null;
  async function show(key){
    const token=++requestId;controller?.abort();controller=new AbortController();
    const title=data[key];
    content.innerHTML=`<section class="shop-section shop-section-selected"><h2>${title}</h2><div class="catalog-loading-state"><span class="catalog-loading-spinner" aria-hidden="true"></span><span>كىتابلار يۈكلىنىۋاتىدۇ…</span></div></section>`;
    try{
      let arr=[];
      if(key==="newest")arr=(await queryCatalog({offset:0,pageSize:8,sort:"new",newOnly:true},{signal:controller.signal})).items;
      else if(key==="recommended")arr=(await queryCatalog({offset:0,pageSize:8,sort:"recommended",recommended:true},{signal:controller.signal})).items;
      else if(key==="recent")arr=get(REC_KEY,[]).map(find).filter(book=>book&&isStorefrontVisible(book)).slice(0,6);
      else arr=favs().map(find).filter(book=>book&&isStorefrontVisible(book)).slice(0,6);
      if(token!==requestId)return;
      content.innerHTML=`<section class="shop-section shop-section-selected"${key==="recent"?' data-recently-viewed="1"':""}><h2>${title}</h2>${arr.length?`<div class="shop-grid">${arr.map(miniCard).join("")}</div>`:`<div class="empty-state shop-section-empty">${key==='favorites'?"ھازىرچە ياقتۇرغان كىتاب يوق.":key==='recent'?"ھازىرچە يېقىندا كۆرۈلگەن كىتاب يوق.":"كىتابلار تېخى قوشۇلمىغان."}</div>`}</section>`;
      bindDynamicActions(content);
    }catch(error){if(error?.name!=="AbortError"&&token===requestId){console.error("Home selection query failed.",error);content.innerHTML=`<section class="shop-section shop-section-selected"><h2>${title}</h2><div class="empty-state shop-section-empty">كىتابلارنى يۈكلەش ۋاقىتلىق مۇمكىن بولمىدى.</div></section>`}}
  }
  btn.onclick=()=>menu.classList.toggle("is-open");
  menu.querySelectorAll("[data-shop-tab]").forEach(b=>b.onclick=()=>{show(b.dataset.shopTab);menu.classList.remove("is-open");btn.querySelector("span").textContent="⌄"});
  document.addEventListener("click",e=>{if(!host.contains(e.target))menu.classList.remove("is-open")});
  content.innerHTML=`<div class="shop-select-hint">ئۈستىدىكى «كىتابلارنى تاللاش» كۇنۇپكىسىنى بېسىپ، كۆرۈشنى خالايدىغان تۈرنى تاللاڭ.</div>`;
}
function normalizeText(v){
  return String(v||"").toLocaleLowerCase("ug").replace(/\s+/g," ").trim();
}
function bookTime(book){const value=Date.parse(book?.createdAt||"");return Number.isFinite(value)?value:Number.NEGATIVE_INFINITY}
function uniqueCategories(){
  let seen=new Set(),out=[];
  C.forEach(b=>{let v=(b.category||"").trim();if(v&&!seen.has(v)){seen.add(v);out.push(v)}});
  (window.KUTADGU_APP_CONFIG?.catalogCategories||[]).forEach(item=>{
    const v=String(item?.label||"").trim();
    if(v&&!seen.has(v)){seen.add(v);out.push(v)}
  });
  return out;
}
function sortBooks(items,mode){
  let arr=[...items];
  const priceOf=(book,fallback)=>book.price===null||book.price===undefined||book.price===""?fallback:Number(book.price);
  if(mode==="priceLow")arr.sort((a,b)=>priceOf(a,Number.POSITIVE_INFINITY)-priceOf(b,Number.POSITIVE_INFINITY));
  else if(mode==="priceHigh")arr.sort((a,b)=>priceOf(b,Number.NEGATIVE_INFINITY)-priceOf(a,Number.NEGATIVE_INFINITY));
  else if(mode==="title")arr.sort((a,b)=>String(a.title||"").localeCompare(String(b.title||""),"ug"));
  else if(mode==="author")arr.sort((a,b)=>String(a.author||"").localeCompare(String(b.author||""),"ug"));
  else if(mode==="bestseller")arr.sort((a,b)=>(Number(b.salesCount)||0)-(Number(a.salesCount)||0)||bookTime(b)-bookTime(a)||a.catalogOrder-b.catalogOrder);
  else if(mode==="recommended")arr.sort((a,b)=>Number(b.isRecommended===true)-Number(a.isRecommended===true)||bookTime(b)-bookTime(a)||a.catalogOrder-b.catalogOrder);
  else arr.sort((a,b)=>bookTime(b)-bookTime(a)||a.catalogOrder-b.catalogOrder);
  return arr;
}
function bindDynamicActions(scope){
  if(!scope)return;
  scope.querySelectorAll("[data-cart-id]").forEach(b=>b.onclick=e=>{e.preventDefault();e.stopPropagation();add(b.dataset.cartId)});
  scope.querySelectorAll("[data-fav-id]").forEach(b=>b.onclick=e=>{e.preventDefault();e.stopPropagation();toggleFav(b.dataset.favId)});
  scope.querySelectorAll("[data-share-id]").forEach(b=>b.onclick=e=>{e.preventDefault();e.stopPropagation();let book=find(b.dataset.shareId);if(book)shareBook(book)});
  renderFavButtons();
}
function bookCardMarkup(b,variant="listing",coverOpts={}){
  const id=escapeAttr(b.id),href=escapeAttr(safeHref(b.href)),authorName=storefrontAuthor(b),author=escapeHtml(authorName),category=escapeHtml(b.category||"");
  const authorBlock=authorName?`<div class="${variant==="search"?"advanced-search-meta":"book-author"}">${variant==="search"?`ئاپتورى: ${author}`:`ئاپتورى: ${author}`}</div>`:(variant==="search"?"":`<p class="book-author" hidden></p>`);
  const isGroup=b.catalogKind==="group"&&b.groupId;
  const state=isGroup?"":stockStateClass(b);
  const cover=wrapCoverHtml(b,coverImgHtml(b,coverOpts));
  const priceLabel=isGroup?seriesPriceMarkup(b):`${money(b.price)}`;
  const listingTitle=isGroup?seriesTitleMarkup(b,"h2","book-title"):`<h2 class="book-title">${escapeHtml(b.title)}</h2>`;
  const searchTitle=isGroup?seriesTitleMarkup(b,"a","advanced-search-title",` href="${href}"`):`<a class="advanced-search-title" href="${href}">${escapeHtml(b.title)}</a>`;
  const cardActions=isGroup
    ?`<a class="detail-button" href="${href}">${SERIES_CARD_DETAIL}</a>`
    :`<a class="detail-button" href="${href}">تەپسىلات</a>
        ${cartButton(b)}
        <button type="button" class="favorite-button" data-fav-id="${id}" aria-label="ياقتۇرۇش"></button>
        <button type="button" class="share-button" data-share-id="${id}" aria-label="ھەمبەھىرلەش"></button>`;
  if(variant==="search")return `<article class="advanced-search-result${state?" "+state:""}" data-live-book-id="${id}">
    <a class="advanced-search-cover${state?" "+state:""}" href="${href}">${cover}</a>
    <div class="advanced-search-info">
      ${searchTitle}
      ${authorBlock}
      <div class="advanced-search-meta">${category}</div>
      <div class="advanced-search-price">${priceLabel}</div>
      ${isGroup?"":stockBadge(b)}
      <div class="advanced-search-actions">
        ${isGroup?`<a class="detail-button" href="${href}">${SERIES_CARD_DETAIL}</a>`:`<a class="detail-button" href="${href}">تەپسىلات</a>
        ${cartButton(b,"سېۋەتكە")}
        <button type="button" class="favorite-button" data-fav-id="${id}" aria-label="ياقتۇرۇش"></button>
        <button type="button" class="share-button" data-share-id="${id}" aria-label="ھەمبەھىرلەش"></button>`}
      </div>
    </div>
  </article>`;
  return `<article class="book-card${state?" "+state:""}" data-live-book-id="${id}">
    <a class="book-image${state?" "+state:""}" href="${href}">
      ${cover}
    </a>
    <div class="book-info">
      ${listingTitle}
      ${authorName?`<p class="book-author">ئاپتورى: ${author}</p>`:`<p class="book-author" hidden></p>`}
      ${isGroup?"":stockBadge(b)}
      <div class="book-price">${priceLabel}</div>
      <div class="book-actions">
        ${cardActions}
      </div>
    </div>
  </article>`;
}
function searchResultCard(b){return bookCardMarkup(b,"search")}
function searchEnhance(){
  let input=document.querySelector("#searchInput"),res=document.querySelector("#searchResults");if(!input||!res)return;
  if(input.dataset.kutadguSearchReady==="1")return;
  input.dataset.kutadguSearchReady="1";
  let btn=document.querySelector("#searchButton");
  let box=input.closest(".search-box")||input.parentElement;
  if(!document.querySelector("#advancedSearchPanel")){
    let panel=document.createElement("div");
    panel.id="advancedSearchPanel";
    panel.className="advanced-search-panel";
    ensureCompactFilterCss();
    panel.innerHTML=`
      <div class="advanced-search-toolbar">
        <div class="advanced-search-field">
          <label for="searchSort">تەرتىپلەش</label>
          <select id="searchSort">
            <option value="relevance">مۇناسىۋەتلىك تەرتىپ</option>
            <option value="new">يېڭى قوشۇلغان تەرتىپ</option>
            <option value="title">كىتاب نامى بويىچە</option>
            <option value="author">ئاپتور بويىچە</option>
            <option value="priceLow">باھاسى ئەرزاندىن</option>
            <option value="priceHigh">باھاسى قىممەتتىن</option>
            ${SHOW_BEST_SELLERS?'<option value="bestseller">كۆپ سېتىلغان تەرتىپ</option>':""}
            <option value="recommended">تەۋسىيەلىك تەرتىپ</option>
          </select>
        </div>
        <button type="button" class="category-filter-toggle" aria-expanded="false" aria-controls="advancedSearchFilters">سۈزگۈچ</button>
      </div>
      <div id="advancedSearchFilters" class="advanced-search-filters" aria-hidden="true">
      <div class="advanced-search-field">
        <label for="searchCategory">كىتاب تۈرى</label>
        <select id="searchCategory"><option value="">بارلىق تۈرلەر</option>${uniqueCategories().map(x=>`<option value="${escapeAttr(x)}">${escapeHtml(x)}</option>`).join("")}</select>
      </div>
      <div class="advanced-search-field">
        <label for="searchCollection">تاللانما</label>
        <select id="searchCollection"><option value="">بارلىق كىتابلار</option><option value="new">يېڭى كەلگەنلەر</option>${SHOW_BEST_SELLERS?'<option value="bestseller">كۆپ سېتىلغانلار</option>':""}<option value="recommended">تەۋسىيەلىك كىتابلار</option></select>
      </div>
      <div class="advanced-search-field">
        <label for="searchMinPrice">ئەڭ تۆۋەن باھا</label>
        <input id="searchMinPrice" type="number" min="0" inputmode="numeric" placeholder="0 ₺">
      </div>
      <div class="advanced-search-field">
        <label for="searchMaxPrice">ئەڭ يۇقىرى باھا</label>
        <input id="searchMaxPrice" type="number" min="0" inputmode="numeric" placeholder="مەسىلەن 500 ₺">
      </div>
      <button type="button" class="advanced-search-reset" id="searchReset">↺ تازىلاش</button>
      </div>`;
    panel.querySelector(".category-filter-toggle")?.addEventListener("click",()=>{
      const mobile=[...(panel.parentElement?.children||[])].find((el)=>el.classList.contains("mobile-filter-toggle"))||null;
      if(mobile){mobile.click();return}
      const next=!panel.classList.contains("is-open");
      panel.classList.toggle("is-open",next);
      panel.classList.toggle("is-collapsed",!next);
      panel.querySelector(".category-filter-toggle").setAttribute("aria-expanded",next?"true":"false");
      panel.querySelector("#advancedSearchFilters")?.setAttribute("aria-hidden",next?"false":"true");
    });
    const panelAnchor=box||res;
    panelAnchor.insertAdjacentElement("afterend",panel);
    if(box){
      const categoryNav=document.querySelector("[data-category-nav]");
      if(categoryNav)box.insertAdjacentElement("afterend",categoryNav);
    }
  }
  let category=document.querySelector("#searchCategory"),collection=document.querySelector("#searchCollection"),minEl=document.querySelector("#searchMinPrice"),maxEl=document.querySelector("#searchMaxPrice"),sortEl=document.querySelector("#searchSort"),reset=document.querySelector("#searchReset");
  const fallbackNotice=()=>(!remoteCatalog.configured&&catalogStatus.error)?'<div class="catalog-data-notice">تور سانلىق مەلۇماتى ۋاقىتلىق يۈكلەنمىدى؛ ساقلانغان كىتاب تىزىملىكى كۆرسىتىلدى.</div>':"";
  function hasFilter(){return !!(input.value.trim()||category?.value||collection?.value||minEl?.value||maxEl?.value)}
  let requestId=0,controller=null,items=[],loadingMore=false,inputTimer;
  function readState(offset=0){
    const collectionMode=collection?.value||"";
    catalogQueryState.search={
      ...QUERY_DEFAULTS,
      offset,pageSize:pageSize(),search:input.value.trim(),category:category?.value||"",
      minPrice:minEl?.value??"",maxPrice:maxEl?.value??"",sort:collectionMode==="new"?"new":sortEl?.value||"relevance",
      newOnly:collectionMode==="new",recommended:collectionMode==="recommended",bestseller:collectionMode==="bestseller"
    };
    return catalogQueryState.search;
  }
  const SEARCH_AUTO_RETRY_MS=350;
  let settledSearch={key:"",state:"",html:"",items:[]};
  function searchContentKey(state){
    const value=state||{};
    return JSON.stringify({
      q:value.search||"",
      category:value.category||"",
      source:value.source||"",
      min:value.minPrice||"",
      max:value.maxPrice||"",
      sort:value.sort||"",
      newOnly:!!value.newOnly,
      recommended:!!value.recommended,
      bestseller:!!value.bestseller
    });
  }
  function setSearchState(state){res.dataset.searchState=state}
  function invalidateSearch(){
    clearTimeout(inputTimer);
    requestId++;
    controller?.abort();
    loadingMore=false;
  }
  function recoveryDelayMs(){
    if(remoteCatalog.available)return 0;
    const remain=catalogRecoveryBlockedUntil-Date.now();
    return remain>0?remain:0;
  }
  function draw(result,append=false){
    if(append){
      const known=new Set(items.map(book=>book.id));
      result.items.forEach(book=>{if(!known.has(book.id)){known.add(book.id);items.push(book)}});
    }else items=[...result.items];
    const empty=!items.length;
    const near=!empty&&!!result.near;
    setSearchState(empty?"empty":"results");
    res.innerHTML=fallbackNotice()+`<div class="advanced-search-summary" data-search-state="${empty?"empty":"results"}"><strong>${result.total}</strong> دانە كىتاب تېپىلدى</div>`+(near?'<div class="advanced-search-summary" data-search-near="1"><strong>يېقىن نەتىجىلەر</strong></div>':"")+
      (items.length?`<div class="advanced-search-results-grid" data-search-state="results">${items.map(searchResultCard).join("")}</div>${result.hasMore?`<button type="button" class="search-load-more" id="searchLoadMore">يەنە ${result.pageSize} دانە كۆرۈش</button>`:""}${near?askBookMarkup(input.value):""}`:`<div class="search-empty" data-search-state="empty">${askBookMarkup(input.value)}<p class="kt-ask-more">سۈزگۈچنى تازىلاڭ ياكى باشقا كىتاب/ئاپتور نامىنى سىناڭ.</p></div>`);
    bindDynamicActions(res);
    const more=res.querySelector("#searchLoadMore");
    if(more)more.onclick=()=>run(true);
    settledSearch={key:searchContentKey(catalogQueryState.search||{}),state:empty?"empty":"results",html:res.innerHTML,items:items.slice()};
  }
  function paintSearchLoading(){
    setSearchState("loading");
    res.innerHTML='<div class="catalog-loading-state" data-search-state="loading" role="status"><span class="catalog-loading-spinner" aria-hidden="true"></span><span>كىتابلار ئىزدەلىۋاتىدۇ…</span></div>';
  }
  function paintSearchFailure(){
    setSearchState("failed");
    res.innerHTML='<div class="search-failed catalog-error-state" role="alert" data-search-state="failed"><p><strong>ئىزدەش ۋاقىتلىق ئىشلىمىدى.</strong><br>تورنى تەكشۈرۈپ قايتا سىناڭ.</p><button type="button" class="catalog-retry-btn" data-search-retry="1">قايتا سىناش</button></div>';
    const retry=res.querySelector("[data-search-retry]");
    if(retry)retry.onclick=()=>run(false,{forceRecovery:true});
  }
  function waitForSearchRetry(signal,token,delay){
    return new Promise((resolve,reject)=>{
      let timer=0;
      const stop=()=>{
        if(timer)clearTimeout(timer);
        signal.removeEventListener("abort",stop);
        reject(abortError());
      };
      if(signal.aborted||token!==requestId){stop();return}
      timer=setTimeout(()=>{
        signal.removeEventListener("abort",stop);
        if(token!==requestId||signal.aborted)reject(abortError());
        else resolve();
      },delay);
      signal.addEventListener("abort",stop,{once:true});
    });
  }
  async function querySearchPage(state,token,append,options){
    const force=options?.forceRecovery===true;
    try{
      return await queryCatalog(state,{signal:controller.signal,forceRecovery:force});
    }catch(error){
      if(append||error?.name==="AbortError"||token!==requestId)throw error;
      await waitForSearchRetry(controller.signal,token,Math.max(SEARCH_AUTO_RETRY_MS,recoveryDelayMs()));
      if(token!==requestId)throw abortError();
      return queryCatalog(state,{signal:controller.signal});
    }
  }
  async function run(append=false,options={}){
    clearTimeout(inputTimer);
    if(!hasFilter()){
      invalidateSearch();
      items=[];
      setSearchState("idle");
      res.innerHTML=fallbackNotice();
      return;
    }
    if(append&&loadingMore)return;
    const token=++requestId;
    controller?.abort();controller=new AbortController();
    const offset=append?items.length:0,state=readState(offset);
    const searchKey=searchContentKey(state);
    const retainSearch=!append&&settledSearch.key===searchKey&&(settledSearch.state==="results"||settledSearch.state==="empty");
    loadingMore=append;
    if(append){const button=res.querySelector("#searchLoadMore");if(button){button.disabled=true;button.textContent="يۈكلىنىۋاتىدۇ…"}}
    else paintSearchLoading();
    try{
      const result=await querySearchPage(state,token,append,options);
      if(token!==requestId)return;
      draw({...result,items:result.items.filter(isStorefrontVisible)},append);
      if(!append)trackCompletedSearch(state.search,result);
    }catch(error){
      if(error?.name!=="AbortError"&&token===requestId){
        console.error("Catalog search failed.",error);
        if(append){
          const button=res.querySelector("#searchLoadMore");
          if(button){button.disabled=false;button.textContent=`يەنە ${state.pageSize} دانە كۆرۈش`}
        }else if(retainSearch){
          items=settledSearch.items.slice();
          res.innerHTML=settledSearch.html;
          setSearchState(settledSearch.state);
          bindDynamicActions(res);
          const more=res.querySelector("#searchLoadMore");
          if(more)more.onclick=()=>run(true);
        }else paintSearchFailure();
      }
    }finally{if(token===requestId)loadingMore=false}
  }
  if(btn)btn.onclick=()=>{clearTimeout(inputTimer);markSearchSubmitted();run(false)};
  const debouncedRun=()=>{invalidateSearch();inputTimer=setTimeout(()=>run(false),400)};
  input.addEventListener("input",debouncedRun);
  input.addEventListener("keydown",event=>{if(event.key==="Enter"){event.preventDefault();clearTimeout(inputTimer);markSearchSubmitted();run(false)}});
  [category,collection,sortEl].forEach(el=>el&&el.addEventListener("change",()=>run(false)));
  [minEl,maxEl].forEach(el=>el&&el.addEventListener("input",debouncedRun));
  if(reset)reset.onclick=()=>{input.value="";if(category)category.value="";if(collection)collection.value="";if(minEl)minEl.value="";if(maxEl)maxEl.value="";if(sortEl)sortEl.value="relevance";clearTimeout(inputTimer);invalidateSearch();items=[];setSearchState("idle");res.innerHTML=fallbackNotice();reset.dispatchEvent(new Event("input",{bubbles:true}))};
  res.innerHTML=fallbackNotice();
  try{
    const qParam=new URLSearchParams(location.search).get("q");
    if(qParam)input.value=qParam;
  }catch(err){}
  const runQueuedSearch=()=>{if(hasFilter())run(false)};
  if(hasFilter()){
    if(catalogBootSettled||remoteCatalog.available)runQueuedSearch();
    else document.addEventListener("kutadgu:catalog-ready",runQueuedSearch,{once:true});
  }
}

function dynamicListingCard(b,index=0){return bookCardMarkup(b,"listing",{loading:index<3?"eager":"lazy",fetchpriority:index<2?"high":""})}

function listingCatalogSource(raw){
  const source=String(raw||"").trim();
  if(!source||source==="*"||source==="all"||source==="books.html"||source==="credit")return "";
  return source;
}

function setupCatalogFilters(){
  let grid=document.querySelector(".books-grid[data-catalog-source]");
  if(!grid||document.querySelector("#catalogFilterBar"))return;
  if(ssrListingPresent(grid))bindDynamicActions(grid);
  const isAdabiyatHub=grid.hasAttribute("data-adabiyat-hub");
  const defaultSource=listingCatalogSource(grid.dataset.catalogSource);
  const isCreditListing=grid.dataset.catalogSource==="credit";
  const creditPath=isCreditListing&&creditLib().parseCreditPath?creditLib().parseCreditPath(location.pathname):null;
  const isGlobalBooks=!isAdabiyatHub&&!defaultSource&&!isCreditListing;
  const hubSources=isAdabiyatHub
    ?(String(grid.dataset.catalogSources||"").split(",").map(value=>value.trim()).filter(Boolean).length
      ?String(grid.dataset.catalogSources||"").split(",").map(value=>value.trim()).filter(value=>/^[a-z0-9.-]+\.html$/i.test(value))
      :[...ADABIYAT_HUB_SOURCES])
    :[];

  let bar=document.createElement("div");
  bar.id="catalogFilterBar";
  if(isAdabiyatHub){
    bar.className="adabiyat-hub-toolbar";
    bar.innerHTML=`
      <div class="adabiyat-hub-search"><label class="kutadgu-header-search-label" for="catalogFilterText">بۇ بۆلۈمدىن ئىزدەش</label><input id="catalogFilterText" type="search" placeholder="كىتاب ياكى ئاپتور ئىزدەڭ…"></div>
      <div class="adabiyat-hub-pills" role="tablist" aria-label="ئەدەبىيات تارماقلىرى">${ADABIYAT_HUB_SUBS.map(item=>`<button type="button" class="adabiyat-hub-pill" role="tab" data-adabiyat-sub="${escapeAttr(item.sub)}" aria-selected="false">${escapeHtml(item.label)}</button>`).join("")}</div>
      <div class="adabiyat-hub-count" id="catalogFilterCount"></div>`;
  }else{
    bar.className="catalog-filter-bar";
    ensureCompactFilterCss();
    bar.innerHTML=`
    <div class="catalog-filter-search"><label for="catalogFilterText">بۇ بۆلۈمدىن ئىزدەش</label><input id="catalogFilterText" type="search" placeholder="كىتاب ياكى ئاپتور ئىزدەڭ…"></div>
    <div class="catalog-filter-toolbar">
      <div class="catalog-filter-field"><label for="catalogSort">تەرتىپلەش</label><select id="catalogSort">${isGlobalBooks?`<option value="discover" selected>بۇ قېتىملىق بايقاش تەرتىپى</option>`:""}<option value="relevance">مۇناسىۋەتلىك تەرتىپ</option><option value="new"${isCreditListing?" selected":""}>يېڭى قوشۇلغان</option><option value="title">كىتاب نامى</option><option value="author">ئاپتور</option><option value="priceLow">ئەرزاندىن قىممەتكە</option><option value="priceHigh">قىممەتتىن ئەرزانغا</option>${SHOW_BEST_SELLERS?'<option value="bestseller">كۆپ سېتىلغان تەرتىپ</option>':""}<option value="recommended">تەۋسىيەلىك تەرتىپ</option></select></div>
      <button type="button" class="category-filter-toggle" aria-expanded="false" aria-controls="catalogFilterExtra">سۈزگۈچ</button>
    </div>
    <div id="catalogFilterExtra" class="catalog-filter-extra" aria-hidden="true">
      <div class="catalog-filter-field"><label for="catalogCollection">تاللانما</label><select id="catalogCollection"><option value="">بارلىق كىتابلار</option><option value="new">يېڭى كەلگەنلەر</option>${SHOW_BEST_SELLERS?'<option value="bestseller">كۆپ سېتىلغانلار</option>':""}<option value="recommended">تەۋسىيەلىك</option></select></div>
      <div class="catalog-filter-field"><label for="catalogMinPrice">ئەڭ تۆۋەن باھا</label><input id="catalogMinPrice" type="number" min="0" placeholder="0 ₺"></div>
      <div class="catalog-filter-field"><label for="catalogMaxPrice">ئەڭ يۇقىرى باھا</label><input id="catalogMaxPrice" type="number" min="0" placeholder="500 ₺"></div>
      <button type="button" class="catalog-filter-reset" id="catalogFilterReset">↺ تازىلاش</button>
    </div>
    <div class="catalog-filter-count" id="catalogFilterCount"></div>`;
    bar.querySelector(".category-filter-toggle")?.addEventListener("click",()=>{
      const mobile=[...(bar.parentElement?.children||[])].find((el)=>el.classList.contains("mobile-filter-toggle"))||null;
      if(mobile){mobile.click();return}
      const next=!bar.classList.contains("is-open");
      bar.classList.toggle("is-open",next);
      bar.classList.toggle("is-collapsed",!next);
      bar.querySelector(".category-filter-toggle").setAttribute("aria-expanded",next?"true":"false");
      bar.querySelector("#catalogFilterExtra")?.setAttribute("aria-hidden",next?"false":"true");
    });
  }
  grid.parentElement.insertBefore(bar,grid);
  let controls=document.createElement("div");controls.className="catalog-pagination-controls";grid.insertAdjacentElement("afterend",controls);
  const emptyFilterMarkup=isCreditListing
    ?'<strong>بۇ ئىزدەشكە ماس كىتاب يوق.</strong><br><button type="button" class="catalog-empty-reset">↺ سۈزگۈچنى تازىلاش</button>'
    :'<strong>نەتىجە تېپىلمىدى.</strong><br><span>سۈزگۈچنى تازىلاڭ ياكى باشقا تۈرنى كۆرۈڭ.</span><br><button type="button" class="catalog-empty-reset">↺ سۈزگۈچنى تازىلاش</button> <a href="/#books">باشقا كىتابلارنى كۆرۈش</a>';
  const emptySectionMarkup=isCreditListing
    ?'<strong>بۇ نامغا تەۋە ئاممىۋى كىتاب يوق.</strong>'
    :'<strong>بۇ بۆلۈمدە ھازىرچە كىتاب يوق.</strong><br><span>باشقا تۈرلەردىن كىتاب كۆرەلەيسىز.</span><br><a href="/#books">باشقا كىتابلارنى كۆرۈش</a>';
  let empty=document.createElement("div");empty.className="catalog-filter-empty";empty.hidden=true;empty.innerHTML=emptySectionMarkup;controls.insertAdjacentElement("afterend",empty);
  if(!isCreditListing&&catalogStatus.error&&!remoteCatalog.configured){
    const notice=document.createElement("div");notice.className="catalog-data-notice";notice.textContent="تور سانلىق مەلۇماتى ۋاقىتلىق يۈكلەنمىدى؛ ساقلانغان كىتاب تىزىملىكى كۆرسىتىلدى.";bar.insertAdjacentElement("beforebegin",notice);
  }

  let text=bar.querySelector("#catalogFilterText"),collection=bar.querySelector("#catalogCollection"),minEl=bar.querySelector("#catalogMinPrice"),maxEl=bar.querySelector("#catalogMaxPrice"),sortEl=bar.querySelector("#catalogSort"),count=bar.querySelector("#catalogFilterCount"),reset=bar.querySelector("#catalogFilterReset");
  let inputTimer,controller=null,requestId=0,items=[],loadingMore=false,hubSub="",discoveryCursor=0,creditCursor=0,creditIdentity=null;
  function readHubSubFromUrl(){
    try{return normalizeAdabiyatSub(new URLSearchParams(location.search).get("sub"))}catch(err){return ""}
  }
  function readHubSearchFromUrl(){
    try{return cleanSearchTerm(new URLSearchParams(location.search).get("q"))}catch(err){return ""}
  }
  function writeHubUrl(sub,query,mode){
    if(!isAdabiyatHub)return;
    try{
      const url=new URL(location.href);
      if(sub)url.searchParams.set("sub",sub);else url.searchParams.delete("sub");
      if(query)url.searchParams.set("q",query);else url.searchParams.delete("q");
      const next=url.pathname+url.search+url.hash;
      const current=location.pathname+location.search+location.hash;
      if(next===current)return;
      if(mode==="push")history.pushState({adabiyatHub:true,sub,q:query},"",next);
      else history.replaceState({adabiyatHub:true,sub,q:query},"",next);
    }catch(err){}
  }
  function syncHubChrome(){
    if(!isAdabiyatHub)return;
    hubSub=readHubSubFromUrl();
    bar.querySelectorAll("[data-adabiyat-sub]").forEach(button=>{
      const on=button.dataset.adabiyatSub===hubSub;
      button.classList.toggle("is-selected",on);
      button.setAttribute("aria-selected",on?"true":"false");
    });
    const hit=ADABIYAT_HUB_SUBS.find(item=>item.sub===hubSub);
    const kicker=document.querySelector("[data-adabiyat-heading]");
    if(kicker)kicker.textContent=hit&&hit.sub?hit.label:"بارلىق ئەدەبىيات";
  }
  function listingSourceFields(){
    if(!isAdabiyatHub)return {source:defaultSource,sources:null};
    const mapped=adabiyatListingQuery(hubSub);
    if(mapped.sources&&hubSources.length)return {source:"",sources:hubSources};
    return mapped;
  }
  function defaultListingSort(){return isGlobalBooks?"discover":(isCreditListing?"new":"relevance")}
  function listingSortValue(){
    const collectionMode=collection&&collection.value||"";
    if(collectionMode==="new")return "new";
    const selected=(sortEl&&sortEl.value)||defaultListingSort();
    if(selected!=="discover")return selected||"relevance";
    if(String(text&&text.value||"").trim())return "relevance";
    const priced=(minEl&&String(minEl.value||"").trim())||(maxEl&&String(maxEl.value||"").trim());
    if(priced||collectionMode||hubSub)return "new";
    return "discover";
  }
  function readState(offset=0,size){
    const collectionMode=collection&&collection.value||"";
    const sourceFields=listingSourceFields();
    const sort=listingSortValue();
    catalogQueryState.listing={
      ...QUERY_DEFAULTS,
      offset,pageSize:size||pageSize(),source:sourceFields.source||"",sources:sourceFields.sources||null,
      search:text.value.trim(),sort,
      minPrice:minEl?minEl.value:"",maxPrice:maxEl?maxEl.value:"",
      newOnly:collectionMode==="new",recommended:collectionMode==="recommended",bestseller:collectionMode==="bestseller",
      creditId:isCreditListing&&creditPath&&creditPath.valid?creditPath.id:"",
      creditRole:isCreditListing&&creditPath&&creditPath.valid?creditPath.role:""
    };
    if(sort==="discover"&&Number.isFinite(Number(size))&&Number(size)>pageSize())catalogQueryState.listing.discoveryMaxCursor=Number(size);
    return catalogQueryState.listing;
  }
  function listingQueryKey(state){
    const value=state||{};
    return JSON.stringify({
      source:value.source||"",
      sources:value.sources||null,
      search:value.search||"",
      sort:value.sort||"",
      min:value.minPrice||"",
      max:value.maxPrice||"",
      newOnly:!!value.newOnly,
      recommended:!!value.recommended,
      bestseller:!!value.bestseller,
      creditId:value.creditId||"",
      creditRole:value.creditRole||""
    });
  }
  function listingFiltersIdle(){
    if(text&&String(text.value||"").trim())return false;
    if(collection&&collection.value)return false;
    if(minEl&&String(minEl.value||"").trim())return false;
    if(maxEl&&String(maxEl.value||"").trim())return false;
    if(sortEl&&sortEl.value&&sortEl.value!==defaultListingSort())return false;
    if(hubSub)return false;
    return true;
  }
  function discoveryRequest(){return listingSortValue()==="discover"&&listingFiltersIdle()}
  function savedDiscoveryCursor(){
    const api=visitOrderApi();
    if(!api||!discoveryRequest())return 0;
    const visit=api.visitStore(visitSessionStorage()).load();
    const cursor=Number(visit&&visit.cursor);
    return Number.isFinite(cursor)&&cursor>0?cursor:0;
  }
  function shownTotal(result){
    const api=visitOrderApi();
    if(!result||!result.discovery||!api)return result?result.total:0;
    return api.listingTotal(result.snapshotTotal,discoveryCursor,items.length,result.hasMore);
  }
  function rememberDiscoveryCursor(result,visitAtStart){
    if(!result||!result.discovery)return;
    const next=Number(result.nextOffset);
    if(!Number.isFinite(next)||next<discoveryCursor)return;
    const api=visitOrderApi();
    if(!api)return;
    const store=api.visitStore(visitSessionStorage());
    const visit=store.load();
    if(!visit)return;
    if(visitAtStart&&(visit.seed!==visitAtStart.seed||visit.ids.join("\n")!==visitAtStart.ids.join("\n")))return;
    discoveryCursor=next;
    store.save({seed:visit.seed,ids:visit.ids,cursor:discoveryCursor});
  }
  function draw(result,append=false){
    if(append){
      const known=new Set(items.map(book=>book.id));
      result.items.forEach(book=>{if(!known.has(book.id)){known.add(book.id);items.push(book)}});
    }else items=[...result.items];
    grid.innerHTML=items.map((b,i)=>dynamicListingCard(b,i)).join("");
    grid.setAttribute("data-catalog-ready","");
    grid.setAttribute("data-catalog-client","1");
    grid.setAttribute("data-catalog-state",items.length?"ready":"empty");
    grid.setAttribute("data-catalog-query",listingQueryKey(catalogQueryState.listing||{}));
    grid.setAttribute("aria-busy","false");
    bindDynamicActions(grid);
    const totalShown=shownTotal(result);
    count.textContent=(items.length&&result.near?"يېقىن نەتىجىلەر · ":"")+`${items.length} / ${totalShown} كىتاب كۆرسىتىلدى`;
    if(isCreditListing)paintCreditHeading(creditIdentity&&creditIdentity.display_name,totalShown);
    controls.innerHTML=result.hasMore?`<button type="button" class="catalog-load-more">تېخىمۇ كۆپ — يەنە ${pageSize()} دانە</button>`:"";
    controls.querySelector(".catalog-load-more")?.addEventListener("click",()=>apply(true));
    empty.innerHTML=listingFiltersIdle()?emptySectionMarkup:(text&&String(text.value||"").trim()?askBookMarkup(text.value)+'<button type="button" class="catalog-empty-reset">↺ سۈزگۈچنى تازىلاش</button>':emptyFilterMarkup);
    empty.querySelector(".catalog-empty-reset")?.addEventListener("click",()=>{if(reset)reset.click();else{text.value="";hubSub="";writeHubUrl("","","replace");syncHubChrome();apply(false)}});
    const showEmpty=!items.length&&!result.hasMore;
    empty.hidden=!showEmpty;
    grid.hidden=showEmpty;
    controls.hidden=showEmpty;
    if(!append)trackEvent("filter_apply",{source:isAdabiyatHub?(hubSub||"adabiyat"):defaultSource,results:result.total,rendered:items.length});
  }
  function paintCreditHeading(name,total){
    if(!isCreditListing)return;
    const title=document.querySelector("#creditName");
    const summary=document.querySelector("#creditSummary");
    const role=creditPath&&creditPath.role||"";
    const label=creditLib().ROLE_LABELS&&creditLib().ROLE_LABELS[role]||"";
    if(title)title.textContent=name||"بۇ ئىسىم تېپىلمىدى";
    if(summary)summary.textContent=Number.isFinite(Number(total))&&creditLib().summaryText?creditLib().summaryText(role,total):(label||"");
    if(name)document.title=`${name} - ${label||"كىتابلار"} - قۇتادغۇبىلىك كىتابخانىسى`;
    const robots=document.querySelector('meta[name="robots"]');
    if(robots)robots.setAttribute("content",name?"index, follow":"noindex, follow");
  }
  function showCreditStop(message,allowRetry){
    items=[];
    grid.hidden=false;
    empty.hidden=true;
    controls.hidden=true;
    controls.innerHTML="";
    if(count)count.textContent="";
    grid.removeAttribute("data-catalog-ready");
    grid.setAttribute("aria-busy","false");
    grid.innerHTML=allowRetry?listingErrorMarkup():`<div class="catalog-error-state" role="alert"><p>${escapeHtml(message)}</p></div>`;
    if(allowRetry)grid.querySelector(".catalog-retry-btn")?.addEventListener("click",()=>{apply(false,{forceRecovery:true})});
  }
  async function loadCreditIdentity(signal){
    const cfg=supabasePublicConfig();
    if(!cfg.url||!cfg.key)throw new Error("كىتابلارنى يۈكلەشتە خاتالىق كۆرۈلدى.");
    const response=await fetch(`${cfg.url}/rest/v1/catalog_identities?select=id,display_name&id=eq.${encodeURIComponent(creditPath.id)}`,{
      signal,
      headers:{apikey:cfg.key,Authorization:`Bearer ${cfg.key}`,Accept:"application/json"}
    });
    if(!response.ok)throw new Error(`Identity query failed (HTTP ${response.status})`);
    const rows=await response.json();
    if(!Array.isArray(rows))throw new Error("Identity query returned invalid data");
    return rows[0]||null;
  }
  async function apply(append=false,options={}){
    if(append&&loadingMore)return;
    const token=++requestId;
    controller?.abort();controller=new AbortController();
    const signal=controller.signal;
    const savedCursor=append?0:savedDiscoveryCursor();
    const size=append?pageSize():Math.max(pageSize(),savedCursor);
    const state=readState(append?(isCreditListing?creditCursor:(discoveryRequest()?discoveryCursor:items.length)):0,size);
    const visitAtStart=state.sort==="discover"?visitOrderApi()?.visitStore(visitSessionStorage()).load():null;
    const listingKey=listingQueryKey(state);
    let retainedListing=null;
    if(!append){
      const previousKey=grid.getAttribute("data-catalog-query")||"";
      const previousState=grid.getAttribute("data-catalog-state")||"";
      if(grid.hasAttribute("data-catalog-client")&&previousKey===listingKey&&(previousState==="ready"||previousState==="empty")){
        retainedListing={key:previousKey,state:previousState,html:grid.innerHTML,items:items.slice(),count:count?count.textContent:"",emptyHidden:empty.hidden,gridHidden:grid.hidden,controlsHidden:controls.hidden,controlsHtml:controls.innerHTML};
      }
    }
    loadingMore=append;
    empty.hidden=true;grid.hidden=false;controls.hidden=false;
    if(append){const button=controls.querySelector(".catalog-load-more");if(button){button.disabled=true;button.textContent="يۈكلىنىۋاتىدۇ…"}}
    else{
      items=[];
      const preserveSsr=ssrListingPresent(grid)&&!grid.hasAttribute("data-catalog-client")&&listingFiltersIdle();
      if(!preserveSsr){
        grid.removeAttribute("data-catalog-ready");
        grid.setAttribute("aria-busy","true");
        if(!grid.querySelector(".book-card.is-skeleton"))grid.innerHTML=listingBootSkeletonMarkup(6);
        count.textContent="";
      }
      controls.innerHTML="";
    }
    if(isCreditListing&&(!creditPath||!creditPath.valid)){
      paintCreditHeading("",null);
      const title=document.querySelector("#creditName");
      if(title)title.textContent="بۇ ئادرېس توغرا ئەمەس";
      showCreditStop("بۇ ئادرېس توغرا ئەمەس.",false);
      return;
    }
    try{
      if(isCreditListing&&!append){
        creditCursor=0;
        creditIdentity=await loadCreditIdentity(signal);
        if(token!==requestId||signal.aborted)return;
        if(!creditIdentity){
          paintCreditHeading("",null);
          showCreditStop("بۇ ئىسىم تېپىلمىدى.",false);
          return;
        }
        paintCreditHeading(creditIdentity.display_name,null);
      }
      let result=await queryCatalog(state,{signal,forceRecovery:options.forceRecovery===true});
      if(token!==requestId||signal.aborted)return;
      if(result.discovery&&append&&!(Number(result.nextOffset)>discoveryCursor))result={...result,hasMore:false};
      if(!append)discoveryCursor=0;
      if(result.discovery)rememberDiscoveryCursor(result,visitAtStart);
      if(isCreditListing){
        const received=Number(result.rowCount);
        creditCursor=(append?creditCursor:0)+(Number.isFinite(received)?received:result.items.length);
      }
      if(token!==requestId||signal.aborted)return;
      draw({...result,items:result.items.filter(isStorefrontVisible)},append);
      if(!append)trackCompletedSearch(state.search,result);
    }catch(error){
      if(token!==requestId||signal.aborted||error?.name==="AbortError")return;
      if(token===requestId){
        console.error("Category catalog query failed.",error);
        if(isCreditListing){
          showCreditStop("كىتابلارنى يۈكلەشتە خاتالىق كۆرۈلدى. قايتا سىناڭ.",true);
          return;
        }
        empty.hidden=true;grid.hidden=false;
        if(append){
          controls.hidden=false;
          const button=controls.querySelector(".catalog-load-more");
          if(button){
            button.disabled=false;
            button.textContent=`تېخىمۇ كۆپ — يەنە ${pageSize()} دانە`;
          }else{
            controls.innerHTML=`<button type="button" class="catalog-load-more">تېخىمۇ كۆپ — يەنە ${pageSize()} دانە</button>`;
            controls.querySelector(".catalog-load-more")?.addEventListener("click",()=>apply(true));
          }
          return;
        }
        controls.hidden=true;
        if(retainedListing){
          items=retainedListing.items;
          grid.innerHTML=retainedListing.html;
          grid.setAttribute("data-catalog-ready","");
          grid.setAttribute("data-catalog-client","1");
          grid.setAttribute("data-catalog-query",retainedListing.key);
          grid.setAttribute("data-catalog-state",retainedListing.state);
          grid.setAttribute("aria-busy","false");
          if(count)count.textContent=retainedListing.count;
          empty.hidden=retainedListing.emptyHidden;
          grid.hidden=retainedListing.gridHidden;
          controls.innerHTML=retainedListing.controlsHtml;
          controls.hidden=retainedListing.controlsHidden;
          bindDynamicActions(grid);
          controls.querySelector(".catalog-load-more")?.addEventListener("click",()=>apply(true));
          return;
        }
        if(ssrListingPresent(grid)&&!grid.hasAttribute("data-catalog-client")){
          grid.setAttribute("data-catalog-ready","");
          grid.setAttribute("aria-busy","false");
        }else{
          grid.removeAttribute("data-catalog-ready");
          grid.setAttribute("aria-busy","false");
          grid.innerHTML=listingErrorMarkup();
          grid.querySelector(".catalog-retry-btn")?.addEventListener("click",()=>{
            apply(false,{forceRecovery:true});
          });
        }
      }
    }finally{if(token===requestId)loadingMore=false}
  }
  const debouncedApply=()=>{
    clearTimeout(inputTimer);
    inputTimer=setTimeout(()=>{
      if(isAdabiyatHub)writeHubUrl(hubSub,text.value.trim(),"replace");
      apply(false);
    },400);
  };
  [text,minEl,maxEl].forEach(el=>el&&el.addEventListener("input",debouncedApply));
  text&&text.addEventListener("keydown",event=>{if(event.key==="Enter"){event.preventDefault();clearTimeout(inputTimer);if(isAdabiyatHub)writeHubUrl(hubSub,text.value.trim(),"replace");apply(false)}});
  [sortEl,collection].forEach(el=>el&&el.addEventListener("change",()=>apply(false)));
  if(reset)reset.onclick=()=>{text.value="";if(collection)collection.value="";if(minEl)minEl.value="";if(maxEl)maxEl.value="";if(sortEl)sortEl.value=isCreditListing?"new":"relevance";if(isGlobalBooks&&sortEl)sortEl.value="discover";reset.dispatchEvent(new Event("input",{bubbles:true}));apply(false)};
  empty.querySelector(".catalog-empty-reset")?.addEventListener("click",()=>{if(reset)reset.click()});
  if(isAdabiyatHub){
    hubSub=readHubSubFromUrl();
    const urlSearch=readHubSearchFromUrl();
    if(urlSearch)text.value=urlSearch;
    writeHubUrl(hubSub,text.value.trim(),"replace");
    syncHubChrome();
    bar.querySelectorAll("[data-adabiyat-sub]").forEach(button=>{
      button.addEventListener("click",()=>{
        const next=normalizeAdabiyatSub(button.dataset.adabiyatSub);
        if(next===hubSub)return;
        hubSub=next;
        writeHubUrl(hubSub,text.value.trim(),"push");
        syncHubChrome();
        apply(false);
      });
    });
    window.addEventListener("popstate",()=>{
      hubSub=readHubSubFromUrl();
      const q=readHubSearchFromUrl();
      if(text.value!==q)text.value=q;
      syncHubChrome();
      apply(false);
    });
  }
  apply(false);
}

function myBooksData(){
  return {
    newest:sortBooks(C,"new").slice(0,12),
    recommended:recommendedBooks(12),
    recent:get(REC_KEY,[]).map(find).filter(book=>book&&isStorefrontVisible(book)).slice(0,12),
    favorites:favs().map(find).filter(Boolean)
  };
}

function renderMyBooks(){
  let host=document.querySelector("#myBooksApp");if(!host)return;
  let active=host.dataset.activeTab||"newest";
  let remoteCounts={},requestId=0,controller=null;

  function tabMeta(data){
    return {
      newest:["","يېڭى قوشۇلغانلار",remoteCounts.newest??data.newest.length],
      recommended:["","تەۋسىيە قىلىنغانلار",remoteCounts.recommended??data.recommended.length],
      recent:["","يېقىندا كۆرگەنلىرىم",data.recent.length],
      favorites:["","ياقتۇرغانلىرىم",data.favorites.length]
    };
  }

  function emptyText(key){
    if(key==="favorites")return "ھازىرچە ياقتۇرغان كىتاب يوق. كىتاب كارتىسىدىكى يۈرەك بەلگىسىنى بېسىپ بۇ يەرگە قوشالايسىز.";
    if(key==="recent")return "ھازىرچە كۆرۈش تارىخى يوق. بىر كىتابنىڭ تەپسىلات بېتىنى ئاچسىڭىز بۇ يەردە كۆرۈنىدۇ.";
    return "كىتابلار تېخى قوشۇلمىغان.";
  }

  /* Placeholders in the my-books area: the shared shelf skeleton (kt-skeleton.js, kt-catalog.js). */
  function mybooksSkeleton(host){
    if(!host)return;
    const fill=()=>{
      const shelf=window.KutadguShelf,sk=window.KutadguSkeleton;
      if(!shelf||!sk||!host.isConnected)return;
      const cols=shelf.columnCount();
      const list=document.createElement("section");list.className="kt-cat-list";
      for(let i=0;i<2;i++){
        const parts=sk.row({coversClass:"kt-cat-covers",metaClass:"kt-cat-meta",count:cols});
        const row=document.createElement("div");row.className="kt-cat-row";
        row.append(parts.covers,parts.plank,parts.meta);list.appendChild(row);
      }
      host.appendChild(list);
    };
    if(window.KutadguShelf&&window.KutadguSkeleton)fill();
    else document.addEventListener("DOMContentLoaded",fill,{once:true});
  }

  async function draw(key,scroll=false){
    let data=myBooksData();
    let meta=tabMeta(data);
    active=key;
    host.dataset.activeTab=key;

    host.querySelectorAll("[data-mybooks-tab]").forEach(btn=>{
      btn.classList.toggle("is-active",btn.dataset.mybooksTab===key);
      btn.setAttribute("aria-selected",btn.dataset.mybooksTab===key?"true":"false");
    });

    let content=host.querySelector("#myBooksContent");
    const token=++requestId;controller?.abort();controller=new AbortController();
    let timedOut=false;
    const timer=setTimeout(()=>{if(token===requestId){timedOut=true;controller?.abort()}},10000);
    content.innerHTML=`<div class="mybooks-section-head"><div><span class="mybooks-kicker">مېنىڭ كىتابلىرىم</span><h2>${meta[key][1]}</h2></div></div><div class="mybooks-skeleton" aria-busy="true"></div>`;
    mybooksSkeleton(content.querySelector(".mybooks-skeleton"));
    let arr=data[key]||[];
    try{
      if(key==="newest"){
        const result=await queryCatalog({offset:0,pageSize:12,sort:"new",newOnly:true},{signal:controller.signal});
        arr=result.items.filter(isStorefrontVisible);remoteCounts.newest=result.total;
      }else if(key==="recommended"){
        const result=await queryCatalog({offset:0,pageSize:12,sort:"recommended",recommended:true},{signal:controller.signal});
        arr=result.items.filter(isStorefrontVisible);remoteCounts.recommended=result.total;
      }
      if(token!==requestId)return;
      meta=tabMeta(myBooksData());
    }catch(error){if(error?.name==="AbortError"&&!timedOut)return;console.error("My books query failed.",error)}finally{clearTimeout(timer)}
    content.innerHTML=`
      <div class="mybooks-section-head">
        <div>
          <span class="mybooks-kicker">مېنىڭ كىتابلىرىم</span>
          <h2>${meta[key][1]}</h2>
        </div>
        <span class="mybooks-result-count">${arr.length} دانە</span>
      </div>
      ${arr.length
        ? (window.KutadguShelfRender ? `<div class="mybooks-shelf" data-shelf-kind="${key}"></div>` : `<div class="favorites-grid mybooks-grid"${key==="recent"?' data-recently-viewed="1"':""}>${arr.map(key==="favorites"?favoriteCard:myBookCard).join("")}</div>`)
        : `<div class="empty-state mybooks-empty">${emptyText(key)}</div>`
      }`;

    bindDynamicActions(content);
    const shelfHost=content.querySelector(".mybooks-shelf");
    if(shelfHost&&window.KutadguShelfRender)window.KutadguShelfRender(shelfHost,arr);
    content.querySelectorAll("[data-remove-favorite]").forEach(button=>button.onclick=()=>{toggleFav(button.dataset.removeFavorite);renderMyBooks()});

    // Favorite changes should refresh counts and the favorite tab immediately.
    content.querySelectorAll("[data-fav-id]").forEach(btn=>{
      const old=btn.onclick;
      btn.onclick=e=>{
        if(old)old(e);
        setTimeout(()=>renderMyBooks(),0);
      };
    });

    updateMyBooksCounts();
    if(scroll)content.scrollIntoView({behavior:"smooth",block:"start"});
  }

  function updateMyBooksCounts(){
    let data=myBooksData(),meta=tabMeta(data);
    Object.keys(meta).forEach(key=>{
      host.querySelectorAll(`[data-mybooks-count="${key}"]`).forEach(badge=>{badge.textContent=meta[key][2]});
    });
    let total=host.querySelector("#myBooksTotal");
    let cartNum=host.querySelector("#myBooksCartCount");
    if(total)total.textContent=remoteCatalog.available&&Number.isFinite(remoteCatalog.total)?remoteCatalog.total:C.length;
    if(cartNum)cartNum.textContent=cart().reduce((s,x)=>s+(x.qty||1),0);
  }

  let data=myBooksData(),meta=tabMeta(data);
  host.innerHTML=`
    <section class="mybooks-summary">
      <div class="mybooks-summary-card">
        <strong id="myBooksTotal">${C.length}</strong>
        <small>بارلىق كىتاب</small>
      </div>
      <div class="mybooks-summary-card">
        <strong data-mybooks-count="favorites">${data.favorites.length}</strong>
        <small>ياقتۇرغان</small>
      </div>
      <div class="mybooks-summary-card">
        <strong data-mybooks-count="recent">${data.recent.length}</strong>
        <small>يېقىندا كۆرگەن</small>
      </div>
      <a href="${escapeAttr(storefrontAppHref("cart.html"))}" class="mybooks-summary-card mybooks-summary-link">
        <strong id="myBooksCartCount">${cart().reduce((s,x)=>s+(x.qty||1),0)}</strong>
        <small>سېۋەتتىكى كىتاب</small>
      </a>
    </section>

    <div class="mybooks-tabs" role="tablist" aria-label="مېنىڭ كىتابلىرىم">
      ${Object.entries(meta).map(([key,m])=>`
        <button type="button" role="tab" data-mybooks-tab="${key}" aria-selected="${key===active?"true":"false"}" class="${key===active?"is-active":""}">
          <span>${m[1]}</span>
          <b data-mybooks-count="${key}">${m[2]}</b>
        </button>`).join("")}
    </div>

    <section id="myBooksContent" class="mybooks-content"></section>
  `;

  host.querySelectorAll("[data-mybooks-tab]").forEach(btn=>{
    btn.onclick=()=>draw(btn.dataset.mybooksTab,true);
  });

  // Keep the favorites count current after a heart click anywhere on the page, or a change in another tab.
  host._updateCounts=updateMyBooksCounts;
  if(!host._favCountBound){
    host._favCountBound=true;
    const refreshCounts=()=>{if(host._updateCounts)host._updateCounts()};
    document.addEventListener("kutadgu:favorites-changed",refreshCounts);
    window.addEventListener("storage",e=>{if(e.key===FAV_KEY)refreshCounts()});
  }

  draw(active,false);
}

function guestCartInviteDecision(state){
  if(!state||state.eventSeen!==true||state.authError===true)return false;
  if(state.sessionBootDone!==true||state.configured!==true)return false;
  if(state.user||state.profile||state.blocked||state.holdsAccount)return false;
  if(state.bootstrapPending||state.persistedUserId)return false;
  if(state.owner!==SHOP_OWNER_GUEST)return false;
  const count=Number(state.cartLength);
  return Number.isFinite(count)&&count>0;
}
let memberIdentity={eventSeen:false,authError:false,holdsAccount:false};
function guestCartInviteState(){
  const member=window.KutadguMember;
  let user=null,profile=null,blocked=false,boot=false,configured=false;
  try{
    boot=!!(member&&typeof member.sessionBootDone==="function"&&member.sessionBootDone()===true);
    configured=!!(member&&typeof member.configured==="function"&&member.configured()===true);
    user=member&&member.getUser?member.getUser():null;
    profile=member&&member.getProfile?member.getProfile():null;
    blocked=!!(member&&member.isBlocked&&member.isBlocked());
  }catch(e){
    return {eventSeen:memberIdentity.eventSeen,authError:true,sessionBootDone:false,configured:false,user:null,profile:null,blocked:false,holdsAccount:true,bootstrapPending:true,persistedUserId:"",owner:"",cartLength:0};
  }
  let persisted="";
  try{persisted=peekPersistedShopUserId()}catch(e){persisted=""}
  let pending=true;
  try{pending=identityBootstrapPending()}catch(e){pending=true}
  return {
    /* member.js can finish booting before this page binds its change listener (cart.html loads it
       as a static script), so a finished boot counts as seen; the user and profile checks still apply. */
    eventSeen:memberIdentity.eventSeen||boot,
    authError:memberIdentity.authError,
    sessionBootDone:boot,
    configured,
    user:user||null,
    profile:profile||null,
    blocked,
    holdsAccount:memberIdentity.holdsAccount,
    bootstrapPending:pending,
    persistedUserId:persisted?String(persisted):"",
    owner:readShopOwner(),
    cartLength:cart().length
  };
}
function syncGuestCartInvite(){
  const note=document.querySelector("#guestCartInvite");
  if(!note)return;
  const show=guestCartInviteDecision(guestCartInviteState());
  note.hidden=!show;
}
function noteMemberIdentity(event){
  const detail=event&&event.detail||{};
  memberIdentity.eventSeen=true;
  if(detail.error)memberIdentity.authError=true;
  memberIdentity.holdsAccount=!!(detail.user||detail.profile||detail.blocked);
  syncGuestCartInvite();
}
function cartPage(){
  let host=document.querySelector("#cartItems");if(!host)return;
  const preview=cartHydrationPending();
  if(preview&&!cartHasUsableDisplayPreview()){
    showCartBootSkeleton(cart().length);
    updateBadge();
    syncGuestCartInvite();
    return;
  }
  if(preview){
    host.setAttribute("aria-busy","true");
    host.setAttribute("data-cart-hydration","pending");
  }else{
    host.removeAttribute("aria-busy");
    host.setAttribute("data-cart-hydration","ready");
  }
  let items=cartLines().map(line=>({...line,b:cartBookForLine(line)}));
  let setItems=setCartLines();
  const unsupportedSets=setCartUnsupported();
  if(!preview&&clampCartQuantitiesToStock()){
    toast("سېۋەتتىكى سان نۆۋەتتىكى ئامبارغا ماسلاشتۇرۇلدى");
    items=cartLines().map(line=>({...line,b:cartBookForLine(line)}));
  }
  /* Volumes of a set sold only as a whole stay in the list, outside the total and the order. */
  const held=items.filter(x=>setOnlyInfo(x.b.id));
  items=items.filter(x=>!setOnlyInfo(x.b.id));
  const orderable=preview?[]:items.filter(x=>isStorefrontVisible(x.b)&&stockInfo(x.b).canBuy&&!x.b.__cartDisplayPreview);
  const volumeApi=volumeGroups();
  const setState=volumeApi?setCartState():{lines:[],unsupported:[]};
  const quoteLines=quoteBookLines();
  const booksOnly=!setItems.length&&!unsupportedSets.length;
  /* Books only are priced by the server too, once every line can be ordered. */
  const wantsQuote=setItems.length?!!volumeApi:booksOnly&&!preview&&items.length>0&&orderable.length===items.length&&quoteCovers(quoteLines);
  const volumeQuote=wantsQuote?currentQuote(quoteLines,setState.lines):null;
  const signature=wantsQuote?quoteSignature(quoteLines,setState.lines):"";
  const quotedBooks=new Map((volumeQuote&&Array.isArray(volumeQuote.items)?volumeQuote.items:[]).filter(item=>String(item.kind)==="book").map(item=>[String(item.book_id),item]));
  const setGroupPending=setItems.some(x=>volumeGroupState(x.group_id)==="pending");
  const setGroupFailed=setItems.some(x=>volumeGroupState(x.group_id)==="failed");
  const setUnavailable=setItems.some(x=>x.group&&!volumeApi?.setAvailable(x.group,x.qty));
  const quoteFailed=!!signature&&volumeQuoteFailureSignature===signature;
  const readFailed=setGroupFailed||quoteFailed;
  const quotePending=wantsQuote&&!volumeQuote&&!readFailed&&!unsupportedSets.length&&!setUnavailable;
  /* A books-only checkout form stays on screen while the price is confirmed; a set cart waits as before. */
  const setQuotePending=quotePending&&setItems.length>0;
  const setBlocked=setUnavailable;
  function knownFallbackSetPrice(group){
    if(!volumeApi||!group)return null;
    const price=volumeApi.groupSetPrice(group);
    return Number.isFinite(price)?price:null;
  }
  const priceUnresolved=!volumeQuote&&!quotePending&&!readFailed&&setItems.some(x=>x.group&&knownFallbackSetPrice(x.group)==null);
  let totalQty=volumeQuote?Number(volumeQuote.total_qty)||0:orderable.reduce((s,x)=>s+x.qty,0)+setCartPhysicalQty(setItems);
  let total=null;
  if(volumeQuote)total=finiteSeriesAmount(volumeQuote.total);
  else if(!quotePending&&!readFailed&&!priceUnresolved){
    total=orderable.reduce((s,x)=>s+(x.b.price||0)*x.qty,0)+setItems.reduce((s,x)=>s+knownFallbackSetPrice(x.group)*x.qty,0);
  }
  const amountLabel=quotePending?"جەزملەۋاتىدۇ…":(readFailed?"—":money(total));
  const qtyLabel=setQuotePending?"جەزملەۋاتىدۇ…":(readFailed&&setItems.length&&!setItems.some(x=>x.group)?"—":String(totalQty));
  let checkout=document.querySelector("#checkoutCard");
  const layout=document.querySelector("#cartLayout");
  const aside=document.querySelector("#cartAside");
  const summaryHost=document.querySelector("#cartSummaryHost");
  const blocked=preview||(held.length>0&&!items.length&&!setItems.length)||unsupportedSets.length>0||setBlocked||setQuotePending||readFailed||priceUnresolved||items.some(x=>!isStorefrontVisible(x.b)||!stockInfo(x.b).canBuy||x.b.__cartDisplayPreview);
  if(quotePending){
    host.setAttribute("aria-busy","true");
    host.setAttribute("data-cart-quote","pending");
  }else{
    host.setAttribute("data-cart-quote",volumeQuote?"ready":(readFailed?"error":(setBlocked?"blocked":"idle")));
    if(!preview)host.removeAttribute("aria-busy");
  }

  if(!items.length&&!held.length&&!setItems.length&&!unsupportedSets.length){
    host.innerHTML=`<div class="empty-state cart-empty-state"><h2>سېۋەت ھازىرچە بوش</h2><p>ياقتۇرغان كىتابلىرىڭىزنى تاللاپ سېۋەتكە قوشۇڭ.</p><a class="empty-state-button" href="${escapeAttr(catalogBooksHref())}">كىتابلارنى كۆرۈش</a></div>`;
    if(summaryHost)summaryHost.innerHTML="";
    if(layout)layout.setAttribute("data-empty","true");
    if(aside)aside.hidden=true;
    if(checkout)checkout.hidden=true;
    updateBadge();
    syncGuestCartInvite();
    return;
  }

    if(layout)layout.setAttribute("data-empty","false");
    if(aside)aside.hidden=preview;
    if(checkout){
      checkout.hidden=blocked||preview;
      checkout.setAttribute("aria-hidden",(blocked||preview)?"true":"false");
    }

  host.innerHTML=items.map((x,index)=>{
    const visible=isStorefrontVisible(x.b);
    const stock=stockInfo(x.b);
    const out=visible&&!stock.canBuy;
    const itemState=out?" is-stock-out":(visible&&stock.key==="low"?" is-stock-low":"");
    const plusDisabled=preview||!visible||!stock.canBuy||(Number.isFinite(stock.qty)&&stock.qty>0&&x.qty>=stock.qty);
    const quoted=quotedBooks.get(String(x.b.id));
    const unitPrice=quoted?Number(quoted.price):x.b.price;
    const linePrice=quoted?Number(quoted.line_total):(x.b.price||0)*x.qty;
    return `<div class="cart-item${visible?"":" cart-item-unavailable"}${itemState}">
      <div class="cart-item-cover${out?" is-stock-out":""}">
        ${wrapCoverHtml(x.b,coverImgHtml(x.b,{width:100,height:127,loading:index<2?"eager":"lazy"}))}
      </div>
      <div class="cart-item-body">
        <a class="cart-title" href="${escapeAttr(cartBookHref(x.b.id))}">${escapeHtml(x.b.title)}</a>
        <div class="cart-meta">${escapeHtml(x.b.author)} · ${escapeHtml(x.b.category)}</div>
        <div class="cart-stock">${visible?stockBadge(x.b):`<span class="stock-badge stock-out">ھازىرچە تەمىنلەنمەيدۇ</span>`}${visible&&stock.canBuy&&Number.isFinite(stock.qty)&&x.qty>stock.qty?`<span class="stock-badge stock-low">ئامبار سانى يېتەرسىز</span>`:""}</div>
        ${out?`<p class="cart-stock-remove-hint">بۇ كىتاب تۈگەپ كەتتى. زاكاز قىلىشتىن بۇرۇن ئۇنى سېۋەتتىن ئۆچۈرۈڭ.</p>`:""}
        <div class="cart-item-toolbar">
          <div class="cart-unit-price">بىرلىك باھاسى: ${money(unitPrice)}</div>
          <div class="qty-control">
            <button type="button" aria-label="ئازايتىش" data-minus="${x.b.id}"${preview||!visible?" disabled aria-disabled=\"true\"":""}>−</button>
            <span class="cart-qty-value">${x.qty}</span>
            <button type="button" aria-label="كۆپەيتىش" data-plus="${x.b.id}"${plusDisabled?" disabled aria-disabled=\"true\"":""}>+</button>
          </div>
          <div class="cart-line-price"><small>جەمئىي</small><strong>${visible?money(linePrice):"—"}</strong></div>
          <button type="button" class="remove-cart" data-remove="${x.b.id}">ئۆچۈرۈش</button>
        </div>
      </div>
    </div>`;
  }).join("")+setItems.map((x,index)=>{
    const group=x.group;
    const groupState=volumeGroupState(x.group_id);
    const representative=group&&group.members.find(member=>String(member.book_id)===String(group.representative_book_id))||group?.members?.[0];
    const available=!!group&&volumeApi?.setAvailable(group,x.qty);
    const loading=quotePending||groupState==="pending";
    const readError=!loading&&(groupState==="failed"||quoteFailed);
    const quoteLine=volumeQuote&&Array.isArray(volumeQuote.items)?volumeQuote.items.find(item=>String(item.group_id)===String(x.group_id)&&String(item.kind||"set")==="set"):null;
    let setPrice=null;
    if(quoteLine){
      const lineTotal=finiteSeriesAmount(quoteLine.line_total);
      const unit=finiteSeriesAmount(quoteLine.price);
      if(lineTotal!=null)setPrice=lineTotal/Math.max(1,x.qty);
      else if(unit!=null)setPrice=unit;
    }else if(!loading&&!readError&&group)setPrice=volumeApi?.groupSetPrice(group);
    const plusDisabled=preview||loading||readError||!available;
    const quoteState=loading?"pending":(readError?"error":(!available?"blocked":"ready"));
    const knownSetPrice=Number.isFinite(setPrice);
    const priceLabel=loading?"جەزملەۋاتىدۇ…":(readError?"—":(knownSetPrice?money(setPrice):money(null)));
    const lineLabel=loading?"جەزملەۋاتىدۇ…":(readError?"—":(knownSetPrice?money(setPrice*x.qty):money(null)));
    const stockNote=loading
      ?`<span class="stock-badge" data-set-loading="true">جەزملەۋاتىدۇ…</span>`
      :(readError?`<span class="stock-badge" data-set-read-error="true">${groupState==="failed"?"يۈرۈشلۈك ئۇچۇرى يۈكلەنمىدى":"باھا جەزملەنمىدى"}</span>`
      :(available?"":`<span class="stock-badge stock-out">بەزى قىسىملار تەمىنلەنمەيدۇ</span>`));
    return `<div class="cart-item cart-volume-set${available||loading||readError?"":" cart-item-unavailable"}${loading?" is-quote-pending":""}${readError?" is-quote-error":""}" data-set-group="${escapeAttr(x.group_id)}" data-set-quote-state="${quoteState}">
      <div class="cart-item-cover${available||loading?"":" is-stock-out"}">
        ${representative?`<img src="${escapeAttr(safeCoverUrl(representative.image_url))}"${coverDeliveryAttributeHtml(safeCoverUrl(representative.image_url),coverDeliveryApi()?.CART_SIZES||"108px")} alt="${escapeAttr(group.title||"تولۇق توپلام")}" width="100" height="127" loading="${index<2?"eager":"lazy"}" decoding="async" data-cover-src="${escapeAttr(safeCoverUrl(representative.image_url))}">`:""}
      </div>
      <div class="cart-item-body">
        <div class="cart-title">${escapeHtml(group?.title||`توپلام #${x.group_id}`)}</div>
        <div class="cart-meta">تولۇق يۈرۈشلۈك · ${loading?"جەزملەۋاتىدۇ…":`${group?.members?.length||"—"} قىسىم`}</div>
        <div class="cart-stock">${stockNote}</div>
        <div class="cart-item-toolbar">
          <div class="cart-unit-price">يۈرۈشلۈك باھاسى: ${priceLabel}</div>
          <div class="qty-control">
            <button type="button" aria-label="توپلام سانىنى ئازايتىش" data-set-minus="${escapeAttr(x.group_id)}"${preview||loading||readError?" disabled aria-disabled=\"true\"":""}>−</button>
            <span class="cart-qty-value">${x.qty}</span>
            <button type="button" aria-label="توپلام سانىنى كۆپەيتىش" data-set-plus="${escapeAttr(x.group_id)}"${plusDisabled?" disabled aria-disabled=\"true\"":""}>+</button>
          </div>
          <div class="cart-line-price"><small>جەمئىي</small><strong>${lineLabel}</strong></div>
          <button type="button" class="remove-cart" data-set-remove="${escapeAttr(x.group_id)}">ئۆچۈرۈش</button>
        </div>
      </div>
    </div>`;
  }).join("")+held.map((x,index)=>{
    const info=setOnlyInfo(x.b.id);
    const hasSet=setItems.some(line=>String(line.group_id)===info.groupId);
    return `<div class="cart-item cart-item-set-only" data-set-only-line="${escapeAttr(x.b.id)}">
      <div class="cart-item-cover">
        ${wrapCoverHtml(x.b,coverImgHtml(x.b,{width:100,height:127,loading:index<2?"eager":"lazy"}))}
      </div>
      <div class="cart-item-body">
        <a class="cart-title" href="${escapeAttr(cartBookHref(x.b.id))}">${escapeHtml(x.b.title)}</a>
        <div class="cart-meta">${escapeHtml(x.b.author)}</div>
        ${setOnlyNote(info).outerHTML}
        <div class="cart-item-toolbar">
          ${hasSet?`<span class="set-only-in-cart">تولۇق يۈرۈشلۈك سېۋەتتە بار</span>`:(info.slug&&volumeApi?`<button type="button" class="checkout-secondary set-only-add" data-set-only-add="${escapeAttr(info.groupId)}">تولۇق يۈرۈشلۈكنى سېۋەتكە قوشۇش</button>`:"")}
          <button type="button" class="remove-cart" data-remove="${escapeAttr(x.b.id)}">ئۆچۈرۈش</button>
        </div>
      </div>
    </div>`;
  }).join("")+(unsupportedSets.length?`<div class="cart-stock-block-note" role="alert">بۇ سېۋەتتە تور بەتنىڭ ھازىرقى نەشرى تونۇمايدىغان ${unsupportedSets.length} توپلام قۇرى بار. ئۇلار ئۆزلۈكىدىن ئۆچۈرۈلمىدى؛ يېڭى نەشر بىلەن ئېچىڭ ياكى سېۋەتنى تازىلاڭ.</div>`:"");

  const summaryHtml=`<div class="cart-summary">
       <h2 class="cart-summary-heading">زاكاز خۇلاسىسى</h2>
       <div class="cart-summary-meta">
         <div class="cart-summary-row"><span>جەمئىي كىتاب سانى</span><strong>${qtyLabel}</strong></div>
       </div>
       <p class="cart-shipping-note">بۇ سومما پەقەت كىتاب باھاسى. توشۇش ھەققى مەنزىل، ئېغىرلىق ۋە يەتكۈزۈش ئۇسۇلىغا قاراپ WhatsApp تا جەزملىنىدۇ.</p>
       ${readFailed&&!preview?`<div class="catalog-error-state" role="alert" data-cart-quote-error="true"><p>${setItems.length&&volumeQuoteFailureCode==="unavailable"||setGroupFailed?"باھا ياكى يۈرۈشلۈك ئۇچۇرى ۋاقىتلىق يۈكلەنمىدى.":escapeHtml(quoteErrorMessage(volumeQuoteFailureCode))}</p><button type="button" class="catalog-retry-btn" data-set-quote-retry="1">قايتا سىناش</button></div>`:""}
       ${setBlocked&&!preview&&!quotePending&&!readFailed?`<p class="cart-stock-block-note" role="status">سېۋەتتە تۈگەپ كەتكەن ياكى تەمىنلەنمەيدىغان كىتاب بار. زاكاز قىلىشتىن بۇرۇن ئۇنى ئۆچۈرۈڭ.</p>`:""}
       <div class="cart-total"><span>جەمئىي باھا</span><strong>${amountLabel}</strong></div>
       <div class="cart-summary-actions">
         ${blocked?"":`<button type="button" class="checkout-secondary" id="scrollCheckout">زاكاز ئۇچۇرىنى تولدۇرۇش</button>`}
         ${cartShareVisible()?`<button type="button" class="checkout-secondary" id="shareCart">سېۋەتنى ھەمبەھىرلەش</button>`:""}
         <button type="button" class="clear-cart" id="clearCart">سېۋەتنى تازىلاش</button>
       </div>
     </div>`;
  if(preview){
    if(summaryHost)summaryHost.innerHTML="";
  }else if(summaryHost)summaryHost.innerHTML=summaryHtml;
  else host.insertAdjacentHTML("beforeend",summaryHtml);

  host.querySelectorAll("[data-plus]").forEach(b=>b.onclick=()=>changeQty(b.dataset.plus,1));
  host.querySelectorAll("[data-minus]").forEach(b=>b.onclick=()=>changeQty(b.dataset.minus,-1));
  host.querySelectorAll("[data-remove]").forEach(b=>b.onclick=()=>{remove(b.dataset.remove);cartPage()});
  host.querySelectorAll("[data-set-only-add]").forEach(b=>b.onclick=()=>{void addWholeSet(b.dataset.setOnlyAdd)});
  host.querySelectorAll("[data-set-plus]").forEach(b=>b.onclick=()=>changeCompleteSetQty(b.dataset.setPlus,1));
  host.querySelectorAll("[data-set-minus]").forEach(b=>b.onclick=()=>changeCompleteSetQty(b.dataset.setMinus,-1));
  host.querySelectorAll("[data-set-remove]").forEach(b=>b.onclick=()=>{removeCompleteSet(b.dataset.setRemove);cartPage()});
  document.querySelectorAll("[data-set-quote-retry]").forEach(b=>b.onclick=()=>retryVolumeCartReads());

  let clear=document.querySelector("#clearCart");
  if(clear)clear.onclick=()=>{
    if(confirm("سېۋەتتىكى بارلىق كىتابلارنى ئۆچۈرەمسىز؟")){
      set(CART_KEY,[]);
      persistSetCart([]);
      pruneCartDisplaySnapshots();
      cartPage();
      toast("سېۋەت تازىلاندى");
    }
  };

  let scroll=document.querySelector("#scrollCheckout");
  if(scroll)scroll.onclick=()=>document.querySelector("#checkoutCard")?.scrollIntoView({behavior:"smooth",block:"start"});
  let shareCartBtn=document.querySelector("#shareCart");
  if(shareCartBtn)shareCartBtn.onclick=shareCartLink;

  setupCheckout();
  updateBadge();
  syncGuestCartInvite();
  if(quotePending){
    if(!volumeCartPaintQueued){
      volumeCartPaintQueued=true;
      primeVolumeCart().finally(()=>{volumeCartPaintQueued=false}).then(()=>{if(document.querySelector("#cartItems"))cartPage()});
    }
  }else if(setGroupPending){
    hydrateSetCartGroups().then(()=>{if(document.querySelector("#cartItems"))cartPage()});
  }
}

function changeQty(id,d){
  if(cartHydrationPending())return;
  let a=cart();
  const aliases=aliasMap();
  let x=a.find(i=>Legacy.sameBookIdentity?Legacy.sameBookIdentity(i.id,id,resolveStoredBookId,aliases):canonicalId(i.id)===canonicalId(id));
  if(!x)return;
  const book=find(id);
  if(!isStorefrontVisible(book)||setOnlyInfo(book.id))return;
  const stock=stockInfo(book);
  if(!stock.canBuy&&d>0)return;
  x.qty=sanitizeQty((sanitizeQty(x.qty))+d);
  if(Number.isFinite(stock.qty)&&stock.qty>0)x.qty=Math.min(x.qty,stock.qty);
  set(CART_KEY,a);
  cartPage();
  updateBadge();
}

function customerData(){
  let d=get(CUSTOMER_KEY,{});
  return d&&typeof d==="object"&&!Array.isArray(d)?d:{};
}

function saveCustomerData(){
  let data={
    name:document.querySelector("#customerName")?.value.trim()||"",
    phone:document.querySelector("#customerPhone")?.value.trim()||"",
    city:document.querySelector("#customerCity")?.value.trim()||"",
    address:document.querySelector("#customerAddress")?.value.trim()||"",
    delivery:document.querySelector("#deliveryMethod")?.value||"",
    note:document.querySelector("#customerNote")?.value.trim()||""
  };
  set(CUSTOMER_KEY,data);
  return data;
}

function loadCustomerData(){
  let d=customerData();
  let map={
    customerName:d.name,
    customerPhone:d.phone,
    customerCity:d.city,
    customerAddress:d.address,
    deliveryMethod:d.delivery,
    customerNote:d.note
  };
  Object.entries(map).forEach(([id,val])=>{
    let el=document.querySelector("#"+id);
    if(el&&val)el.value=val;
  });
}

function loadMemberProfileIntoCheckout(){
  const p=window.KutadguMember?.getProfile?.();if(!p)return;
  const values={
    customerName:p.full_name,
    customerPhone:p.phone,
    customerCity:[p.city,p.country].filter(Boolean).join(" / "),
    customerAddress:p.address
  };
  let changed=false;
  Object.entries(values).forEach(([id,value])=>{
    const el=document.querySelector("#"+id);
    if(el&&!el.value&&value){el.value=value;changed=true}
  });
  if(changed)saveCustomerData();
}

const ORDER_NO_ALPHABET="23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
function randomOrderIdSuffix(len=8){
  const cryptoObj=(typeof globalThis!=="undefined"&&globalThis.crypto)||(typeof window!=="undefined"&&window.crypto);
  if(!cryptoObj||typeof cryptoObj.getRandomValues!=="function"){
    throw new Error("secure-order-id-unavailable");
  }
  const bytes=new Uint8Array(len);
  cryptoObj.getRandomValues(bytes);
  let out="";
  for(let i=0;i<len;i++)out+=ORDER_NO_ALPHABET[bytes[i]&31];
  return out;
}
function makeOrderId(){
  let now=new Date();
  let y=String(now.getFullYear()).slice(-2);
  let m=String(now.getMonth()+1).padStart(2,"0");
  let d=String(now.getDate()).padStart(2,"0");
  return `KB-${y}${m}${d}-${randomOrderIdSuffix()}`;
}

let preparedOrder=null,preparedOrderSignature="";
function currentOrderSignature(customer,sendQuote){
  const sets=typeof setCartState==="function"?setCartState().lines:[];
  const quote=sendQuote||quoteApi()?.cachedQuoteFor(quoteBookLines(),sets);
  /* The fingerprint alone, not the expiry: the same cart at the same price keeps its order number across sends. */
  return JSON.stringify({
    cart:cart(),
    sets,
    quote:quote?quote.fingerprint:null,
    customer
  });
}

// ORDER-PHONE-BEGIN
// Phone and LTR helpers for the WhatsApp order text. Keep this block self-contained:
// scripts/order-phone-test.js extracts it and runs it.
const ORDER_LTR_OPEN="\u2066",ORDER_LTR_CLOSE="\u2069";
function orderLtr(value){return ORDER_LTR_OPEN+String(value)+ORDER_LTR_CLOSE}
function normalizeOrderPhone(raw){
  const cleaned=String(raw==null?"":raw).trim().replace(/[\s\-.()\[\]\/]/g,"");
  if(!cleaned)return "";
  const digits=cleaned.replace(/\D/g,"");
  if(!digits)return "";
  if(cleaned.startsWith("+"))return "+"+digits;
  if(cleaned.startsWith("00"))return "+"+digits.slice(2);
  if(digits.length===11&&digits.startsWith("0"))return "+90"+digits.slice(1);
  if(digits.length===10&&digits.startsWith("5"))return "+90"+digits;
  return digits;
}
function orderPhoneError(raw){
  if(!String(raw==null?"":raw).trim())return "";
  const digits=normalizeOrderPhone(raw).replace(/\D/g,"");
  return digits.length<10?"تېلېفون نومۇرىنى تولۇق يېزىڭ":"";
}
// ORDER-PHONE-END

function orderMessageAmount(n,alwaysDecimals){
  const value=Number(n);
  const cents=Math.round((Number.isFinite(value)?value:0)*100);
  const places=alwaysDecimals||cents%100!==0?2:0;
  const text=(cents/100).toLocaleString("tr-TR",{minimumFractionDigits:places,maximumFractionDigits:places});
  return orderLtr(`${text} ₺`);
}
// the visitor's own currency, for information only (the lira total above is what is ordered and paid)
function orderEstimateLines(total){
  try{
    const k=window.KutadguCurrency;
    const text=k&&typeof k.estimateText==="function"?k.estimateText(total):"";
    return text?[`تەخمىنەن ${text} (ئۇچۇر ئۈچۈن)`]:[];
  }catch(e){return []}
}
function orderItemAmount(n){return orderMessageAmount(n,false)}
function orderGrandAmount(n){return orderMessageAmount(n,true)}

/* What must hold before an order message is built or sent. Returns the cart's lines, or null after telling the visitor why. */
function orderPreflight(){
  if(cartHydrationPending()){toast("كىتاب ئۇچۇرى يۈكلىنىۋاتىدۇ؛ سەل ساقلاڭ.");return null}
  let items=cartLines().map(line=>({...line,b:find(line.id)||null})).filter(x=>!setOnlyInfo(x.id));
  const api=typeof volumeGroups==="function"?volumeGroups():null;
  const setState=api&&typeof setCartState==="function"?setCartState():{lines:[],unsupported:[]};
  const sets=setState.lines;
  if(!items.length&&!sets.length){toast(cart().length?SET_ONLY_NOTE:"سېۋەت بوش");return null}
  if(setState.unsupported.length){
    toast("سېۋەتتە بۇ نەشر تونۇمايدىغان توپلام قۇرى بار؛ ئۇ ئۆزلۈكىدىن ئۆچۈرۈلمىدى");
    return null;
  }
  if(items.some(x=>!x.b||x.b.__cartDisplayPreview)){toast("كىتاب ئۇچۇرى تېخى جەزملەنمىدى؛ سەل ساقلاڭ.");return null}
  if(items.some(x=>!isStorefrontVisible(x.b))){toast("سېۋەتتە ھازىرچە تەمىنلەنمەيدىغان كىتاب بار");return null}
  if(items.some(x=>!stockInfo(x.b).canBuy)){toast("سېۋەتتە تۈگەپ كەتكەن كىتاب بار؛ ئۇنى ئۆچۈرۈڭ");return null}
  if(clampCartQuantitiesToStock()){
    toast("سېۋەتتىكى سان نۆۋەتتىكى ئامبارغا ماسلاشتۇرۇلدى");
    cartPage();
    return null;
  }
  items=cartLines().map(line=>({...line,b:find(line.id)||null})).filter(x=>!setOnlyInfo(x.id));
  if(items.some(x=>{const s=stockInfo(x.b);return Number.isFinite(s.qty)&&x.qty>s.qty})){
    toast("سېۋەتتىكى سان نۆۋەتتىكى ئامباردىن ئېشىپ كەتتى");
    return null;
  }
  if(!quoteCovers(quoteBookLines())){toast("كىتاب ئۇچۇرى تېخى جەزملەنمىدى؛ سەل ساقلاڭ.");return null}
  return {items,sets};
}

function buildOrderText(requireCustomer=true,sendQuote=null){
  const ready=orderPreflight();if(!ready)return null;
  const {sets}=ready;

  let form=document.querySelector("#checkoutForm");
  if(requireCustomer&&form&&!form.reportValidity())return null;

  let c=saveCustomerData();
  /* Titles, prices and totals all come from the server quote, the same one the saved order is checked against. */
  const quote=sendQuote||quoteApi()?.cachedQuoteFor(quoteBookLines(),sets);
  if(!quote||!Array.isArray(quote.items)){
    primeVolumeCart().then(()=>{if(document.querySelector("#cartItems"))cartPage()});
    toast("باھا ۋە ئامبار جەزملەۋاتىدۇ؛ تاماملانغاندىن كېيىن قايتا بېسىڭ");
    return null;
  }
  let total=Number(quote.total)||0;
  let totalQty=Number(quote.total_qty)||0;
  let orderId=makeOrderId();

  let lines=[
    "ئەسسالامۇ ئەلەيكۇم، تۆۋەندىكى كىتابلارنى زاكاز قىلماقچى ئىدىم:",
    "",
    `زاكاز نومۇرى: ${orderLtr(orderId)}`,
    ""
  ];

  quote.items.forEach((x,i)=>{
    if(x.kind==="set"){
      const componentCount=Array.isArray(x.components)?x.components.length:0;
      lines.push(`${i+1}. ${x.title||"تولۇق يۈرۈشلۈك"} — تولۇق يۈرۈشلۈك × ${Number(x.qty)||1} (${componentCount} قىسىم، ${Number(x.physical_qty)||componentCount} دانە كىتاب) · ${orderItemAmount(x.line_total)}`);
      return;
    }
    lines.push(`${i+1}. ${x.title} — ${x.qty} دانە · ${orderItemAmount(x.line_total)}`);
  });

  lines.push(
    "",
    `*جەمئىي كىتاب سانى: ${totalQty} — جەمئىي: ${orderGrandAmount(total)}*`,
    ...orderEstimateLines(total),
    "",
    "خېرىدار ئۇچۇرى:",
    `ئىسمى: ${c.name||"-"}`,
    `تېلېفون: ${normalizeOrderPhone(c.phone)?orderLtr(normalizeOrderPhone(c.phone)):"-"}`,
    `شەھەر / رايون: ${c.city||"-"}`,
    `ئادرېس: ${c.address||"-"}`,
    `يەتكۈزۈش: ${c.delivery||"-"}`
  );
  const note=String(c.note==null?"":c.note).trim();
  if(note)lines.push(`ئىزاھات: ${note}`);

  return {
    text:lines.join("\n"),
    orderId,
    total,
    totalQty,
    customer:c,
    items:quote.items.map(x=>({...x})),
    quote:JSON.parse(JSON.stringify(quote))
  };
}

function getOrBuildOrder(requireCustomer=true,sendQuote=null){
  const form=document.querySelector("#checkoutForm");
  if(requireCustomer&&form&&!form.reportValidity())return null;
  const customer=saveCustomerData();
  const signature=currentOrderSignature(customer,sendQuote);
  if(preparedOrder&&preparedOrderSignature===signature)return preparedOrder;
  const order=buildOrderText(false,sendQuote);if(!order)return null;
  preparedOrder=order;preparedOrderSignature=signature;
  return order;
}

const preparedOrderHistoryInflight=new WeakMap();
function savePreparedOrderHistory(order){
  if(!order)return Promise.resolve({saved:false});
  if(order.historySaved)return Promise.resolve({saved:true});
  const inflight=preparedOrderHistoryInflight.get(order);
  if(inflight)return inflight;
  const persist=(async()=>{
    try{
      const member=window.KutadguMember;
      if(member?.ready)await member.ready;
      if(typeof member?.getUser==="function"&&!member.getUser())return {saved:false,reason:"not_signed_in"};
      const result=await member?.saveOrder?.(order);
      if(result?.saved)order.historySaved=true;
      return result||{saved:false,reason:"member_unavailable"};
    }finally{
      preparedOrderHistoryInflight.delete(order);
    }
  })();
  preparedOrderHistoryInflight.set(order,persist);
  return persist;
}

async function showOrderPreview(){
  let o=getOrBuildOrder(true);if(!o)return null;
  let wrap=document.querySelector("#orderPreviewWrap");
  let pre=document.querySelector("#orderPreview");
  if(wrap&&pre){
    pre.textContent=o.text;
    wrap.hidden=false;
    wrap.scrollIntoView({behavior:"smooth",block:"nearest"});
  }
  toast("زاكاز ئۇچۇرى تەييار بولدى");
  return o;
}

async function copyOrder(){
  let o=getOrBuildOrder(false);if(!o)return;
  try{
    if(navigator.clipboard)await navigator.clipboard.writeText(o.text);
    else throw new Error();
    toast("زاكاز ئۇچۇرى كۆچۈرۈلدى");
  }catch(e){
    let ta=document.createElement("textarea");
    ta.value=o.text;
    document.body.appendChild(ta);
    ta.select();
    document.execCommand("copy");
    ta.remove();
    toast("زاكاز ئۇچۇرى كۆچۈرۈلدى");
  }
}

async function shareOrder(){
  let o=getOrBuildOrder(true);if(!o)return;
  try{
    if(navigator.share){
      await navigator.share({title:"قۇتادغۇبىلىك كىتابخانىسى — زاكاز",text:o.text});
      toast("زاكاز ھەمبەھىرلەندى");
    }else{
      await copyOrder();
      toast("ھەمبەھىرلەش يوق؛ زاكاز كۆچۈرۈلدى");
    }
  }catch(e){}
}

function whatsappOrderUrl(text){
  const configured=String(window.KUTADGU_WHATSAPP_NUMBER||"").replace(/\D/g,"");
  const base=configured?`https://wa.me/${configured}`:"https://wa.me/";
  return `${base}?text=${encodeURIComponent(text)}`;
}

let sharedCartImportClaimed=false;
let sharedCartImportBusy=false;
function sharedCartOrigin(){
  try{
    const host=String(location.hostname||"").toLowerCase();
    if(host==="www.kutadgubilik.com"||host==="kutadgubilik.com")return "https://www.kutadgubilik.com";
  }catch(e){}
  try{return location.origin||"https://www.kutadgubilik.com"}catch(e){}
  return "https://www.kutadgubilik.com";
}
function sharedCartQueryPresent(){
  try{return new URL(location.href).searchParams.has("share")}catch(e){return false}
}
function sharedCartShortCode(){
  const Codec=window.KutadguSharedCart;
  if(!Codec||typeof Codec.parseShortCartPath!=="function")return "";
  try{return Codec.parseShortCartPath(location.pathname)||""}catch(e){return ""}
}
function sharedCartImportPending(){
  return sharedCartQueryPresent()||!!sharedCartShortCode();
}
function readShortImportStore(){
  try{
    const parsed=JSON.parse(sessionStorage.getItem("kutadgu-shared-cart-short-v1")||"{}");
    return parsed&&typeof parsed==="object"?parsed:{};
  }catch(e){return {}}
}
function shortCartAlreadyImported(code){
  const Codec=window.KutadguSharedCart;
  if(!Codec||typeof Codec.shortImportSeen!=="function")return false;
  return !!Codec.shortImportSeen(readShortImportStore(),code);
}
function markShortCartImported(code){
  const Codec=window.KutadguSharedCart;
  if(!Codec||typeof Codec.rememberShortImport!=="function")return;
  try{
    sessionStorage.setItem("kutadgu-shared-cart-short-v1",JSON.stringify(Codec.rememberShortImport(readShortImportStore(),code)));
  }catch(e){}
}
async function fetchShortSharedCart(code){
  try{
    const response=await fetch("/api/shared-cart/"+encodeURIComponent(code),{headers:{Accept:"application/json"}});
    if(response.status===404||response.status===410)return {ok:false};
    if(!response.ok)return {retry:true};
    const data=await response.json();
    if(!data||data.ok!==true||!Array.isArray(data.items))return {ok:false};
    return {ok:true,items:data.items};
  }catch(e){
    return {retry:true};
  }
}
function sharedCartWriteReady(){
  if(!catalogBootSettled)return false;
  if(cartHydrationPending())return false;
  if(identityBootstrapPending())return false;
  return !!shopStateWriteAllowed();
}
function stripShareQuery(){
  try{
    const url=new URL(location.href);
    if(!url.searchParams.has("share"))return;
    url.searchParams.delete("share");
    const query=url.searchParams.toString();
    history.replaceState(history.state,"",url.pathname+(query?"?"+query:"")+url.hash);
  }catch(e){}
}
async function copySharedCartUrl(url){
  try{
    if(navigator.clipboard&&navigator.clipboard.writeText){
      await navigator.clipboard.writeText(url);
      return true;
    }
  }catch(e){}
  try{
    const ta=document.createElement("textarea");
    ta.value=url;
    document.body.appendChild(ta);
    ta.select();
    document.execCommand("copy");
    ta.remove();
    return true;
  }catch(e){return false}
}
let cartShareSeq=0;
let cartShareBusy=false;
let cartShareBusySeq=0;
let cartShareIdentityKey="";
let cartShareAuthBound=false;
let cartShareAuthBinding=false;
let cartShareSdkKnown=false;
let cartShareSdkId="";
let cartShareSdkEpoch=0;
let cartShareAttempts=0;
let cartShareRetryTimer=0;
let cartShareState={ownerId:"",allowed:false,ready:false,pending:false};
function cartShareMember(){return window.KutadguMember||null}
function cartShareOwner(){
  const member=cartShareMember();
  const user=member&&member.getUser&&member.getUser();
  return user&&user.id?String(user.id):"";
}
function cartShareSessionId(session){
  const user=session&&session.user;
  return user&&user.id?String(user.id):"";
}
function cartShareBlocked(){
  const member=cartShareMember();
  return !!(member&&member.isBlocked&&member.isBlocked());
}
function cartShareProfileStatus(){
  const member=cartShareMember();
  const profile=member&&member.getProfile&&member.getProfile();
  return profile&&profile.status?String(profile.status):"";
}
function cartShareAgrees(ownerId){
  return !!(cartShareSdkKnown&&ownerId&&cartShareSdkId===ownerId&&cartShareOwner()===ownerId&&!cartShareBlocked()&&cartShareProfileStatus()==="active");
}
function cartShareVisible(){
  const id=cartShareOwner();
  return !!(cartShareAgrees(id)&&cartShareState.ready&&cartShareState.allowed&&cartShareState.ownerId===id);
}
function cartShareStill(seq,ownerId){
  return cartShareSeq===seq&&cartShareAgrees(ownerId);
}
function clearCartShareRetry(){
  if(!cartShareRetryTimer)return;
  clearTimeout(cartShareRetryTimer);
  cartShareRetryTimer=0;
}
function closeCartShare(nextId){
  cartShareSdkKnown=true;
  cartShareSdkId=nextId?String(nextId):"";
  cartShareSeq+=1;
  cartShareBusy=false;
  cartShareBusySeq=0;
  cartShareIdentityKey="";
  cartShareAttempts=0;
  clearCartShareRetry();
  cartShareState={ownerId:"",allowed:false,ready:false,pending:false};
  syncCartShareButton();
}
function syncCartShareButton(){
  const actions=document.querySelector(".cart-summary-actions");
  if(!actions)return;
  const existing=actions.querySelector("#shareCart");
  if(!cartShareVisible()){
    if(existing)existing.remove();
    return;
  }
  if(existing)return;
  const button=document.createElement("button");
  button.type="button";
  button.className="checkout-secondary";
  button.id="shareCart";
  button.textContent="سېۋەتنى ھەمبەھىرلەش";
  button.addEventListener("click",()=>{shareCartLink()});
  const clear=actions.querySelector("#clearCart");
  if(clear)actions.insertBefore(button,clear);
  else actions.appendChild(button);
}
function bindCartShareAuth(){
  if(cartShareAuthBound||cartShareAuthBinding)return;
  const member=cartShareMember();
  const db=member&&member.getClient&&member.getClient();
  if(!db||!db.auth||typeof db.auth.onAuthStateChange!=="function")return;
  cartShareAuthBinding=true;
  cartShareAuthBound=true;
  db.auth.onAuthStateChange((event,session)=>{
    noteCartShareAuth(event,session);
  });
  cartShareAuthBinding=false;
  if(typeof db.auth.getSession!=="function")return;
  const epoch=cartShareSdkEpoch;
  db.auth.getSession().then(result=>{
    if(epoch!==cartShareSdkEpoch||(result&&result.error))return;
    const session=result&&result.data&&result.data.session;
    noteCartShareAuth(session?"INITIAL_SESSION":"SIGNED_OUT",session||null);
  }).catch(()=>{});
}
function noteCartShareAuth(event,session){
  const nextId=event==="SIGNED_OUT"||!session?"":cartShareSessionId(session);
  if(!cartShareSdkKnown||nextId!==cartShareSdkId){
    cartShareSdkEpoch+=1;
    closeCartShare(nextId);
  }
  noteCartShareIdentity();
}
function noteCartShareSignOut(){
  cartShareSdkEpoch+=1;
  closeCartShare("");
}
function scheduleCartShareRetry(seq,id){
  if(cartShareAttempts>=3)return;
  clearCartShareRetry();
  const delay=cartShareAttempts<=1?400:1200;
  cartShareRetryTimer=setTimeout(()=>{
    cartShareRetryTimer=0;
    if(cartShareSeq!==seq||!cartShareAgrees(id)||cartShareState.pending||cartShareState.ready)return;
    refreshCartSharePermission();
  },delay);
}
function refreshCartSharePermission(){
  const id=cartShareOwner();
  if(!cartShareAgrees(id)||cartShareState.pending||cartShareState.ready||cartShareAttempts>=3)return;
  const member=cartShareMember();
  const db=member&&member.getClient&&member.getClient();
  if(!db||typeof db.rpc!=="function")return;
  const seq=cartShareSeq;
  cartShareAttempts+=1;
  cartShareState={ownerId:id,allowed:false,ready:false,pending:true};
  db.rpc("my_cart_share_permission").then(result=>{
    if(!cartShareStill(seq,id))return;
    if(!result||result.error){
      cartShareState={ownerId:id,allowed:false,ready:false,pending:false};
      scheduleCartShareRetry(seq,id);
      return;
    }
    cartShareState={ownerId:id,allowed:result.data===true,ready:true,pending:false};
    clearCartShareRetry();
    syncCartShareButton();
  }).catch(()=>{
    if(!cartShareStill(seq,id))return;
    cartShareState={ownerId:id,allowed:false,ready:false,pending:false};
    scheduleCartShareRetry(seq,id);
  });
}
function noteCartShareIdentity(){
  bindCartShareAuth();
  const id=cartShareOwner();
  const status=cartShareProfileStatus();
  const blocked=cartShareBlocked();
  if(!cartShareSdkKnown||cartShareSdkId!==id){
    if(cartShareState.ready||cartShareState.pending||cartShareState.ownerId||cartShareState.allowed){
      cartShareSeq+=1;
      cartShareBusy=false;
      cartShareBusySeq=0;
      cartShareIdentityKey="";
      cartShareAttempts=0;
      clearCartShareRetry();
      cartShareState={ownerId:"",allowed:false,ready:false,pending:false};
      syncCartShareButton();
    }
    return;
  }
  const key=id+"\n"+status+"\n"+(blocked?"1":"0");
  if(key===cartShareIdentityKey&&(cartShareState.ready||cartShareState.pending||cartShareAttempts>0))return;
  if(key!==cartShareIdentityKey){
    cartShareIdentityKey=key;
    cartShareAttempts=0;
    cartShareSeq+=1;
    cartShareBusy=false;
    cartShareBusySeq=0;
    clearCartShareRetry();
    cartShareState={ownerId:id,allowed:false,ready:false,pending:false};
    syncCartShareButton();
  }
  if(!id||blocked||status!=="active")return;
  refreshCartSharePermission();
}
async function shareCartLink(){
  if(cartShareBusy)return;
  if(cartHydrationPending()){toast("كىتاب ئۇچۇرى يۈكلىنىۋاتىدۇ؛ سەل ساقلاڭ.");return}
  const Codec=window.KutadguSharedCart;
  if(!Codec){toast("سېۋەتنى ھەمبەھىرلەش ھازىرچە تەييار ئەمەس");return}
  const shareOwner=cartShareOwner();
  const shareSeq=cartShareSeq;
  if(!cartShareVisible()||!cartShareStill(shareSeq,shareOwner)){
    toast("سېۋەت ئۇلانمىسىنى ھازىرچە ھەمبەھىرلىيەلمىدۇق");
    return;
  }
  cartShareBusy=true;
  cartShareBusySeq=shareSeq;
  const items=[];
  for(const line of cart()){
    const book=find(line.id);
    const id=book&&isCanonicalBookId(book.id)?String(book.id):(isCanonicalBookId(line.id)?String(line.id):"");
    if(!id||setOnlyInfo(id))continue;
    items.push({id,qty:line.qty});
  }
  if(setCartUnsupported().length){
    cartShareBusy=false;cartShareBusySeq=0;
    toast("تونۇلمىغان توپلام قۇرى بار سېۋەتنى ھەمبەھىرلىگىلى بولمايدۇ");
    return;
  }
  setCartState().lines.forEach(line=>items.push({kind:"set",group_id:line.group_id,qty:line.qty}));
  const encoded=Codec.encodeSharedCart(items);
  if(!encoded.ok){
    if(cartShareBusySeq===shareSeq){cartShareBusy=false;cartShareBusySeq=0}
    toast(encoded.reason==="too_many"?"سېۋەت بەك چوڭ، ھەمبەھىرلەشكە بولمايدۇ":encoded.reason==="unsupported"?"سېۋەتتە بۇ نەشر تونۇمايدىغان قۇر بار":"سېۋەت بوش، ھەمبەھىرلەشكە بولمايدۇ");
    return;
  }
  const decoded=Codec.decodeSharedCart(encoded.payload);
  if(!decoded.ok){
    if(cartShareBusySeq===shareSeq){cartShareBusy=false;cartShareBusySeq=0}
    toast("سېۋەت بوش، ھەمبەھىرلەشكە بولمايدۇ");
    return;
  }
  let url="";
  try{
    const member=cartShareMember();
    const db=member&&member.getClient&&member.getClient();
    if(!db||typeof db.rpc!=="function"||!db.auth||typeof db.auth.getSession!=="function"){
      toast("سېۋەت ئۇلانمىسىنى ھازىرچە ھەمبەھىرلىيەلمىدۇق");
      return;
    }
    const permission=await db.rpc("my_cart_share_permission");
    if(!cartShareStill(shareSeq,shareOwner))return;
    if(!permission||permission.error){
      if(cartShareStill(shareSeq,shareOwner)){
        cartShareState={ownerId:shareOwner,allowed:false,ready:false,pending:false};
        scheduleCartShareRetry(shareSeq,shareOwner);
        toast("سېۋەت ئۇلانمىسىنى ھازىرچە ھەمبەھىرلىيەلمىدۇق");
      }
      return;
    }
    if(permission.data!==true){
      cartShareState={ownerId:shareOwner,allowed:false,ready:true,pending:false};
      syncCartShareButton();
      toast("سېۋەت ئۇلانمىسىنى ھازىرچە ھەمبەھىرلىيەلمىدۇق");
      return;
    }
    const sessionResult=await db.auth.getSession();
    if(!cartShareStill(shareSeq,shareOwner))return;
    const session=sessionResult&&!sessionResult.error&&sessionResult.data&&sessionResult.data.session;
    const sessionUser=session&&session.user&&session.user.id?String(session.user.id):"";
    const token=session&&session.access_token;
    if(sessionResult&&sessionResult.error||!sessionUser||sessionUser!==shareOwner||sessionUser!==cartShareSdkId||!token||String(token).split(".").length!==3){
      toast("سېۋەت ئۇلانمىسىنى ھازىرچە ھەمبەھىرلىيەلمىدۇق");
      return;
    }
    const response=await fetch("/api/shared-cart",{
      method:"POST",
      headers:{"Content-Type":"application/json",Accept:"application/json",Authorization:"Bearer "+token},
      body:JSON.stringify({items:decoded.items})
    });
    const data=await response.json();
    if(!cartShareStill(shareSeq,shareOwner))return;
    url=data&&typeof data.url==="string"?data.url:"";
    if(response.status===401||response.status===403||(data&&data.error==="denied")){
      cartShareState={ownerId:shareOwner,allowed:false,ready:true,pending:false};
      syncCartShareButton();
      toast("سېۋەت ئۇلانمىسىنى ھازىرچە ھەمبەھىرلىيەلمىدۇق");
      return;
    }
    if(response.status===429||(data&&data.error==="rate_limited")){
      toast("سېۋەت ئۇلانمىسى ھازىرچە كۆپ. سەل تۇرۇپ قايتا سىناڭ.");
      return;
    }
    if(!response.ok||!data||data.ok!==true||!Codec.isCanonicalShortCartUrl(url)){
      toast("سېۋەت ئۇلانمىسىنى ھازىرچە ھەمبەھىرلىيەلمىدۇق");
      return;
    }
    if(!cartShareStill(shareSeq,shareOwner))return;
    const title="قۇتادغۇبىلىك كىتابخانىسى — سېۋەت";
    const text="سېۋىتىمدىكى كىتابلار";
    try{
      if(navigator.share){
        await navigator.share({title,text,url});
        if(!cartShareStill(shareSeq,shareOwner))return;
        toast("سېۋەت ئۇلانمىسى ھەمبەھىرلەندى");
        return;
      }
    }catch(e){
      if(!cartShareStill(shareSeq,shareOwner))return;
      if(e&&e.name==="AbortError")return;
    }
    if(!cartShareStill(shareSeq,shareOwner))return;
    const copied=await copySharedCartUrl(url);
    if(!cartShareStill(shareSeq,shareOwner))return;
    toast(copied?"سېۋەت ئۇلانمىسى كۆچۈرۈلدى":"سېۋەت ئۇلانمىسىنى كۆچۈرگىلى بولمىدى");
  }catch(e){
    if(cartShareStill(shareSeq,shareOwner))toast("سېۋەت ئۇلانمىسىنى ھازىرچە ھەمبەھىرلىيەلمىدۇق");
  }finally{
    if(cartShareBusySeq===shareSeq){cartShareBusy=false;cartShareBusySeq=0}
  }
}
async function importSharedCartFromQuery(){
  if(!isCartDocument()||sharedCartImportClaimed||sharedCartImportBusy)return;
  const Codec=window.KutadguSharedCart;
  if(!Codec)return;
  const shortCode=sharedCartShortCode();
  let raw="";
  if(!shortCode){
    try{raw=new URL(location.href).searchParams.get("share")||""}catch(e){return}
    if(!raw)return;
  }
  if(shortCode&&shortCartAlreadyImported(shortCode)){
    sharedCartImportClaimed=true;
    return;
  }
  if(!sharedCartWriteReady())return;
  sharedCartImportBusy=true;
  try{
    let incoming=[];
    if(shortCode){
      const loaded=await fetchShortSharedCart(shortCode);
      if(!loaded||loaded.retry)return;
      if(!loaded.ok){
        sharedCartImportClaimed=true;
        markShortCartImported(shortCode);
        toast("ھەمبەھىرلەنگەن سېۋەت ئۇلانمىسى ئىناۋەتسىز");
        return;
      }
      incoming=loaded.items;
    }else{
      const decoded=Codec.decodeSharedCart(raw);
      if(!decoded.ok){
        sharedCartImportClaimed=true;
        stripShareQuery();
        toast("ھەمبەھىرلەنگەن سېۋەت ئۇلانمىسى ئىناۋەتسىز");
        return;
      }
      incoming=decoded.items;
    }
    await setOnlyReady;
    const sharedBooks=incoming.filter(item=>!item.kind||item.kind==="book");
    const incomingBooks=sharedBooks.filter(item=>!setOnlyInfo(item.id));
    const heldBack=sharedBooks.length-incomingBooks.length;
    const incomingSets=incoming.filter(item=>item&&item.kind==="set");
    const unsupportedIncoming=incoming.filter(item=>item&&item.kind&&item.kind!=="book"&&item.kind!=="set");
    if(unsupportedIncoming.length){
      sharedCartImportClaimed=true;
      toast("بۇ ئۇلانمىدا تور بەتنىڭ ھازىرقى نەشرى تونۇمايدىغان قۇر بار؛ ھېچنەرسە ئۆزگەرتىلمىدى");
      return;
    }
    if(incomingSets.length&&!volumeGroups()){
      sharedCartImportClaimed=true;
      toast("بۇ توپلام سېۋىتى تور بەتنىڭ يېڭى نەشرىنى تەلەپ قىلىدۇ؛ ھېچنەرسە ئۆزگەرتىلمىدى");
      return;
    }
    await hydrateBooksByIds(incomingBooks.map(item=>item.id));
    if(incomingSets.length)await Promise.all(incomingSets.map(item=>volumeGroups()?.getPublicGroup(item.group_id).then(group=>{
      if(group)volumeGroupCache.set(String(group.id),group);
    }).catch(()=>{})));
    if(!sharedCartWriteReady())return;
    const lookup=id=>{
      const book=find(id);
      if(!book||!isStorefrontVisible(book))return null;
      const stock=stockInfo(book);
      if(!stock.canBuy)return {id:String(book.id),available:false};
      return {id:String(book.id),available:true,canBuy:true,stockQty:Number.isFinite(stock.qty)?stock.qty:null};
    };
    const existing=shopOwnerAllowsLocalDisplay()?cart():(Array.isArray(get(CART_KEY,[]))?get(CART_KEY,[]):[]);
    const merged=Codec.mergeSharedLines(existing,incomingBooks,lookup);
    const setMerged=volumeGroups()?.mergeSetLines(setCartState().lines,incomingSets)||{lines:setCartState().lines,added:[],increased:[],unsupported:incomingSets};
    const persisted=merged.items.map(row=>({id:String(row.id),qty:sanitizeQty(row.qty)}));
    const before=existing.map(row=>({id:String(row.id),qty:sanitizeQty(row.qty)}));
    if(JSON.stringify(persisted)!==JSON.stringify(before)){
      if(!set(CART_KEY,persisted))return;
      for(const row of persisted){
        const book=find(row.id);
        if(book)upsertCartDisplaySnapshot(book);
      }
    }
    if(incomingSets.length){
      if(setMerged.unsupported.length||!persistSetCart(setMerged.lines)){
        toast("بەزى توپلاملارنى قوشقىلى بولمىدى؛ ئۇلار ئۆچۈرۈلمىدى");
        return;
      }
    }
    if(shortCode)markShortCartImported(shortCode);
    else stripShareQuery();
    sharedCartImportClaimed=true;
    cartPage();
    updateBadge();
    const setChanged=setMerged.added.length+setMerged.increased.length;
    toast(heldBack?SET_ONLY_NOTE:setChanged?"ھەمبەھىرلەنگەن كىتاب ۋە توپلاملار سېۋىتىڭىزگە قوشۇلدى":Codec.sharedCartNotice(merged));
  }finally{
    sharedCartImportBusy=false;
  }
}
function scheduleSharedCartImport(){
  if(!isCartDocument()||!sharedCartImportPending())return;
  if(document.documentElement.dataset.kutadguSharedCartWatch==="1")return;
  document.documentElement.dataset.kutadguSharedCartWatch="1";
  const run=()=>{importSharedCartFromQuery()};
  document.addEventListener("kutadgu:catalog-ready",run);
  document.addEventListener("kutadgu-member-state-synced",run);
  document.addEventListener("kutadgu-member-change",run);
  let tries=0;
  const timer=setInterval(()=>{
    tries+=1;
    run();
    if(sharedCartImportClaimed||tries>=40)clearInterval(timer);
  },250);
  run();
}

function safeText(value){
  const span=document.createElement("span");
  span.textContent=String(value||"");
  return span.innerHTML;
}

function siteFooterHtml(){
  const cfg=window.KUTADGU_CONTACT_CONFIG||{};
  const whatsapp=String(cfg.whatsapp||window.KUTADGU_WHATSAPP_NUMBER||"").replace(/\D/g,"");
  const waHref=whatsapp?`https://wa.me/${whatsapp}`:"https://wa.me/";
  const phoneHref=cfg.phone?`tel:${String(cfg.phone).replace(/[^+\d]/g,"")}`:"";
  const ig=cfg.instagramUrl||"";
  const maps=cfg.addressUrl||"";
  return `<div class="site-footer-inner">
    <strong class="site-footer-name">قۇتادغۇبىلىك كىتابخانىسى</strong>
    <nav class="site-footer-links" aria-label="ئىشەنچ ۋە ئالاقە">
      <a href="${waHref}" target="_blank" rel="noopener noreferrer">WhatsApp</a>
      ${phoneHref?`<a href="${phoneHref}">تېلېفون</a>`:""}
      ${ig?`<a href="${ig}" target="_blank" rel="noopener noreferrer">Instagram</a>`:""}
      ${maps?`<a href="${maps}" target="_blank" rel="noopener noreferrer">خەرىتە</a>`:""}
      <a href="/feedback">پىكىر ۋە تەكلىپ</a>
      <a href="/order-info">زاكاز قانداق بولىدۇ</a>
      <a href="/privacy">مەخپىيەتلىك</a>
      <a href="/returns">قايتۇرۇش / ئالماشتۇرۇش</a>
    </nav>
    <p class="site-footer-copy">© ${new Date().getFullYear()} قۇتادغۇبىلىك كىتابخانىسى — بارلىق ھوقۇقلار قوغدىلىدۇ.</p>
  </div>`;
}
function renderSiteFooter(){
  let foot=document.querySelector("footer");
  if(!foot){
    foot=document.createElement("footer");
    document.body.appendChild(foot);
  }
  if(foot.dataset.kutadguFooter==="1")return;
  foot.dataset.kutadguFooter="1";
  foot.classList.add("site-footer");
  foot.innerHTML=siteFooterHtml();
}

function renderContactSection(){
  const host=document.querySelector("#contactDetails");if(!host)return;
  const cfg=window.KUTADGU_CONTACT_CONFIG||{};
  const whatsapp=String(cfg.whatsapp||window.KUTADGU_WHATSAPP_NUMBER||"").replace(/\D/g,"");
  const cards=[];
  const add=(icon,label,value,href="",className="",forceLtr=false)=>{
    if(!value)return;
    const valueHtml=forceLtr
      ? `<small class="contact-number-ltr" dir="ltr"><bdi dir="ltr">${safeText(value)}</bdi></small>`
      : `<small>${safeText(value)}</small>`;
    const body=`<span aria-hidden="true">${icon}</span><div><strong>${safeText(label)}</strong>${valueHtml}</div>`;
    const classes=`contact-card${className?` ${className}`:""}`;
    cards.push(href?`<a class="${classes}" href="${href}"${/^https?:/i.test(href)?' target="_blank" rel="noopener noreferrer"':""}>${body}</a>`:`<div class="${classes}">${body}</div>`);
  };
  add("","دۇكان ئادرېسى",cfg.address,cfg.addressUrl||"","contact-address");
  if(cfg.hours){
    const hoursHtml=String(cfg.hours).split("\n").map(line=>{
      const text=safeText(line);
      return /^\d{2}:\d{2}/.test(line.trim())?`<span dir="ltr">${text}</span>`:text;
    }).join("\n");
    cards.push(`<div class="contact-card contact-hours"><span aria-hidden="true"></span><div><strong>خىزمەت ۋاقتى</strong><small>${hoursHtml}</small></div></div>`);
  }
  const waHref=whatsapp?`https://wa.me/${whatsapp}`:"https://wa.me/";
  cards.push(`<a class="contact-card contact-whatsapp" href="${waHref}" target="_blank" rel="noopener noreferrer"><span aria-hidden="true"></span><div><strong>WhatsApp</strong><small class="contact-number-ltr" dir="ltr"><bdi dir="ltr">${whatsapp?safeText(cfg.whatsappDisplay||cfg.phone||"ئۇچۇر يوللاش"):"WhatsApp ئارقىلىق ئالاقىلىشىش"}</bdi></small></div></a>`);
  add("","تېلېفون",cfg.phone,cfg.phone?`tel:${String(cfg.phone).replace(/[^+\d]/g,"")}`:"","",true);
  add("","Instagram",cfg.instagram,cfg.instagramUrl||"","contact-instagram",true);
  const photo=String(cfg.storePhoto||cfg.aboutPhoto||"").trim();
  if(photo&&!/[<>"']/.test(photo)){
    cards.push(`<figure class="contact-store-photo"><img src="${safeText(photo)}" alt="دۇكان رەسىمى" width="640" height="400" loading="lazy" decoding="async"></figure>`);
  }
  host.innerHTML=cards.join("");
}

/* A quote asked for now, never the cached one. */
async function freshOrderQuote(){
  const api=await ensureQuoteApi();
  if(!api)throw new Error("volume_quote_unavailable");
  const books=quoteBookLines(),sets=setCartState().lines;
  const signature=quoteSignature(books,sets);
  api.invalidateQuote();
  let timer;
  const timeout=new Promise((resolve,reject)=>{timer=setTimeout(()=>reject(new Error("volume_quote_timeout")),QUOTE_TIMEOUT_MS)});
  try{return {signature,quote:await Promise.race([api.requestQuote(books,sets),timeout])}}
  finally{clearTimeout(timer)}
}

/* Whether the server's figures differ from what the visitor was shown. */
function orderPriceChanged(shown,quote){
  if(shown)return shown.fingerprint!==quote.fingerprint;
  /* Nothing quoted on screen (the book page's WhatsApp button): compare with the prices the pages show. */
  return (quote.items||[]).some(item=>{
    if(String(item.kind)==="book"){
      const book=find(String(item.book_id));
      return !book||Number(book.price)!==Number(item.price);
    }
    const group=volumeGroupCache.get(String(item.group_id));
    const price=group?volumeGroups()?.groupSetPrice(group):null;
    return price!=null&&Number(price)!==Number(item.price);
  });
}

let orderSendBusy=false;
async function orderWithWhatsApp(){
  if(orderSendBusy)return;
  if(!orderPreflight())return;
  const form=document.querySelector("#checkoutForm");
  if(form&&!form.reportValidity())return;
  orderSendBusy=true;
  /* Opened inside the click, so the browser allows it; closed again unless the order goes through. */
  const popup=window.open("about:blank","_blank");
  if(popup)popup.opener=null;
  const giveUp=message=>{
    if(popup&&typeof popup.close==="function")popup.close();
    if(message)toast(message);
  };
  try{
    /* Read before asking: the answer must not replace what it is compared with. */
    const shownBefore=shownQuote;
    let fresh;
    try{fresh=await freshOrderQuote()}
    catch(error){
      const code=quoteErrorCode(error);
      giveUp(`${quoteErrorMessage(code)} زاكاز ساقلانمىدى، WhatsApp ئېچىلمىدى.`);
      forgetQuote();
      if(code==="volume_sold_as_set_only")loadSetOnly();
      if(document.querySelector("#cartItems"))cartPage();
      void refreshCartBooks();
      return;
    }
    if(fresh.signature!==quoteSignature(quoteBookLines(),setCartState().lines)){
      giveUp("سېۋەت ئۆزگىرىپ كەتتى. زاكاز ساقلانمىدى، WhatsApp ئېچىلمىدى. قايتا بېسىڭ.");
      return;
    }
    const changed=orderPriceChanged(shownBefore&&shownBefore.signature===fresh.signature?shownBefore.quote:null,fresh.quote);
    rememberShownQuote(fresh.signature,fresh.quote);
    if(changed){
      preparedOrder=null;
      preparedOrderSignature="";
      giveUp(`كىتاب باھاسى ياكى سانى ئۆزگەردى. يېڭى جەمئىي باھا: ${money(Number(fresh.quote.total))}. داۋاملاشتۇرۇش ئۈچۈن قايتا بېسىڭ.`);
      if(document.querySelector("#cartItems"))cartPage();
      void refreshCartBooks();
      return;
    }
    let o=getOrBuildOrder(true,fresh.quote);
    if(!o){giveUp();return}
    /* A reused message keeps its order number; it is saved against the quote just received (same figures, new expiry). */
    o.quote=JSON.parse(JSON.stringify(fresh.quote));
    const bookIds=[...new Set(cart().map(line=>canonicalId(line.id)).filter(id=>id&&/^\d+$/.test(String(id))))];
    trackEvent("whatsapp_order_click",{bookId:bookIds[0]||"",bookIds,items:bookIds.length||o.items?.length||cart().length,total:o.total||0});
    const url=whatsappOrderUrl(o.text);
    const member=window.KutadguMember;
    let signedIn=false;
    try{
      if(member?.ready)await member.ready;
      signedIn=typeof member?.getUser==="function"&&!!member.getUser();
      const history=await savePreparedOrderHistory(o);
      if(signedIn&&!history?.saved)throw new Error(String(history?.reason||"order_history_not_saved"));
      if(popup)popup.location.href=url;
      else location.href=url;
    }catch(err){
      const blob=String(err&&(err.message||err.details||err.hint)||err||"");
      let refresh=true;
      if(/insufficient_stock/i.test(blob))giveUp("ئامبار سانى يەتمىدى. زاكاز ساقلانمىدى، WhatsApp ئېچىلمىدى.");
      else if(/expired_quote/i.test(blob))giveUp("باھا جەزملەش ۋاقتى ئۆتتى. قايتا بېسىڭ. زاكاز ساقلانمىدى، WhatsApp ئېچىلمىدى.");
      else if(/stale_quote/i.test(blob))giveUp("باھا ياكى ئامبار ئۆزگەردى. سېۋەتتىكى يېڭى باھانى كۆرۈپ قايتا بېسىڭ. زاكاز ساقلانمىدى، WhatsApp ئېچىلمىدى.");
      else if(/volume_sold_as_set_only/i.test(blob)){
        giveUp(`${SET_ONLY_NOTE}. زاكاز ساقلانمىدى، WhatsApp ئېچىلمىدى.`);
        loadSetOnly();
      }else{
        refresh=false;
        giveUp("زاكاز تارىخى يېزىلمىدى. WhatsApp ئېچىلمىدى. قايتا سىناڭ.");
        console.warn("Order history save failed",err);
      }
      if(refresh){
        forgetQuote();
        preparedOrder=null;
        preparedOrderSignature="";
        if(document.querySelector("#cartItems"))cartPage();
        void refreshCartBooks();
      }
    }
  }finally{
    orderSendBusy=false;
  }
}

function syncDeliveryAddressRequired(){
  const address=document.querySelector("#customerAddress");
  if(!address)return;
  const pickup=document.querySelector("#deliveryMethod")?.value==="دۇكاندىن ئېلىش";
  if(pickup)address.removeAttribute("required");
  else address.setAttribute("required","");
  const mark=document.querySelector("#customerAddressRequiredMark");
  if(mark)mark.hidden=pickup;
}

function setupCheckout(){
  let form=document.querySelector("#checkoutForm");if(!form||form.dataset.ready==="1")return;
  form.dataset.ready="1";
  loadCustomerData();
  const phoneInput=form.querySelector("#customerPhone");
  if(phoneInput){
    const checkPhone=()=>phoneInput.setCustomValidity(orderPhoneError(phoneInput.value));
    phoneInput.addEventListener("input",checkPhone);
    checkPhone();
  }
  syncDeliveryAddressRequired();
  document.querySelector("#deliveryMethod")?.addEventListener("change",syncDeliveryAddressRequired);

  form.querySelectorAll("input,textarea,select").forEach(el=>{
    el.addEventListener("change",saveCustomerData);
    el.addEventListener("blur",saveCustomerData);
  });

  let prepare=document.querySelector("#prepareOrder");
  let copy=document.querySelector("#copyOrder");
  let share=document.querySelector("#shareOrder");
  let whatsapp=document.querySelector("#whatsappOrder");

  if(whatsapp)whatsapp.onclick=orderWithWhatsApp;
  if(prepare)prepare.onclick=showOrderPreview;
  if(copy)copy.onclick=copyOrder;
  if(share)share.onclick=shareOrder;
}



/* ===== Premium configurable carousel: 2x4 desktop, swipe carousel mobile ===== */
function applyBestsellerHonesty(hasSales){
  const show=!!hasSales;
  document.querySelectorAll("[data-carousel-mode='bestseller']").forEach(el=>{
    el.hidden=!show;
    if(!show)el.setAttribute("aria-hidden","true");
    else el.removeAttribute("aria-hidden");
  });
  document.querySelectorAll("#searchCollection option[value='bestseller'],#catalogCollection option[value='bestseller'],#searchSort option[value='bestseller'],#catalogSort option[value='bestseller']").forEach(opt=>{
    opt.hidden=!show;
    opt.disabled=!show;
    if(!show&&opt.selected)opt.selected=false;
  });
  return show;
}

async function countPositiveSales(){
  if(Number.isFinite(window.__kutadguPositiveSalesCount))return window.__kutadguPositiveSalesCount;
  try{
    const raw=window.sessionStorage&&window.sessionStorage.getItem("kutadgu-positive-sales-v1");
    if(raw){
      const parsed=JSON.parse(raw);
      const total=Number(parsed&&parsed.total);
      const at=Number(parsed&&parsed.at);
      if(Number.isFinite(total)&&Number.isFinite(at)&&Date.now()-at<10*60*1000){
        window.__kutadguPositiveSalesCount=total;
        return total;
      }
    }
  }catch(e){}
  if(window.__kutadguPositiveSalesFlight)return window.__kutadguPositiveSalesFlight;
  function salesHeadDeadline(){
    if(typeof AbortSignal!=="undefined"&&typeof AbortSignal.timeout==="function"){
      return {signal:AbortSignal.timeout(4000),clear(){}};
    }
    if(typeof AbortController==="undefined")return {signal:undefined,clear(){}};
    const controller=new AbortController();
    const timer=setTimeout(()=>controller.abort(),4000);
    const signal=controller.signal;
    if(signal&&typeof signal.addEventListener==="function")signal.addEventListener("abort",()=>clearTimeout(timer),{once:true});
    return {signal,clear(){clearTimeout(timer)}};
  }
  const flight=(async()=>{
    const cfg=supabasePublicConfig();
    if(cfg&&cfg.url&&cfg.key){
      const deadline=salesHeadDeadline();
      try{
        const url=`${String(cfg.url).replace(/\/+$/,"")}/rest/v1/books?select=id&sales_count=gt.0`;
        const res=await fetch(url,{
          method:"HEAD",
          headers:{
            apikey:cfg.key,
            Authorization:`Bearer ${cfg.key}`,
            Prefer:"count=exact",
            Range:"0-0"
          },
          signal:deadline.signal
        });
        const range=res.headers.get("content-range")||"";
        const total=Number(String(range).split("/")[1]);
        if(Number.isFinite(total)){
          window.__kutadguPositiveSalesCount=total;
          try{
            if(window.sessionStorage)window.sessionStorage.setItem("kutadgu-positive-sales-v1",JSON.stringify({at:Date.now(),total}));
          }catch(e){}
          return total;
        }
      }catch(err){console.warn("positive sales count skipped",err)}
      finally{deadline.clear()}
    }
    const n=C.filter(book=>Number(book.salesCount)>0).length;
    window.__kutadguPositiveSalesCount=n;
    return n;
  })();
  window.__kutadguPositiveSalesFlight=flight;
  try{return await flight}
  finally{if(window.__kutadguPositiveSalesFlight===flight)window.__kutadguPositiveSalesFlight=null}
}

function firstPopulatedCarouselMode(enabledModes,itemCounts){
  const modes=Array.isArray(enabledModes)?enabledModes.filter(Boolean):[];
  if(!modes.length)return "";
  for(let i=0;i<modes.length;i++){
    const mode=modes[i];
    if(Number(itemCounts&&itemCounts[mode])>0)return mode;
  }
  return modes[0];
}

function carouselVisibleCount(width,config){
  const w=Number(width)||0;
  const desktop=Math.max(1,Number(config&&config.desktopCardsPerRow)||4);
  if(w>1100)return desktop;
  if(w<=430)return 1;
  if(w<=850)return 2;
  return Math.min(3,Number(config&&config.tabletVisibleCards)||3);
}

function carouselShouldAutoplay(itemCount,visible,options){
  const opts=options||{};
  if(opts.reducedMotion||opts.hidden||opts.autoPlayEnabled===false)return false;
  if(opts.mobile&&opts.mobileAutoPlayEnabled!==true)return false;
  return Number(itemCount)>Number(visible);
}

function featuredRowVisibleCount(width){
  const w=Number(width)||0;
  if(w<=700)return 2;
  if(w<=1100)return 3;
  return 5;
}

function featuredRowShouldAutoplay(itemCount,visible,options){
  return carouselShouldAutoplay(itemCount,visible,options);
}

function splitFeaturedRows(books){
  const list=Array.isArray(books)?books:[];
  const mid=Math.ceil(list.length/2);
  return {top:list.slice(0,mid),bottom:list.slice(mid)};
}

function featuredRowDirection(which){
  return which==="bottom"?"ltr":"rtl";
}

function setupHomeFeaturedMarquee(host){
  if(!host)return;
  if(typeof host._featuredMarqueeCleanup==="function")host._featuredMarqueeCleanup();
  const section=host.querySelector(".home-featured-section")||host;
  const rowEls=[...host.querySelectorAll(".home-featured-row")];
  if(!rowEls.length)return;
  const delay=5500,duration=900;
  const motionMq=window.matchMedia?.("(prefers-reduced-motion: reduce)");
  let reducedMotion=motionMq?.matches===true;
  let hoverPaused=false;
  let focusPaused=false;
  const states=new WeakMap();
  let timer=null;
  const pendingSnaps=new Set();
  const pendingTimers=new Set();
  function interactionPaused(){return hoverPaused||focusPaused}

  function isMobile(){return window.innerWidth<=700}

  function rowCards(track){
    return [...track.querySelectorAll(".home-feature-card")];
  }

  function apply(track,offset,animate){
    const enable=animate&&!reducedMotion;
    track.style.transition=enable?`transform ${duration}ms cubic-bezier(.22,.61,.36,1)`:"none";
    track.style.transform=`translateX(${offset}px)`;
    if(!enable)void track.offsetWidth;
  }

  function sizeCards(row,track){
    const items=rowCards(track);
    items.forEach(el=>{el.style.flex="";el.style.width="";el.style.maxWidth=""});
    if(isMobile())return {items,itemCount:items.length,visible:featuredRowVisibleCount(window.innerWidth),step:0};
    const visible=featuredRowVisibleCount(window.innerWidth);
    const gap=parseFloat(window.getComputedStyle(track).columnGap||window.getComputedStyle(track).gap)||14;
    const rowWidth=row.clientWidth;
    const cardWidth=visible>0?(rowWidth-gap*(visible-1))/visible:0;
    items.forEach(el=>{
      el.style.flex=`0 0 ${cardWidth}px`;
      el.style.width=`${cardWidth}px`;
      el.style.maxWidth=`${cardWidth}px`;
    });
    return {items,itemCount:items.length,visible,step:cardWidth+gap};
  }

  function clearPending(track){
    pendingSnaps.forEach(fn=>{if(track)track.removeEventListener("transitionend",fn)});
    pendingTimers.forEach(id=>clearTimeout(id));
    pendingTimers.clear();
  }

  function afterTransform(track,fn){
    let done=false;
    let tid=null;
    const finish=event=>{
      if(done)return;
      if(event&&event.propertyName!=="transform")return;
      if(event&&event.target!==track)return;
      done=true;
      track.removeEventListener("transitionend",finish);
      pendingSnaps.delete(finish);
      if(tid!=null){clearTimeout(tid);pendingTimers.delete(tid)}
      fn();
    };
    pendingSnaps.add(finish);
    track.addEventListener("transitionend",finish);
    tid=setTimeout(()=>finish(),duration+150);
    pendingTimers.add(tid);
  }

  function drawRow(row){
    const track=row.querySelector(".home-featured-track");
    if(!track)return;
    clearPending(track);
    const sized=sizeCards(row,track);
    const dir=row.dataset.direction||featuredRowDirection(row.dataset.featuredRow);
    const canPlay=featuredRowShouldAutoplay(sized.itemCount,sized.visible,{
      reducedMotion,hidden:document.hidden,autoPlayEnabled:true,mobile:isMobile(),mobileAutoPlayEnabled:false
    });
    row.dataset.autoplay=canPlay?"1":"0";
    if(isMobile()){
      states.set(row,{track,dir,itemCount:sized.itemCount,step:0,offset:0,canPlay:false,busy:false});
      track.style.transition="";
      track.style.transform="";
      return;
    }
    states.set(row,{track,dir,itemCount:sized.itemCount,step:sized.step,offset:0,canPlay,busy:false});
    apply(track,0,false);
  }

  function draw(){rowEls.forEach(drawRow)}

  function tick(){
    if(interactionPaused()||document.hidden||reducedMotion||isMobile())return;
    rowEls.forEach(row=>{
      const st=states.get(row);
      if(!st||!st.canPlay||!st.step||st.busy)return;
      const items=rowCards(st.track);
      if(items.length<2)return;
      st.busy=true;
      if(st.dir==="rtl"){
        st.offset=-st.step;
        apply(st.track,-st.step,true);
        afterTransform(st.track,()=>{
          const first=st.track.querySelector(".home-feature-card");
          if(first)st.track.appendChild(first);
          st.offset=0;
          apply(st.track,0,false);
          st.busy=false;
        });
      }else{
        const last=st.track.querySelector(".home-feature-card:last-child");
        if(last)st.track.insertBefore(last,st.track.firstChild);
        st.offset=-st.step;
        apply(st.track,-st.step,false);
        st.offset=0;
        apply(st.track,0,true);
        afterTransform(st.track,()=>{
          st.offset=0;
          st.busy=false;
        });
      }
    });
  }

  function stop(){if(timer){clearInterval(timer);timer=null}}
  function start(){
    stop();
    if(interactionPaused()||isMobile()||reducedMotion||document.hidden)return;
    if(!rowEls.some(row=>states.get(row)?.canPlay))return;
    timer=setInterval(tick,delay);
  }
  function onEnter(){hoverPaused=true;stop()}
  function onLeave(){hoverPaused=false;if(!focusPaused)start()}
  function onFocusIn(){focusPaused=true;stop()}
  function onFocusOut(event){
    if(section.contains(event.relatedTarget))return;
    focusPaused=false;
    if(!hoverPaused)start();
  }
  function onVis(){if(document.hidden)stop();else start()}
  function onMotion(event){reducedMotion=event.matches;draw();if(reducedMotion)stop();else start()}
  function onResize(){draw();start()}

  draw();
  section.addEventListener("mouseenter",onEnter);
  section.addEventListener("mouseleave",onLeave);
  section.addEventListener("focusin",onFocusIn);
  section.addEventListener("focusout",onFocusOut);
  document.addEventListener("visibilitychange",onVis);
  motionMq?.addEventListener?.("change",onMotion);
  window.addEventListener("resize",onResize);
  start();
  host._featuredMarqueeCleanup=()=>{
    stop();
    pendingSnaps.forEach(fn=>{
      rowEls.forEach(row=>{
        const track=row.querySelector(".home-featured-track");
        if(track)track.removeEventListener("transitionend",fn);
      });
    });
    pendingSnaps.clear();
    pendingTimers.forEach(id=>clearTimeout(id));
    pendingTimers.clear();
    section.removeEventListener("mouseenter",onEnter);
    section.removeEventListener("mouseleave",onLeave);
    section.removeEventListener("focusin",onFocusIn);
    section.removeEventListener("focusout",onFocusOut);
    document.removeEventListener("visibilitychange",onVis);
    motionMq?.removeEventListener?.("change",onMotion);
    window.removeEventListener("resize",onResize);
  };
}

function homeCarouselCard(b,i=0){
  const loading=i<4?"eager":"lazy";
  const fetchpriority=i<2?"high":"";
  const id=escapeAttr(b.id),href=escapeAttr(safeHref(b.href)),title=escapeHtml(b.title||"كىتاب");
  const authorName=storefrontAuthor(b);
  const isGroup=b.catalogKind==="group"&&b.groupId;
  const state=isGroup?"":stockStateClass(b);
  const titleHtml=isGroup?seriesTitleMarkup(b,"div","home-carousel-title"):`<div class="home-carousel-title">${title}</div>`;
  const authorHtml=authorName?`<div class="home-carousel-author">${escapeHtml(authorName)}</div>`:"";
  const bottom=isGroup
    ?`<span class="home-carousel-price">${seriesPriceMarkup(b)}</span><a class="home-carousel-cart" href="${href}">${SERIES_CARD_DETAIL}</a>`
    :`<span class="home-carousel-price">${money(b.price)}</span>${cartButton(b,"سېۋەتكە","home-carousel-cart add-to-cart")}`;
  return `<article class="home-carousel-card${state?" "+state:""}">
      ${isGroup?"":`<button type="button" class="home-carousel-fav favorite-button mini-heart" data-fav-id="${id}" aria-label="ياقتۇرۇش"></button>`}
      <a href="${href}" class="home-carousel-link">
        <div class="home-carousel-cover${state?" "+state:""}">${wrapCoverHtml(b,coverImgHtml(b,{width:320,height:460,loading,fetchpriority}))}</div>
      </a>
      <div class="home-carousel-info">
        <a href="${href}" class="home-carousel-meta-link">${titleHtml}${authorHtml}</a>
        ${isGroup?"":stockBadge(b)}
        <div class="home-carousel-bottom">${bottom}</div>
      </div>
    </article>`;
}
async function setupHomeCarousel(){
  const host=document.querySelector("#homeCarouselTrack");
  const viewport=document.querySelector("#homeCarouselViewport");
  const dotsHost=document.querySelector("#homeCarouselDots");
  const tabs=[...document.querySelectorAll("[data-carousel-mode]")];
  if(!host||!viewport||!dotsHost)return;
  const hasSales=SHOW_BEST_SELLERS&&(await countPositiveSales())>0;
  applyBestsellerHonesty(hasSales);
  if(viewport.dataset.kutadguCarouselReady==="1")return;
  viewport.dataset.kutadguCarouselReady="1";
  const carouselModeFlags={recommended:"recommendations",bestseller:"bestSellers",newest:"newArrivals"};
  const enabledModes=["recommended","bestseller","newest"].filter(item=>{
    if(!featureEnabled(carouselModeFlags[item]))return false;
    if(item==="bestseller"&&!hasSales)return false;
    return true;
  });
  tabs.forEach(button=>{
    const tabMode=button.dataset.carouselMode;
    button.hidden=!enabledModes.includes(tabMode);
  });
  if(!enabledModes.length){viewport.closest("section")?.setAttribute("hidden","");return}

  const carousel={
    desktopCardsPerRow:4,desktopRows:1,tabletVisibleCards:4,
    autoplayDelay:5000,animationDuration:800,staggerDelay:90,
    autoPlayEnabled:true,mobileAutoPlayEnabled:false,
    ...(appConfig().carousel||{})
  };
  let reducedMotion=window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches===true;
  const gap=10;
  let mode=enabledModes[0],list=[],index=0,timer=null,touchX=null,dualLayout=false;
  let modeRequestId=0,modeController=null;
  const modeCache=new Map();
  host.style.setProperty("--carousel-duration",`${Number(carousel.animationDuration)||600}ms`);
  host.style.setProperty("--carousel-stagger",`${Number(carousel.staggerDelay)||90}ms`);
  viewport.tabIndex=0;
  viewport.setAttribute("role","region");
  viewport.setAttribute("aria-roledescription","carousel");
  viewport.setAttribute("aria-label","كىتاب تاللانمىلىرى");

  function modeState(currentMode,offset=0){
    catalogQueryState.carousel={
      ...QUERY_DEFAULTS,offset,pageSize:8,
      sort:currentMode==="bestseller"?"bestseller":currentMode==="recommended"?"recommended":"new",
      newOnly:currentMode==="newest",recommended:currentMode==="recommended",bestseller:currentMode==="bestseller",
      allowZeroSales:false
    };
    return catalogQueryState.carousel;
  }
  async function loadMode(currentMode,append=false,options={}){
    const existing=modeCache.get(currentMode)||{items:[],hasMore:true,total:0};
    if(append&&(!existing.hasMore||existing.items.length>=24))return existing;
    const token=++modeRequestId;modeController?.abort();modeController=new AbortController();
    let result=await queryCatalog(modeState(currentMode,append?existing.items.length:0),{signal:modeController.signal,forceRecovery:options.forceRecovery===true});
    if(token!==modeRequestId)throw new DOMException("Stale carousel query","AbortError");
    const merged=append?[...existing.items]:[];
    const known=new Set(merged.map(book=>book.id));
    homepageVisibleBooks(result).forEach(book=>{if(!known.has(book.id)){known.add(book.id);merged.push(book)}});
    const value={items:merged,hasMore:result.hasMore&&merged.length<24,total:result.total,settled:true};
    modeCache.set(currentMode,value);
    return value;
  }
  function card(b,i=0){
    return homeCarouselCard(b,i);
  }
  const isDual=()=>window.innerWidth>1100&&Number(carousel.desktopRows)>1;
  dualLayout=isDual();
  const visibleCount=()=>carouselVisibleCount(window.innerWidth,carousel);
  const rowLength=()=>Math.ceil(list.length/Math.max(1,Number(carousel.desktopRows)||1));
  const maxIndex=()=>Math.max(0,(isDual()?rowLength()-(Number(carousel.desktopCardsPerRow)||4):list.length-visibleCount()));
  let loopPad=0,snapping=false;

  function renderDots(){
    const count=maxIndex()+1;
    dotsHost.innerHTML=Array.from({length:count},(_,i)=>`<button type="button" class="home-carousel-dot${i===index?' is-active':''}" data-carousel-dot="${i}" aria-label="${i+1}-كۆرۈنۈش"></button>`).join("");
    dotsHost.querySelectorAll("[data-carousel-dot]").forEach(button=>button.onclick=()=>{index=Number(button.dataset.carouselDot)||0;move();restart()});
  }
  function trackIndex(){return(isDual()?0:loopPad)+index}
  function move(animate=true){
    if(isDual())index=Math.max(0,Math.min(index,maxIndex()));
    const first=host.querySelector(".home-carousel-card");if(!first)return;
    const lane=isDual()?first.closest(".home-carousel-row"):host;
    const laneStyle=window.getComputedStyle(lane);
    const renderedGap=parseFloat(laneStyle.columnGap||laneStyle.gap)||gap;
    const step=first.getBoundingClientRect().width+renderedGap;
    const enableAnim=animate!==false&&!reducedMotion&&!snapping;
    if(isDual()){
      host.style.transform="";
      host.querySelectorAll(".home-carousel-row").forEach(row=>{
        row.style.transition=enableAnim?"":"none";
        row.style.transform=`translateX(${index*step}px)`;
      });
    }else{
      host.style.transition=enableAnim?"":"none";
      host.style.transform=`translateX(${trackIndex()*step}px)`;
      if(!enableAnim){void host.offsetWidth;host.style.transition=""}
    }
    const n=Math.max(list.length,1);
    const wrapped=((index%n)+n)%n;
    const dotIndex=Math.max(0,Math.min(wrapped,maxIndex()));
    dotsHost.querySelectorAll(".home-carousel-dot").forEach((dot,i)=>dot.classList.toggle("is-active",i===dotIndex));
  }
  function draw(rotate=false){
    const vis=visibleCount();
    const canRotate=rotate&&mode==="recommended"&&list.length>8;
    index=canRotate?(new Date().getDate()%Math.min(3,maxIndex()+1)):0;
    host.style.transform="translateX(0)";
    host.classList.toggle("is-dual-row",isDual());host.classList.toggle("is-single-row",!isDual());
    const fadeFromSkel=!!host.querySelector(".home-carousel-card.is-skeleton");
    if(isDual()){
      loopPad=0;
      const midpoint=Math.ceil(list.length/2),top=list.slice(0,midpoint),bottom=list.slice(midpoint);
      host.innerHTML=`<div class="home-carousel-row">${top.map((b,i)=>card(b,i)).join("")}</div><div class="home-carousel-row">${bottom.map((b,i)=>card(b,i+top.length)).join("")}</div>`;
    }else{
      const loop=list.length>vis;
      const lead=loop?list.slice(-vis):[];
      const tail=loop?list.slice(0,vis):[];
      loopPad=lead.length;
      host.innerHTML=[...lead,...list,...tail].map((b,i)=>card(b,i)).join("");
    }
    bindDynamicActions(host);renderFavButtons();renderDots();move(false);
    host.removeAttribute("aria-busy");
    if(fadeFromSkel)host.classList.add("home-catalog-fade");
  }
  function invalidateCarouselRequests(){
    modeRequestId+=1;
    if(modeController){
      modeController.abort();
      modeController=null;
    }
  }
  async function setMode(nextMode,options={}){
    invalidateCarouselRequests();
    mode=enabledModes.includes(nextMode)?nextMode:(enabledModes[0]||nextMode);
    tabs.forEach(button=>{const active=button.dataset.carouselMode===mode;button.classList.toggle("is-active",active);button.setAttribute("aria-selected",active?"true":"false")});
    const requestedMode=mode;
    if(!host.querySelector(".home-carousel-card.is-skeleton"))host.innerHTML=homeCarouselSkeletonMarkup(4);
    host.setAttribute("aria-busy","true");
    try{
      const loaded=(!options.forceRecovery&&modeCache.get(requestedMode))||await loadMode(requestedMode,false,options);
      if(mode!==requestedMode)return;
      list=loaded.items;
      if(!list.length){
        stop();
        dotsHost.innerHTML="";
        host.removeAttribute("aria-busy");
        host.innerHTML='<div class="empty-state shop-section-empty">بۇ بۆلۈمگە تېخى كىتاب تاللانمىدى.</div>';
        return;
      }
      draw(true);restart();
    }catch(error){
      if(error?.name==="AbortError"||mode!==requestedMode)return;
      const kept=modeCache.get(requestedMode);
      if(kept&&kept.settled){
        list=kept.items||[];
        if(!list.length){
          stop();
          dotsHost.innerHTML="";
          host.removeAttribute("aria-busy");
          host.innerHTML='<div class="empty-state shop-section-empty" data-catalog-state="empty">بۇ بۆلۈمگە تېخى كىتاب تاللانمىدى.</div>';
          return;
        }
        draw(true);restart();
        return;
      }
      console.error("Homepage carousel query failed.",error);
      stop();
      dotsHost.innerHTML="";
      host.removeAttribute("aria-busy");
      host.innerHTML='<div class="catalog-error-state" role="alert"><p>كىتابلارنى يۈكلەش ۋاقىتلىق مۇمكىن بولمىدى.</p><button type="button" class="catalog-retry-btn" data-carousel-retry="1">قايتا سىناش</button></div>';
    }
  }
  async function next(){
    if(!list.length)return;
    const vis=visibleCount();
    const requestedMode=mode;
    const generation=modeRequestId;
    const cached=modeCache.get(requestedMode);
    let appliedGeneration=generation;
    if(!isDual()&&index>=list.length-vis&&cached?.hasMore&&cached.items.length<24){
      try{
        const keep=index;
        const loaded=await loadMode(requestedMode,true);
        if(mode!==requestedMode||modeRequestId!==generation+1)return;
        list=loaded.items;draw();index=Math.min(keep,Math.max(0,list.length-1));move(false);
        appliedGeneration=generation+1;
      }catch(error){
        if(mode!==requestedMode||modeRequestId!==generation+1)return;
        if(error?.name!=="AbortError")console.warn("More carousel books could not be loaded.",error);
        appliedGeneration=generation+1;
      }
    }
    if(mode!==requestedMode||modeRequestId!==appliedGeneration)return;
    if(isDual()){index=index>=maxIndex()?0:index+1;move(true);return}
    if(list.length<=vis){index=0;move(true);return}
    index+=1;move(true);
  }
  function prev(){
    if(!list.length)return;
    if(isDual()){index=index<=0?maxIndex():index-1;move(true);return}
    if(list.length<=visibleCount()){index=0;move(true);return}
    index-=1;move(true);
  }
  function stop(){if(timer){clearInterval(timer);timer=null}}
  function start(){
    stop();
    if(!featureEnabled("autoCarousel"))return;
    if(!carouselShouldAutoplay(list.length,visibleCount(),{
      reducedMotion,hidden:document.hidden,autoPlayEnabled:carousel.autoPlayEnabled,
      mobile:window.innerWidth<=700,mobileAutoPlayEnabled:carousel.mobileAutoPlayEnabled
    }))return;
    timer=setInterval(()=>{next()},Math.max(5000,Number(carousel.autoplayDelay)||5000));
  }
  function restart(){start()}
  function settleLoop(){
    if(isDual()||list.length<=visibleCount())return;
    if(index>=list.length){snapping=true;index=0;move(false);snapping=false}
    else if(index<0){snapping=true;index=list.length-1;move(false);snapping=false}
  }

  let userPickedMode=false;
  async function resolveInitialMode(){
    const itemCounts={};
    for(const candidate of enabledModes){
      try{
        const loaded=modeCache.get(candidate)||await loadMode(candidate,false);
        itemCounts[candidate]=loaded.items.length;
        if(loaded.items.length)break;
      }catch(error){
        if(error?.name==="AbortError"){
          if(userPickedMode)return mode;
          continue;
        }
        console.warn("Homepage carousel mode probe failed.",candidate,error);
        itemCounts[candidate]=0;
      }
    }
    return firstPopulatedCarouselMode(enabledModes,itemCounts);
  }
  tabs.forEach(button=>button.addEventListener("click",()=>{userPickedMode=true;setMode(button.dataset.carouselMode)}));
  host.addEventListener("click",event=>{
    const catalogRetry=event.target.closest&&event.target.closest("[data-carousel-retry]");
    if(catalogRetry){event.preventDefault();void setMode(mode,{forceRecovery:true});return}
  });
  document.querySelector("#carouselNext")?.addEventListener("click",()=>{next();restart()});
  document.querySelector("#carouselPrev")?.addEventListener("click",()=>{prev();restart()});
  const carouselRoot=viewport.closest("#newBooksCarousel")||viewport;
  carouselRoot.addEventListener("mouseenter",stop);
  carouselRoot.addEventListener("mouseleave",start);
  viewport.addEventListener("focusin",stop);viewport.addEventListener("focusout",start);
  host.addEventListener("transitionend",event=>{if(event.target===host&&event.propertyName==="transform")settleLoop()});
  viewport.addEventListener("touchstart",event=>{
    if(window.innerWidth<=768)return;
    touchX=event.touches[0]?.clientX??null;stop();
  },{passive:true});
  viewport.addEventListener("touchend",event=>{
    if(window.innerWidth<=768||touchX===null)return;
    const end=event.changedTouches[0]?.clientX??touchX,delta=end-touchX;
    touchX=null;if(Math.abs(delta)>38)(delta<0?next:prev)();restart();
  },{passive:true});
  viewport.addEventListener("keydown",event=>{if(event.key==="ArrowLeft"){event.preventDefault();next();restart()}else if(event.key==="ArrowRight"){event.preventDefault();prev();restart()}});
  document.addEventListener("visibilitychange",()=>document.hidden?stop():start());
  window.matchMedia?.("(prefers-reduced-motion: reduce)")?.addEventListener?.("change",event=>{reducedMotion=event.matches;if(reducedMotion)stop();else restart()});
  window.addEventListener("resize",()=>{const changed=dualLayout!==isDual();dualLayout=isDual();if(changed)draw();else{if(isDual())index=Math.min(index,maxIndex());renderDots();move(false)}restart()});
  let settleFlight=0;
  async function settleInitialSelection(){
    if(userPickedMode)return;
    const flight=++settleFlight;
    const initial=await resolveInitialMode();
    if(!userPickedMode&&flight===settleFlight)setMode(initial);
  }
  settleInitialSelection();
}

function loadMemberSystem(){
  if(window.KutadguMember)return;
  if(document.querySelector('script[data-kutadgu-member-script],script[src*="member.js"]'))return;
  const script=document.createElement("script");
        script.src="/member.js?v=39";script.async=false;script.dataset.kutadguMemberScript="1";
  (document.body||document.documentElement).appendChild(script);
}
function refreshAfterMemberSync(){
  replayPendingShopIntents();
  if(isPreviewShopDebug()){
    const owner=readShopOwner();
    const uid=currentShopUserId();
    let raw=0;
    try{const value=JSON.parse(localStorage.getItem(CART_KEY));raw=Array.isArray(value)?value.length:0}catch(e){}
    console.info("[kutadgu-shop-debug]",{
      event:"display",
      user:uid?String(uid).slice(-4):"(empty)",
      owner:owner?(/^[0-9a-f-]{36}$/i.test(owner)?String(owner).slice(-4):owner):"(empty)",
      localCartRaw:raw,
      localCartDisplay:cart().length,
      allowDisplay:shopOwnerAllowsLocalDisplay()
    });
  }
  updateBadge();renderFavButtons();
  if(document.querySelector("#cartItems"))cartPage();
  if(document.querySelector("#favoritesList")){
    const ids=favs().map(String).filter(Boolean);
    const draw=()=>renderFavoritesPage();
    if(ids.length)Promise.resolve(hydrateBooksByIds(ids)).then(draw,draw);
    else draw();
  }
  if(document.querySelector("#myBooksApp"))renderMyBooks();
  loadMemberProfileIntoCheckout();
}
function loadAssetScript(src,id){
  if(document.getElementById(id))return Promise.resolve();
  return new Promise((resolve,reject)=>{
    const script=document.createElement("script");script.id=id;script.src=storefrontAssetPath(src);script.defer=true;
    script.onload=resolve;script.onerror=()=>reject(new Error(`${src} could not be loaded`));
    document.head.appendChild(script);
  });
}
function whenPublicHeaderScript(){
  if(window.KutadguPublicHeader&&typeof window.KutadguPublicHeader.ensure==="function")return Promise.resolve();
  const existing=document.querySelector("script[src*='public-header.js']");
  if(!existing)return loadAssetScript("/public-header.js?v=7","kutadguPublicHeaderScript");
  return new Promise(resolve=>{
    let settled=false;
    const done=()=>{
      if(settled)return;
      settled=true;
      resolve();
    };
    existing.addEventListener("load",done,{once:true});
    existing.addEventListener("error",done,{once:true});
  });
}
function loadPublicHeader(){
  // Pages with the redesigned header (header.kt-header) keep their own markup: no legacy header is injected.
  if(document.querySelector("#cartItems,#favoritesList,#myBooksApp,header.kt-header"))return Promise.resolve();
  return whenPublicHeaderScript().then(()=>{
    if(window.KutadguPublicHeader&&typeof window.KutadguPublicHeader.ensure==="function")window.KutadguPublicHeader.ensure();
  }).catch(error=>console.warn(error));
}
function trackAppConfig(work){
  const tracked=Promise.resolve(work).then(()=>{appConfigState="ready"},error=>{
    console.warn(error);
    appConfigState="failed";
  }).then(()=>{
    /* Pages that gate purchases (kt-book.js) listen for this; shop.js keeps the rules. */
    try{document.dispatchEvent(new CustomEvent("kutadgu-app-config-state",{detail:{state:appConfigState}}))}catch(e){}
  });
  tracked.then(()=>{
    if(!detailBootReady||!isBookDetailDocument())return;
    if(pageBookAuthority!=="ready"&&pageBookAuthority!=="idle")return;
    decorateDetail();
  });
  return tracked;
}
/* Re-fetch app-config.js once after a failed or stalled load. */
function retryAppConfig(){
  const stale=document.getElementById("kutadguAppConfigScript");
  if(stale)stale.remove();
  appConfigState="pending";
  return trackAppConfig(loadAssetScript("/app-config.js?v=6","kutadguAppConfigScript"));
}
function ensureCoverSystemCss(){
  let el=document.querySelector("link[data-kutadgu-covers]");
  if(!el){
    el=document.createElement("link");
    el.rel="stylesheet";
    el.href="/covers.css?v=3";
    el.dataset.kutadguCovers="1";
  }
  document.head.appendChild(el);
  ensureStage4b2HomepageDiscoveryCss();
}
function ensureStage4b2HomepageDiscoveryCss(){
  let el=document.querySelector("link[data-kutadgu-stage4b2-homepage-discovery]");
  if(!el){
    el=document.createElement("link");
    el.rel="stylesheet";
    el.href="/stage4b2-homepage-discovery.css?v=1";
    el.dataset.kutadguStage4b2HomepageDiscovery="1";
  }
  document.head.appendChild(el);
  if(!document.querySelector("#cartItems"))ensurePremiumCartRowAlignmentCss();
}
function ensurePremiumCartRowAlignmentCss(){
  let el=document.querySelector("link[data-kutadgu-premium-cart-row-alignment]");
  if(!el){
    el=document.createElement("link");
    el.rel="stylesheet";
    el.href="/premium-cart-row-alignment-safety.css?v=1";
    el.dataset.kutadguPremiumCartRowAlignment="1";
  }
  document.head.appendChild(el);
  ensurePublicBookCardRowAlignmentCss();
}
function ensurePublicBookCardRowAlignmentCss(){
  let el=document.querySelector("link[data-kutadgu-public-book-card-row-alignment]");
  if(!el){
    el=document.createElement("link");
    el.rel="stylesheet";
    el.href="/public-book-card-row-alignment-safety.css?v=1";
    el.dataset.kutadguPublicBookCardRowAlignment="1";
  }
  document.head.appendChild(el);
  ensureStorefrontCards1aPolishCss();
}
function ensureStorefrontCards1aPolishCss(){
  let el=document.querySelector("link[data-kutadgu-storefront-cards-1a]");
  if(!el){
    el=document.createElement("link");
    el.rel="stylesheet";
    el.href="/storefront-cards-1a-polish.css?v=5";
    el.setAttribute("data-kutadgu-storefront-cards-1a","1");
  }
  document.head.appendChild(el);
  ensureStorefrontCoverPresentationCss();
}
function ensureStorefrontCoverPresentationCss(){
  let el=document.querySelector("link[data-kutadgu-cover-presentation]");
  if(!el){
    el=document.createElement("link");
    el.rel="stylesheet";
    el.href="/storefront-cover-presentation.css?v=2";
    el.setAttribute("data-kutadgu-cover-presentation","1");
  }
  document.head.appendChild(el);
}
function ensureDiscoveryCoverSpaceCss(){
  let el=document.querySelector("link[data-kutadgu-discovery-cover-space]");
  if(!el){
    el=document.createElement("link");
    el.rel="stylesheet";
    el.href="/discovery-cover-space.css?v=1";
    el.setAttribute("data-kutadgu-discovery-cover-space","1");
  }
  document.head.appendChild(el);
}
function ensureCompactFilterCss(){
  if(document.getElementById("categoryFilterCritical"))return;
  const style=document.createElement("style");
  style.id="categoryFilterCritical";
  style.textContent=".advanced-search-filters,.catalog-filter-extra{display:none}.advanced-search-panel.is-open .advanced-search-filters,.catalog-filter-bar.is-open .catalog-filter-extra{display:grid}";
  document.head.appendChild(style);
}
function loadPremiumUX(){
  ensureCompactFilterCss();
  if(document.querySelector("#cartItems,#favoritesList,#myBooksApp"))return Promise.resolve();
  if(!document.querySelector('link[data-kutadgu-premium-ux]')){
    const link=document.createElement("link");link.rel="stylesheet";link.href="/premium-ux.css?v=11";link.dataset.kutadguPremiumUx="1";document.head.appendChild(link);
  }
  ensureCoverSystemCss();
  ensureStage4b2HomepageDiscoveryCss();
  ensurePremiumCartRowAlignmentCss();
  ensurePublicBookCardRowAlignmentCss();
  ensureDiscoveryCoverSpaceCss();
  return loadAssetScript("/kutadgu-book-categories.js?v=2","kutadguBookCategoriesScript").then(()=>{
    const directory=window.KutadguBookCategories;
    const boot=directory&&directory.boot?directory.boot():null;
    return loadAssetScript("/kutadgu-category-nav.js?v=6","kutadguCategoryNavScript").then(()=>boot);
  }).then(()=>loadAssetScript("/premium-ux.js?v=26","kutadguPremiumUxScript"));
}
let staticShellReady=false;
function initStaticShell(){
  if(staticShellReady)return;
  staticShellReady=true;
  ensureCoverSystemCss();
  if(window.KutadguPublicHeader&&typeof window.KutadguPublicHeader.ensure==="function")window.KutadguPublicHeader.ensure();
  injectFloat();
  paintListingBootState();
  if(!liveListingWaiting()){
    applyStaticCoverFallbacks();
    syncStaticCards();
  }
  decorateCards();
  searchEnhance();
  renderHomeSections();
  renderMyBooks();
  renderFavoritesPage();
  renderContactSection();
  renderSiteFooter();
  paintCartBootState();
  setupCheckout();
  bindShopMemberListeners();
}
function bindShopMemberListeners(){
  if(document.documentElement.dataset.kutadguShopListeners==="1")return;
  document.documentElement.dataset.kutadguShopListeners="1";
  document.addEventListener("kutadgu-member-state-synced",refreshAfterMemberSync);
  document.addEventListener("kutadgu-member-change",(event)=>{
    noteMemberIdentity(event);
    noteCartShareIdentity();
    replayPendingShopIntents();
    loadMemberProfileIntoCheckout();
    refreshAfterMemberSync();
  });
  document.addEventListener("kutadgu:catalog-ready",replayPendingShopIntents);
  window.addEventListener("resize",()=>{ensureDesktopShopNav();updateBadge()});
  window.addEventListener("pageshow",()=>{if(isStorefrontHomepage())applyHomepageDocumentTitle()});
}
function init(){
  if(maybeRedirectLegacyBookUrl())return;
  initStaticShell();
  if(isStorefrontHomepage())applyHomepageDocumentTitle();
  applyDetailCoverFallback();
  decorateDetail();
  setupCatalogFilters();
  setupHomeCarousel();
  if(SHOW_BEST_SELLERS)countPositiveSales().then(n=>applyBestsellerHonesty(n>0));
  // Refresh catalog-backed views after remote availability is known.
  // Selector/contact/checkout shells are already built by initStaticShell().
  renderHomeFeaturedBooks();
  renderMyBooks();
  renderFavoritesPage();
  cartPage();
  if(!liveListingWaiting())syncStaticCards();
  bindShopMemberListeners();
  loadMemberSystem();
  scheduleSharedCartImport();
  noteCartShareIdentity();
}
let bootStarted=false;
async function boot(){
  if(bootStarted)return;
  bootStarted=true;
  if(document.body&&document.body.hasAttribute("data-shop-bridge")){
    /* Shelf bridge (homepage, catalog): cart and favorite APIs only, no legacy chrome or homepage renderers. */
    await settleBoot(loadRemoteCatalog());
    try{updateBadge()}catch(error){console.warn(error)}
    /* An add or favorite made while the session is still booting is queued; replay it once the member state settles. */
    document.addEventListener("kutadgu-member-change",()=>replayPendingShopIntents());
    document.addEventListener("kutadgu-member-state-synced",()=>replayPendingShopIntents());
    document.addEventListener("kutadgu:catalog-ready",replayPendingShopIntents);
    document.dispatchEvent(new CustomEvent("kutadgu:shop-bridge-ready"));
    showSetCartOnBridge().catch(error=>console.warn(error));
    return;
  }
  ensureBookViewCounts();
  if(maybeRedirectLegacyBookUrl())return;
  const publicHeaderReady=loadPublicHeader();
  const configWork=trackAppConfig(loadAssetScript("/app-config.js?v=6","kutadguAppConfigScript"));
  await settleBoot(configWork);
  await settleBoot(loadAssetScript("/kutadgu-volume-groups.js?v=2","kutadguVolumeGroupsScript"));
  await settleBoot(loadAssetScript("/kutadgu-series-routes.js?v=1","kutadguSeriesRoutesScript"));
  await settleBoot(loadAssetScript("/kutadgu-volume-storefront.js?v=7","kutadguVolumeStorefrontScript"));
  if(volumeStorefront())await settleBoot(volumeStorefront().loadRoutes());
  await settleBoot(publicHeaderReady);
  initStaticShell();
  loadMemberSystem();
  const catalogProbe=loadRemoteCatalog();
  catalogProbe.catch(()=>{});
  await hydratePageBook();
  const savedWork=(async()=>{
    const savedIds=[...cart().map(item=>item.id),...favs(),...get(REC_KEY,[])];
    await hydrateBooksByIds(savedIds);
    migratePersistedBookIds();
    await hydrateBooksByIds([...cart().map(item=>item.id),...favs()]);
    migratePersistedBookIds();
    if(document.querySelector("#cartItems"))cartPage();
    if(document.querySelector("#favoritesList"))renderFavoritesPage();
  })();
  if(!isBookDetailDocument())await settleBoot(savedWork);
  else savedWork.then(()=>refreshDetailRecent());
  detailBootReady=true;
  markCatalogBootSettled();
  window.KUTADGU_LIVE_CATALOG=C;
  init();
  document.dispatchEvent(new CustomEvent("kutadgu:catalog-ready",{detail:{count:C.length}}));
  if(isBookDetailDocument())await settleBoot(savedWork);
  try{await loadPremiumUX()}catch(error){console.warn(error)}
  if(document.querySelector("#cartItems,#favoritesList,#myBooksApp"))return;
  ensureCoverSystemCss();
  ensureStage4b2HomepageDiscoveryCss();
  ensurePremiumCartRowAlignmentCss();
  ensurePublicBookCardRowAlignmentCss();
}
if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",boot,{once:true});else boot();
window.kutadguShop={showBestSellers:SHOW_BEST_SELLERS,configState:()=>appConfigState,featureEnabled,retryAppConfig,usesSearchRelevance,searchRankKey,updateBadge,add,remove,toggleFav,cart,cartHas,isSetOnly:setOnlyInfo,isSetOnlyGroup,setOnlyNote,addWholeSet,setOnlyReady:()=>setOnlyReady,setBookCount:()=>setCartPhysicalQty(),cartLines,setCartState,setCartLines,addCompleteSet,removeCompleteSet,changeCompleteSetQty,hydrateSetCartGroups,primeVolumeCart,retryVolumeCartReads,favorites:()=>[...favs()],favHas,find,canonicalId,hydrateBooksByIds,shareBook,buildOrderText,showOrderPreview,copyOrder,shareOrder,orderWithWhatsApp,whatsappOrderUrl,getCatalog:()=>[...C],queryCatalog,getQueryState:()=>JSON.parse(JSON.stringify(catalogQueryState)),trackEvent,migratePersistedBookIds,renderBookGallery,normalizeGalleryImages,isStorefrontVisible,requiresRemoteProductAuthority,isUnauthorizedStaticDemoId,refreshStorefrontVisibility,applyBestsellerHonesty,countPositiveSales,storefrontAuthor,storefrontIsbn,isPlaceholderAuthor,aliasMap,HOMEPAGE_DOCUMENT_TITLE,isStorefrontHomepage,isBookDetailDocument,applyHomepageDocumentTitle,miniCard,homeFeatureCard,bookCardMarkup,favoriteCard,openCoverLightbox,coverSrc,coverImgHtml,isSampleDemoCover,isRetryableCoverUrl,handleCoverError,handleCoverLoad,assignCoverImage,getCoverRetryDebug,escapeHtml,escapeAttr,safeHref,isSafeCoverUrl,setDynamicMeta,colorPrintDetailValue,normalizeCatalogBook,cartHydrationPending,CART_DISPLAY_KEY,SET_CART_KEY,shopOwnerAllowsLocalDisplay,peekPersistedShopUserId,currentShopUserId,identityBootstrapPending,alignCartDisplayAfterMemberSync,migrateCartDisplaySnapshots,detailRecommendations,paintDetailDescription,storefrontCategoryHref,storefrontAppHref,DETAIL_RELATED_PAGE_SIZE,detailRelatedQueryInput,detailRelatedShouldQuery,COVER_RETRY_MAX,COVER_RETRY_DELAYS,COVER_RETRY_CONCURRENCY,stockInfo,isStockEnforcementEnabled,clampCartQuantitiesToStock,stockBadge,stockStateClass,wrapCoverHtml,applyCoverStockState,syncStaticCards,recoverOrphanedOwnerForGuestWrite,canRecoverOrphanedOwnerForGuestWrite,recoverStaleOwnerForGuestWrite,makeOrderId,toast,shareCartLink,cartShareVisible,noteCartShareIdentity,noteCartShareAuth,noteCartShareSignOut,ADABIYAT_HUB_SUBS,ADABIYAT_HUB_SOURCES,normalizeAdabiyatSub,adabiyatListingQuery,renderHomeFeaturedBooks,seriesCardLabel,seriesPriceText,seriesPartCount,homeCarouselCard};
})();

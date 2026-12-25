/*
  قۇتادغۇبىلىك كىتابخانىسى — Supabase public config
  پەقەت PUBLIC Project URL ۋە PUBLIC Publishable key ئىشلىتىلىدۇ.
*/
window.KUTADGU_SITE_ORIGIN = "https://www.kutadgubilik.com";

/* Phase 2 storefront gate. Default MUST be true after Stage 83.
   Prepared orders still do not reserve stock; Admin commit deducts. */
window.KUTADGU_STOCK_ENFORCEMENT = true;

window.kutadguIsProductionAuthHost = function(host){
  const h=String(host||"").toLowerCase();
  return h==="www.kutadgubilik.com"||h==="kutadgubilik.com";
};

window.kutadguAuthCallbackOrigin = function(){
  const canonical="https://www.kutadgubilik.com";
  try{
    const host=String(location.hostname||"");
    const origin=String(location.origin||"").replace(/\/+$/,"");
    if(window.kutadguIsProductionAuthHost(host))return canonical;
    if(origin && origin!=="null")return origin;
    return canonical;
  }catch(error){
    return canonical;
  }
};

window.kutadguGoogleAccountRedirectTo = function(){
  return String(window.kutadguAuthCallbackOrigin()).replace(/\/+$/,"")+"/account.html";
};

window.kutadguPasswordResetRedirectTo = function(next){
  const origin=String(window.kutadguAuthCallbackOrigin()).replace(/\/+$/,"");
  const dest=next==="admin"?"admin":"account";
  return origin+"/reset-password.html?type=recovery&next="+encodeURIComponent(dest);
};
/* Password recovery email must NOT use {{ .ConfirmationURL }} (PKCE).
   RedirectTo is origin/reset-password.html?type=recovery&next=account|admin.
   Template CTA:
   {{ .RedirectTo }}&token_hash={{ .TokenHash }}&type=recovery */

window.kutadguAuthHashParams = function(hash){
  return new URLSearchParams(String(hash||"").replace(/^#/,""));
};

window.kutadguIsGenericOauthHash = function(hash){
  const h=window.kutadguAuthHashParams(hash);
  if(h.get("provider_token"))return true;
  const type=String(h.get("type")||"").toLowerCase();
  if(h.get("access_token") && type!=="recovery")return true;
  return false;
};

window.kutadguIsPasswordRecoveryType = function(search,hash){
  if(window.kutadguIsGenericOauthHash(hash))return false;
  const q=new URLSearchParams(search||"");
  const h=window.kutadguAuthHashParams(hash);
  const type=String(q.get("type")||h.get("type")||"").toLowerCase();
  return type==="recovery";
};

(function kutadguCanonicalizeApexAuthCallback(){
  try{
    if(location.hostname!=="kutadgubilik.com")return;
    const search=location.search||"";
    const hash=location.hash||"";
    const auth=window.kutadguIsPasswordRecoveryType(search,hash)
      ||window.kutadguIsGenericOauthHash(hash)
      ||/[?&]code=/.test(search)
      ||/[?&]token_hash=/.test(search);
    if(!auth)return;
    location.replace("https://www.kutadgubilik.com"+location.pathname+search+hash);
  }catch(error){}
})();

(function kutadguBounceRecoveryToResetPage(){
  try{
    const file=((window.KutadguRoutes?window.KutadguRoutes.pageFile(location.pathname):location.pathname.split("/").pop())||"index.html").split(/[?#]/)[0]||"index.html";
    if(file==="reset-password.html")return;
    const search=location.search||"";
    const hash=location.hash||"";
    if(window.kutadguIsGenericOauthHash(hash))return;
    if(!window.kutadguIsPasswordRecoveryType(search,hash))return;
    const dest=new URL("reset-password.html",location.href);
    new URLSearchParams(search).forEach((value,key)=>{if(key)dest.searchParams.set(key,value)});
    dest.hash=hash||"";
    location.replace(dest.pathname+dest.search+dest.hash);
  }catch(error){}
})();

window.KUTADGU_SUPABASE_CONFIG = {
  url: "https://fxlojnqwyojqjskfggmh.supabase.co",
  anonKey: "sb_publishable_lqxWeLH9m7hGbPMUfVY0pA_bdcK-PzE",
  bucket: "book-covers"
};

window.KUTADGU_MEMBER_AUTH_STORAGE_KEY = "kutadgu-member-auth-v1";
window.KUTADGU_ADMIN_AUTH_STORAGE_KEY = "kutadgu-admin-auth-v1";

window.kutadguMemberAuthStorageKey = function(){
  return String(window.KUTADGU_MEMBER_AUTH_STORAGE_KEY||"kutadgu-member-auth-v1");
};
window.kutadguAdminAuthStorageKey = function(){
  return String(window.KUTADGU_ADMIN_AUTH_STORAGE_KEY||"kutadgu-admin-auth-v1");
};
window.kutadguMemberAuthOptions = function(){
  return {detectSessionInUrl:true,persistSession:true,flowType:"pkce",storageKey:window.kutadguMemberAuthStorageKey()};
};
window.kutadguAdminAuthOptions = function(){
  return {detectSessionInUrl:false,persistSession:true,flowType:"pkce",storageKey:window.kutadguAdminAuthStorageKey()};
};
window.kutadguLegacySupabaseAuthStorageKey = function(url){
  try{
    const raw=String(url||(window.KUTADGU_SUPABASE_CONFIG&&window.KUTADGU_SUPABASE_CONFIG.url)||"").trim();
    if(!raw)return "";
    const ref=String(new URL(raw).hostname.split(".")[0]||"").trim();
    if(!ref||!/^[a-z0-9-]+$/i.test(ref))return "";
    return "sb-"+ref+"-auth-token";
  }catch(e){return ""}
};
window.kutadguPeekPersistedAuthUserId = function(storageKey){
  try{
    const key=String(storageKey||"").trim();
    if(!key)return "";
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
};
window.kutadguForgetLegacySharedAuthStorage = function(){
  const legacy=window.kutadguLegacySupabaseAuthStorageKey();
  const member=window.kutadguMemberAuthStorageKey();
  const admin=window.kutadguAdminAuthStorageKey();
  if(!legacy||legacy===member||legacy===admin)return;
  try{
    localStorage.removeItem(legacy);
    localStorage.removeItem(legacy+"-code-verifier");
  }catch(e){}
};

/*
  Live public.books capabilities for this Supabase project (fxlojnqwyojqjskfggmh).
  Verified read-only via PostgREST column selects. Not a secret; not a probe list.
  Admin uses this map so missing optional columns are never requested.
  Core columns always selected via *: id, title, author, price, image_url,
  category, source, description, is_active, is_new, is_recommended, sales_count.
  description is live-supported optional text.
  translator/publisher/publish_year/pages: true after STAGE61_BIBLIOGRAPHIC_METADATA.sql.
  cover_type/book_size: true after STAGE62_COVER_TYPE_BOOK_SIZE.sql.
  If that SQL has not been run, Admin drops those columns on the first 42703 write (no boot probe).
  dimensions stays unused in Admin create/edit (no width/height UI).
  stock stays false until STAGE82_STOCK_FOUNDATION.sql. Admin live-detects stock
  (read-only select) so a frontend deploy before the manual migration does not
  crash book CRUD. stock_status stays false until STAGE85_STOCK_STATUS_OVERRIDE.sql.
  Admin live-detects stock_status the same way; NULL means Automatic.
  is_color_print stays true after STAGE_COLOR_PRINT.sql. Admin still live-detects it
  so an environment without the column can hide the field and omit writes.
  interior_print_type stays false until STAGE_INTERIOR_PRINT_TYPE.sql. Admin
  live-detects it so a frontend deploy before the manual migration does not
  crash book CRUD. Legacy is_color_print remains the public fallback for color.
*/
window.KUTADGU_BOOKS_SCHEMA = {
  identityId: true,
  optionalColumns: {
    isbn: true,
    publisher: true,
    href: false,
    /* true after STAGE82_STOCK_FOUNDATION.sql. Admin also live-detects the column. */
    stock: false,
    stock_status: false,
    /* true after STAGE87_COVER_INTEGRITY.sql. Admin live-detects the columns. */
    cover_sha256: false,
    cover_dhash: false,
    pages: true,
    translator: true,
    language: false,
    publish_date: false,
    publish_year: true,
    cover_type: true,
    book_size: true,
    dimensions: false,
    /* true after STAGE45_LEGACY_ID_MIGRATION.sql. Importer never writes books.id. */
    legacy_id: true,
    /* true after GALLERY_IMAGES_MIGRATION.sql (live books.gallery_images jsonb). Admin also live-detects the column. */
    gallery_images: true,
    /* true after STAGE_COLOR_PRINT.sql. Admin also live-detects the column. */
    is_color_print: true,
    /* true after STAGE_INTERIOR_PRINT_TYPE.sql. Admin also live-detects the column. */
    interior_print_type: false
  }
};

/*
  ئالاقە مەلۇماتى — ئىگىسى تەمىنلىگەن ھەقىقىي قىممەتلەر.
  WhatsApp سىستېمىسى دۆلەت كودى بىلەن، + ۋە بوشلۇقسىز نومۇر ئىشلىتىدۇ.
*/
window.KUTADGU_WHATSAPP_NUMBER = "905368999888";
window.KUTADGU_CONTACT_CONFIG = {
  whatsapp: "905368999888",
  whatsappDisplay: "+90 536 899 98 88",
  phone: "+90 536 899 98 88",
  instagram: "@kutadgu_bilig_kitabhanisi",
  instagramUrl: "https://www.instagram.com/kutadgu_bilig_kitabhanisi/",
  address: "Kemalpaşa Mah. 1. Turna Sk. Akpınar Apt. No: 25/C, Kapı No: K, Küçükçekmece / İstanbul",
  addressUrl: "https://www.google.com/maps/search/?api=1&query=KEMALPA%C5%9EA%20MAH.%201.%20TURNA%20SK.%20AKPINAR%20APT.%20NO%3A%2025%2FC%2C%20KAPI%20NO%3A%20K%2C%20K%C3%9C%C3%87%C3%9CK%C3%87EKMECE%20%2F%20%C4%B0STANBUL",
  hours: "دۈشەنبە–شەنبە\n08:30–20:00\nيەكشەنبە\n10:30–18:00",
  storePhoto: ""
};

(function kutadguLoadMaintenanceGuard(){
  try{
    var file=((window.KutadguRoutes?window.KutadguRoutes.pageFile(location.pathname):location.pathname.split("/").pop())||"").toLowerCase();
    if(file==="admin.html"||file==="admin"||file==="admin-classic"||file==="admin-new.html"||file==="admin-quality-preview.html"||file==="reset-password.html"||file==="book-staff.html")return;
    document.documentElement.classList.add("kutadgu-maint-pending");
    if(!document.getElementById("kutadgu-maintenance-boot-style")){
      var css=document.createElement("style");
      css.id="kutadgu-maintenance-boot-style";
      css.textContent="html.kutadgu-maint-pending body,body.kutadgu-maint-pending{visibility:hidden!important}";
      (document.head||document.documentElement).appendChild(css);
    }
    if(document.querySelector('script[data-kutadgu-maintenance="1"]'))return;
    var s=document.createElement("script");
    s.src="/kutadgu-maintenance.js?v=4";
    s.async=true;
    s.dataset.kutadguMaintenance="1";
    (document.head||document.documentElement).appendChild(s);
  }catch(e){}
})();

(function kutadguLoadAnnouncementBar(){
  try{
    var file=((window.KutadguRoutes?window.KutadguRoutes.pageFile(location.pathname):location.pathname.split("/").pop())||"").toLowerCase();
    if(file==="admin.html"||file==="admin"||file==="admin-classic"||file==="admin-new.html"||file==="admin-quality-preview.html"||file==="reset-password.html"||file==="book-staff.html")return;
    if(document.querySelector('script[data-kutadgu-announcements="1"]'))return;
    var s=document.createElement("script");
    s.src="/kutadgu-announcements.js?v=7";
    s.async=true;
    s.dataset.kutadguAnnouncements="1";
    (document.head||document.documentElement).appendChild(s);
  }catch(e){}
})();

/* The «ئەپنى چۈشۈرۈڭ» bar on phones (off unless the admin turns it on). The script itself skips the admin, cart and order pages. */
(function kutadguLoadAppBar(){
  try{
    if(!/iPhone|iPod|Android.*Mobile|Windows Phone/.test(navigator.userAgent||"")&&!/[?&]from=app(&|$)/.test(location.search||""))return;
    if(document.querySelector('script[data-kutadgu-app-bar="1"]'))return;
    var s=document.createElement("script");
    s.src="/app-banner.js?v=1";
    s.async=true;
    s.dataset.kutadguAppBar="1";
    (document.head||document.documentElement).appendChild(s);
  }catch(e){}
})();

(function kutadguLoadStockHelper(){
  try{
    if(typeof document==="undefined")return;
    if(window.KutadguStock)return;
    var file=((window.KutadguRoutes?window.KutadguRoutes.pageFile(location.pathname):location.pathname.split("/").pop())||"").toLowerCase();
    if(file==="admin.html"||file==="admin"||file==="admin-classic"||file==="admin-new.html"||file==="admin-quality-preview.html"||file==="reset-password.html"||file==="book-staff.html")return;
    if(document.querySelector('script[data-kutadgu-stock="1"]'))return;
    var s=document.createElement("script");
    s.src="/kutadgu-stock.js?v=4";
    s.async=false;
    s.dataset.kutadguStock="1";
    var current=document.currentScript;
    if(current&&current.parentNode)current.parentNode.insertBefore(s, current.nextSibling);
    else (document.head||document.documentElement).appendChild(s);
  }catch(e){}
})();

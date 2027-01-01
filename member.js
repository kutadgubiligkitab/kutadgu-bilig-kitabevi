if(window.KutadguMember){
  /* Storefront and Account must share one member/auth client. */
}else (function(){
"use strict";

const CART_KEY="kutadgu-cart-v1";
const SET_CART_KEY="kutadgu-set-cart-v1";
const FAV_KEY="kutadgu-favorites-v1";
const CART_DISPLAY_KEY="kutadgu-cart-display-v1";
const SHOP_OWNER_KEY="kutadgu-shop-owner-v1";
const SHOP_OWNER_GUEST="guest";
const SHOP_OWNER_STALE="stale";
const SDK_URL="/vendor/supabase-js-2.45.4.umd.js";
let db=null,user=null,profile=null,blocked=false,initError=null;
let applyChain=Promise.resolve(),lastLoginRecordedAt=0;
let sessionBootDone=false,recoveredIdentityId="";
let readyResolve;
const ready=new Promise(resolve=>{readyResolve=resolve});

function liveConfig(){
  const cfg=window.KUTADGU_SUPABASE_CONFIG;
  return cfg&&typeof cfg==="object"&&!Array.isArray(cfg)?cfg:{};
}
function configured(){
  const cfg=liveConfig();
  return !!(String(cfg.url||"").trim()&&String(cfg.anonKey||cfg.publishableKey||"").trim());
}
function volumeFeatureEnabled(){
  return window.KUTADGU_APP_CONFIG?.featureFlags?.multiVolumeBooks===true;
}
function provenMemberSession(session){
  if(!session||typeof session!=="object"||Array.isArray(session))return null;
  const uid=String(session.user&&session.user.id||"").trim();
  const token=String(session.access_token||"").trim();
  if(!uid||!token)return null;
  const rawExp=session.expires_at!=null?session.expires_at:(session.expiresAt!=null?session.expiresAt:null);
  if(rawExp===""||rawExp==null)return null;
  const expiresAt=Number(rawExp);
  if(!Number.isFinite(expiresAt)||expiresAt<=0)return null;
  const expiresAtMs=expiresAt>1e12?expiresAt:expiresAt*1000;
  if(expiresAtMs<=Date.now())return null;
  return session;
}
async function recoverProvenMemberSession(){
  if(!db)return null;
  const {data,error}=await db.auth.getSession();
  if(error)throw error;
  const current=provenMemberSession(data&&data.session);
  if(current)return current;
  const stale=data&&data.session;
  if(!stale||!String(stale.refresh_token||"").trim())return null;
  const refreshed=await db.auth.refreshSession();
  if(refreshed.error)return null;
  return provenMemberSession(refreshed.data&&refreshed.data.session);
}
function queueRecoveredSession(session){
  if(recoveredIdentityId==="signed-out")return applyChain;
  const proven=provenMemberSession(session);
  const id=String(proven&&proven.user&&proven.user.id||"");
  if(id&&(id===recoveredIdentityId||id===String(user&&user.id||"")))return applyChain;
  if(!id&&recoveredIdentityId)return applyChain;
  recoveredIdentityId=id;
  return queueSession(proven,{sync:!!id});
}
function safeJson(key,fallback){
  try{const value=JSON.parse(localStorage.getItem(key));return value??fallback}catch(e){return fallback}
}
function setFieldDirection(field){
  if(!field?.matches||field.matches('input[type="checkbox"],input[type="radio"],input[type="file"],input[type="button"],input[type="submit"],input[type="range"],input[type="color"]'))return;
  const type=String(field.getAttribute("type")||"").toLowerCase();
  const ltr=["email","tel","url","number","password","date","time","datetime-local","month","week"].includes(type);
  const update=()=>{
    let direction="";
    if(ltr)direction="ltr";
    else{
      const text=String(field.value||field.getAttribute("placeholder")||"");
      for(const char of text){
        if(!/\p{L}/u.test(char))continue;
        direction=/[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufeff]/u.test(char)?"rtl":"ltr";
        break;
      }
      if(!direction)direction="rtl";
    }
    field.setAttribute("dir",direction);
    field.style.direction=direction;
    field.style.textAlign=direction==="rtl"?"right":"left";
  };
  if(field.dataset.kutadguDirectionReady!=="1"){
    field.dataset.kutadguDirectionReady="1";
    field.addEventListener("input",update);
    field.addEventListener("change",update);
  }
  update();
}
function applyFieldDirections(root=document){
  if(root?.matches?.("input,textarea"))setFieldDirection(root);
  root.querySelectorAll?.("input,textarea").forEach(setFieldDirection);
}
function enableSmartFieldDirections(){
  applyFieldDirections(document);
  if(!document.body||typeof MutationObserver!=="function")return;
  const observer=new MutationObserver(records=>records.forEach(record=>record.addedNodes.forEach(node=>{
    if(node?.querySelectorAll||node?.matches)applyFieldDirections(node);
  })));
  observer.observe(document.body,{childList:true,subtree:true});
}
function emit(name="kutadgu-member-change"){
  document.dispatchEvent(new CustomEvent(name,{detail:{user,profile,blocked,error:initError}}));
  refreshSafeCartCount();
}
function ensureStyle(){
  if(document.querySelector('link[data-kutadgu-member-style]'))return;
  const link=document.createElement("link");
  link.rel="stylesheet";link.href="/member.css?v=2";link.dataset.kutadguMemberStyle="1";
  document.head.appendChild(link);
}
function loadSdk(){
  if(window.supabase?.createClient)return Promise.resolve();
  return new Promise((resolve,reject)=>{
    const old=document.querySelector('script[data-kutadgu-supabase-sdk]');
    if(old){old.addEventListener("load",resolve,{once:true});old.addEventListener("error",reject,{once:true});return}
    const script=document.createElement("script");
    script.src=SDK_URL;script.async=true;script.dataset.kutadguSupabaseSdk="1";
    script.onload=resolve;script.onerror=()=>reject(new Error("Supabase كۈتۈپخانىسى يۈكلەنمىدى"));
    document.head.appendChild(script);
  });
}
function accountButton(){
  if(document.body?.dataset.accountPage==="true")return null;
  const headerLink=document.querySelector(".kutadgu-public-header a[href='/account'], .kutadgu-public-header a[href='/account.html'], .kutadgu-public-header a[href='account.html'], header.kutadgu-public-header a.kutadgu-header-account, header.kt-header a[href='/account.html']");
  if(headerLink){
    headerLink.classList.add("member-account-button","kutadgu-header-account");
    headerLink.setAttribute("href","/account");
    return headerLink;
  }
  let button=document.querySelector(".member-account-button");
  if(button)return button;
  let host=document.querySelector(".shop-floating");
  if(!host){
    host=document.createElement("div");host.className="member-standalone-floating";document.body.appendChild(host);
  }
  button=document.createElement("a");
  button.className="member-account-button";button.href="/account";
  host.appendChild(button);
  return button;
}
function renderButton(){
  const button=accountButton();if(!button)return;
  if(blocked){button.textContent="ھېساب توختىتىلغان";button.classList.add("is-blocked");return}
  button.classList.remove("is-blocked");
  if(user){
    const name=String(profile?.full_name||"").trim();
    button.textContent=name||"ھېسابىم";
  }else button.textContent="كىرىش / ئەزا بولۇش";
}
async function fetchProfile(){
  if(!db||!user)return null;
  const {data,error}=await db.from("profiles").select("*").eq("id",user.id).maybeSingle();
  if(error)throw error;
  profile=data||null;
  return profile;
}
async function recordVisit(){
  if(!db||!user||blocked)return;
  const userId=String(user.id||"");
  const key=`kutadgu-last-visit-${userId}`;
  const now=Date.now(),last=Number(localStorage.getItem(key)||0);
  if(!userId||now-last<60000)return;
  const page=`${(window.KutadguRoutes?window.KutadguRoutes.pageFile(location.pathname):location.pathname.split("/").pop())||"index.html"}${location.search||""}`;
  let token="";
  let sessionUserId="";
  try{
    const sessionResult=await db.auth.getSession();
    const current=sessionResult&&sessionResult.data&&sessionResult.data.session;
    token=current&&current.access_token||"";
    sessionUserId=current&&current.user&&current.user.id?String(current.user.id):"";
  }catch(err){return}
  if(!token||!sessionUserId||sessionUserId!==userId||!user||String(user.id)!==userId)return;
  let response;
  try{
    response=await fetch("/api/member-visit",{
      method:"POST",
      headers:{Authorization:"Bearer "+token,"Content-Type":"application/json",Accept:"application/json"},
      body:JSON.stringify({page_path:page}),
      credentials:"same-origin"
    });
  }catch(err){return}
  if(response&&response.ok)localStorage.setItem(key,String(now));
}
function memberLog(level,step,detail){
  const payload={step,detail:detail&&detail.message?String(detail.message):detail};
  if(level==="error")console.error("Kutadgu member shop",payload,detail);
  else console.warn("Kutadgu member shop",payload,detail||"");
}
async function fetchCanonicalIdMap(ids=[]){
  const helpers=window.KutadguLegacyIds;
  const map=Object.assign({},helpers?.KNOWN_RESTORED_ALIASES||{},helpers?.readPersistedAliasMap?helpers.readPersistedAliasMap():{});
  const unique=[...new Set((ids||[]).map(id=>String(id||"").trim()).filter(Boolean))];
  unique.forEach(id=>{
    if(helpers?.isCanonicalBookId?.(id)&&!map[id])map[id]=id;
  });
  if(!db||!unique.length)return map;
  const split=helpers?.splitLookupIds?helpers.splitLookupIds(unique):{numeric:unique.filter(id=>/^\d+$/.test(id)),legacy:unique.filter(id=>id&&!/^\d+$/.test(id))};
  const numericIds=split.numeric.map(id=>/^\d+$/.test(id)?Number(id):id);
  const queries=[];
  if(numericIds.length){
    queries.push(db.from("books").select("id,legacy_id").in("id",numericIds));
  }
  if(split.legacy.length){
    queries.push(db.from("books").select("id,legacy_id").in("legacy_id",split.legacy));
  }
  if(!queries.length)return map;
  try{
    const results=await Promise.all(queries);
    results.forEach(({data,error})=>{
      if(error)throw error;
      (data||[]).forEach(row=>{
        const id=String(row.id||"").trim();
        const legacy=String(row.legacy_id||"").trim();
        if(helpers?.rememberRowAliases)Object.assign(map,helpers.rememberRowAliases(map,id,legacy));
        else{
          if(id&&legacy){map[legacy]=id;map[id]=legacy}
          else if(id)map[id]=id;
        }
      });
    });
  }catch(err){
    memberLog("warn","canonical-id-lookup",err);
  }
  try{localStorage.setItem("kutadgu-id-aliases-v1",JSON.stringify(map))}catch(e){}
  return map;
}
function memberResolveId(id,idMap={}){
  const helpers=window.KutadguLegacyIds;
  const resolve=helpers?.bindResolve
    ?helpers.bindResolve(raw=>{
      const book=window.kutadguShop?.find?.(raw);
      return book?.id&&helpers.isCanonicalBookId?.(book.id)?String(book.id):raw;
    },idMap)
    :raw=>String(idMap[raw]||raw);
  return resolve(id);
}
function uniqueBookIds(ids){
  return [...new Set((Array.isArray(ids)?ids:[]).map(id=>String(id||"").trim()).filter(Boolean))];
}
function sanitizeMemberQty(raw){
  return window.KutadguLegacyIds?.sanitizeCartQty
    ?window.KutadguLegacyIds.sanitizeCartQty(raw)
    :Math.max(1,Math.min(99,parseInt(String(raw??1),10)||1));
}
function normalizeMemberSetLines(values){
  const lines=[];
  const unsupported=[];
  const index=new Map();
  (Array.isArray(values)?values:[]).forEach(raw=>{
    const apiLine=window.KutadguVolumeGroups?.normalizeSetLine?.(raw);
    const groupId=String((raw&&(raw.group_id??raw.groupId))??"").trim();
    const quantity=Number(raw&&(raw.qty??raw.quantity));
    const line=apiLine||(
      raw&&typeof raw==="object"&&!Array.isArray(raw)
      &&(raw.kind===undefined||String(raw.kind)==="set")
      &&/^[1-9][0-9]*$/.test(groupId)
      &&Number.isInteger(quantity)&&quantity>=1&&quantity<=99
        ?{kind:"set",group_id:groupId,qty:quantity,quote_revision:String(raw.quote_revision??raw.quoteRevision??"").trim()}
        :null
    );
    if(!line){unsupported.push(raw);return}
    const at=index.get(line.group_id);
    if(at!==undefined){
      lines[at].qty=Math.min(99,lines[at].qty+line.qty);
      if(line.quote_revision)lines[at].quote_revision=line.quote_revision;
      return;
    }
    index.set(line.group_id,lines.length);
    lines.push(line);
  });
  return {lines,unsupported};
}
function cloneMemberSetLines(values){return normalizeMemberSetLines(values).lines.map(line=>({...line}))}
function setCartReconcilePlan(existingRows,desiredRows){
  const existing=new Map(cloneMemberSetLines(existingRows).map(row=>[row.group_id,row]));
  const desired=new Map(cloneMemberSetLines(desiredRows).map(row=>[row.group_id,row]));
  const insert=[];
  const rewrite=[];
  const stale=[];
  desired.forEach((row,id)=>{
    const prev=existing.get(id);
    if(!prev)insert.push(row);
    else if(prev.qty!==row.qty||prev.quote_revision!==row.quote_revision)rewrite.push(row);
  });
  existing.forEach((row,id)=>{if(!desired.has(id))stale.push(id)});
  return {insert,rewrite,stale};
}
async function replaceSetCart(values,forUserId){
  if(!volumeFeatureEnabled())return {ok:true,rows:[]};
  const uid=String(forUserId||(user&&user.id)||"");
  if(!stillMergingFor(uid))return skippedPinnedWrite(uid);
  const desired=cloneMemberSetLines(values);
  const {data:current,error:readError}=await db.from("member_volume_set_cart_items").select("group_id,quantity,quote_revision").eq("user_id",uid);
  if(readError)throw readError;
  if(!stillMergingFor(uid))return {ok:false,reason:"user-changed"};
  const existing=(current||[]).map(row=>({kind:"set",group_id:String(row.group_id||""),qty:row.quantity,quote_revision:String(row.quote_revision||"")}));
  const plan=setCartReconcilePlan(existing,desired);
  if(plan.insert.length){
    const {error}=await db.from("member_volume_set_cart_items").upsert(plan.insert.map(row=>({
      user_id:uid,group_id:row.group_id,quantity:row.qty,quote_revision:row.quote_revision
    })),{onConflict:"user_id,group_id",ignoreDuplicates:true});
    if(error)throw error;
  }
  for(const row of plan.rewrite){
    if(!stillMergingFor(uid))return {ok:false,reason:"user-changed"};
    const {error}=await db.from("member_volume_set_cart_items")
      .update({quantity:row.qty,quote_revision:row.quote_revision})
      .eq("user_id",uid).eq("group_id",row.group_id);
    if(error)throw error;
  }
  if(plan.stale.length){
    const {error}=await db.from("member_volume_set_cart_items").delete().eq("user_id",uid).in("group_id",plan.stale);
    if(error)throw error;
  }
  const {data:verify,error:verifyError}=await db.from("member_volume_set_cart_items").select("group_id,quantity,quote_revision").eq("user_id",uid);
  if(verifyError)throw verifyError;
  const got=cloneMemberSetLines((verify||[]).map(row=>({kind:"set",group_id:row.group_id,qty:row.quantity,quote_revision:row.quote_revision}))).sort((a,b)=>a.group_id.localeCompare(b.group_id));
  const expected=desired.slice().sort((a,b)=>a.group_id.localeCompare(b.group_id));
  if(JSON.stringify(got)!==JSON.stringify(expected))throw new Error("member_volume_set_cart_items replace verify mismatch");
  return {ok:true,rows:desired};
}
function cartReconcilePlan(existingRows,desiredRows,aliasIds){
  const desired=new Map();
  (Array.isArray(desiredRows)?desiredRows:[]).filter(row=>row&&row.id).forEach(row=>{
    const id=String(row.id);
    if(!id)return;
    desired.set(id,{id,qty:sanitizeMemberQty(row.qty)});
  });
  const existing=new Map();
  (Array.isArray(existingRows)?existingRows:[]).filter(row=>row&&row.id).forEach(row=>{
    const id=String(row.id);
    if(!id)return;
    existing.set(id,{id,qty:sanitizeMemberQty(row.qty)});
  });
  const insert=[];
  const qtyRewrite=[];
  const stale=[];
  desired.forEach((row,id)=>{
    const prev=existing.get(id);
    if(!prev)insert.push(row);
    else if(Number(prev.qty)!==Number(row.qty))qtyRewrite.push(row);
  });
  existing.forEach((row,id)=>{if(!desired.has(id))stale.push(id)});
  uniqueBookIds(aliasIds).forEach(id=>{
    if(existing.has(id)&&!desired.has(id)&&!stale.includes(id))stale.push(id);
  });
  return {insert,qtyRewrite,stale};
}
function favReconcilePlan(existingIds,desiredIds,aliasIds){
  const desired=new Set(uniqueBookIds(desiredIds));
  const existing=new Set(uniqueBookIds(existingIds));
  const insert=[...desired].filter(id=>!existing.has(id));
  const stale=[...existing].filter(id=>!desired.has(id));
  uniqueBookIds(aliasIds).forEach(id=>{
    if(existing.has(id)&&!desired.has(id)&&!stale.includes(id))stale.push(id);
  });
  return {insert,stale};
}
function presentStaleIds(existingIds,staleIds){
  const have=new Set(uniqueBookIds(existingIds));
  return uniqueBookIds(staleIds).filter(id=>have.has(id));
}
function skippedPinnedWrite(uid){
  memberLog("warn","replace-skipped",{hasDb:!!db,hasUser:!!user,blocked,uid:idSuffix(uid)});
  return {ok:false,reason:!user||String(user&&user.id)!==String(uid||"")?"user-changed":"not-ready"};
}
async function replaceFavorites(values,forUserId){
  const uid=String(forUserId||(user&&user.id)||"");
  if(!stillMergingFor(uid))return skippedPinnedWrite(uid);
  const ids=uniqueBookIds(values);
  const helpers=window.KutadguLegacyIds;
  const aliasIds=helpers?.replacementIdentityIds?helpers.replacementIdentityIds([],ids,memberResolveId,helpers.readPersistedAliasMap?helpers.readPersistedAliasMap():{}):[];
  const {data:current,error:readError}=await db.from("member_favorites").select("book_id").eq("user_id",uid);
  if(readError){
    memberLog("error","replace-favorites-read",readError);
    throw readError;
  }
  if(!stillMergingFor(uid))return {ok:false,reason:"user-changed"};
  const existing=(current||[]).map(row=>String(row.book_id||"")).filter(Boolean);
  const plan=favReconcilePlan(existing,ids,aliasIds);
  if(plan.insert.length){
    if(!stillMergingFor(uid))return {ok:false,reason:"user-changed"};
    const {error}=await db.from("member_favorites").upsert(plan.insert.map(book_id=>({user_id:uid,book_id})),{onConflict:"user_id,book_id",ignoreDuplicates:true});
    if(error){
      memberLog("error","replace-favorites-insert",error);
      throw error;
    }
  }
  const stale=presentStaleIds(existing,plan.stale);
  if(stale.length){
    if(!stillMergingFor(uid))return {ok:false,reason:"user-changed"};
    const {error}=await db.from("member_favorites").delete().eq("user_id",uid).in("book_id",stale);
    if(error){
      memberLog("error","replace-favorites-stale-delete",error);
      throw error;
    }
  }
  if(!stillMergingFor(uid))return {ok:false,reason:"user-changed"};
  const {data:verify,error:verifyError}=await db.from("member_favorites").select("book_id").eq("user_id",uid);
  if(verifyError){
    memberLog("error","replace-favorites-verify",verifyError);
    throw verifyError;
  }
  const remaining=(verify||[]).map(row=>String(row.book_id||"")).filter(Boolean).sort();
  const expected=[...ids].sort();
  if(JSON.stringify(remaining)!==JSON.stringify(expected)){
    const err=new Error("member_favorites replace verify mismatch");
    memberLog("error","replace-favorites-verify-mismatch",{remaining,expected});
    throw err;
  }
  return {ok:true,ids};
}
async function withoutUnsavedSetOnly(expected,got){
  const {data,error}=await db.rpc("list_public_set_only_volumes");
  if(error||!Array.isArray(data))return expected;
  const restricted=new Set(data.map(row=>String(row.book_id)));
  const saved=new Set(got.map(row=>row.id));
  return expected.filter(row=>saved.has(row.id)||!restricted.has(row.id));
}
async function replaceCart(values,forUserId){
  const uid=String(forUserId||(user&&user.id)||"");
  if(!stillMergingFor(uid))return skippedPinnedWrite(uid);
  const helpers=window.KutadguLegacyIds;
  const desired=(Array.isArray(values)?values:[])
    .filter(x=>x&&x.id)
    .map(x=>({id:String(x.id),qty:sanitizeMemberQty(x.qty)}));
  previewShopDebug("replace-cart",{
    writeUser:idSuffix(uid),
    rowCount:desired.length
  });
  const aliasIds=helpers?.replacementIdentityIds?helpers.replacementIdentityIds(values,[],memberResolveId,helpers.readPersistedAliasMap?helpers.readPersistedAliasMap():{}):[];
  const {data:current,error:readError}=await db.from("member_cart_items").select("book_id,quantity").eq("user_id",uid);
  if(readError){
    memberLog("error","replace-cart-read",readError);
    throw readError;
  }
  if(!stillMergingFor(uid))return {ok:false,reason:"user-changed"};
  const existing=(current||[]).map(row=>({id:String(row.book_id||""),qty:sanitizeMemberQty(row.quantity)})).filter(row=>row.id);
  const plan=cartReconcilePlan(existing,desired,aliasIds);
  if(plan.insert.length){
    if(!stillMergingFor(uid))return {ok:false,reason:"user-changed"};
    const {error}=await db.from("member_cart_items").upsert(plan.insert.map(row=>({user_id:uid,book_id:row.id,quantity:row.qty})),{onConflict:"user_id,book_id",ignoreDuplicates:true});
    if(error){
      memberLog("error","replace-cart-insert",error);
      throw error;
    }
  }
  if(plan.qtyRewrite.length){
    for(const row of plan.qtyRewrite){
      if(!stillMergingFor(uid))return {ok:false,reason:"user-changed"};
      const {error:qtyUpdError}=await db.from("member_cart_items").update({quantity:row.qty}).eq("user_id",uid).eq("book_id",row.id);
      if(qtyUpdError){
        memberLog("error","replace-cart-qty-update",qtyUpdError);
        throw qtyUpdError;
      }
    }
  }
  const stale=presentStaleIds(existing.map(row=>row.id),plan.stale);
  if(stale.length){
    if(!stillMergingFor(uid))return {ok:false,reason:"user-changed"};
    const {error}=await db.from("member_cart_items").delete().eq("user_id",uid).in("book_id",stale);
    if(error){
      memberLog("error","replace-cart-stale-delete",error);
      throw error;
    }
  }
  if(!stillMergingFor(uid))return {ok:false,reason:"user-changed"};
  const {data:verify,error:verifyError}=await db.from("member_cart_items").select("book_id,quantity").eq("user_id",uid);
  if(verifyError){
    memberLog("error","replace-cart-verify",verifyError);
    throw verifyError;
  }
  const remaining=(verify||[]).map(row=>({id:String(row.book_id||""),qty:sanitizeMemberQty(row.quantity)}));
  if(remaining.some(row=>helpers?.isCanonicalBookId&&!helpers.isCanonicalBookId(row.id))){
    const err=new Error("member_cart_items still contains legacy alias rows");
    memberLog("error","replace-cart-alias-survived",remaining);
    throw err;
  }
  let expected=desired.map(row=>({id:row.id,qty:row.qty})).sort((a,b)=>a.id.localeCompare(b.id));
  const got=remaining.slice().sort((a,b)=>a.id.localeCompare(b.id));
  if(JSON.stringify(expected)!==JSON.stringify(got)){
    /* The database does not save a volume of a set sold only as a whole; that line stays on this device. */
    expected=await withoutUnsavedSetOnly(expected,got);
  }
  if(JSON.stringify(expected)!==JSON.stringify(got)){
    const err=new Error("member_cart_items replace verify mismatch");
    memberLog("error","replace-cart-verify-mismatch",{expected,got});
    throw err;
  }
  return {ok:true,rows:desired};
}
let mergedForUserId=null;
let shopSyncInFlight=null;
let shopSyncUserId=null;
let shopStateReadyUserId=null;
let preMergeSnapshot=null;
const syncTimers=new Map();
const MERGE_LOCK_KEY="kutadgu-member-shop-merged-v3";
function readMergeLock(){
  try{return String(localStorage.getItem(MERGE_LOCK_KEY)||"")}catch(e){return ""}
}
function writeMergeLock(id){
  mergedForUserId=id||null;
  try{
    if(id)localStorage.setItem(MERGE_LOCK_KEY,id);
    else localStorage.removeItem(MERGE_LOCK_KEY);
  }catch(e){}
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
function stampShopOwnerForCurrentUser(){
  writeShopOwner(user?.id?String(user.id):SHOP_OWNER_GUEST);
}
function memberAuthStorageKey(){
  try{
    if(typeof window.kutadguMemberAuthStorageKey==="function"){
      const k=String(window.kutadguMemberAuthStorageKey()||"").trim();
      if(k)return k;
    }
    const k=String(window.KUTADGU_MEMBER_AUTH_STORAGE_KEY||"").trim();
    if(k)return k;
  }catch(e){}
  return "kutadgu-member-auth-v1";
}
function memberAuthOptions(){
  if(typeof window.kutadguMemberAuthOptions==="function")return window.kutadguMemberAuthOptions();
  return {detectSessionInUrl:true,persistSession:true,flowType:"pkce",storageKey:memberAuthStorageKey()};
}
function peekPersistedShopUserId(){
  try{
    const key=String((window&&window.KUTADGU_MEMBER_AUTH_STORAGE_KEY)||"kutadgu-member-auth-v1");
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
  return String(user&&user.id||"").trim();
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
  if(sessionBootDone)return false;
  return true;
}
function cartCountQty(items){
  if(!Array.isArray(items))return 0;
  return items.reduce((sum,item)=>{
    if(!item||!item.id)return sum;
    const qty=Number(item.qty);
    return sum+(Number.isFinite(qty)&&qty>0?qty:1);
  },0);
}
function accountSetCartLines(){
  let raw=[];
  try{raw=JSON.parse(localStorage.getItem(SET_CART_KEY)||"[]")}catch(e){raw=[]}
  const seen=new Map();
  (Array.isArray(raw)?raw:[]).forEach(item=>{
    if(!item||typeof item!=="object"||Array.isArray(item))return;
    const groupId=String(item.group_id??item.groupId??"").trim();
    const qty=Number(item.qty??item.quantity);
    if(!/^[1-9][0-9]*$/.test(groupId)||!Number.isInteger(qty)||qty<1||qty>99)return;
    seen.set(groupId,Math.min(99,(seen.get(groupId)||0)+qty));
  });
  return [...seen].map(([group_id,qty])=>({group_id,qty}));
}
function accountSetCartPhysicalQty(lines,groups){
  const byId=new Map((Array.isArray(groups)?groups:[]).filter(Boolean).map(group=>[String(group.id),group]));
  return (Array.isArray(lines)?lines:[]).reduce((sum,line)=>{
    const count=byId.get(String(line.group_id))?.members?.length;
    return sum+(Number.isInteger(count)&&count>=2?count*line.qty:0);
  },0);
}
let safeCartCountEpoch=0;
function paintCartCountBadges(qty,state){
  document.querySelectorAll(".cart-count").forEach(el=>{
    if(state==="hidden"){
      el.textContent="";
      el.hidden=true;
      el.setAttribute("hidden","");
      el.setAttribute("aria-hidden","true");
      el.setAttribute("data-kutadgu-count-state","hidden");
      return;
    }
    el.hidden=false;
    el.removeAttribute("hidden");
    el.removeAttribute("aria-hidden");
    el.textContent=String(qty);
    el.setAttribute("data-kutadgu-count-state","ready");
  });
}
function refreshSafeCartCount(){
  const epoch=++safeCartCountEpoch;
  if(window.kutadguShop&&typeof window.kutadguShop.updateBadge==="function"){
    window.kutadguShop.updateBadge();
    return;
  }
  if(identityBootstrapPending()){
    paintCartCountBadges("", "hidden");
    return;
  }
  if(!shopOwnerAllowsLocalDisplay()){
    paintCartCountBadges(0,"ready");
    return;
  }
  let items=[];
  try{items=JSON.parse(localStorage.getItem(CART_KEY)||"[]")}catch(e){items=[]}
  const baseQty=cartCountQty(items);
  paintCartCountBadges(baseQty,"ready");
  const volumeApi=window.KutadguVolumeGroups;
  const setLines=accountSetCartLines();
  if(window.KUTADGU_APP_CONFIG?.featureFlags?.multiVolumeBooks!==true
     ||!setLines.length||typeof volumeApi?.getPublicGroup!=="function")return;
  const owner=readShopOwner();
  const uid=currentShopUserId();
  Promise.all(setLines.map(line=>volumeApi.getPublicGroup(line.group_id).catch(()=>null))).then(groups=>{
    if(epoch!==safeCartCountEpoch||readShopOwner()!==owner||currentShopUserId()!==uid
       ||identityBootstrapPending()||!shopOwnerAllowsLocalDisplay())return;
    paintCartCountBadges(baseQty+accountSetCartPhysicalQty(setLines,groups),"ready");
  });
}
function shouldMergeLocalForUser(userId){
  const owner=readShopOwner();
  if(!owner||owner===SHOP_OWNER_GUEST)return true;
  if(owner===SHOP_OWNER_STALE)return false;
  return owner===String(userId||"");
}
function localItemsForMerge(userId,localCart,localFav){
  if(shouldMergeLocalForUser(userId)){
    return {
      localCart:Array.isArray(localCart)?localCart:[],
      localFav:Array.isArray(localFav)?localFav:[]
    };
  }
  return {localCart:[],localFav:[]};
}
function stillMergingFor(userId){
  return !!(db&&user&&!blocked&&String(user.id)===String(userId||""));
}
function shopStateReadyFor(userId){
  return !!(userId&&shopStateReadyUserId&&String(shopStateReadyUserId)===String(userId));
}
function resetMemberShopSyncState(){
  shopStateReadyUserId=null;
  preMergeSnapshot=null;
  syncTimers.forEach(timer=>clearTimeout(timer));
  syncTimers.clear();
}
function readLocalCartFav(){
  const rawSets=Array.isArray(safeJson(SET_CART_KEY,[]))?safeJson(SET_CART_KEY,[]):[];
  const parsedSets=normalizeMemberSetLines(rawSets);
  return {
    cart:Array.isArray(safeJson(CART_KEY,[]))?safeJson(CART_KEY,[]):[],
    fav:Array.isArray(safeJson(FAV_KEY,[]))?safeJson(FAV_KEY,[]):[],
    sets:parsedSets.lines,
    unsupportedSets:parsedSets.unsupported
  };
}
function clonePreMergeCart(items){
  return (Array.isArray(items)?items:[]).filter(item=>item&&item.id).map(item=>({id:String(item.id),qty:sanitizeMemberQty(item.qty)}));
}
function clonePreMergeFav(items){
  return [...new Set((Array.isArray(items)?items:[]).map(id=>String(id||"").trim()).filter(Boolean))];
}
function beginPreMergeShopSnapshot(userId){
  const id=String(userId||"");
  if(!id)return;
  if(preMergeSnapshot&&preMergeSnapshot.userId===id)return;
  const local=readLocalCartFav();
  preMergeSnapshot={userId:id,cart:clonePreMergeCart(local.cart),fav:clonePreMergeFav(local.fav),sets:cloneMemberSetLines(local.sets)};
}
function preMergeCartIntent(baseline,current,resolveId){
  const resolve=typeof resolveId==="function"?resolveId:id=>String(id||"");
  const base=new Map();
  clonePreMergeCart(baseline).forEach(item=>{
    const id=String(resolve(item.id)||item.id);
    if(id)base.set(id,{id,qty:item.qty});
  });
  const curr=new Map();
  clonePreMergeCart(current).forEach(item=>{
    const id=String(resolve(item.id)||item.id);
    if(id)curr.set(id,{id,qty:item.qty});
  });
  const removed=[];
  const upserts=[];
  base.forEach((row,id)=>{if(!curr.has(id))removed.push(id)});
  curr.forEach((row,id)=>{
    const prev=base.get(id);
    if(!prev||Number(prev.qty)!==Number(row.qty))upserts.push(row);
  });
  return {removed,upserts};
}
function applyPreMergeCartIntent(merged,intent,resolveId){
  const resolve=typeof resolveId==="function"?resolveId:id=>String(id||"");
  const removed=new Set((intent&&intent.removed||[]).map(id=>String(resolve(id)||id)).filter(Boolean));
  const upserts=new Map();
  (intent&&intent.upserts||[]).forEach(row=>{
    if(!row||row.id==null||row.id==="")return;
    const id=String(resolve(row.id)||row.id);
    if(!id||removed.has(id))return;
    upserts.set(id,{id,qty:sanitizeMemberQty(row.qty)});
  });
  const seen=new Set();
  const out=[];
  clonePreMergeCart(merged).forEach(item=>{
    const id=String(resolve(item.id)||item.id);
    if(!id||removed.has(id)||seen.has(id))return;
    seen.add(id);
    out.push(upserts.get(id)||{id,qty:item.qty});
  });
  upserts.forEach((row,id)=>{
    if(seen.has(id))return;
    seen.add(id);
    out.push(row);
  });
  return out;
}
function preMergeSetIntent(baseline,current){
  const base=new Map(cloneMemberSetLines(baseline).map(row=>[row.group_id,row]));
  const curr=new Map(cloneMemberSetLines(current).map(row=>[row.group_id,row]));
  return {
    removed:[...base.keys()].filter(id=>!curr.has(id)),
    upserts:[...curr.values()].filter(row=>{
      const prev=base.get(row.group_id);
      return !prev||prev.qty!==row.qty||prev.quote_revision!==row.quote_revision;
    })
  };
}
function applyPreMergeSetIntent(merged,intent){
  const removed=new Set((intent&&intent.removed||[]).map(String));
  const upserts=new Map(cloneMemberSetLines(intent&&intent.upserts).map(row=>[row.group_id,row]));
  const out=[];
  const seen=new Set();
  cloneMemberSetLines(merged).forEach(row=>{
    if(removed.has(row.group_id)||seen.has(row.group_id))return;
    seen.add(row.group_id);
    out.push(upserts.get(row.group_id)||row);
  });
  upserts.forEach((row,id)=>{
    if(removed.has(id)||seen.has(id))return;
    seen.add(id);
    out.push(row);
  });
  return out;
}
function preMergeFavIntent(baseline,current,resolveId){
  const resolve=typeof resolveId==="function"?resolveId:id=>String(id||"");
  const base=new Set(clonePreMergeFav(baseline).map(id=>String(resolve(id)||id)).filter(Boolean));
  const curr=new Set(clonePreMergeFav(current).map(id=>String(resolve(id)||id)).filter(Boolean));
  return {
    removed:[...base].filter(id=>!curr.has(id)),
    added:[...curr].filter(id=>!base.has(id))
  };
}
function applyPreMergeFavIntent(merged,intent,resolveId){
  const resolve=typeof resolveId==="function"?resolveId:id=>String(id||"");
  const removed=new Set((intent&&intent.removed||[]).map(id=>String(resolve(id)||id)).filter(Boolean));
  const seen=new Set();
  const out=[];
  clonePreMergeFav(merged).forEach(id=>{
    const key=String(resolve(id)||id);
    if(!key||removed.has(key)||seen.has(key))return;
    seen.add(key);
    out.push(key);
  });
  (intent&&intent.added||[]).forEach(id=>{
    const key=String(resolve(id)||id);
    if(!key||removed.has(key)||seen.has(key))return;
    seen.add(key);
    out.push(key);
  });
  return out;
}
function composeMergedShopState(cloudCart,cloudFav,cloudSets,mergeForUserId,resolveId,aliasMap){
  const latest=readLocalCartFav();
  const snapshot=preMergeSnapshot&&preMergeSnapshot.userId===String(mergeForUserId)?preMergeSnapshot:null;
  const baselineCart=snapshot?snapshot.cart:latest.cart;
  const baselineFav=snapshot?snapshot.fav:latest.fav;
  const baselineSets=snapshot?snapshot.sets:latest.sets;
  const gated=localItemsForMerge(mergeForUserId,baselineCart,baselineFav);
  const helpers=window.KutadguLegacyIds;
  const synced=helpers?.syncAuthenticatedShopState
    ?helpers.syncAuthenticatedShopState({
      localCart:gated.localCart,
      localFav:gated.localFav,
      cloudCart,
      cloudFav,
      resolveId,
      aliasMap
    })
    :{
      cart:helpers?.repairCapPollutedCartItems?helpers.repairCapPollutedCartItems([...(cloudCart||[]),...(gated.localCart||[])],resolveId,aliasMap):gated.localCart,
      fav:helpers?.migrateIdList?helpers.migrateIdList([...(gated.localFav||[]),...(cloudFav||[])],resolveId):[...new Set([...(gated.localFav||[]),...(cloudFav||[])].map(String))]
    };
  const cartIntent=preMergeCartIntent(baselineCart,latest.cart,resolveId);
  const favIntent=preMergeFavIntent(baselineFav,latest.fav,resolveId);
  const setIntent=preMergeSetIntent(baselineSets,latest.sets);
  const initialSets=shouldMergeLocalForUser(mergeForUserId)
    ?(window.KutadguVolumeGroups?.mergeSetLines?.(cloudSets,baselineSets).lines||cloneMemberSetLines([...(cloudSets||[]),...baselineSets]))
    :cloneMemberSetLines(cloudSets);
  return {
    cart:applyPreMergeCartIntent(synced.cart,cartIntent,resolveId),
    fav:applyPreMergeFavIntent(synced.fav,favIntent,resolveId),
    sets:applyPreMergeSetIntent(initialSets,setIntent),
    unsupportedSets:latest.unsupportedSets,
    latestCart:latest.cart,
    latestFav:latest.fav,
    mergeLocal:gated.localCart.length>0||gated.localFav.length>0
  };
}
function shopStateSignature(cart,fav,sets){
  const helpers=window.KutadguLegacyIds;
  const cartPart=clonePreMergeCart(cart).map(row=>row.id+":"+row.qty).sort().join(",");
  const favPart=clonePreMergeFav(fav).slice().sort().join(",");
  const setPart=cloneMemberSetLines(sets).map(row=>row.group_id+":"+row.qty+":"+row.quote_revision).sort().join(",");
  const base=helpers?.shopStateSignature?helpers.shopStateSignature(cart,fav):"c="+cartPart+"|f="+favPart;
  return base+"|s="+setPart;
}
function idSuffix(value){
  const text=String(value||"").trim();
  if(!text)return "(empty)";
  if(text===SHOP_OWNER_GUEST||text===SHOP_OWNER_STALE)return text;
  return text.slice(-4);
}
function isPreviewShopDebug(){
  try{
    const host=String(location.hostname||"").toLowerCase();
    if(host==="www.kutadgubilik.com"||host==="kutadgubilik.com")return false;
    if(typeof window.kutadguIsProductionAuthHost==="function"&&window.kutadguIsProductionAuthHost(host))return false;
    return host.endsWith(".vercel.app")||host==="localhost"||host==="127.0.0.1";
  }catch(e){return false}
}
function previewShopDebug(event,fields){
  if(!isPreviewShopDebug())return;
  const safe={event:String(event||"")};
  Object.keys(fields||{}).forEach(key=>{
    if(/(email|token|password|secret|anon|jwt|authorization|apikey)/i.test(key))return;
    const val=fields[key];
    if(typeof val==="string"&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(val)){
      safe[key]=idSuffix(val);
      return;
    }
    safe[key]=val;
  });
  console.info("[kutadgu-shop-debug]",safe);
}
function mergeSourceDecision(userId,rawLocalCount,cloudCount){
  const owner=readShopOwner();
  const mergeLocal=shouldMergeLocalForUser(userId);
  let reason="cloud-only";
  if(!owner)reason="union-local-missing-owner";
  else if(owner===SHOP_OWNER_GUEST)reason="union-local-guest";
  else if(owner===SHOP_OWNER_STALE)reason="cloud-only-stale-owner";
  else if(owner===String(userId||""))reason="union-local-same-owner";
  else reason="cloud-only-foreign-owner";
  if(!mergeLocal&&(reason.startsWith("union-")))reason="cloud-only";
  return {owner:owner?idSuffix(owner):"(empty)",mergeLocal,reason,rawLocalCount,cloudCount};
}
function clearLocalCartAndFavorites(){
  try{
    localStorage.removeItem(CART_KEY);
    localStorage.removeItem(SET_CART_KEY);
    localStorage.removeItem(FAV_KEY);
    localStorage.removeItem(CART_DISPLAY_KEY);
  }catch(e){}
  emit("kutadgu-member-state-synced");
}
function abandonMemberShopSync(){
  user=null;
  profile=null;
  blocked=false;
  resetMemberShopSyncState();
  writeMergeLock("");
  writeShopOwner(SHOP_OWNER_STALE);
  clearLocalCartAndFavorites();
  previewShopDebug("abandon-sync",{
    owner:idSuffix(readShopOwner()),
    localCart:Array.isArray(safeJson(CART_KEY,[]))?safeJson(CART_KEY,[]).length:0
  });
  const pending=shopSyncInFlight;
  if(pending){
    Promise.resolve(pending).finally(()=>{
      if(!user){
        writeShopOwner(SHOP_OWNER_STALE);
        clearLocalCartAndFavorites();
      }
    });
  }
  return pending;
}
async function mergeShopState(){
  if(!db||!user||blocked)return;
  const mergeForUserId=user.id;
  if(shopSyncInFlight){
    if(shopSyncUserId===mergeForUserId)return shopSyncInFlight;
    try{await shopSyncInFlight}catch(e){}
    if(!stillMergingFor(mergeForUserId))return;
  }
  shopSyncUserId=mergeForUserId;
  shopSyncInFlight=(async()=>{
    try{
      const [{data:favRows,error:favError},{data:cartRows,error:cartError},{data:setRows,error:setError}]=await Promise.all([
        db.from("member_favorites").select("book_id,user_id").eq("user_id",mergeForUserId),
        db.from("member_cart_items").select("book_id,quantity,user_id").eq("user_id",mergeForUserId),
        volumeFeatureEnabled()
          ?db.from("member_volume_set_cart_items").select("group_id,quantity,quote_revision,user_id").eq("user_id",mergeForUserId)
          :Promise.resolve({data:[],error:null})
      ]);
      if(favError){
        memberLog("error","fetch-cloud-favorites",favError);
        throw favError;
      }
      if(cartError){
        memberLog("error","fetch-cloud-cart",cartError);
        throw cartError;
      }
      if(setError){
        memberLog("error","fetch-cloud-set-cart",setError);
        throw setError;
      }
      if(!stillMergingFor(mergeForUserId))return;

      const cloudFav=(favRows||[]).map(x=>x.book_id).filter(Boolean);
      const cloudCart=(cartRows||[]).map(x=>({id:x.book_id,qty:x.quantity}));
      const cloudSets=cloneMemberSetLines((setRows||[]).map(x=>({
        kind:"set",group_id:x.group_id,qty:x.quantity,quote_revision:x.quote_revision
      })));
      const latest=readLocalCartFav();
      const snapshot=preMergeSnapshot&&preMergeSnapshot.userId===String(mergeForUserId)?preMergeSnapshot:null;
      const baselineCart=snapshot?snapshot.cart:latest.cart;
      const baselineFav=snapshot?snapshot.fav:latest.fav;
      const gated=localItemsForMerge(mergeForUserId,baselineCart,baselineFav);
      const foreignCart=(cartRows||[]).filter(row=>row&&row.user_id&&String(row.user_id)!==String(mergeForUserId)).length;
      const decision=mergeSourceDecision(mergeForUserId,Array.isArray(latest.cart)?latest.cart.length:0,cloudCart.length);
      previewShopDebug("merge-fetch",{
        user:idSuffix(mergeForUserId),
        liveUser:idSuffix(user&&user.id),
        owner:decision.owner,
        localCart:decision.rawLocalCount,
        cloudCart:decision.cloudCount,
        gatedLocalCart:gated.localCart.length,
        mergeSource:decision.reason,
        mergeLocal:decision.mergeLocal,
        filterEqUser:idSuffix(mergeForUserId),
        foreignCartRows:foreignCart,
        deferredSync:!shopStateReadyFor(mergeForUserId)
      });
      const pendingIds=[
        ...cloudFav,
        ...cloudCart.map(x=>x.id),
        ...gated.localFav,
        ...gated.localCart.map(x=>x?.id),
        ...latest.fav,
        ...latest.cart.map(x=>x?.id)
      ].map(String).filter(Boolean);
      const idMap=await fetchCanonicalIdMap(pendingIds);
      if(!stillMergingFor(mergeForUserId))return;
      if(typeof window.kutadguShop?.hydrateBooksByIds==="function"){
        await window.kutadguShop.hydrateBooksByIds(pendingIds);
      }
      if(!stillMergingFor(mergeForUserId))return;

      const helpers=window.KutadguLegacyIds;
      const aliases={...idMap,...(helpers?.readPersistedAliasMap?helpers.readPersistedAliasMap():{})};
      const resolveId=id=>memberResolveId(id,aliases);
      let composed=composeMergedShopState(cloudCart,cloudFav,cloudSets,mergeForUserId,resolveId,aliases);
      let mergedFav=composed.fav;
      let mergedCart=composed.cart;
      let mergedSets=composed.sets;
      if(!stillMergingFor(mergeForUserId))return;
      previewShopDebug("merge-write",{
        mergeUser:idSuffix(mergeForUserId),
        liveUser:idSuffix(user&&user.id),
        writeMismatch:String(user&&user.id)!==String(mergeForUserId),
        mergedCart:mergedCart.length,
        mergeSource:decision.reason
      });
      let lastWrittenSig=shopStateSignature(mergedCart,mergedFav,mergedSets);
      try{
        const favWrite=await replaceFavorites(mergedFav,mergeForUserId);
        if(!stillMergingFor(mergeForUserId)||!favWrite||!favWrite.ok){
          writeMergeLock("");
          return;
        }
        const cartWrite=await replaceCart(mergedCart,mergeForUserId);
        if(!stillMergingFor(mergeForUserId)||!cartWrite||!cartWrite.ok){
          writeMergeLock("");
          return;
        }
        const setWrite=await replaceSetCart(mergedSets,mergeForUserId);
        if(!stillMergingFor(mergeForUserId)||!setWrite||!setWrite.ok){
          writeMergeLock("");
          return;
        }
        lastWrittenSig=shopStateSignature(mergedCart,mergedFav,mergedSets);
        composed=composeMergedShopState(cloudCart,cloudFav,cloudSets,mergeForUserId,resolveId,aliases);
        if(shopStateSignature(composed.cart,composed.fav,composed.sets)!==lastWrittenSig){
          mergedCart=composed.cart;
          mergedFav=composed.fav;
          mergedSets=composed.sets;
          const favRewrite=await replaceFavorites(mergedFav,mergeForUserId);
          if(!stillMergingFor(mergeForUserId)||!favRewrite||!favRewrite.ok){
            writeMergeLock("");
            return;
          }
          const cartRewrite=await replaceCart(mergedCart,mergeForUserId);
          if(!stillMergingFor(mergeForUserId)||!cartRewrite||!cartRewrite.ok){
            writeMergeLock("");
            return;
          }
          const setRewrite=await replaceSetCart(mergedSets,mergeForUserId);
          if(!stillMergingFor(mergeForUserId)||!setRewrite||!setRewrite.ok){
            writeMergeLock("");
            return;
          }
          lastWrittenSig=shopStateSignature(mergedCart,mergedFav,mergedSets);
        }
      }catch(saveErr){
        writeMergeLock("");
        throw saveErr;
      }
      if(!stillMergingFor(mergeForUserId))return;
      composed=composeMergedShopState(cloudCart,cloudFav,cloudSets,mergeForUserId,resolveId,aliases);
      mergedCart=composed.cart;
      mergedFav=composed.fav;
      mergedSets=composed.sets;
      const prevCart=Array.isArray(composed.latestCart)?composed.latestCart:[];
      localStorage.setItem(FAV_KEY,JSON.stringify(mergedFav));
      localStorage.setItem(CART_KEY,JSON.stringify(mergedCart));
      localStorage.setItem(SET_CART_KEY,JSON.stringify([...mergedSets,...composed.unsupportedSets]));
      writeShopOwner(String(mergeForUserId));
      writeMergeLock(mergeForUserId);
      shopStateReadyUserId=String(mergeForUserId);
      preMergeSnapshot=null;
      if(shopStateSignature(mergedCart,mergedFav,mergedSets)!==lastWrittenSig){
        syncKey(CART_KEY,mergedCart);
        syncKey(FAV_KEY,mergedFav);
        syncKey(SET_CART_KEY,mergedSets);
      }
      if(typeof window.kutadguShop?.alignCartDisplayAfterMemberSync==="function"){
        window.kutadguShop.alignCartDisplayAfterMemberSync(prevCart);
      }
      previewShopDebug("merge-applied",{
        user:idSuffix(mergeForUserId),
        owner:idSuffix(readShopOwner()),
        localCart:mergedCart.length,
        cloudCart:cloudCart.length,
        mergeSource:decision.reason
      });
      emit("kutadgu-member-state-synced");
    }catch(err){
      writeMergeLock("");
      memberLog("error","member-shop-sync",err);
    }
  })().finally(()=>{
    if(shopSyncUserId===mergeForUserId){
      shopSyncInFlight=null;
      shopSyncUserId=null;
    }
  });
  return shopSyncInFlight;
}
function syncKey(key,value){
  if(!user||blocked||![CART_KEY,SET_CART_KEY,FAV_KEY].includes(key))return;
  const syncForUserId=user.id;
  if(!shopStateReadyFor(syncForUserId)){
    previewShopDebug("sync-key-deferred",{
      key:key===CART_KEY?"cart":key===SET_CART_KEY?"sets":"fav",
      user:idSuffix(syncForUserId),
      count:Array.isArray(value)?value.length:0
    });
    return;
  }
  previewShopDebug("sync-key",{
    key:key===CART_KEY?"cart":key===SET_CART_KEY?"sets":"fav",
    user:idSuffix(syncForUserId),
    count:Array.isArray(value)?value.length:0
  });
  clearTimeout(syncTimers.get(key));
  const run=async()=>{
    try{
      if(!stillMergingFor(syncForUserId))return;
      if(!shopStateReadyFor(syncForUserId))return;
      if(key===FAV_KEY)await replaceFavorites(value,syncForUserId);
      if(key===CART_KEY)await replaceCart(value,syncForUserId);
      if(key===SET_CART_KEY)await replaceSetCart(value,syncForUserId);
    }catch(err){memberLog("error","member-state-save",err)}
    finally{syncTimers.delete(key)}
  };
  syncTimers.set(key,setTimeout(run,0));
}
async function applySession(session,{trackLogin=false,sync=false}={}){
  const proven=session==null?null:provenMemberSession(session);
  const nextUser=proven?proven.user:null;
  const nextId=nextUser&&nextUser.id?String(nextUser.id):"";
  const prevId=user&&user.id?String(user.id):"";
  if(nextId!==prevId)resetMemberShopSyncState();
  user=nextUser;profile=null;blocked=false;
  if(user&&sync)beginPreMergeShopSnapshot(user.id);
  previewShopDebug("apply-session",{
    user:idSuffix(user&&user.id),
    sync:!!sync,
    trackLogin:!!trackLogin,
    owner:idSuffix(readShopOwner()),
    localCart:Array.isArray(safeJson(CART_KEY,[]))?safeJson(CART_KEY,[]).length:0,
    shopReady:shopStateReadyFor(user&&user.id)
  });
  renderButton();emit();
  if(user){
    try{
      await fetchProfile();
      if(profile?.status==="suspended"){
        blocked=true;renderButton();emit();await db.auth.signOut({scope:"local"});user=null;return;
      }
      if(trackLogin&&Date.now()-lastLoginRecordedAt>5000){
        await db.rpc("record_member_login");lastLoginRecordedAt=Date.now();
      }
      await recordVisit();
      if(sync)await mergeShopState();
      await fetchProfile();
    }catch(err){
      initError=err;
      console.warn("Member session setup failed",err);
    }
  }
  renderButton();emit();
}
function queueSession(session,options){
  applyChain=applyChain.then(()=>applySession(session,options)).catch(err=>{
    initError=err;console.warn("Member session queue failed",err);
  });
  return applyChain;
}
async function signUp({email,password,fullName}){
  if(!db)throw new Error("ئەزالىق مۇلازىمىتى تېخى تەييار ئەمەس");
  const result=await db.auth.signUp({
    email,
    password,
    options:{
      data:{full_name:fullName||""},
      emailRedirectTo:new URL("account.html",location.href).href
    }
  });
  if(result.error)throw result.error;
  if(result.data?.session)await queueSession(result.data.session,{trackLogin:true,sync:true});
  return result.data;
}
async function signIn({email,password}){
  if(!db)throw new Error("ئەزالىق مۇلازىمىتى تېخى تەييار ئەمەس");
  const {data,error}=await db.auth.signInWithPassword({email,password});
  if(error)throw error;
  previewShopDebug("sign-in",{
    user:idSuffix(data.user&&data.user.id),
    sessionUser:idSuffix(data.session&&data.session.user&&data.session.user.id),
    sameUser:String(data.user&&data.user.id)===String(data.session&&data.session.user&&data.session.user.id)
  });
  await queueSession(data.session,{trackLogin:true,sync:true});
  return data;
}
function googleAccountRedirectTo(){
  const wwwAccount="https://www.kutadgubilik.com/account.html";
  const host=String(location.hostname||"");
  const origin=String(location.origin||"").replace(/\/+$/,"");
  if(window.kutadguIsProductionAuthHost?window.kutadguIsProductionAuthHost(host):(host==="www.kutadgubilik.com"||host==="kutadgubilik.com")){
    return wwwAccount;
  }
  if(origin && origin!=="null")return origin+"/account.html";
  if(typeof window.kutadguGoogleAccountRedirectTo==="function"){
    const url=String(window.kutadguGoogleAccountRedirectTo()||"");
    if(/\/account\.html$/i.test(url) && url.indexOf("reset-password")===-1)return url;
  }
  return wwwAccount;
}

async function signInWithGoogle(){
  if(!db)throw new Error("ئەزالىق مۇلازىمىتى تېخى تەييار ئەمەس");
  const redirectTo=googleAccountRedirectTo();
  const {data,error}=await db.auth.signInWithOAuth({provider:"google",options:{redirectTo}});
  if(error)throw error;
  return data;
}
async function signOut(){
  if(window.KutadguWebsiteFeedback&&typeof window.KutadguWebsiteFeedback.beginSignOut==="function")window.KutadguWebsiteFeedback.beginSignOut();
  if(window.kutadguShop&&typeof window.kutadguShop.noteCartShareSignOut==="function")window.kutadguShop.noteCartShareSignOut();
  const pending=abandonMemberShopSync();
  previewShopDebug("sign-out",{
    owner:idSuffix(readShopOwner()),
    localCart:Array.isArray(safeJson(CART_KEY,[]))?safeJson(CART_KEY,[]).length:0,
    liveUser:idSuffix(user&&user.id)
  });
  if(db)await db.auth.signOut({scope:"local"});
  if(pending)try{await pending}catch(e){}
  user=null;profile=null;blocked=false;
  if(!user){
    writeShopOwner(SHOP_OWNER_STALE);
    clearLocalCartAndFavorites();
  }
  previewShopDebug("sign-out-done",{
    owner:idSuffix(readShopOwner()),
    localCart:Array.isArray(safeJson(CART_KEY,[]))?safeJson(CART_KEY,[]).length:0,
    liveUser:idSuffix(user&&user.id)
  });
  renderButton();emit();
}
async function resetPassword(email,next="account"){
  if(!db)throw new Error("ئەزالىق مۇلازىمىتى تېخى تەييار ئەمەس");
  const redirectTo=(window.kutadguPasswordResetRedirectTo||function(n){
    const origin=(typeof window.kutadguAuthCallbackOrigin==="function"?window.kutadguAuthCallbackOrigin():"https://www.kutadgubilik.com").replace(/\/+$/,"");
    return origin+"/reset-password.html?type=recovery&next="+encodeURIComponent(n==="admin"?"admin":"account");
  })(next);
  const {error}=await db.auth.resetPasswordForEmail(email,{redirectTo});
  if(error)throw error;
}
async function updateProfile(values){
  if(!db||!user)throw new Error("ئاۋۋال ھېسابىڭىزغا كىرىڭ");
  const allowed={
    full_name:String(values.full_name||"").trim(),
    phone:String(values.phone||"").trim(),
    country:String(values.country||"").trim(),
    city:String(values.city||"").trim(),
    address:String(values.address||"").trim()
  };
  const {data,error}=await db.from("profiles").update(allowed).eq("id",user.id).select().single();
  if(error)throw error;
  profile=data;renderButton();emit();return data;
}
async function getOrders(){
  if(!db||!user)return [];
  const {data,error}=await db.from("orders").select("*").eq("user_id",user.id).order("created_at",{ascending:false});
  if(error)throw error;
  return data||[];
}
async function saveOrder(order){
  if(!db||!user)return {saved:false,reason:"not_signed_in"};
  if(blocked)return {saved:false,reason:"suspended"};
  /* Every order, books only too, is saved from the server quote that built the WhatsApp message; the server quotes again and
     refuses ("stale_quote") when anything changed, so the saved price and the sent price are always the same. */
  if(!order.quote)return {saved:false,reason:"no_quote"};
  const c=order.customer||{};
  const args={
    p_order_no:String(order.orderId||"").trim(),
    p_customer_name:String(c.name||""),
    p_customer_phone:String(c.phone||""),
    p_customer_city:String(c.city||""),
    p_customer_address:String(c.address||""),
    p_delivery_method:String(c.delivery||""),
    p_customer_note:String(c.note||"")
  };
  args.p_quote=order.quote;
  const {data,error}=await db.rpc("create_member_volume_order",args);
  if(error){
    const blob=String(error.message||error.details||error.hint||error.code||"");
    if(/insufficient_stock|stale_quote|expired_quote|volume_sold_as_set_only/i.test(blob)){
      const reason=/insufficient_stock/i.test(blob)?"insufficient_stock":/expired_quote/i.test(blob)?"expired_quote":/stale_quote/i.test(blob)?"stale_quote":"volume_sold_as_set_only";
      const wrapped=new Error(reason);
      wrapped.details=error.details;
      wrapped.hint=error.hint;
      wrapped.cause=error;
      throw wrapped;
    }
    throw error;
  }
  const row=Array.isArray(data)?data[0]:data;
  if(!row)return {saved:false,reason:"db_error"};
  return {saved:true,order:row};
}

// An email link that was already used or has timed out comes back with an error in the address, and the sign-in
// library answers any such error by dropping the stored session. Take it out before the library reads the address,
// so that no link can sign a reader out.
let linkExpired=false;
function takeLinkError(){
  try{
    const url=new URL(location.href),hash=new URLSearchParams(url.hash.replace(/^#/,""));
    const keys=["error","error_code","error_description"];
    const inHash=keys.some(key=>hash.has(key)),inQuery=keys.some(key=>url.searchParams.has(key));
    if(!inHash&&!inQuery)return;
    linkExpired=hash.get("error_code")==="otp_expired"||url.searchParams.get("error_code")==="otp_expired";
    keys.forEach(key=>{url.searchParams.delete(key);hash.delete(key)});
    // "#signup" and other plain fragments stay as they are: rewrite the fragment only when the error was in it
    if(inHash){hash.delete("sb");url.hash=hash.toString()}
    history.replaceState(history.state,"",url.pathname+url.search+url.hash);
  }catch(error){}
}

const api=window.KutadguMember={
  ready,
  linkExpired:()=>linkExpired,
  configured,
  sessionBootDone:()=>sessionBootDone,
  getClient:()=>db,
  getUser:()=>user,
  getProfile:()=>profile,
  isBlocked:()=>blocked,
  refreshProfile:fetchProfile,
  MEMBER_AUTH_STORAGE_KEY:memberAuthStorageKey(),
  memberAuthStorageKey,
  signUp,signIn,signInWithGoogle,signOut,resetPassword,updateProfile,getOrders,saveOrder,syncKey,applyFieldDirections,
  readShopOwner,writeShopOwner,shouldMergeLocalForUser,localItemsForMerge,shopStateReadyFor,
  peekPersistedShopUserId,currentShopUserId,shopOwnerAllowsLocalDisplay,refreshSafeCartCount,
  preMergeCartIntent,applyPreMergeCartIntent,preMergeSetIntent,applyPreMergeSetIntent,preMergeFavIntent,applyPreMergeFavIntent,
  cartReconcilePlan,setCartReconcilePlan,favReconcilePlan,
  SHOP_OWNER_KEY,SHOP_OWNER_GUEST,SHOP_OWNER_STALE,SET_CART_KEY
};

async function init(){
  takeLinkError();
  enableSmartFieldDirections();ensureStyle();renderButton();refreshSafeCartCount();
  if(!configured()){initError=new Error("Supabase سەپلىمىسى يوق");sessionBootDone=true;readyResolve(api);emit();return}
  try{
    await loadSdk();
    const cfg=liveConfig();
    if(typeof window.kutadguForgetLegacySharedAuthStorage==="function")window.kutadguForgetLegacySharedAuthStorage();
    db=window.supabase.createClient(cfg.url,cfg.anonKey||cfg.publishableKey,{
      auth:memberAuthOptions()
    });
    db.auth.onAuthStateChange((event,session)=>{
      const feedbackApi=window.KutadguWebsiteFeedback;
      if(feedbackApi&&typeof feedbackApi.noteAuthUser==="function"){
        const provenAuth=event==="SIGNED_OUT"?null:provenMemberSession(session);
        feedbackApi.noteAuthUser(provenAuth&&provenAuth.user&&provenAuth.user.id?String(provenAuth.user.id):"");
      }
      if(event==="SIGNED_OUT"){
        abandonMemberShopSync();
        recoveredIdentityId="signed-out";
        user=null;profile=null;blocked=false;
        if(window.KutadguWebsiteFeedback&&typeof window.KutadguWebsiteFeedback.beginSignOut==="function")window.KutadguWebsiteFeedback.beginSignOut();
      }
      if(event==="INITIAL_SESSION"||event==="TOKEN_REFRESHED"||event==="USER_UPDATED"){
        if(recoveredIdentityId==="signed-out")return;
        const proven=provenMemberSession(session);
        const nextId=String(proven&&proven.user&&proven.user.id||"");
        const prevId=String(user&&user.id||"");
        if(!proven)return;
        if(nextId&&nextId===prevId){user=proven.user;emit();return}
        queueRecoveredSession(proven);
        return;
      }
      const isLogin=event==="SIGNED_IN";
      if(isLogin)recoveredIdentityId="";
      setTimeout(()=>queueSession(session,{trackLogin:isLogin,sync:isLogin}),0);
    });
    const proven=await recoverProvenMemberSession();
    if(!user)await queueRecoveredSession(proven);
    await applyChain;
  }catch(err){initError=err;console.warn("Member system failed to initialize",err);renderButton();emit()}
  sessionBootDone=true;
  readyResolve(api);
  emit();
}

if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",init,{once:true});else init();
})();

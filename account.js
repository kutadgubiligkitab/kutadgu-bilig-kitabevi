(function(){
"use strict";
const $=s=>document.querySelector(s);
const api=()=>window.KutadguMember;
function catalogBooksHref(){
  const host=String(location.hostname||"");
  return (/\.pages\.dev$/i.test(host)||host==="localhost"||host==="127.0.0.1")?"books.html":"/books";
}
const statusLabels={prepared:"تەييارلاندى",confirmed:"جەزملەشتۈرۈلدى",processing:"تەييارلىنىۋاتىدۇ",shipped:"كارگوغا بېرىلدى",completed:"تاماملاندى",cancelled:"بىكار قىلىندى"};
let accountRenderSeq=0;
let paintedUserId="";

function currentUserId(){
  try{
    const user=api()&&api().getUser&&api().getUser();
    return user&&user.id?String(user.id):"";
  }catch(e){return ""}
}
function beginAccountRender(){
  return {seq:++accountRenderSeq,uid:currentUserId()};
}
function isCurrentAccountRender(token){
  return !!(token && token.seq===accountRenderSeq && token.uid && token.uid===currentUserId());
}
function invalidateAccountRenders(){
  accountRenderSeq++;
  paintedUserId="";
}

function showStatus(el,message,type=""){
  if(!el)return;el.hidden=false;el.textContent=message;el.className=`account-status ${type}`.trim();
}
// What a reader can act on. Supabase answers in English; anything not listed here is shown as before.
const AUTH_TEXT={
  weak:"بۇ پارول بەك ئاددىي، ئاسان تېپىۋالغىلى بولىدۇ. باشقا پارول تاللاڭ.",
  short:"پارول كەم دېگەندە 8 ھەرپ ياكى بەلگە بولسۇن.",
  soon:"بىر مىنۇتتىن كېيىن قايتا سىناڭ.",
  unconfirmed:"ئېلخەت جەزملەنمىگەن. ساندۇقىڭىزدىكى ئۇلانمىنى بېسىڭ، ئاندىن كىرىڭ."
};
function authProblem(err){
  const code=String(err&&err.code||"");
  const message=String((err&&(err.message||err))||"");
  if(code==="weak_password"||/password is known to be weak|password should be at least/i.test(message)){
    const short=(err&&err.reasons||[]).includes("length")||/should be at least/i.test(message);
    return short?"short":"weak";
  }
  if(code==="over_email_send_rate_limit"||/only request this after|email rate limit exceeded/i.test(message))return "soon";
  if(code==="email_not_confirmed"||/email not confirmed/i.test(message))return "unconfirmed";
  return "";
}
let resendEmail="",resendTimer=0;
function offerResend(email){
  resendEmail=email;
  const box=$("#resendBox");if(box)box.hidden=!email;
}
// an email link that no longer works: say so, with the way to a new one right under it
let expiredLink=false;
function showExpiredLink(){
  if(!expiredLink)return;
  showStatus($("#authStatus"),"بۇ ئۇلانمىنىڭ ۋاقتى ئۆتۈپ كەتتى. ئېلخەت ۋە پارولىڭىز بىلەن كىرىڭ. پارولىڭىزنى ئۇنتۇغان بولسىڭىز، يېڭى ئۇلانما ئەۋەتىڭ.","warn");
  $("#expiredLinkBox").hidden=false;
}
function dropExpiredLink(){
  expiredLink=false;
  $("#expiredLinkBox").hidden=true;
}
async function sendResetLink(){
  const email=$("#loginEmail").value.trim();
  if(!email){showStatus($("#authStatus"),"ئاۋۋال ئېلخەت ئادرېسىڭىزنى كىرگۈزۈڭ.","warn");$("#loginEmail").focus();return}
  try{await api().resetPassword(email,"account");dropExpiredLink();showStatus($("#authStatus"),"پارول يېڭىلاش ئۇلانمىسى ئېلخەتكە ئەۋەتىلدى.","ok")}
  catch(err){const problem=authProblem(err);showStatus($("#authStatus"),problem?AUTH_TEXT[problem]:"ئۇلانما ئەۋەتىش مەغلۇپ بولدى: "+(err.message||err),"error")}
}
// The page's own library would ask for a link that carries sign-in tokens, so a mail scanner that opens it
// would receive them. Ask for a one-time code instead: only this browser holds the key that can use it.
async function requestConfirmationEmail(email){
  const cfg=window.KUTADGU_SUPABASE_CONFIG,key=cfg.anonKey||cfg.publishableKey;
  const verifier=Array.from(crypto.getRandomValues(new Uint8Array(48)),b=>b.toString(16).padStart(2,"0")).join("");
  const digest=new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(verifier)));
  const challenge=btoa(String.fromCharCode(...digest)).replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/,"");
  const redirect=new URL("account.html",location.href).href;
  const response=await fetch(cfg.url+"/auth/v1/resend?redirect_to="+encodeURIComponent(redirect),{
    method:"POST",
    headers:{apikey:key,Authorization:"Bearer "+key,"Content-Type":"application/json"},
    body:JSON.stringify({type:"signup",email,code_challenge:challenge,code_challenge_method:"s256"})
  });
  if(!response.ok){
    const body=await response.json().catch(()=>({}));
    const error=new Error(body.msg||body.message||String(response.status));
    error.code=body.error_code||"";
    throw error;
  }
  localStorage.setItem(window.kutadguMemberAuthStorageKey()+"-code-verifier",JSON.stringify(verifier));
}
async function resendConfirmation(){
  const button=$("#resendConfirm"),email=resendEmail;
  if(!email)return;
  button.disabled=true;
  try{
    await requestConfirmationEmail(email);
    showStatus($("#authStatus"),AUTH_TEXT.unconfirmed,"ok");
  }catch(err){
    const problem=authProblem(err);
    showStatus($("#authStatus"),problem?AUTH_TEXT[problem]:"ئۇلانما ئەۋەتىش مەغلۇپ بولدى: "+(err.message||err),"error");
  }
  // one email a minute: the server refuses sooner requests anyway
  clearTimeout(resendTimer);
  resendTimer=setTimeout(()=>{button.disabled=false},60000);
}
// Should an email link still come back with tokens in the address, this client does not use them:
// take them out of the address bar and the history.
function dropUnusedEmailTokens(){
  const hash=new URLSearchParams(String(location.hash||"").replace(/^#/,""));
  if(hash.get("type")==="signup"&&hash.get("access_token"))history.replaceState(null,"",location.pathname+location.search);
}
function customerLoginErrorMessage(err){
  const message=String((err&&(err.message||err))||"").trim();
  if(/invalid login credentials|invalid_credentials|invalid_grant/i.test(message)){
    return "ئېلخەت ياكى پارول توغرا ئەمەس. قايتا تەكشۈرۈپ كىرىڭ.";
  }
  const problem=authProblem(err);
  if(problem==="unconfirmed"||problem==="soon")return AUTH_TEXT[problem];
  if(!message)return "كىرىش مەغلۇپ بولدى. قايتا سىناڭ.";
  return "كىرىش مەغلۇپ بولدى: "+message;
}
function clearStatus(el){if(el)el.hidden=true}
function dateText(value){
  if(!value)return "—";
  const d=new Date(value);if(Number.isNaN(d.getTime()))return "—";
  const two=n=>String(n).padStart(2,"0");
  return `${d.getFullYear()}-يىلى ${d.getMonth()+1}-ئاينىڭ ${d.getDate()}-كۈنى، ${two(d.getHours())}:${two(d.getMinutes())}`;
}
function money(value){return `${Number(value||0).toLocaleString("tr-TR")} ₺`}
function esc(value){return String(value??"").replace(/[&<>"']/g,m=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[m]))}
function setBusy(form,busy,text){
  const button=form?.querySelector('button[type="submit"]');if(!button)return;
  if(!button.dataset.label)button.dataset.label=button.textContent;
  button.disabled=busy;button.textContent=busy?text:button.dataset.label;
}
function setupPasswordToggles(){
  document.querySelectorAll("[data-password-toggle]").forEach(button=>{
    button.addEventListener("click",()=>{
      const input=document.getElementById(button.dataset.passwordToggle);if(!input)return;
      const visible=input.type==="password";
      input.type=visible?"text":"password";
      button.classList.toggle("is-visible",visible);
      button.setAttribute("aria-pressed",visible?"true":"false");
      button.setAttribute("aria-label",visible?"پارولنى يوشۇرۇش":"پارولنى كۆرسىتىش");
      input.focus({preventScroll:true});
      const end=input.value.length;try{input.setSelectionRange(end,end)}catch(e){}
    });
  });
}
function showPanel(id){
  ["accountLoading","accountSetup","authPanel","memberPanel"].forEach(name=>{const el=$("#"+name);if(el)el.hidden=name!==id});
}
let authTabChosen=false;
let initialAuthPainted=false;
function signupEntryRequested(){
  try{
    if(typeof location==="undefined"||!location)return false;
    return String(location.hash||"")==="#signup";
  }catch(e){return false}
}
function switchTab(tab){
  document.querySelectorAll("[data-auth-tab]").forEach(btn=>{
    const active=btn.dataset.authTab===tab;btn.classList.toggle("is-active",active);btn.setAttribute("aria-selected",active?"true":"false");
  });
  $("#loginForm").hidden=tab!=="login";$("#signupForm").hidden=tab!=="signup";
  $("#authTitle").textContent=tab==="signup"?"يېڭى ئەزالىق ئېچىڭ":"ھېسابىڭىزغا كىرىڭ";
  $("#authSubtitle").textContent=tab==="signup"?"بىر مىنۇتتا ھېساب قۇرۇپ، كىتابلىرىڭىزنى ساقلاڭ.":"ياقتۇرغان كىتاب، سېۋەت ۋە زاكازلىرىڭىزنى كۆرۈڭ.";
  clearStatus($("#authStatus"));
  offerResend("");
  $("#expiredLinkBox").hidden=true;
}
function hideBookStaffEntry(){
  const entry=$("#bookStaffEntry");
  if(entry)entry.hidden=true;
}
function isActiveBookStaffResult(data){
  if(data===true)return true;
  if(data===false||data==null)return false;
  if(Array.isArray(data))return data[0]===true;
  return false;
}
async function refreshBookStaffEntry(token){
  hideBookStaffEntry();
  if(!token||!isCurrentAccountRender(token))return;
  const member=api();
  const user=member&&member.getUser&&member.getUser();
  if(!user||!user.id)return;
  let client=null;
  try{client=member.getClient&&member.getClient()}catch(e){return}
  if(!client||typeof client.rpc!=="function")return;
  try{
    const result=await client.rpc("is_kutadgu_book_staff");
    if(result&&result.error)return;
    if(!isCurrentAccountRender(token))return;
    if(isActiveBookStaffResult(result&&result.data)){
      const entry=$("#bookStaffEntry");
      if(entry)entry.hidden=false;
    }
  }catch(e){}
}
function clearPrivateAccountUi(){
  hideBookStaffEntry();
  const welcome=$("#memberWelcome");if(welcome)welcome.textContent="ھېسابىم";
  const email=$("#memberEmail");if(email)email.textContent="";
  const created=$("#memberCreated");if(created)created.textContent="—";
  const lastSeen=$("#memberLastSeen");if(lastSeen)lastSeen.textContent="—";
  const visits=$("#memberVisits");if(visits)visits.textContent="0";
  const orders=$("#memberOrders");if(orders)orders.textContent="0";
  const name=$("#profileName");if(name)name.value="";
  const phone=$("#profilePhone");if(phone)phone.value="";
  const country=$("#profileCountry");if(country)country.value="";
  const city=$("#profileCity");if(city)city.value="";
  const address=$("#profileAddress");if(address)address.value="";
  const list=$("#orderList");if(list)list.innerHTML="";
  clearStatus($("#profileStatus"));
}
function showUnauthenticatedAccount(){
  invalidateAccountRenders();
  clearPrivateAccountUi();
  if(!initialAuthPainted){
    initialAuthPainted=true;
    switchTab(signupEntryRequested()?"signup":"login");
  }else if(!authTabChosen&&signupEntryRequested()){
    switchTab("signup");
  }else{
    switchTab("login");
  }
  showPanel("authPanel");
  showExpiredLink();
}
function showBlockedAccount(){
  invalidateAccountRenders();
  clearPrivateAccountUi();
  showPanel("authPanel");
  showStatus($("#authStatus"),"بۇ ھېساب باشقۇرغۇچى تەرىپىدىن ۋاقىتلىق توختىتىلغان.","error");
}
async function renderOrders(token){
  const host=$("#orderList");
  try{
    const orders=await api().getOrders();
    if(!isCurrentAccountRender(token))return;
    $("#memberOrders").textContent=orders.length;
    if(!orders.length){host.innerHTML='<div class="account-empty">ھازىرچە زاكاز تارىخى يوق.<br><a href="${esc(catalogBooksHref())}">كىتاب كۆرۈش</a></div>';return}
    host.innerHTML=orders.map(order=>{
      const items=Array.isArray(order.items)?order.items:[];
      return `<article class="member-order">
        <div class="member-order-head">
          <div><div class="member-order-no">${esc(order.order_no)}</div><div class="member-order-date">${dateText(order.created_at)}</div></div>
          <div class="member-order-side">
            <span class="member-order-status is-${esc(order.status)}">${esc(statusLabels[order.status]||order.status)}</span>
            <div class="member-order-meta">${Number(order.total_qty)||0} دانە كىتاب · ${money(order.total)}</div>
          </div>
        </div>
        <div class="member-order-items">${items.map(x=>{
          if(x&&x.kind==="set"){
            const count=Array.isArray(x.components)?x.components.length:0;
            return `${esc(x.title||"تولۇق توپلام")} — تولۇق توپلام × ${Number(x.qty)||1} (${count} جىلد)`;
          }
          return `${esc(x.title||x.book_id||"كىتاب")} × ${Number(x.qty)||1}`;
        }).join(" · ")}</div>
      </article>`;
    }).join("");
  }catch(err){
    if(!isCurrentAccountRender(token))return;
    host.innerHTML=`<div class="account-empty">زاكازلارنى ئوقۇش مەغلۇپ بولدى: ${esc(err.message||err)}</div>`;
  }
}
async function renderMember(){
  const token=beginAccountRender();
  const member=api(),user=member.getUser(),profile=member.getProfile();
  if(!token.uid||!user){showUnauthenticatedAccount();return}
  authTabChosen=true;
  if(!isCurrentAccountRender(token))return;
  expiredLink=false;
  showPanel("memberPanel");
  $("#memberWelcome").textContent=profile?.full_name||"ھېسابىم";
  $("#memberEmail").textContent=user.email||profile?.email||"";
  $("#memberCreated").textContent=dateText(profile?.created_at||user.created_at);
  $("#memberLastSeen").textContent=dateText(profile?.last_seen_at);
  $("#memberVisits").textContent=Number(profile?.visit_count)||0;
  $("#profileName").value=profile?.full_name||"";
  $("#profilePhone").value=profile?.phone||"";
  $("#profileCountry").value=profile?.country||"";
  $("#profileCity").value=profile?.city||"";
  $("#profileAddress").value=profile?.address||"";
  paintedUserId=token.uid;
  if(api().applyFieldDirections)api().applyFieldDirections(document);
  if(!isCurrentAccountRender(token))return;
  await renderOrders(token);
  if(!isCurrentAccountRender(token))return;
  await refreshBookStaffEntry(token);
}
function onMemberChange(){
  if(api().isBlocked()){showBlockedAccount();return}
  const uid=currentUserId();
  if(!uid){showUnauthenticatedAccount();return}
  if(uid===paintedUserId)return;
  invalidateAccountRenders();
  clearPrivateAccountUi();
  renderMember();
}
async function init(){
  setupPasswordToggles();
  document.querySelectorAll("[data-auth-tab]").forEach(btn=>btn.onclick=()=>{authTabChosen=true;expiredLink=false;switchTab(btn.dataset.authTab)});
  document.addEventListener("kutadgu-member-change",onMemberChange);
  $("#resendConfirm").addEventListener("click",resendConfirmation);
  $("#resendCancel").addEventListener("click",()=>{offerResend("");clearStatus($("#authStatus"))});
  $("#expiredLinkSend").addEventListener("click",sendResetLink);
  $("#expiredLinkCancel").addEventListener("click",()=>{dropExpiredLink();clearStatus($("#authStatus"))});
  try{
    await api().ready;
    expiredLink=!!api().linkExpired?.();
    dropUnusedEmailTokens();
    if(!api().configured()){showPanel("accountSetup");return}
    if(api().isBlocked()){showBlockedAccount();return}
    await renderMember();
  }catch(err){showPanel("accountSetup")}

  $("#loginForm").addEventListener("submit",async e=>{
    e.preventDefault();const form=e.currentTarget;clearStatus($("#authStatus"));offerResend("");dropExpiredLink();setBusy(form,true,"كىرىۋاتىدۇ...");
    const email=$("#loginEmail").value.trim();
    try{
      await api().signIn({email,password:$("#loginPassword").value});
      await renderMember();
    }catch(err){
      showStatus($("#authStatus"),customerLoginErrorMessage(err),"error");
      if(authProblem(err)==="unconfirmed")offerResend(email);
    }
    finally{setBusy(form,false)}
  });

  $("#googleSignIn").addEventListener("click",async e=>{
    const button=e.currentTarget;
    clearStatus($("#authStatus"));
    if(!button.dataset.label)button.dataset.label=button.innerHTML;
    button.disabled=true;button.querySelector("span").textContent="Google غا ئۇلىنىۋاتىدۇ...";
    try{
      await api().signInWithGoogle();
    }catch(err){
      const message=String(err.message||err);
      const friendly=/provider.*not enabled|unsupported provider/i.test(message)
        ?"Google ئارقىلىق كىرىش تېخى Supabase تا قوزغىتىلمىدى."
        :"Google ئارقىلىق كىرىش مەغلۇپ بولدى: "+message;
      showStatus($("#authStatus"),friendly,"error");
      button.disabled=false;button.innerHTML=button.dataset.label;
    }
  });

  $("#signupForm").addEventListener("submit",async e=>{
    e.preventDefault();const form=e.currentTarget,p1=$("#signupPassword").value,p2=$("#signupConfirm").value;
    clearStatus($("#authStatus"));offerResend("");
    if(p1!==p2){showStatus($("#authStatus"),"ئىككى پارول بىر-بىرىگە ماس كەلمىدى.","warn");return}
    setBusy(form,true,"ھېساب ئېچىلىۋاتىدۇ...");
    try{
      const email=$("#signupEmail").value.trim();
      const data=await api().signUp({email,password:p1,fullName:$("#signupName").value.trim()});
      if(data.session)await renderMember();
      else{authTabChosen=true;switchTab("login");$("#loginEmail").value=email;showStatus($("#authStatus"),"ئەزالىق قۇرۇلدى. ئېلخەتتىكى جەزملەشتۈرۈش ئۇلانمىسىنى بېسىپ ئاندىن كىرىڭ.","ok");offerResend(email)}
    }catch(err){
      const problem=authProblem(err);
      showStatus($("#authStatus"),problem?AUTH_TEXT[problem]:"ئەزالىق ئېچىش مەغلۇپ بولدى: "+(err.message||err),"error");
    }
    finally{setBusy(form,false)}
  });

  $("#forgotPassword").onclick=sendResetLink;

  $("#memberLogout").onclick=async()=>{
    await api().signOut();
    if(!currentUserId())showUnauthenticatedAccount();
  };
  $("#profileForm").addEventListener("submit",async e=>{
    e.preventDefault();const form=e.currentTarget;clearStatus($("#profileStatus"));setBusy(form,true,"ساقلىنىۋاتىدۇ...");
    try{
      await api().updateProfile({full_name:$("#profileName").value,phone:$("#profilePhone").value,country:$("#profileCountry").value,city:$("#profileCity").value,address:$("#profileAddress").value});
      showStatus($("#profileStatus"),"ئارخىپىڭىز ساقلاندى.","ok");await renderMember();
    }catch(err){showStatus($("#profileStatus"),"ساقلاش مەغلۇپ بولدى: "+(err.message||err),"error")}
    finally{setBusy(form,false)}
  });
}
if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",init,{once:true});else init();
})();

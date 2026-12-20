/* New admin: searched books the bookshop does not have (weekly list). Read-only. */
(function(){
"use strict";
const $=(s,r)=>(r||document).querySelector(s);
const esc=v=>String(v==null?"":v).replace(/[&<>"]/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[c]));
const S={days:7,busy:false,data:null,error:"",loaded:false};
let host=null;

function db(){return window.__kutadguAdminDb||null}
async function fetchList(days){
  if(typeof window.__kutadguMissingRpc==="function")return window.__kutadguMissingRpc(days);
  const client=db();
  if(!client)throw new Error("NO_CLIENT");
  const {data,error}=await client.rpc("get_kutadgu_missing_searches",{p_days:days});
  if(error)throw error;
  return data;
}
function fmtDate(v){
  try{return new Intl.DateTimeFormat("en-GB",{day:"2-digit",month:"2-digit",timeZone:"Europe/Istanbul"}).format(new Date(v))}catch(e){return ""}
}
function render(){
  if(!host)return;
  const d=S.data;
  const items=d&&Array.isArray(d.items)?d.items:[];
  let body="";
  if(S.busy&&!d)body='<p class="kn-hint">يۈكلىنىۋاتىدۇ…</p>';
  else if(S.error)body='<p class="kn-hint" role="alert">'+esc(S.error)+'</p><button type="button" class="kn-tab" data-kn-miss="reload">قايتا سىناش</button>';
  else if(!items.length)body='<p class="kn-hint">بۇ ۋاقىتتا تېپىلمىغان ئىزدەش يوق.</p>';
  else{
    body='<ul class="kn-miss-list">'+items.map(it=>
      '<li class="kn-miss-row"><span class="kn-miss-word" dir="auto">'+esc(it.query)+'</span><span class="kn-miss-n">'+esc(it.searches)+'</span></li>').join("")+'</ul>';
  }
  const summary=d&&!S.error?'<p class="kn-hint">'+esc(d.total_words)+' خىل سۆز، جەمئىي '+esc(d.total_searches)+' قېتىم ئىزدەلگەن'+
    (d.ask_taps?'؛ كىتابخانىدىن سوراش كۇنۇپكىسى '+esc(d.ask_taps)+' قېتىم بېسىلغان':'')+'.</p>':"";
  host.innerHTML=
    '<h2>تېپىلمىغانلار</h2>'+
    '<p class="admin-help">ئىزدەلگەن، لېكىن كىتابخانىدا يوق كىتابلار. ئوخشاش يېزىلىشتىكىلەر بىرلا قۇر بولۇپ ساناقلىنىدۇ.</p>'+
    '<div class="kn-tabs" role="group" aria-label="ۋاقىت">'+
      '<button type="button" class="kn-tab'+(S.days===7?' is-on':'')+'" data-kn-miss="7" aria-pressed="'+(S.days===7)+'">7 كۈن</button>'+
      '<button type="button" class="kn-tab'+(S.days===30?' is-on':'')+'" data-kn-miss="30" aria-pressed="'+(S.days===30)+'">30 كۈن</button>'+
    '</div>'+summary+body+
    (items.length?'<button type="button" class="kn-tab" data-kn-miss="copy">تىزىملىكنى كۆچۈرۈش</button><span class="kn-hint" data-kn-miss-note></span>':"");
}
async function load(){
  if(S.busy)return;
  S.busy=true;S.error="";render();
  try{S.data=await fetchList(S.days)}
  catch(e){
    const m=String((e&&(e.message||e.details))||"");
    S.data=null;
    S.error=/AAL2|admin only|NO_CLIENT/.test(m)?"بۇ تىزىملىك ئۈچۈن ئىككى باسقۇچلۇق كىرىش لازىم.":"تىزىملىكنى يۈكلىگىلى بولمىدى. قايتا سىناڭ.";
  }
  S.busy=false;S.loaded=true;render();
}
async function copyList(){
  const items=S.data&&S.data.items||[];
  const text=items.map(it=>it.query+"\t"+it.searches).join("\n");
  let ok=false;
  try{await navigator.clipboard.writeText(text);ok=true}catch(e){
    try{const t=document.createElement("textarea");t.value=text;document.body.appendChild(t);t.select();ok=document.execCommand("copy");t.remove()}catch(e2){}
  }
  const n=$("[data-kn-miss-note]",host);
  if(n)n.textContent=ok?"كۆچۈرۈلدى":"كۆچۈرگىلى بولمىدى";
}
function setup(){
  const pane=$('[data-kn-pane="insights"]');
  if(!pane||$("#knMissing"))return;
  host=document.createElement("section");
  host.id="knMissing";host.className="admin-card kn-missing";
  pane.appendChild(host);
  render();
  host.addEventListener("click",e=>{
    const b=e.target.closest("[data-kn-miss]");if(!b)return;
    const v=b.getAttribute("data-kn-miss");
    if(v==="7"||v==="30"){S.days=Number(v);S.data=null;load()}
    else if(v==="reload")load();
    else if(v==="copy")copyList();
  });
  const start=()=>{if(!S.loaded&&!S.busy)load()};
  if("IntersectionObserver" in window){
    const io=new IntersectionObserver(es=>{if(es.some(x=>x.isIntersecting)){start()}});
    io.observe(host);
  }else start();
  const refresh=$("#knStatsRefresh");
  if(refresh)refresh.addEventListener("click",()=>{S.data=null;load()});
}
if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",setup);else setup();
})();

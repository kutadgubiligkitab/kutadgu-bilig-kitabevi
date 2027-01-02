/* New admin: searches with no result, shop or free reading, from the website and the app (weekly list). Read-only. */
(function(){
"use strict";
const $=(s,r)=>(r||document).querySelector(s);
const esc=v=>String(v==null?"":v).replace(/[&<>"]/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[c]));
const S={days:7,area:"shop",busy:false,data:null,error:"",loaded:false,seq:0};
const SOURCES={web:"تور بېكەت",app:"دېتال"};
let host=null;

function db(){return window.__kutadguAdminDb||null}
async function fetchList(days,area){
  if(typeof window.__kutadguMissingRpc==="function")return window.__kutadguMissingRpc(days,area);
  const client=db();
  if(!client)throw new Error("NO_CLIENT");
  const {data,error}=await client.rpc("get_kutadgu_missing_searches",{p_days:days,p_area:area});
  if(error)throw error;
  return data;
}
function fmtDate(v){
  try{return new Intl.DateTimeFormat("en-GB",{day:"2-digit",month:"2-digit",timeZone:"Europe/Istanbul"}).format(new Date(v))}catch(e){return ""}
}
function sourceLabels(it){
  const names=(Array.isArray(it.sources)?it.sources:[]).filter(x=>SOURCES[x]).map(x=>'<span class="kn-miss-src">'+SOURCES[x]+'</span>').join("");
  return names?'<span class="kn-miss-srcs">'+names+'</span>':"";
}
function tab(value,label,on){
  return '<button type="button" class="kn-tab'+(on?' is-on':'')+'" data-kn-miss="'+value+'" aria-pressed="'+on+'">'+label+'</button>';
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
      '<li class="kn-miss-row"><span class="kn-miss-word" dir="auto">'+esc(it.query)+'</span>'+sourceLabels(it)+'<span class="kn-miss-n">'+esc(it.searches)+'</span></li>').join("")+'</ul>';
  }
  const summary=d&&!S.error?'<p class="kn-hint">'+esc(d.total_words)+' خىل سۆز، جەمئىي '+esc(d.total_searches)+' قېتىم ئىزدەلگەن'+
    (d.ask_taps?'؛ كىتابخانىدىن سوراش كۇنۇپكىسى '+esc(d.ask_taps)+' قېتىم بېسىلغان':'')+'.</p>':"";
  host.innerHTML=
    '<h2>تېپىلمىغانلار</h2>'+
    '<div class="kn-tabs" role="group">'+tab("shop","دۇكان",S.area==="shop")+tab("reading","ئوقۇش",S.area==="reading")+'</div>'+
    /* the first sentence speaks of the bookshop, so the free-reading list leaves it out */
    '<p class="admin-help">'+(S.area==="shop"?'ئىزدەلگەن، لېكىن كىتابخانىدا يوق كىتابلار. ':'')+'ئوخشاش يېزىلىشتىكىلەر بىرلا قۇر بولۇپ ساناقلىنىدۇ.</p>'+
    '<div class="kn-tabs" role="group" aria-label="ۋاقىت">'+tab("7","7 كۈن",S.days===7)+tab("30","30 كۈن",S.days===30)+
    '</div>'+summary+body+
    (items.length?'<button type="button" class="kn-tab" data-kn-miss="copy">تىزىملىكنى كۆچۈرۈش</button><span class="kn-hint" data-kn-miss-note></span>':"");
}
async function load(){
  /* only the newest request may fill the list: an older answer must not land under another filter */
  const mine=++S.seq;
  S.busy=true;S.error="";render();
  let data=null,error="";
  try{data=await fetchList(S.days,S.area)}
  catch(e){
    const m=String((e&&(e.message||e.details))||"");
    error=/AAL2|admin only|NO_CLIENT/.test(m)?"بۇ تىزىملىك ئۈچۈن ئىككى باسقۇچلۇق كىرىش لازىم.":"تىزىملىكنى يۈكلىگىلى بولمىدى. قايتا سىناڭ.";
  }
  if(mine!==S.seq)return;
  S.data=data;S.error=error;S.busy=false;S.loaded=true;render();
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
    else if(v==="shop"||v==="reading"){S.area=v;S.data=null;load()}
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

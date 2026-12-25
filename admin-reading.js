(function(root){
  "use strict";
  const Core=root.KutadguReadingAdminCore;
  const $=selector=>document.querySelector(selector);
  const state={db:null,list:[],current:null,uploading:false,abort:null,poll:null,bookId:null,onMount:null};

  function esc(value){
    const safe=root.KutadguSafeUrl;
    if(safe&&safe.escapeHtml)return safe.escapeHtml(value);
    return String(value==null?"":value).replace(/[&<>"']/g,ch=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[ch]));
  }
  function fmtBytes(n){
    n=Number(n)||0;
    if(n>=1048576)return (n/1048576).toFixed(1)+" MB";
    return Math.max(1,Math.round(n/1024))+" KB";
  }
  function fmtDate(v){try{return v?new Date(v).toLocaleString("ug-CN",{hour12:false}):""}catch(e){return ""}}

  async function token(){
    const {data}=await state.db.auth.getSession();
    return data&&data.session?data.session.access_token:"";
  }
  async function rpc(name,args){
    let timer=null;
    const slow=new Promise(resolve=>{timer=setTimeout(()=>resolve({data:null,error:{message:"network",code:"timeout"}}),30000)});
    try{return await Promise.race([state.db.rpc(name,args||{}),slow])}
    finally{clearTimeout(timer)}
  }
  // Every request has a time limit and can be cancelled, so a dead connection never leaves the page waiting for ever.
  const POST_TIMEOUT={init:30000,complete:180000,abort:30000,prepare:30000};
  const PART_STALL_MS=60000,PART_REPLY_MS=120000;
  const stopped=()=>Object.assign(new Error("aborted"),{aborted:true,fatal:true});
  const http={
    async post(path,opts){
      const outer=opts&&opts.signal;
      if(outer&&outer.aborted)throw stopped();
      const ctl=new AbortController(),stop=()=>ctl.abort();
      const timer=setTimeout(stop,POST_TIMEOUT[String(path).split("/").pop()]||60000);
      if(outer)outer.addEventListener("abort",stop);
      try{
        const res=await fetch(path,{method:"POST",headers:{Authorization:"Bearer "+await token()},signal:ctl.signal});
        let body=null;try{body=await res.json()}catch(e){}
        return {status:res.status,body};
      }catch(e){throw outer&&outer.aborted?stopped():new Error("network")}
      finally{clearTimeout(timer);if(outer)outer.removeEventListener("abort",stop)}
    },
    async putPart(path,blob,onBytes,signal){
      const t=await token();
      return new Promise((resolve,reject)=>{
        if(signal&&signal.aborted){reject(stopped());return}
        const xhr=new XMLHttpRequest();
        let timer=null,why="network";
        const watch=ms=>{clearTimeout(timer);timer=setTimeout(()=>{xhr.abort()},ms)};
        const cancel=()=>{why="aborted";xhr.abort()};
        const end=()=>{clearTimeout(timer);if(signal)signal.removeEventListener("abort",cancel)};
        xhr.open("PUT",path);
        xhr.setRequestHeader("Authorization","Bearer "+t);
        xhr.upload.onprogress=e=>{watch(PART_STALL_MS);if(e.lengthComputable)onBytes(e.loaded)};
        xhr.upload.onload=()=>watch(PART_REPLY_MS);
        xhr.onload=()=>{end();let body=null;try{body=JSON.parse(xhr.responseText)}catch(e){}resolve({status:xhr.status,body})};
        xhr.onerror=()=>{end();reject(new Error("network"))};
        xhr.onabort=()=>{end();reject(why==="aborted"?stopped():new Error("network"))};
        if(signal)signal.addEventListener("abort",cancel);
        watch(PART_STALL_MS);
        xhr.send(blob);
      });
    }
  };

  // ---- preview (optional, from the success status) --------------------------------------------------------------
  async function openPreview(versionId){
    const {data,error}=await rpc("reading_admin_preview_manifest",{p_version_id:versionId});
    if(error||!data){alert("ئالدىن كۆرگىلى بولمىدى. "+(error?window.KutadguReadingAdminCore.dbErrorText(error):"بەتنى يېڭىلاپ، قايتا سىناڭ."));return}
    const t=await token();
    const overlay=document.createElement("div");
    overlay.className="reading-preview";overlay.setAttribute("role","dialog");overlay.setAttribute("aria-modal","true");overlay.dir="rtl";
    overlay.innerHTML='<div class="reading-preview-bar"><button type="button" data-p="close">✕</button><strong>'+esc(data.meta&&data.meta.title)+' · '+esc(data.version)+'</strong>'+
      '<span><button type="button" data-p="next">›</button> <input type="number" min="1" max="'+data.pageCount+'" value="1" data-p="n" dir="ltr"> / '+data.pageCount+' <button type="button" data-p="prev">‹</button></span></div><div class="reading-preview-stage"><img alt=""></div>';
    document.body.appendChild(overlay);
    const img=overlay.querySelector("img"),num=overlay.querySelector('[data-p="n"]');
    let n=1,urlToFree=null;
    async function show(i){
      n=Math.min(data.pageCount,Math.max(1,i));num.value=n;
      const page=data.pages[n-1];
      const res=await fetch("/api/reading/preview/"+versionId+"/"+encodeURIComponent(page.id)+"/fit.webp",{headers:{Authorization:"Bearer "+t}});
      if(!res.ok){img.removeAttribute("src");img.alt="بۇ بەتنى ئاچالمىدۇق. بەتنى يېڭىلاپ، قايتا سىناڭ.";return}
      const blob=await res.blob();
      if(urlToFree)URL.revokeObjectURL(urlToFree);
      urlToFree=URL.createObjectURL(blob);img.src=urlToFree;img.alt="بەت "+n;
    }
    overlay.addEventListener("click",ev=>{
      const a=ev.target.getAttribute&&ev.target.getAttribute("data-p");
      if(a==="close"){if(urlToFree)URL.revokeObjectURL(urlToFree);overlay.remove()}
      else if(a==="next")show(n+1);else if(a==="prev")show(n-1);
    });
    num.addEventListener("change",()=>show(Number(num.value)||1));
    show(1);
  }

  // the cover photo a member sent with a book request (kept with the pictures of «سۆھبەت»)
  function coverPhotoUrl(path){
    try{return state.db.storage.from("reading-post-images").getPublicUrl(path).data.publicUrl}catch(e){return ""}
  }

  // ---- mounting: the form and the list come from admin-reading-flow.js (the only rendering path) --------------------------------
  function mountFlow(){
    const Flow=root.KutadguReadingFlow,fhost=$("#readingFlow"),qhost=$("#readingQueue");
    if(!Flow||!fhost)return;
    if(!state.queue&&qhost){state.queue=Flow.createList(qhost,{})}
    if(!fhost.__flow){fhost.__flow=Flow.createFlow(fhost,{})}
    if(state.queue)state.queue.load();
    // what members asked for, above the list
    if(root.KutadguReadingRequests)root.KutadguReadingRequests.load($("#readingRequests"),rpc,coverPhotoUrl);
  }
  function load(){mountFlow()}
  // Book editor: the same compact row for this book's reading edition (status + show/hide), no separate panel.
  async function mountBook(book){
    const sec=$("#bookReadingSection"),host=$("#bookReadingHost");
    if(!sec||!host)return;
    const eligible=book&&book.id&&book.submission_status==="approved";
    sec.hidden=!eligible;host.innerHTML="";
    if(!eligible)return;
    const {data,error}=await rpc("reading_admin_get_for_book",{p_book_id:Number(book.id)});
    if(error)return;
    const Flow=root.KutadguReadingFlow;
    if(data&&data.edition&&Flow){Flow.createList(host,{editionId:data.edition.id}).load()}
    else host.innerHTML='<p class="admin-help">ھەقسىز ئوقۇش بۆلىكىدىن PDF يوللاڭ.</p>';
  }
  function init(opts){state.db=opts&&opts.db}
  function afterChange(){if(state.queue)state.queue.load()}
  root.KutadguAdminReading={init,load,mountBook,_state:state,
    _api:{get db(){return state.db},rpc,http,preview:openPreview,afterChange}};
})(typeof self!=="undefined"?self:this);

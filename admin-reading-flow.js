(function(root){
  "use strict";
  // Reading admin, owner workflow: PDF + title + author + one button («يوللاش»).
  //   * Staff explicitly pick a matching store book (storefront search normalisation); nothing is linked silently.
  //   * One submit = the intent to upload, prepare and publish once verified. The intent is stored on the server
  //     (reading_admin_submit), so it survives closing the browser; the server publishes after a verified preparation.
  //   * The rights confirmation is one checkbox inside the form. No holder / basis / evidence is invented.
  const Core=root.KutadguReadingAdminCore;
  const TXT={
    pdf:"PDF تاللاش",noFile:"ھۆججەت تاللانمىدى",title:"كىتاب نامى",author:"ئاپتورى",go:"يوللاش",cancel:"ۋاز كېچىش",retry:"قايتا سىناش",view:"كۆرۈش",
    matches:"دۇكاندا بار كىتابلار",pick:"تاللاش",change:"ئۆزگەرتىش",cover:"مۇقاۋا (ئىختىيارىي)",coverHint:"تاللىمىسىڭىز PDF نىڭ 1-بېتى ئىشلىتىلىدۇ.",
    confirm:"بۇ كىتابنى ئەپتە ھەقسىز ئوقۇتۇشقا رۇخسەت بار.",done:"ئوقۇشقا قوشۇلدى",cancelled:"ۋاز كېچىلدى — ئېلان قىلىنمايدۇ.",
    uploading:"يۈكلىنىۋاتىدۇ",preparing:"تەييارلىنىۋاتىدۇ… بۇ بىر نەچچە مىنۇت ئالىدۇ، بەتنى تاقىسىڭىزمۇ داۋاملىشىدۇ.",publishing:"ئېلان قىلىنىۋاتىدۇ…",
    dispatchOff:"تەييارلاش ئاپتوماتىك باشلانمىدى (تەڭشەلمىگەن). باشقۇرغۇچىغا ئېيتىڭ؛ يوللانغان PDF ساقلانغان.",
    queueTitle:"يوللانغانلار",menu:"تارىخ ۋە باشقۇرۇش",preview:"سىناق",finish:"يوللاش",noQueue:"تېخى يوق."
  };
  const esc=s=>String(s==null?"":s).replace(/[&<>"']/g,ch=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[ch]));
  const fmtBytes=n=>{n=Number(n)||0;return n>=1048576?(n/1048576).toFixed(1)+" MB":Math.max(1,Math.round(n/1024))+" KB"};
  const safeImg=u=>{const t=String(u||"").trim();return /^https:\/\//i.test(t)||(t.charAt(0)==="/"&&t.charAt(1)!=="/")?t:""};
  const coverImg=(u,cls)=>{const s=safeImg(u);return s?'<img class="'+cls+'" src="'+esc(s)+'" alt="" loading="lazy">':'<span class="'+cls+' rf-nocover" aria-hidden="true"></span>'};
  const sget=k=>{try{return root.sessionStorage.getItem(k)}catch(e){return null}};
  const sset=(k,v)=>{try{root.sessionStorage.setItem(k,v)}catch(e){}};
  const uuid=()=>{try{return root.crypto.randomUUID()}catch(e){return "k"+Date.now().toString(36)+Math.random().toString(36).slice(2,12)}};

  const active={id:null};
  function api(){return root.KutadguAdminReading&&root.KutadguAdminReading._api}

  // ------------------------------------------------------------------ the form
  function formHtml(){
    return '<form class="rf" novalidate>'+
      '<div class="rf-row"><label class="rf-file admin-secondary"><input type="file" accept="application/pdf,.pdf" data-rf="file" hidden><span>'+TXT.pdf+'</span></label>'+
      '<span class="rf-filename" data-rf="filename">'+TXT.noFile+'</span></div>'+
      '<div class="rf-row rf-grid"><input data-rf="title" maxlength="300" placeholder="'+TXT.title+'" aria-label="'+TXT.title+'" autocomplete="off">'+
      '<input data-rf="author" maxlength="200" placeholder="'+TXT.author+'" aria-label="'+TXT.author+'" autocomplete="off"></div>'+
      '<div class="rf-matches" data-rf="matches" hidden><div class="rf-matches-title">'+TXT.matches+'</div><ul data-rf="matchlist"></ul></div>'+
      '<div class="rf-picked" data-rf="picked" hidden></div>'+
      '<details class="rf-cover" data-rf="coverbox"><summary>'+TXT.cover+'</summary><input data-rf="cover" type="url" dir="ltr" placeholder="https://" maxlength="2000"><p class="admin-help">'+TXT.coverHint+'</p></details>'+
      '<label class="rf-confirm" data-rf="confirmbox"><input type="checkbox" data-rf="confirm"><span>'+TXT.confirm+'</span></label>'+
      '<div class="rf-actions"><button type="submit" class="admin-primary" data-rf="go" disabled>'+TXT.go+'</button><button type="button" class="admin-secondary" data-rf="cancel" hidden>'+TXT.cancel+'</button></div>'+
      '<div class="rf-status" data-rf="status" role="status" aria-live="polite" hidden><progress data-rf="bar" max="100" value="0" hidden></progress><span data-rf="text"></span> '+
      '<button type="button" class="admin-secondary" data-rf="retry" hidden>'+TXT.retry+'</button> <button type="button" class="admin-secondary" data-rf="view" hidden>'+TXT.view+'</button></div>'+
      '</form>';
  }

  function createFlow(host,opts){
    const A=api();
    const q=sel=>host.querySelector('[data-rf="'+sel+'"]');
    const S={file:null,book:null,existing:null,seq:0,timer:null,ctl:null,editionId:null,versionId:null,busy:false,confirmedAlready:false,lastKick:0};
    host.innerHTML=formHtml();
    const form=host.querySelector("form");

    function setStatus(text,o){
      o=o||{};
      const box=q("status");box.hidden=!text&&!o.keep;q("text").textContent=text||"";
      box.dataset.tone=o.tone||"busy";
      const bar=q("bar");bar.hidden=o.pct==null;if(o.pct!=null)bar.value=o.pct;
      q("retry").hidden=!o.retry;q("view").hidden=!o.view;
      q("cancel").hidden=!o.cancel;
    }
    function refresh(){
      const hasText=S.book||q("title").value.trim();
      const ok=!!S.file&&!!hasText&&(q("confirm").checked||S.confirmedAlready)&&!S.busy;
      q("go").disabled=!ok;
      q("confirmbox").hidden=S.confirmedAlready;
      q("coverbox").hidden=!!S.book;
      q("title").disabled=!!S.book||S.busy;q("author").disabled=!!S.book||S.busy;
      q("filename").textContent=S.file?S.file.name+" · "+fmtBytes(S.file.size):TXT.noFile;
    }
    function renderPicked(){
      const p=q("picked");
      if(!S.book){p.hidden=true;p.innerHTML="";return}
      p.hidden=false;
      p.innerHTML=coverImg(S.book.image_url,"rf-thumb")+'<span class="rf-picked-text"><strong>'+esc(S.book.title)+'</strong><small>'+esc(S.book.author||"")+'</small></span>'+
        '<button type="button" class="admin-secondary" data-rf="unpick">'+TXT.change+'</button>';
    }
    function renderMatches(rows){
      const box=q("matches"),list=q("matchlist");
      if(!rows||!rows.length||S.book){box.hidden=true;list.innerHTML="";return}
      box.hidden=false;
      list.innerHTML=rows.map(r=>'<li>'+coverImg(r.image_url,"rf-thumb")+'<span class="rf-picked-text"><strong>'+esc(r.title)+'</strong><small>'+esc(r.author||"")+'</small></span>'+
        '<button type="button" class="admin-secondary" data-rf="pick" data-id="'+esc(r.id)+'">'+TXT.pick+'</button></li>').join("");
      list.__rows=rows;
    }

    // -- explicit catalog matching (never silent)
    let tmr=null;
    function scheduleSearch(){
      clearTimeout(tmr);
      if(S.book)return;
      tmr=setTimeout(search,250);
    }
    async function search(){
      const t=q("title").value.trim(),a=q("author").value.trim();
      const query=t||a;
      const Rank=root.KutadguSearchRank;
      const f=Core.matchFilter(Rank,query);
      if(!f){renderMatches([]);return}
      const mine=++S.seq;
      const res=await A.db.from("books").select("id,title,author,image_url").eq("submission_status","approved").or(f.or).limit(40);
      if(mine!==S.seq||S.book)return;
      if(res.error){renderMatches([]);return}
      let rows=Core.rankMatches(Rank,res.data||[],query,20);
      if(t&&a){const na=Rank.normalizeText(a);rows=rows.slice().sort((x,y)=>(Rank.normalizeText(y.author).includes(na)?1:0)-(Rank.normalizeText(x.author).includes(na)?1:0))}
      renderMatches(rows.slice(0,5));
    }
    async function pick(row){
      S.book=row;S.seq++;renderMatches([]);renderPicked();
      q("title").value=row.title;q("author").value=row.author||"";refresh();
      // an existing reading edition of this book: reuse its confirmation, and show where it stands
      S.existing=null;S.confirmedAlready=false;
      const r=await A.rpc("reading_admin_get_for_book",{p_book_id:Number(row.id)});
      if(!r.error&&r.data&&r.data.edition){
        const p=await A.rpc("reading_admin_progress",{p_edition_id:r.data.edition.id});
        if(!p.error){S.existing=p.data;S.confirmedAlready=!!p.data.permissionConfirmed;
          const d=Core.describe(p.data);setStatus(d.label,{tone:d.tone,keep:true})}
      }
      refresh();
    }
    function unpick(){
      S.book=null;S.existing=null;S.confirmedAlready=false;renderPicked();setStatus("");refresh();q("title").focus();scheduleSearch();
    }

    // -- the single submit
    function clientKey(){
      const fp=Core.fingerprint([S.book?"b"+S.book.id:q("title").value+"|"+q("author").value,S.file.name,S.file.size]);
      const k="reading-flow:"+fp;
      let v=sget(k);if(!v){v=uuid();sset(k,v)}
      return v;
    }
    function stopPoll(){clearTimeout(S.timer);S.timer=null}
    async function kick(){
      // asks the Worker to start preparation; harmless when nothing is queued. Returns false when the Worker cannot dispatch.
      S.lastKick=Date.now();
      try{const r=await A.http.post("/api/reading/prepare");return r.status!==501}catch(e){return true}
    }
    async function poll(){
      stopPoll();
      if(!host.isConnected||!S.editionId)return;
      const r=await A.rpc("reading_admin_progress",{p_edition_id:S.editionId});
      if(r.error){setStatus(Core.errorText(r.error.code==="42501"?"forbidden":""),{tone:"warn",retry:true});return}
      const p=r.data,d=Core.describe(p);
      S.versionId=p.version?p.version.id:null;
      active.id=["working","publishing","failed"].includes(d.state)&&p.intent?S.editionId:null;
      if(d.state==="published"){S.busy=false;setStatus("✓ "+TXT.done,{tone:"ok",view:true});refresh();A.afterChange();return}
      if(d.state==="failed"){S.busy=false;setStatus(Core.failureText(p.version&&p.version.error),{tone:"warn",retry:true,cancel:true});refresh();A.afterChange();return}
      if(!p.intent){S.busy=false;setStatus(d.state==="ready"?TXT.cancelled:TXT.cancelled,{tone:"idle"});refresh();A.afterChange();return}
      setStatus(d.state==="publishing"?TXT.publishing:TXT.preparing,{tone:"busy",cancel:true});
      if(d.state==="working"&&p.version&&p.version.status!=="uploading"&&Date.now()-S.lastKick>60000)kick();
      S.timer=setTimeout(poll,4000);
    }
    async function run(retryOnly){
      if(S.busy)return;
      S.busy=true;refresh();setStatus(TXT.uploading,{pct:0,cancel:true});
      S.ctl=new AbortController();
      try{
        const sub=await A.rpc("reading_admin_submit",{p_client_key:clientKey(),p_book_id:S.book?Number(S.book.id):null,p_title:q("title").value,p_author:q("author").value,
          p_cover_url:S.book?null:(q("cover").value.trim()||null),p_confirm:!!q("confirm").checked||S.confirmedAlready,p_publish_ready:false,p_edition_id:null});
        if(sub.error)throw Object.assign(new Error(sub.error.message),{userMessage:sub.error.code==="55006"?Core.errorText("invalid_state"):sub.error.message});
        const p=sub.data;S.editionId=p.editionId;active.id=p.editionId;
        const v=p.version,same=v&&v.filename===S.file.name;
        if(v&&same&&["uploaded","queued","preparing"].includes(v.status)){/* already uploaded earlier: nothing to send again */}
        else if(v&&same&&v.status==="prepared"&&v.verified&&!v.isPublished){
          const fin=await A.rpc("reading_admin_submit",{p_client_key:null,p_book_id:null,p_title:null,p_author:null,p_cover_url:null,p_confirm:!!q("confirm").checked||S.confirmedAlready||p.permissionConfirmed,p_publish_ready:true,p_edition_id:p.editionId});
          if(fin.error)throw Object.assign(new Error(fin.error.message),{userMessage:fin.error.message});
        }
        else if(v&&same&&v.status==="failed"){
          const rr=await A.rpc("reading_admin_retry_preparation",{p_version_id:v.id});
          if(rr.error)throw Object.assign(new Error(rr.error.message),{userMessage:rr.error.message});
          await kick();
        }
        else if(!(v&&same&&v.isPublished)){
          await Core.uploadPdf({editionId:p.editionId,file:S.file,signal:S.ctl.signal,deps:{rpc:A.rpc,http:A.http},onProgress:pr=>{
            const pct=Math.round(100*pr.sent/pr.total);setStatus(TXT.uploading+" "+pct+"% · "+fmtBytes(pr.sent)+" / "+fmtBytes(pr.total),{pct,cancel:true});
          }});
          const k=await kick();if(!k)setStatus(TXT.dispatchOff,{tone:"warn",cancel:true,keep:true});
        }
        S.ctl=null;
        await poll();
      }catch(err){
        S.busy=false;S.ctl=null;
        if(err&&err.aborted){setStatus(TXT.cancelled,{tone:"idle"})}
        else setStatus((err&&err.userMessage)||Core.errorText("network")+" "+TXT.retry+"؟",{tone:"warn",retry:true});
        refresh();
      }
    }
    async function cancel(){
      if(S.ctl)S.ctl.abort();
      stopPoll();
      if(S.editionId){await A.rpc("reading_admin_cancel_publish",{p_edition_id:S.editionId})}
      active.id=null;S.busy=false;setStatus(TXT.cancelled,{tone:"idle"});refresh();A.afterChange();
    }
    async function retry(){
      stopPoll();
      if(S.versionId&&S.editionId){
        S.busy=true;refresh();setStatus(TXT.preparing,{tone:"busy",cancel:true});
        const rr=await A.rpc("reading_admin_retry_preparation",{p_version_id:S.versionId});
        if(rr.error){S.busy=false;setStatus(rr.error.message,{tone:"warn",retry:true});refresh();return}
        await kick();await poll();
      }else if(S.file)run(true);
    }

    form.addEventListener("input",ev=>{
      const t=ev.target;
      if(t&&(t.getAttribute("data-rf")==="title"||t.getAttribute("data-rf")==="author"))scheduleSearch();
      refresh();
    });
    form.addEventListener("change",ev=>{
      const t=ev.target;
      if(t&&t.getAttribute("data-rf")==="file"){
        const f=t.files&&t.files[0];
        const bad=f?Core.validatePdfFile(f):"";
        if(bad){S.file=null;setStatus(bad,{tone:"warn"})}else{S.file=f||null;if(f)setStatus("")}
      }
      refresh();
    });
    form.addEventListener("click",ev=>{
      const b=ev.target.closest&&ev.target.closest("[data-rf]");if(!b)return;
      const act=b.getAttribute("data-rf");
      if(act==="pick"){const rows=q("matchlist").__rows||[];const row=rows.find(r=>String(r.id)===b.getAttribute("data-id"));if(row)pick(row)}
      else if(act==="unpick")unpick();
      else if(act==="cancel")cancel();
      else if(act==="retry")retry();
      else if(act==="view"&&S.versionId)A.preview(S.versionId);
    });
    form.addEventListener("submit",ev=>{ev.preventDefault();if(!q("go").disabled)run(false)});
    refresh();
    if(opts&&opts.book)pick(opts.book);
    return {state:S,destroy:function(){stopPoll();clearTimeout(tmr)}};
  }

  // ------------------------------------------------------------------ the status list (compact; secondary menu per row)
  function rowHtml(p){
    const d=Core.describe(p),v=p.version||{};
    const parts=['<li class="rf-item" data-edition="'+esc(p.editionId)+'" data-state="'+d.state+'">'+coverImg(p.cover,"rf-thumb")+
      '<span class="rf-item-text"><strong>'+esc(p.title)+'</strong><small>'+esc(p.author||"")+'</small></span>'+
      '<span class="rf-chip" data-tone="'+d.tone+'">'+esc(d.label)+'</span>'+
      (p.audience==="preview"?'<span class="rf-aud" data-audience="preview" title="'+esc(Core.AUDIENCE.preview)+'">'+TXT.preview+'</span>':'')];
    const acts=[],own=active.id===p.editionId;
    if(d.canFinish&&!own){
      if(!p.permissionConfirmed)acts.push('<label class="rf-confirm rf-inline"><input type="checkbox" data-row="confirm"><span>'+TXT.confirm+'</span></label>');
      acts.push('<button type="button" class="admin-primary" data-row="finish"'+(p.permissionConfirmed?"":" disabled")+'>'+TXT.finish+'</button>');
    }
    if(d.canRetry&&!own)acts.push('<button type="button" class="admin-secondary" data-row="retry" data-v="'+esc(v.id)+'">'+TXT.retry+'</button>');
    if(d.canCancel&&!own)acts.push('<button type="button" class="admin-secondary" data-row="cancel">'+TXT.cancel+'</button>');
    if(v.id&&(v.status==="prepared"))acts.push('<button type="button" class="admin-secondary" data-row="view" data-v="'+esc(v.id)+'">'+TXT.view+'</button>');
    acts.push('<details class="rf-menu"><summary aria-label="'+TXT.menu+'">⋯</summary><div><button type="button" class="admin-secondary" data-row="maintain">'+TXT.menu+'</button></div></details>');
    parts.push('<span class="rf-item-actions">'+acts.join("")+'</span></li>');
    return parts.join("");
  }

  function createQueue(host){
    const A=api();let timer=null,rows=[];
    async function load(){
      clearTimeout(timer);
      if(!host.isConnected)return;
      const r=await A.rpc("reading_admin_queue");
      if(r.error){host.innerHTML='<p class="admin-status warn">'+esc(Core.errorText(r.error.code==="42501"?"forbidden":""))+'</p>';return}
      rows=r.data||[];
      host.innerHTML=rows.length?'<h3 class="rf-queue-title">'+TXT.queueTitle+'</h3><ul class="rf-queue">'+rows.map(rowHtml).join("")+'</ul>':'';
      if(rows.some(p=>["working","publishing"].includes(Core.describe(p).state)))timer=setTimeout(load,6000);
    }
    host.addEventListener("change",ev=>{
      const c=ev.target;if(!c||c.getAttribute("data-row")!=="confirm")return;
      const li=c.closest("li"),b=li&&li.querySelector('[data-row="finish"]');if(b)b.disabled=!c.checked;
    });
    host.addEventListener("click",async ev=>{
      const b=ev.target.closest&&ev.target.closest("[data-row]");if(!b||b.disabled)return;
      const li=b.closest("li"),id=li.getAttribute("data-edition"),act=b.getAttribute("data-row");
      const p=rows.find(x=>x.editionId===id);if(!p)return;
      if(act==="view"){A.preview(b.getAttribute("data-v"));return}
      if(act==="maintain"){A.openEditionPanel(id);return}
      b.disabled=true;
      try{
        if(act==="finish"){
          const ok=li.querySelector('[data-row="confirm"]');
          const res=await A.rpc("reading_admin_submit",{p_client_key:null,p_book_id:null,p_title:null,p_author:null,p_cover_url:null,p_confirm:!!(ok&&ok.checked)||p.permissionConfirmed,p_publish_ready:true,p_edition_id:id});
          if(res.error){li.querySelector(".rf-chip").textContent=res.error.message;return}
        }else if(act==="retry"){
          const rr=await A.rpc("reading_admin_retry_preparation",{p_version_id:b.getAttribute("data-v")});
          if(rr.error){li.querySelector(".rf-chip").textContent=rr.error.message;return}
          try{await A.http.post("/api/reading/prepare")}catch(e){/* the queue is durable */}
        }else if(act==="cancel"){await A.rpc("reading_admin_cancel_publish",{p_edition_id:id})}
      }finally{await load()}
    });
    return {load};
  }

  root.KutadguReadingFlow={createFlow,createQueue,TXT,_active:active};
})(typeof self!=="undefined"?self:this);

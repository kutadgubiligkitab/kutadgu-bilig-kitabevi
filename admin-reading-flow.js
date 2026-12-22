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
    matches:"دۇكاندا بار كىتابلار",pick:"تاللاش",change:"ئۆزگەرتىش",cover:"مۇقاۋا (ئىختىيارىي)",
    confirm:"بۇ كىتابنى ئەپتە ھەقسىز ئوقۇشقا ئېچىشقا رۇخسەت بار.",done:"ئوقۇشقا قوشۇلدى",cancelled:"ۋاز كېچىلدى — ئېلان قىلىنمايدۇ.",
    uploading:"يۈكلىنىۋاتىدۇ",preparing:"تەييارلىنىۋاتىدۇ… بۇ بىر نەچچە مىنۇت ئالىدۇ، بەتنى تاقىسىڭىزمۇ داۋاملىشىدۇ.",publishing:"ئېلان قىلىنىۋاتىدۇ…",
    dispatchOff:"تەييارلاش ئاپتوماتىك باشلانمىدى (تەڭشەلمىگەن). باشقۇرغۇچىغا ئېيتىڭ؛ يوللانغان PDF ساقلانغان.",
    queueNext:"كېيىنكى ھۆججەت:",queueDone:"ھەممە ھۆججەت يوللىنىپ بولدى.",
    lock:"قۇلۇپلاش",unlock:"قۇلۇپنى ئېچىش",lockNote:"قۇلۇپ ئىزاھى (ئىختىيارىي)",readers:"ئوقۇرمەن",locked:"قۇلۇپلانغان",
    noticeTitle:"ئوقۇش بۆلۈمىنىڭ ئۈستىدىكى ئۇقتۇرۇش",noticeOn:"ئۇقتۇرۇشنى كۆرسىتىش",noticeSave:"ساقلاش",noticeSaved:"ساقلاندى",noticeFail:"ساقلىيالمىدۇق. قايتا سىناڭ.",
    listTitle:"ھەقسىز ئوقۇشتىكى كىتابلار",hide:"يوشۇرۇش",show:"كۆرسىتىش",noQueue:"تېخى يوق."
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
      '<div class="rf-row"><label class="rf-file admin-secondary"><input type="file" accept="application/pdf,.pdf" multiple data-rf="file" hidden><span>'+TXT.pdf+'</span></label>'+
      '<span class="rf-filename" data-rf="filename">'+TXT.noFile+'</span></div>'+
      '<div class="rp" data-rf="pages"></div>'+
      '<div class="rf-row rf-grid"><input data-rf="title" maxlength="300" placeholder="'+TXT.title+'" aria-label="'+TXT.title+'" autocomplete="off">'+
      '<input data-rf="author" maxlength="200" placeholder="'+TXT.author+'" aria-label="'+TXT.author+'" autocomplete="off"></div>'+
      '<div class="rf-matches" data-rf="matches" hidden><div class="rf-matches-title">'+TXT.matches+'</div><ul data-rf="matchlist"></ul></div>'+
      '<div class="rf-picked" data-rf="picked" hidden></div>'+
      '<div class="rf-cover" data-rf="coverbox"><input data-rf="cover" type="url" dir="ltr" placeholder="'+TXT.cover+' https://" aria-label="'+TXT.cover+'" maxlength="2000"></div>'+
      '<label class="rf-confirm" data-rf="confirmbox"><input type="checkbox" data-rf="confirm"><span>'+TXT.confirm+'</span></label>'+
      '<div class="rf-actions"><button type="submit" class="admin-primary" data-rf="go" disabled>'+TXT.go+'</button><button type="button" class="admin-secondary" data-rf="cancel" hidden>'+TXT.cancel+'</button></div>'+
      '<div class="rf-status" data-rf="status" role="status" aria-live="polite" hidden><progress data-rf="bar" max="100" value="0" hidden></progress><span data-rf="text"></span> '+
      '<button type="button" class="admin-secondary" data-rf="retry" hidden>'+TXT.retry+'</button> <button type="button" class="admin-secondary" data-rf="view" hidden>'+TXT.view+'</button></div>'+
      '</form>';
  }

  function createFlow(host,opts){
    const A=api();
    const q=sel=>host.querySelector('[data-rf="'+sel+'"]');
    // queue: PDFs chosen together after the current one; each is prepared in turn, with its own title, author and store book.
    const S={file:null,book:null,existing:null,seq:0,timer:null,ctl:null,editionId:null,versionId:null,busy:false,confirmedAlready:false,lastKick:0,queue:[],queueTotal:0,queueDone:0,pages:null,pagesSeq:0};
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
      const pagesLeft=!S.pages||S.pages.excluded().length<S.pages.pageCount;
      const ok=!!S.file&&!!hasText&&(q("confirm").checked||S.confirmedAlready)&&!S.busy&&pagesLeft;
      q("pages").hidden=S.busy;
      q("go").disabled=!ok;
      q("confirmbox").hidden=S.confirmedAlready;
      q("coverbox").hidden=!!S.book;
      // Title and author stay editable after a store book is picked: the pick fills them in, the owner may still correct them.
      q("title").disabled=S.busy;q("author").disabled=S.busy;
      q("filename").textContent=S.file?S.file.name+" · "+fmtBytes(S.file.size):TXT.noFile;
    }
    // -- page thumbnails of the chosen PDF (admin-reading-pages.js). If they cannot be shown, the whole PDF can still be sent.
    function showPages(){
      const Pages=root.KutadguReadingPages,box=q("pages"),file=S.file,mine=++S.pagesSeq;
      if(S.pages){S.pages.destroy();S.pages=null}
      box.innerHTML="";
      if(!Pages||!file)return;
      const holder=document.createElement("div");box.appendChild(holder);
      Pages.open(holder,{file,onChange:refresh}).then(chooser=>{
        if(mine!==S.pagesSeq){chooser.destroy();return}
        S.pages=chooser;refresh();
      }).catch(()=>{});
    }
    function choice(){
      return {exclude:S.pages?S.pages.excluded():[],cover:S.pages?S.pages.coverPage():null};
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
    // The next PDF of a multi-file selection: the form is cleared for it, the owner picks or types its title and author.
    function loadNextFromQueue(){
      if(!S.queue.length||S.busy)return;
      S.file=S.queue.shift();S.queueDone++;
      S.book=null;S.existing=null;S.confirmedAlready=false;S.editionId=null;S.versionId=null;
      q("title").value="";q("author").value="";q("cover").value="";q("confirm").checked=false;
      renderPicked();renderMatches([]);
      setStatus(TXT.queueNext+" "+S.queueDone+" / "+S.queueTotal+" · "+S.file.name,{tone:"idle",keep:true});
      showPages();
      refresh();
    }

    // -- the single submit
    function clientKey(){
      // a store book is one edition by book id; a digital-only edition is identified by its title+author, so a corrected PDF becomes a new version of it
      const fp=Core.fingerprint(S.book?["b"+S.book.id]:["d",q("title").value,q("author").value]);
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
      if(d.state==="published"){
        S.busy=false;
        if(S.queue.length){setStatus("✓ "+TXT.done,{tone:"ok",view:true});refresh();A.afterChange();setTimeout(loadNextFromQueue,1500);return}
        setStatus(S.queueTotal>1?"✓ "+TXT.queueDone:"✓ "+TXT.done,{tone:"ok",view:true});refresh();A.afterChange();return;
      }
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
        const chosen=choice(),picked=chosen.exclude.length>0||!!chosen.cover;
        if(v&&same&&["uploaded","queued","preparing"].includes(v.status)){/* already uploaded earlier: nothing to send again */}
        else if(!picked&&v&&same&&v.status==="prepared"&&v.verified&&!v.isPublished){
          const fin=await A.rpc("reading_admin_submit",{p_client_key:null,p_book_id:null,p_title:null,p_author:null,p_cover_url:null,p_confirm:!!q("confirm").checked||S.confirmedAlready||p.permissionConfirmed,p_publish_ready:true,p_edition_id:p.editionId});
          if(fin.error)throw Object.assign(new Error(fin.error.message),{userMessage:fin.error.message});
        }
        else if(!picked&&v&&same&&v.status==="failed"){
          const rr=await A.rpc("reading_admin_retry_preparation",{p_version_id:v.id});
          if(rr.error)throw Object.assign(new Error(rr.error.message),{userMessage:rr.error.message});
          await kick();
        }
        else if(picked||!(v&&same&&v.isPublished)){
          await Core.uploadPdf({editionId:p.editionId,file:S.file,signal:S.ctl.signal,deps:{rpc:A.rpc,http:A.http},onSession:async s=>{
            await s.call("reading_admin_set_prep_params",{p_version_id:s.versionId,p_exclude:chosen.exclude,p_cover_page:chosen.cover});
          },onProgress:pr=>{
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
      S.queue=[];S.queueTotal=0;S.queueDone=0;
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
        // One or several PDFs: the first is the current one, the others wait in the queue. A file that fails the check is skipped.
        const files=[...(t.files||[])];
        const good=files.filter(f=>!Core.validatePdfFile(f));
        const bad=files.map(f=>Core.validatePdfFile(f)).find(Boolean)||"";
        S.queue=good.slice(1);S.queueTotal=good.length;S.queueDone=good.length?1:0;
        if(!good.length){S.file=null;if(bad)setStatus(bad,{tone:"warn"})}
        else{S.file=good[0];setStatus(bad,{tone:"warn"})}
        showPages();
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
    return {state:S,destroy:function(){stopPoll();clearTimeout(tmr);S.pagesSeq++;if(S.pages)S.pages.destroy()}};
  }

  // ------------------------------------------------------------------ the existing-books list (the only list)
  // One compact row per edition: cover, title, author, one status chip and the one applicable action:
  //   published -> «يوشۇرۇش»   hidden / prepared-but-not-shown -> «كۆرسىتىش» (with the rights tick when still missing)   failed -> «قايتا سىناش»
  // Uyghur texts for the publish and delete actions. Error codes come from the reading admin endpoints.
  const OPS_TXT={
    publish:"ئېلان قىلىش",del:"ئۆچۈرۈش",
    publishConfirm:"بۇ ئەسەرنى خېرىدارلارغا ئوچۇق قىلىسىزمۇ؟ سەھىپىلەر ئاساسىي مۇلازىمېتىرغا كۆچۈرۈلىدۇ، تەكشۈرۈلگەندىن كېيىن سىناق نۇسخىسى ئۆچۈرۈلىدۇ.",
    deleteConfirm:"\"TITLE\" ناملىق سىناق ئەسەرنى ئۆچۈرەمسىز؟ بۇنى ئەسلىگە قايتۇرغىلى بولمايدۇ.",
    failed:"مەشغۇلات مەغلۇب بولدى. قايتا سىناڭ.",network:"تور ئۇلىنىشى ئۈزۈلدى. قايتا سىناڭ.",
    codes:{
      forbidden:"ھوقۇق يوق ياكى كىرىش تەكشۈرۈشى تاماملانمىدى.",
      reading_disabled:"ھەقسىز ئوقۇش ۋاقتىنچە تاقالغان.",
      reading_admin_unconfigured:"ئېلان قىلىش مۇلازىمېتىرى تەڭشەلمىگەن.",
      public_edition_protected:"ئوچۇق ئەسەرنى ئۆچۈرگىلى بولمايدۇ.",
      copy_failed:"سەھىپىلەرنى كۆچۈرگەندە خاتالىق يۈز بەردى. ئەسەر ئوچۇق قىلىنمىدى، ئالدىنقى نۇسخا ساقلاندى.",
      copy_verify_failed:"كۆچۈرۈلگەن سەھىپىلەر تەكشۈرۈشتىن ئۆتمىدى. ئەسەر ئوچۇق قىلىنمىدى، ئالدىنقى نۇسخا ساقلاندى.",
      mark_public_failed:"ئەسەرنى ئوچۇق قىلالمىدى. ئالدىنقى نۇسخا ساقلاندى.",
      public_verify_failed:"ئوچۇق مۇلازىمەت تەكشۈرۈشتىن ئۆتمىدى. ئەسەر ئالدىنقى ھالەتكە قايتۇرۇلدى.",
      revert_unconfirmed:"ئوچۇق مۇلازىمەت تەكشۈرۈشتىن ئۆتمىدى، ئەمما ئالدىنقى ھالەتكە قايتۇرۇش جەزملەنمىدى. قولدا تەكشۈرۈڭ.",
      publish_busy:"بۇ ئەسەر ھازىر ئېلان قىلىنىۋاتىدۇ ياكى ئۆچۈرۈلۈۋاتىدۇ. بىر ئازدىن كېيىن قايتا سىناڭ.",
      inventory_mismatch:"ئېلان قىلىش خاتىرىسى سەھىپىلەر بىلەن ماس كەلمىدى. ئەسەر ئوچۇق قىلىنمىدى.",
      checksum_mismatch:"سەھىپىنىڭ مەزمۇنى ئۆزگەرگەن. ئەسەر ئوچۇق قىلىنمىدى.",
      storage_cleanup_incomplete:"ئەسەر ئۆچۈرۈلدى، ئەمما سەھىپىلەرنىڭ بىر قىسمى ئۆچۈرۈلمىدى. قايتا ئۆچۈرۈڭ.",
      lease_lost:"ئېلان قىلىش ۋاقتى توشۇپ، ئىش توختاپ قالدى. قايتا بېسىڭ، قالغان يېرىدىن داۋاملىشىدۇ.",
      stale_job:"بۇ كىتابنىڭ نۇسخىسى ئۆزگىرىپتۇ. بەتنى يېڭىلاپ، قايتا سىناڭ.",
      source_incomplete:"ئالدىنقى سەھىپىلەر تولۇق ئەمەس (مۇقاۋا ياكى بەت يوق). ئەسەر ئوچۇق قىلىنمىدى.",
      state_changed:"ئەسەرنىڭ ھالىتى ئۆزگەرگەن. بەتنى يېڭىلاپ قايتا سىناڭ.",
      already_public_but_copy_incomplete:"ئەسەر ئوچۇق، ئەمما ئوچۇق ساقلاشتىكى سەھىپىلەر تولۇق ئەمەس. سىناق نۇسخىسى ساقلاندى.",
      too_many_files:"سەھىپە سانى چەكتىن ئاشتى. بۇ ئەسەرنى بۇ يەردە ئېلان قىلغىلى بولمايدۇ.",
      not_published:"ئەسەر ئېلان قىلىنمىغان. ئاۋال ئېلان قىلىڭ.",
      no_published_version:"ئەسەرنىڭ ئېلان قىلىنغان نۇسخىسى يوق.",
      no_source_pages:"سىناق سەھىپىلىرى تېپىلمىدى.",
      confirmation_required:"جەزملەش تەلەپ قىلىنىدۇ.",
      public_edition_protected:"بۇ ئەسەرنى ئۆزگەرتكىلى ياكى ئۆچۈرگىلى بولمايدۇ.",
      storage_cleanup_incomplete:"ئەسەر ئۆچۈرۈلدى، ئەمما سىناق ھۆججەتلىرىنىڭ بىر قىسمى قېلىپ قالدى.",
      reading_admin_service_key_missing:"ئۆچۈرۈش مۇلازىمېتىرىدا مەخپىي ئاچقۇچ تەڭشەلمىگەن (SUPABASE_SECRET_KEY). ئەسەر ئۆچۈرۈلمىدى.",
      delete_failed:"ئۆچۈرگەندە خاتالىق يۈز بەردى."
    }
  };
  const OPS_WARN={preview_cleanup_incomplete:"ئوچۇق قىلىندى. ئەمما سىناق ھۆججەتلىرىنى تازىلاش تامام بولمىدى؛ قايتا ئېلان قىلىپ تازىلاڭ.",job_not_recorded:"ئوچۇق قىلىندى، ئەمما خاتىرىگە ئېلىنمىدى."};
  async function callAdminOps(kind,id){
    const A=api();
    let token="";
    try{const s=await A.db.auth.getSession();token=s&&s.data&&s.data.session?s.data.session.access_token:""}catch(e){}
    if(!token)return OPS_TXT.failed;
    let res;
    try{
      res=await fetch("/api/reading/admin/"+kind+"/"+encodeURIComponent(id),{method:"POST",headers:{Authorization:"Bearer "+token,"Content-Type":"application/json"},body:JSON.stringify({confirm:true})});
    }catch(e){return OPS_TXT.network}
    let body=null;try{body=await res.json()}catch(e){}
    if(res.ok)return body&&body.warning?"!"+(OPS_WARN[body.warning]||body.warning):"";
    // The Worker sends the reason in "error" for admin refusals and in "code" for database results; show whichever is set.
    const code=(body&&(body.code||body.error))||"";
    if(body&&body.rolledBack)return (OPS_TXT.codes[code]||OPS_TXT.failed);
    return OPS_TXT.codes[code]||OPS_TXT.failed;
  }
  var AUDIENCE_LABELS={preview:"سىناق (پەقەت سىناق مۇلازىمېتىرىدا)",public:"ئوچۇق (خېرىدارلار كۆرەلەيدۇ)"};
  function rowHtml(p){
    const d=Core.describe(p),v=p.version||{};
    const audience=AUDIENCE_LABELS[p.audience]?p.audience:"";
    const acts=[];
    if(p.audience==="preview"&&p.status==="published"&&d.state==="published")acts.push('<button type="button" class="admin-primary" data-row="publish">'+OPS_TXT.publish+'</button>');
    if(p.audience==="preview")acts.push('<button type="button" class="admin-danger" data-row="delete-preview">'+OPS_TXT.del+'</button>');
    if(d.canHide)acts.push('<button type="button" class="admin-secondary" data-row="hide">'+TXT.hide+'</button>');
    if(d.canShow){
      if(!p.permissionConfirmed)acts.push('<label class="rf-confirm rf-inline"><input type="checkbox" data-row="confirm"><span>'+TXT.confirm+'</span></label>');
      acts.push('<button type="button" class="admin-primary" data-row="show"'+(p.permissionConfirmed?"":" disabled")+'>'+TXT.show+'</button>');
    }
    const isLocked=p.locked===true;
    acts.push('<input type="text" maxlength="200" data-row="lock-note" class="rf-lock-note" placeholder="'+TXT.lockNote+'" value="'+esc(p.lockedNote||"")+'">');
    acts.push('<button type="button" class="admin-secondary" data-row="lock" data-locked="'+(isLocked?"0":"1")+'">'+(isLocked?TXT.unlock:TXT.lock)+'</button>');
    if(d.canRetry&&active.id!==p.editionId)acts.push('<button type="button" class="admin-secondary" data-row="retry" data-v="'+esc(v.id)+'">'+TXT.retry+'</button>');
    return '<li class="rf-item" data-edition="'+esc(p.editionId)+'" data-state="'+d.state+'">'+coverImg(p.cover,"rf-thumb")+
      '<span class="rf-item-text"><strong>'+esc(p.title)+'</strong><small>'+esc(p.author||"")+'</small></span>'+
      '<span class="rf-chip" data-tone="'+d.tone+'">'+esc(d.label)+'</span>'+
      '<span class="rf-chip">'+esc(TXT.readers)+': '+(Number(p.totalReaders)||0)+'</span>'+
      (isLocked?'<span class="rf-chip" data-tone="warn">'+esc(TXT.locked)+'</span>':'')+
      (audience?'<span class="rf-chip rf-audience" data-audience="'+audience+'">'+esc(AUDIENCE_LABELS[audience])+'</span>':'')+
      '<span class="rf-item-actions">'+acts.join("")+'</span></li>';
  }

  // Edition covers are not stored on the edition: when the edition has no cover of its own, use the linked book's catalog cover.
  async function fillMissingCovers(list){
    const A=api();
    const missing=(list||[]).filter(function(p){return p&&!p.cover&&p.bookId});
    if(!missing.length||!A||!A.db)return;
    const ids=Array.from(new Set(missing.map(function(p){return String(p.bookId)})));
    try{
      const r=await A.db.from("books").select("id,image_url").in("id",ids);
      if(r.error||!Array.isArray(r.data))return;
      const byId={};
      r.data.forEach(function(b){if(b&&b.image_url)byId[String(b.id)]=b.image_url});
      missing.forEach(function(p){if(byId[String(p.bookId)])p.cover=byId[String(p.bookId)]});
    }catch(e){}
  }
  // The database gives each edition's cover as an unsigned asset path, which the image route refuses. The server signs those paths
  // for this admin list (the signing secret never reaches the browser). Unsigned or failed paths are left as they are.
  async function signAdminCovers(list){
    const A=api();
    const paths=Array.from(new Set((list||[]).map(function(p){return p&&typeof p.cover==="string"?p.cover:""}).filter(function(u){return u.indexOf("/api/reading/asset/")===0})));
    if(!paths.length||!A)return;
    let token="";
    try{const s=await A.db.auth.getSession();token=s&&s.data&&s.data.session?s.data.session.access_token:""}catch(e){}
    if(!token)return;
    try{
      const res=await fetch("/api/reading/admin/sign-covers",{method:"POST",headers:{Authorization:"Bearer "+token,"Content-Type":"application/json"},body:JSON.stringify({urls:paths})});
      if(!res.ok)return;
      const body=await res.json();
      const signed=(body&&body.urls)||{};
      (list||[]).forEach(function(p){if(p&&typeof p.cover==="string"&&signed[p.cover])p.cover=signed[p.cover]});
    }catch(e){}
  }
  function createList(host,opts){
    const A=api();let timer=null,rows=[];
    async function load(){
      clearTimeout(timer);
      if(!host.isConnected)return;
      const r=opts&&opts.editionId?await A.rpc("reading_admin_progress",{p_edition_id:opts.editionId}):await A.rpc("reading_admin_books",{p_limit:200});
      if(r.error){host.innerHTML='<p class="admin-status warn">'+esc(Core.errorText(r.error.code==="42501"?"forbidden":""))+'</p>';return}
      rows=opts&&opts.editionId?[r.data]:(r.data||[]);
      await fillMissingCovers(rows);
      await signAdminCovers(rows);
      const title=opts&&opts.editionId?"":'<h3 class="rf-queue-title">'+TXT.listTitle+'</h3>';
      let notice="";
      if(!(opts&&opts.editionId)){
        const n=await A.rpc("reading_admin_notice");
        const cur=n.data&&typeof n.data==="object"?n.data:{active:false,body:""};
        notice='<section class="rf-notice"><h3>'+esc(TXT.noticeTitle)+'</h3><label><input type="checkbox" data-notice="active"'+(cur.active?" checked":"")+'> '+esc(TXT.noticeOn)+'</label>'+
          '<textarea data-notice="body" maxlength="500" rows="2">'+esc(cur.body||"")+'</textarea>'+
          '<button type="button" class="admin-primary" data-notice="save">'+esc(TXT.noticeSave)+'</button><span class="admin-help" data-notice="status"></span></section>';
      }
      host.innerHTML=notice+(rows.length?title+'<ul class="rf-queue">'+rows.map(rowHtml).join("")+'</ul>':title+'<p class="admin-help">'+TXT.noQueue+'</p>');
      if(rows.some(p=>["working","publishing"].includes(Core.describe(p).state)))timer=setTimeout(load,6000);
    }
    host.addEventListener("change",ev=>{
      const c=ev.target;if(!c||c.getAttribute("data-row")!=="confirm")return;
      const li=c.closest("li"),b=li&&li.querySelector('[data-row="show"]');if(b)b.disabled=!c.checked;
    });
    host.addEventListener("click",async ev=>{
      const nb=ev.target.closest&&ev.target.closest('[data-notice="save"]');
      if(nb){
        const box=nb.closest(".rf-notice"),status=box.querySelector('[data-notice="status"]');
        nb.disabled=true;
        const res=await A.rpc("reading_admin_set_notice",{p_active:!!box.querySelector('[data-notice="active"]').checked,p_body:box.querySelector('[data-notice="body"]').value});
        nb.disabled=false;
        status.textContent=res.error?TXT.noticeFail:TXT.noticeSaved;
        return;
      }
      const b=ev.target.closest&&ev.target.closest("[data-row]");if(!b||b.disabled||b.tagName!=="BUTTON")return;
      const li=b.closest("li"),id=li.getAttribute("data-edition"),act=b.getAttribute("data-row");
      const p=rows.find(x=>x.editionId===id);if(!p)return;
      if(act==="publish"&&!window.confirm(OPS_TXT.publishConfirm))return;
      if(act==="delete-preview"&&!window.confirm(OPS_TXT.deleteConfirm.replace("TITLE",p.title||"")))return;
      b.disabled=true;
      let err=null;
      try{
        if(act==="lock"){
          const note=li.querySelector('[data-row="lock-note"]');
          const res=await A.rpc("reading_admin_lock",{p_edition_id:id,p_locked:b.getAttribute("data-locked")==="1",p_note:note?note.value:null});
          if(res.error)err=res.error.message;
        }else if(act==="show"){
          const ok=li.querySelector('[data-row="confirm"]');
          const res=await A.rpc("reading_admin_show",{p_edition_id:id,p_confirm:!!(ok&&ok.checked)||p.permissionConfirmed});
          if(res.error)err=res.error.message;
        }else if(act==="hide"){
          const res=await A.rpc("reading_admin_hide",{p_edition_id:id});
          if(res.error)err=res.error.message;
        }else if(act==="publish"){
          err=(await callAdminOps("publish",id))||null;
        }else if(act==="delete-preview"){
          err=(await callAdminOps("delete",id))||null;
        }else if(act==="retry"){
          const rr=await A.rpc("reading_admin_retry_preparation",{p_version_id:b.getAttribute("data-v")});
          if(rr.error)err=rr.error.message;else{try{await A.http.post("/api/reading/prepare")}catch(e){/* the queue is durable */}}
        }
      }finally{await load();if(err){const c=host.querySelector('li[data-edition="'+id+'"] .rf-chip');if(c){c.textContent=String(err).replace(/^!/,"");c.dataset.tone="warn"}}}
    });
    return {load};
  }

  root.KutadguReadingFlow={createFlow,createList,TXT,_active:active};
})(typeof self!=="undefined"?self:this);

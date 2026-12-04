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
  async function rpc(name,args){return state.db.rpc(name,args||{})}
  const http={
    async post(path){
      const res=await fetch(path,{method:"POST",headers:{Authorization:"Bearer "+await token()}});
      let body=null;try{body=await res.json()}catch(e){}
      return {status:res.status,body};
    },
    async putPart(path,blob,onBytes){
      const t=await token();
      return new Promise((resolve,reject)=>{
        const xhr=new XMLHttpRequest();
        xhr.open("PUT",path);
        xhr.setRequestHeader("Authorization","Bearer "+t);
        xhr.upload.onprogress=e=>{if(e.lengthComputable)onBytes(e.loaded)};
        xhr.onload=()=>{let body=null;try{body=JSON.parse(xhr.responseText)}catch(e){}resolve({status:xhr.status,body})};
        xhr.onerror=()=>reject(new Error("network"));
        xhr.ontimeout=()=>reject(new Error("network"));
        xhr.send(blob);
      });
    }
  };

  // ---- rendering ---------------------------------------------------------------------------------------------------
  function versionRow(v,st){
    const e=st.edition;
    const tags=[];
    if(v.isPublished)tags.push('<span class="reading-tag live">ئېلان قىلىنغان</span>');
    if(v.isPrevious)tags.push('<span class="reading-tag prev">ئالدىنقى نەشرى (قايتۇرۇشقا ساقلانغان)</span>');
    const blockers=Core.publishBlockers(st,v);
    const canPublish=!blockers.length&&!(v.isPublished&&e.status==="published");
    const label=v.isPublished?"قايتا ئېلان قىلىش":(v.isPrevious?"ئەسلىگە قايتۇرۇش":(e.publishedVersionId?"ئالماشتۇرۇپ ئېلان قىلىش":"ئېلان قىلىش"));
    const acts=[];
    if(v.status==="prepared")acts.push('<button type="button" class="admin-secondary" data-rd="preview" data-v="'+esc(v.id)+'">ئالدىن كۆرۈش</button>');
    if(v.status==="prepared")acts.push('<button type="button" class="admin-primary" data-rd="publish" data-v="'+esc(v.id)+'"'+(canPublish?"":" disabled")+'>'+label+'</button>');
    if(v.status==="purged"&&v.sourceAvailable!==false)acts.push('<button type="button" class="admin-secondary" data-rd="retry" data-v="'+esc(v.id)+'">قايتا تەييارلاش</button>');
    if(v.status==="failed")acts.push('<button type="button" class="admin-secondary" data-rd="retry" data-v="'+esc(v.id)+'">قايتا سىناش</button>');
    if(!v.isPublished&&!v.isPrevious&&v.status!=="uploading"&&v.status!=="preparing"&&v.status!=="discarded")acts.push('<button type="button" class="admin-secondary" data-rd="discard" data-v="'+esc(v.id)+'">تاشلىۋېتىش</button>');
    const why=(v.status==="prepared"||v.status==="purged")&&blockers.length?'<p class="admin-help reading-why">'+blockers.map(esc).join(" · ")+'</p>':"";
    const err=v.status==="failed"&&v.error?'<div class="admin-status warn reading-err"><p>'+esc(Core.failureText(v.error))+'</p><details><summary>تېخنىكىلىق ئۇچۇر</summary><code dir="ltr">'+esc(v.error)+'</code></details></div>':"";
    const rep=v.report&&v.status==="prepared"?'<p class="admin-help">'+esc(v.pageCount)+' بەت · '+fmtBytes(v.report.totalBytes)+(v.report.blankPages?" · قۇرۇق بەت: "+esc(v.report.blankPages):"")+'</p>':"";
    return '<li class="reading-version" data-status="'+esc(v.status)+'"><div class="reading-version-head"><strong>'+esc(v.version)+'</strong> <span class="reading-tag">'+esc(Core.VERSION_STATUS[v.status]||v.status)+'</span> '+tags.join(" ")+
      '</div><p class="admin-help">'+esc(v.filename||"")+(v.bytes?" · "+fmtBytes(v.bytes):"")+" · "+esc(fmtDate(v.createdAt))+'</p>'+rep+err+why+'<div class="admin-toolbar-group">'+acts.join("")+'</div></li>';
  }

  function permissionForm(st){
    const p=st.permission||{};
    const basis=Object.keys(Core.BASIS).map(k=>'<option value="'+k+'"'+(p.basis===k?" selected":"")+'>'+Core.BASIS[k]+'</option>').join("");
    return '<fieldset class="reading-permission"><legend>ئوقۇش ئىجازىتى (ئىچكى ئۇچۇر)</legend>'+
      '<label><span>ھوقۇق ئىگىسى</span><input data-rd-f="holder" value="'+esc(p.rightsHolder||"")+'" maxlength="300"></label>'+
      '<label><span>ئاساسى</span><select data-rd-f="basis"><option value="">—</option>'+basis+'</select></label>'+
      '<label class="admin-wide"><span>ئىسپات ئىزاھاتى</span><textarea data-rd-f="note" rows="2" maxlength="2000">'+esc(p.note||"")+'</textarea></label>'+
      '<label class="admin-check"><input type="checkbox" data-rd-f="confirm"'+(p.confirmed?" checked":"")+'><span>ئوقۇش ئۈچۈن ئېلان قىلىشقا ھوقۇق بارلىقىنى جەزملەشتۈرىمەن</span></label>'+
      '<button type="button" class="admin-secondary" data-rd="perm">ساقلاش</button></fieldset>';
  }

  function render(host,st){
    const e=st.edition;
    const meta=e.meta;
    const unfinished=st.versions.some(v=>["uploading","uploaded","queued","preparing"].includes(v.status));
    const busy=state.uploading;
    const head='<div class="reading-head"><strong>'+esc(meta?meta.title:(e.digital&&e.digital.title)||"")+'</strong> '+
      '<span class="reading-tag '+esc(e.status)+'">'+esc(Core.EDITION_STATUS[e.status]||e.status)+'</span> <code dir="ltr">'+esc(e.editionKey)+'</code></div>'+
      (e.kind==="book"?'<p class="admin-help">ئىسىم، ئاپتور ۋە مۇقاۋا كىتاب ئۇچۇرىدىن ئاپتوماتىك ئېلىنىدۇ. ئوقۇش ئېلان قىلىنىشى كىتاب سېتىلىشىدىن ۋە ئامباردىن مۇستەقىل.</p>':"");
    const aud=e.audience==="public"?"public":"preview";
    const audRow='<p class="admin-help reading-audience" data-audience="'+aud+'">'+esc(Core.AUDIENCE[aud])+' <button type="button" class="admin-secondary" data-rd="audience" data-to="'+(aud==="public"?"preview":"public")+'"'+(e.status==="published"?" disabled":"")+'>'+(aud==="public"?"سىناق نۇسخىسىغا ئۆزگەرتىش":"ئاممىۋى قىلىش")+'</button>'+(e.status==="published"?' <span>(ئالدى بىلەن يوشۇرۇڭ)</span>':"")+'</p>';
    const live=e.status==="published"?'<button type="button" class="admin-secondary" data-rd="hide">يوشۇرۇش</button>':"";
    const upload=(unfinished&&!busy)?'<p class="admin-status warn">تاماملانمىغان نەشرى بار. ئەگەر يۈكلەش ئۈزۈلۈپ قالغان بولسا، ئوخشاش PDF نى قايتا تاللاپ داۋاملاشتۇرالايسىز.</p>':"";
    const picker='<div class="reading-upload"><label class="admin-secondary reading-file"><input type="file" accept="application/pdf,.pdf" data-rd-f="file" hidden><span>'+(e.publishedVersionId?"PDF ئالماشتۇرۇش":"PDF يۈكلەش")+'</span></label>'+
      '<div class="reading-progress" hidden><progress max="100" value="0"></progress><span class="reading-progress-text"></span><button type="button" class="admin-secondary" data-rd="cancel-upload">توختىتىش</button></div></div>';
    const list=st.versions.filter(v=>v.status!=="discarded");
    const hist=(st.history||[]).slice(0,12).map(h=>'<li><span dir="ltr">'+esc(fmtDate(h.at))+'</span> · '+esc(h.action)+'</li>').join("");
    host.innerHTML=head+audRow+'<div class="admin-toolbar-group">'+picker+live+'</div>'+upload+'<p class="reading-msg admin-help" role="status" aria-live="polite" hidden></p>'+
      permissionForm(st)+
      '<h4>نەشرىلەر</h4>'+(list.length?'<ul class="reading-versions">'+list.map(v=>versionRow(v,st)).join("")+'</ul>':'<p class="admin-help">تېخى PDF يۈكلەنمىگەن.</p>')+
      (hist?'<details class="reading-history"><summary>تارىخ</summary><ul>'+hist+'</ul></details>':"");
    if(state.msg){const el=host.querySelector(".reading-msg");el.hidden=false;el.textContent=state.msg.text;el.className="reading-msg admin-help"+(state.msg.warn?" admin-status warn":"")}
  }

  function say(host,text,warn){
    state.msg=text?{text,warn:!!warn}:null;
    const el=host.querySelector(".reading-msg");
    if(!el)return;
    el.hidden=!text;el.textContent=text||"";
    el.className="reading-msg admin-help"+(warn?" admin-status warn":"");
  }

  async function reload(host,editionId){
    const {data,error}=await rpc("reading_admin_get",{p_edition_id:editionId});
    if(error){say(host,Core.errorText(error.code==="42501"?"forbidden":""),true);return null}
    state.current=data;
    render(host,data);
    schedulePoll(host,editionId,data);
    return data;
  }
  function schedulePoll(host,editionId,data){
    clearTimeout(state.poll);
    if(data.versions.some(v=>["uploaded","queued","preparing"].includes(v.status))){
      state.poll=setTimeout(()=>{if(host.isConnected)reload(host,editionId)},5000);
    }
  }

  async function bind(host,editionId){
    host.onchange=async ev=>{
      const input=ev.target;
      if(!input||input.getAttribute("data-rd-f")!=="file"||!input.files||!input.files[0])return;
      const file=input.files[0];input.value="";
      const box=host.querySelector(".reading-progress"),bar=box.querySelector("progress"),txt=box.querySelector(".reading-progress-text");
      box.hidden=false;state.uploading=true;state.abort=new AbortController();
      say(host,"");
      try{
        await Core.uploadPdf({editionId,file,signal:state.abort.signal,deps:{rpc,http},onProgress:p=>{
          bar.value=Math.round(100*p.sent/p.total);txt.textContent=" "+bar.value+"% · "+fmtBytes(p.sent)+" / "+fmtBytes(p.total);
        }});
        say(host,"يۈكلەندى. تەييارلىق باشلاندى، بۇ بىر نەچچە مىنۇت ۋاقىت ئالىدۇ.");
      }catch(err){
        say(host,(err&&err.userMessage)||Core.errorText("network")+" يۈكلەنگەن بۆلەكلەر ساقلانغان؛ ئوخشاش PDF نى قايتا تاللاپ داۋاملاشتۇرۇڭ.",true);
      }finally{state.uploading=false;state.abort=null;await reload(host,editionId)}
    };
    host.onclick=async ev=>{
      const btn=ev.target.closest&&ev.target.closest("[data-rd]");
      if(!btn||btn.disabled)return;
      const act=btn.getAttribute("data-rd"),vid=btn.getAttribute("data-v");
      if(act==="cancel-upload"){if(state.abort)state.abort.abort();return}
      btn.disabled=true;
      try{
        let res;
        if(act==="publish")res=await rpc("reading_admin_publish",{p_edition_id:editionId,p_version_id:vid});
        else if(act==="hide"){
          if(!confirm("ئوقۇشنى يوشۇرامسىز؟ ئەپ ئىچىدە ئوقۇغىلى بولمايدۇ."))return;
          res=await rpc("reading_admin_hide",{p_edition_id:editionId});
        }
        else if(act==="retry")res=await rpc("reading_admin_retry_preparation",{p_version_id:vid});
        else if(act==="discard"){
          if(!confirm("بۇ نەشرىنى تاشلامسىز؟"))return;
          res=await rpc("reading_admin_discard_version",{p_version_id:vid});
        }
        else if(act==="perm"){
          const f=n=>host.querySelector('[data-rd-f="'+n+'"]');
          res=await rpc("reading_admin_set_permission",{p_edition_id:editionId,p_rights_holder:f("holder").value,p_basis:f("basis").value||null,p_note:f("note").value,p_evidence_key:null,p_confirm:f("confirm").checked});
        }
        else if(act==="audience"){
          const to=btn.getAttribute("data-to");
          if(to==="public"&&!confirm("بۇ نەشرى ئاممىۋى كاتالوگتا كۆرۈنىدۇ. داۋاملاشتۇرامسىز؟"))return;
          res=await rpc("reading_admin_set_audience",{p_edition_id:editionId,p_audience:to});
        }
        else if(act==="preview"){openPreview(vid);return}
        if(res&&res.error){say(host,res.error.message||Core.errorText("invalid_state"),true);return}
        await reload(host,editionId);
      }finally{btn.disabled=false}
    };
  }

  // ---- preview ---------------------------------------------------------------------------------------------------
  async function openPreview(versionId){
    const {data,error}=await rpc("reading_admin_preview_manifest",{p_version_id:versionId});
    if(error||!data){alert(error&&error.message||"ئالدىن كۆرگىلى بولمىدى");return}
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
      if(!res.ok){img.removeAttribute("src");img.alt="كۆرسىتىلمىدى";return}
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

  // ---- book editor panel -------------------------------------------------------------------------------------------
  async function mountBook(book){
    const sec=$("#bookReadingSection"),host=$("#bookReadingHost");
    if(!sec||!host)return;
    clearTimeout(state.poll);
    const eligible=book&&book.id&&book.submission_status==="approved";
    sec.hidden=!eligible;host.innerHTML="";
    if(!eligible)return;
    state.bookId=book.id;
    host.innerHTML='<p class="admin-help">يۈكلىنىۋاتىدۇ…</p>';
    const {data,error}=await rpc("reading_admin_get_for_book",{p_book_id:Number(book.id)});
    if(error){host.innerHTML='<p class="admin-status warn">'+esc(Core.errorText(error.code==="42501"?"forbidden":""))+'</p>';return}
    if(!data||!data.edition){
      host.innerHTML='<p class="admin-help">بۇ كىتابقا تېخى ھەقسىز ئوقۇش ئۇلانمىغان. PDF قوشسىڭىز، كىتابنىڭ ئىسمى، ئاپتورى ۋە مۇقاۋىسى ئاپتوماتىك ئىشلىتىلىدۇ.</p><button type="button" class="admin-secondary" id="readingEnable">ھەقسىز ئوقۇش قوشۇش</button>';
      $("#readingEnable").onclick=async()=>{
        const r=await rpc("reading_admin_ensure_edition_for_book",{p_book_id:Number(book.id)});
        if(r.error){host.insertAdjacentHTML("beforeend",'<p class="admin-status warn">'+esc(r.error.message)+'</p>');return}
        renderInto(host,r.data);
      };
      return;
    }
    renderInto(host,data);
  }
  function renderInto(host,data){
    state.current=data;render(host,data);bind(host,data.edition.id);schedulePoll(host,data.edition.id,data);
  }

  // ---- management section ------------------------------------------------------------------------------------------
  async function load(){
    const host=$("#readingList");
    if(!host)return;
    host.innerHTML='<p class="admin-help">يۈكلىنىۋاتىدۇ…</p>';
    const {data,error}=await rpc("reading_admin_list",{p_limit:200,p_offset:0});
    if(error){host.innerHTML='<p class="admin-status warn">'+esc(Core.errorText(error.code==="42501"?"forbidden":""))+'</p>';return}
    state.list=data||[];
    if(!state.list.length){host.innerHTML='<p class="admin-help">تېخى ھەقسىز ئوقۇش قوشۇلمىدى. كىتاب تەھرىرلەش كۆزنىكىدىن ياكى تۆۋەندىن رەقەملىك ئەسەر قوشۇڭ.</p>';return}
    host.innerHTML='<table class="admin-table reading-table"><thead><tr><th>ئىسمى</th><th>تۈرى</th><th>ھالىتى</th><th>نەشرى</th><th>تەييارلىق</th><th>ئىجازەت</th><th></th></tr></thead><tbody>'+
      state.list.map(r=>'<tr><td>'+esc(r.title)+'<br><small>'+esc(r.author||"")+'</small></td><td>'+(r.kind==="book"?"دۇكان كىتابى":"رەقەملىك")+'</td><td>'+esc(Core.EDITION_STATUS[r.status]||r.status)+
        '</td><td dir="ltr">'+esc(r.publishedVersion||"—")+'</td><td>'+esc(r.latestStatus?Core.VERSION_STATUS[r.latestStatus]||r.latestStatus:"—")+'</td><td>'+(r.permissionConfirmed?"✓":"—")+
        '</td><td><button type="button" class="admin-secondary" data-open="'+esc(r.id)+'">ئېچىش</button></td></tr>').join("")+'</tbody></table>';
    host.onclick=async ev=>{
      const b=ev.target.closest&&ev.target.closest("[data-open]");
      if(!b)return;
      openEditionPanel(b.getAttribute("data-open"));
    };
  }
  async function openEditionPanel(editionId){
    const host=$("#readingEditor");
    if(!host)return;
    host.hidden=false;host.innerHTML='<p class="admin-help">يۈكلىنىۋاتىدۇ…</p>';
    const {data,error}=await rpc("reading_admin_get",{p_edition_id:editionId});
    if(error){host.innerHTML='<p class="admin-status warn">'+esc(error.message)+'</p>';return}
    renderInto(host,data);
    host.scrollIntoView&&host.scrollIntoView({block:"nearest"});
  }
  async function createDigital(ev){
    ev.preventDefault();
    const f=ev.target,status=$("#readingDigitalStatus");
    const r=await rpc("reading_admin_create_digital",{p_title:f.elements.title.value,p_author:f.elements.author.value,p_cover_url:f.elements.cover.value});
    if(r.error){status.hidden=false;status.textContent=r.error.message;return}
    f.reset();status.hidden=true;
    await load();
    renderInto($("#readingEditor"),r.data);$("#readingEditor").hidden=false;
  }

  function init(opts){
    state.db=opts&&opts.db;
    const form=$("#readingDigitalForm");
    if(form&&!form.__bound){form.__bound=true;form.addEventListener("submit",createDigital)}
  }
  root.KutadguAdminReading={init,load,mountBook,openEditionPanel,_state:state};
})(typeof self!=="undefined"?self:this);

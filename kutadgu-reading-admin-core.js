(function(root,factory){
  "use strict";
  const api=factory();
  if(typeof module==="object"&&module.exports)module.exports=api;
  else root.KutadguReadingAdminCore=api;
})(typeof self!=="undefined"?self:this,function(){
  "use strict";

  const PART_SIZE=8*1024*1024;
  // Parts sent at once: 4 by default, never more than 4 (the Worker and the browser connection limit).
  const PARALLEL_PARTS=4, MAX_PARALLEL_PARTS=4;
  const MAX_PDF_BYTES=1024*1024*1024;
  const MAX_ATTEMPTS=4;

  // Uyghur labels shown in the admin UI.
  const VERSION_STATUS={
    uploading:"يۈكلىنىۋاتىدۇ",
    uploaded:"تەييارلىق كۈتۈۋاتىدۇ",
    queued:"تەييارلىق كۈتۈۋاتىدۇ",
    preparing:"تەييارلىنىۋاتىدۇ",
    prepared:"تەييار",
    failed:"مەغلۇپ بولدى",
    discarded:"تاشلانغان",
    purged:"ساقلاش مۇددىتى ئۆتۈپ تازىلانغان"
  };
  const AUDIENCE={preview:"سىناق نۇسخىسى — ئاممىۋى كاتالوگتا كۆرۈنمەيدۇ",public:"ئاممىۋى — ھەممەيلەن ئوقۇيالايدۇ"};
  const EDITION_STATUS={draft:"لايىھە",published:"ئېلان قىلىنغان",hidden:"يوشۇرۇلغان"};
  const BASIS={owned:"ئۆزىمىزنىڭ ھوقۇقى",licensed:"ئىجازەتلىك",permission_letter:"يازما رۇخسەت",oral_permission:"ئاغزاكى رۇخسەت",supplied_by_author:"ئاپتور تەمىنلىگەن",supplied_by_publisher:"نەشرىيات تەمىنلىگەن",public_domain:"ئاممىۋى مۈلۈك"};
  // Every message says what happened and what to do next.
  const ERRORS={
    forbidden:"بۇ مەشغۇلات ئۈچۈن باشقۇرغۇچى ھوقۇقى ۋە ئىككى باسقۇچلۇق دەلىللەش لازىم. بەتنى يېڭىلاپ، قايتا كىرىڭ.",
    unauthorized:"كىرىش ۋاقتى توشتى. بەتنى يېڭىلاپ، قايتا كىرىڭ.",
    invalid_state:"ھازىرقى ھالەتتە بۇ مەشغۇلاتنى قىلغىلى بولمايدۇ. بەتنى يېڭىلاپ، قايتا سىناڭ.",
    upload_incomplete:"يۈكلەش تامام بولمىدى. «قايتا سىناش» نى بېسىپ داۋاملاشتۇرۇڭ.",
    not_a_pdf:"بۇ ھۆججەت PDF ئەمەس. باشقا ھۆججەت تاللاڭ.",
    size_mismatch:"يۈكلەنگەن ھۆججەتنىڭ چوڭلۇقى توغرا ئەمەس. PDF نى قايتا يۈكلەڭ.",
    reading_storage_unconfigured:"ئوقۇش ئامبىرى تېخى تەڭشەلمىگەن. مۇلازىمېتىر تەڭشىكىنى تەكشۈرۈش كېرەك.",
    reading_disabled:"ھەقسىز ئوقۇش ۋاقتىنچە تاقالغان. كېيىن قايتا سىناڭ.",
    storage_error:"ساقلاشتا خاتالىق چىقتى. بىر ئازدىن كېيىن قايتا سىناڭ.",
    invalid_part_size:"بۆلەك چوڭلۇقى خاتا. بەتنى يېڭىلاپ، قايتا سىناڭ.",
    invalid_request:"تەلەپ توغرا ئەمەس. بەتنى يېڭىلاپ، قايتا سىناڭ.",
    not_found:"بۇ كىتاب ياكى يۈكلەش تېپىلمىدى. بەتنى يېڭىلاڭ.",
    network:"تور ئۇلىنىشى ئۈزۈلدى. تورنى تەكشۈرۈپ، قايتا سىناڭ."
  };
  // Database refusals arrive as English exception texts with a PostgreSQL code; the owner sees Uyghur only.
  const DB_MESSAGES=[
    [/unfinished version/i,"بۇ كىتابنىڭ بىر PDF ى تەييارلىنىۋاتىدۇ. ئۇ تۈگىگىچە ساقلاپ، ئاندىن قايتا سىناڭ."],
    [/different file|page choice of an unfinished/i,"تاماملانمىغان يۈكلەش باشقا ھۆججەت ياكى بەت تاللىشىغا تەۋە. «قايتا سىناش» نى بېسىپ، «يېڭىدىن باشلاش» نى تاللاڭ."],
    [/only a hidden book/i,"پەقەت يوشۇرۇلغان كىتابنىلا قايتا كۆرسەتكىلى بولىدۇ. بەتنى يېڭىلاڭ."],
    [/title is required|no publishable title/i,"كىتاب نامى يوق. نامىنى يېزىپ، قايتا سىناڭ."],
    [/rights holder|permission must be confirmed/i,"ئېلان قىلىش ھوقۇقى جەزملەشتۈرۈلمىگەن. جەزملەش كاتەكچىسىنى بەلگىلەپ، قايتا سىناڭ."],
    [/completely prepared|only a prepared version|page list is incomplete/i,"بۇ نۇسخا تېخى تولۇق تەييار ئەمەس. تەييارلىق تۈگىگەندىن كېيىن بەتنى يېڭىلاپ، قايتا سىناڭ."],
    [/published version changed|only the published version/i,"كىتابنىڭ نۇسخىسى ئۆزگىرىپتۇ. بەتنى يېڭىلاپ، نۇسخىنى كۆرۈپ بېقىپ قايتا سىناڭ."],
    [/protected/i,"بۇ قوغدالغان كىتاب، ئۇنى ئۆزگەرتكىلى بولمايدۇ."],
    [/PDF size/i,"PDF نىڭ چوڭلۇقى 1 GB دىن ئېشىپ كەتمەسلىكى كېرەك. كىچىكرەك PDF تاللاڭ."],
    [/approved book/i,"تاللانغان دۇكان كىتابى تەستىقلانمىغان. باشقا كىتابنى تاللاڭ."],
    [/removed by the retention policy/i,"بۇ نۇسخىنىڭ ئەسلى PDF ى ئۆچۈرۈلگەن. PDF نى قايتا يۈكلەڭ."],
    [/only a failed version/i,"بۇ نۇسخىنى قايتا تەييارلاشنىڭ ھاجىتى يوق. بەتنى يېڭىلاڭ."],
    [/upload is not open|upload not found|only while the PDF is uploading/i,"بۇ يۈكلەش ئاخىرلاشقان ياكى تاشلانغان. بەتنى يېڭىلاپ، PDF نى قايتا يوللاڭ."],
    [/upload is incomplete/i,"يۈكلەش تامام بولمىدى. «قايتا سىناش» نى بېسىپ داۋاملاشتۇرۇڭ."]
  ];
  function dbErrorText(error){
    const code=String((error&&error.code)||""),message=String((error&&error.message)||"");
    if(code==="timeout"||(!code&&/network|fetch|load failed|timeout/i.test(message)))return ERRORS.network;
    for(const [pattern,text] of DB_MESSAGES)if(pattern.test(message))return text;
    if(/reading_copy_exists/.test(message))return "ئوقۇش نۇسخىسى بار";
    if(code==="42501")return ERRORS.forbidden;
    if(code==="55P03")return "بۇ كىتاب ھازىر ئېلان قىلىنىۋاتىدۇ ياكى ئۆچۈرۈلۈۋاتىدۇ. بىر نەچچە مىنۇتتىن كېيىن قايتا سىناڭ.";
    if(code==="P0002")return ERRORS.not_found;
    if(code==="22023"||code==="23514")return "كىرگۈزۈلگەن مەلۇمات توغرا ئەمەس. نامى، ئاپتورى، مۇقاۋا ئادرېسى ۋە بەت تاللىشىنى تەكشۈرۈپ، قايتا سىناڭ.";
    if(code==="55006")return ERRORS.invalid_state;
    return errorText("");
  }

  // Preparation errors come from the runner in English; staff see a Uyghur summary and the original text as detail.
  function failureText(raw,permanent){
    const t=String(raw||"");
    if(/not a PDF/i.test(t))return "بۇ ھۆججەت PDF ئەمەس. باشقا ھۆججەت تاللاڭ.";
    if(/damaged|xref|trailer/i.test(t))return "PDF ھۆججىتى بۇزۇلغان ياكى تولۇق ئەمەس. ئەسلى ھۆججەتتىن قايتا چىقىرىپ يۈكلەڭ.";
    if(/encrypted/i.test(t))return "PDF مەخپىي نومۇرلۇق. مەخپىي نومۇرسىز نەشرىنى يۈكلەڭ.";
    if(/does not match the chosen file/i.test(t))return "يوللانغان ھۆججەت تاللىغان ھۆججەت بىلەن ماس كەلمىدى. قايتا يۈكلەڭ.";
    if(/disk space/i.test(t))return "تەييارلاش ئۈسكۈنىسىدە بوشلۇق يېتىشمىدى. قايتا سىناڭ.";
    if(/every page was left out/i.test(t))return "ھەممە بەت ئۆچۈرۈلگەن. بەت تاللاشنى ئۆزگەرتىپ، PDF نى قايتا يوللاڭ.";
    if(/list of left-out pages/i.test(t))return "بەت تاللىشى توغرا ئەمەس. بەت تاللاشنى ئۆزگەرتىپ، PDF نى قايتا يوللاڭ.";
    if(/unusable size|Page count/i.test(t))return "PDF بەت چوڭلۇقى ياكى بەت سانى توغرا ئەمەس. PDF نى تەكشۈرۈپ، قايتا يۈكلەڭ.";
    if(/Verification failed|stored size/i.test(t))return "ساقلانغان بەتلەر تەكشۈرۈشتىن ئۆتمىدى. قايتا سىناڭ.";
    // the database or the server was too busy to save the finished pages: nothing is wrong with the PDF
    if(/statement timeout|failed with HTTP 5\d\d/i.test(t))return "مۇلازىمېتىر ئالدىراش بولغاچقا ساقلىيالمىدى. «قايتا سىناش» نى بېسىڭ.";
    if(/stopped responding|timed out/i.test(t))return "تەييارلاش ۋاقتى ئېشىپ كەتتى. قايتا سىناڭ.";
    if(permanent)return "تەييارلاش مەغلۇپ بولدى. PDF نى تەكشۈرۈڭ.";
    return "تەييارلاش مەغلۇپ بولدى. قايتا سىناڭ، ئەگەر يەنە مەغلۇپ بولسا PDF نى تەكشۈرۈڭ.";
  }

  function errorText(code){return ERRORS[code]||"مەشغۇلات مەغلۇپ بولدى. بەتنى يېڭىلاپ، قايتا سىناڭ."}

  function validatePdfFile(file){
    if(!file)return "PDF ھۆججىتىنى تاللاڭ.";
    const name=String(file.name||"");
    if(!/\.pdf$/i.test(name)&&file.type!=="application/pdf")return "پەقەت PDF ھۆججىتى بولىدۇ.";
    if(!(file.size>0))return "ھۆججەت بوش.";
    if(file.size>MAX_PDF_BYTES)return "ھۆججەت 1 GB دىن ئېشىپ كەتتى.";
    return "";
  }

  // The UI mirrors the server's publish rules so a disabled button explains itself. The database enforces them regardless.
  // opts.confirming: the one-checkbox confirmation is ticked now, so an unconfirmed record is not a blocker.
  function publishBlockers(state,version,opts){
    const out=[];
    if(!version)return ["نەشرى تاللانمىدى."];
    if(version.status==="purged")out.push("بۇ نەشرىنىڭ بەت رەسىملىرى ساقلاش مۇددىتى ئۆتكەنلىكى ئۈچۈن ئۆچۈرۈلگەن.");
    else if(version.status!=="prepared")out.push("تەييارلىق تېخى تاماملانمىدى.");
    else if(!version.verifiedAt)out.push("تەييارلىق تەكشۈرۈلمىدى.");
    if(!(state.permission&&state.permission.confirmed)&&!(opts&&opts.confirming))out.push("ئىجازەت جەزملەشتۈرۈلمىدى.");
    const meta=state.edition&&state.edition.meta;
    if(!meta)out.push("كىتاب تەستىقلانمىغان ياكى ئىسمى يوق.");
    return out;
  }

  // The single next step shown to staff for an edition: upload -> wait/retry -> preview + publish -> live.
  // kind: upload | working | failed | ready | live | hidden. versionId is the version the step is about.
  function nextStep(st){
    const e=st.edition,vs=(st.versions||[]).filter(v=>v.status!=="discarded");
    const bySeq=(a,b)=>(b.seq||0)-(a.seq||0);
    if(e.status==="published"){
      const pub=vs.find(v=>v.id===e.publishedVersionId);
      const newer=vs.slice().sort(bySeq).find(v=>v.status==="prepared"&&v.id!==e.publishedVersionId&&!v.isPrevious&&(!pub||(v.seq||0)>(pub.seq||0)));
      return {kind:"live",versionId:e.publishedVersionId,candidateId:newer?newer.id:null};
    }
    const working=vs.find(v=>["uploading","uploaded","queued","preparing"].includes(v.status));
    const prepared=vs.filter(v=>v.status==="prepared").sort(bySeq)[0];
    if(prepared)return {kind:e.status==="hidden"?"hidden":"ready",versionId:prepared.id};
    if(working)return {kind:"working",versionId:working.id};
    const failed=vs.filter(v=>v.status==="failed"||v.status==="purged").sort(bySeq)[0];
    if(failed)return {kind:"failed",versionId:failed.id};
    return {kind:"upload",versionId:null};
  }

  // One-line state of a submission, from reading_admin_progress / reading_admin_queue.
  // state: published | working | publishing | failed | ready | empty | cancelled. tone: ok | busy | warn | idle.
  function describe(p){
    if(!p)return {state:"empty",tone:"idle",label:"",canRetry:false,canCancel:false,canFinish:false};
    const v=p.version||null,st=v?v.status:"";
    const working=["uploading","uploaded","queued","preparing"].includes(st);
    let state;
    if(p.published&&v&&v.isPublished)state="published";
    else if(working)state="working";
    else if(st==="failed"||st==="purged")state="failed";
    else if(p.status==="hidden"&&st==="prepared")state="hidden";
    else if(st==="prepared"&&p.intent)state="publishing";
    else if(st==="prepared")state="ready";
    else state="empty";
    const labels={published:"ئېلان قىلىنغان",working:p.intent?"تەييارلىنىۋاتىدۇ…":"تەييارلىنىۋاتىدۇ (ئېلان قىلىنمايدۇ)",publishing:"ئېلان قىلىنىۋاتىدۇ…",failed:"تەييارلاش مەغلۇپ بولدى",ready:"تەييار — ئېلان قىلىنمىدى",hidden:"يوشۇرۇلغان",empty:"PDF يوق"};
    const tones={published:"ok",working:"busy",publishing:"busy",failed:"warn",ready:"idle",hidden:"idle",empty:"idle"};
    return {state,tone:tones[state],label:labels[state],
      // a permanent failure, or a deleted original PDF, would only fail the same way again: the PDF has to be sent again
      canRetry:state==="failed"&&st==="failed"&&v.retryable!==false&&v.sourceKept!==false,
      canCancel:!!p.intent&&(state==="working"||state==="publishing"||state==="failed"),
      canFinish:state==="ready"&&!p.intent&&!!(v&&v.verified),
      canHide:state==="published",
      canShow:(state==="hidden"||(state==="ready"&&!p.intent))&&!!(v&&v.verified)};
  }

  // Stable key for "the same submission again" (a retry or a reload): same book/title+author and same file => same client key.
  function fingerprint(parts){
    const text=parts.map(x=>String(x==null?"":x).trim().toLowerCase()).join("|");
    let h1=5381,h2=52711;
    for(let i=0;i<text.length;i++){const c=text.charCodeAt(i);h1=((h1<<5)+h1+c)>>>0;h2=((h2<<5)^h2^c)>>>0}
    return "rf"+h1.toString(16)+h2.toString(16);
  }

  // Likely store matches for what staff typed. Uses the storefront's own normalisation and ranking (KutadguSearchRank).
  function matchFilter(rank,query){
    const pattern=rank&&rank.postgrestPattern?rank.postgrestPattern(query):"";
    if(!pattern||String(query||"").trim().length<2)return null;
    return {pattern,or:"title.ilike."+pattern+",author.ilike."+pattern};
  }
  // Books offered for picking, all of them: the exact title first, then titles that start with the words, then titles
  // that hold them, then the rest. Inside each group the titles run in natural order, so the parts of a series read
  // 1, 2, 3 … 10, 11. An author typed beside the title settles books of the same name.
  const natural=new Intl.Collator("ug",{numeric:true,sensitivity:"base"});
  const orderKey=v=>String(v==null?"":v).normalize("NFKC")
    .replace(/[\u0660-\u0669]/g,d=>String(d.charCodeAt(0)-0x660)).replace(/[\u06f0-\u06f9]/g,d=>String(d.charCodeAt(0)-0x6f0))
    .replace(/[^\p{L}\p{M}\p{N}]+/gu," ").trim();
  function sortPicks(rank,rows,query,author){
    const key=v=>(rank&&rank.searchKey?rank.searchKey(v):orderKey(v).toLowerCase()).replace(/ /g,"");
    const q=key(query),a=author?key(author):"";
    const group=title=>{const t=key(title);return !q?3:t===q?0:t.indexOf(q)===0?1:t.indexOf(q)>0?2:3};
    return (rows||[]).filter(Boolean).map(r=>({r,g:group(r.title),t:orderKey(r.title),a:a&&key(r.author).indexOf(a)>=0?0:1}))
      .sort((x,y)=>x.g-y.g||natural.compare(x.t,y.t)||x.a-y.a||(Number(x.r.id)-Number(y.r.id))||0)
      .map(x=>x.r);
  }

  // Shop books whose reading copy lost its link: it keeps the name bk-<book id>, and the database refuses a second copy.
  function formerCopies(editions){
    return (Array.isArray(editions)?editions:[]).map(e=>{
      const m=/^bk-([1-9]\d*)$/.exec(String(e&&e.editionKey||""));
      return m&&String(e.bookId||"")!==m[1]?{bookId:m[1],editionId:e.editionId}:null;
    }).filter(Boolean);
  }

  function sleep(ms){return new Promise(resolve=>setTimeout(resolve,ms))}

  async function withRetry(fn,opts){
    const wait=(opts&&opts.sleep)||sleep;
    let last;
    for(let attempt=1;attempt<=MAX_ATTEMPTS;attempt++){
      try{return await fn(attempt)}catch(err){
        last=err;
        if(err&&(err.fatal||err.aborted))throw err;
        if(attempt<MAX_ATTEMPTS)await wait(Math.min(8000,500*Math.pow(2,attempt-1)));
      }
    }
    throw last;
  }

  const aborted=()=>Object.assign(new Error("aborted"),{fatal:true,aborted:true,userMessage:"يۈكلەش توختىتىلدى."});
  const stopIfAborted=signal=>{if(signal&&signal.aborted)throw aborted()};
  // A database call that never answers must not hang the page.
  const RPC_TIMEOUT_MS=30000;
  function withTimeout(promise,ms){
    return new Promise((resolve,reject)=>{
      const t=setTimeout(()=>reject(new Error("network")),ms);
      Promise.resolve(promise).then(v=>{clearTimeout(t);resolve(v)},e=>{clearTimeout(t);reject(e)});
    });
  }

  // Identity of the chosen file, so a resume can never mix two different PDFs: SHA-256 over the SHA-256 of every 8 MiB
  // block (only one block is in memory at a time). The preparation runner computes the same value from what it received.
  const IDENTITY_BLOCK=8*1024*1024;
  async function fileIdentity(file,opts){
    const o=opts||{},subtle=(o.crypto||globalThis.crypto).subtle;
    const total=Math.max(1,Math.ceil(file.size/IDENTITY_BLOCK)),all=new Uint8Array(32*total);
    for(let n=0;n<total;n++){
      stopIfAborted(o.signal);
      const block=await file.slice(n*IDENTITY_BLOCK,Math.min(file.size,(n+1)*IDENTITY_BLOCK)).arrayBuffer();
      all.set(new Uint8Array(await subtle.digest("SHA-256",block)),32*n);
      if(o.onProgress)o.onProgress(Math.round(100*(n+1)/total));
    }
    stopIfAborted(o.signal);
    const hex=Array.from(new Uint8Array(await subtle.digest("SHA-256",all)),b=>b.toString(16).padStart(2,"0")).join("");
    return "s1-"+file.size+"-"+hex;
  }

  // The page choice in one canonical form, to compare what was stored with what is chosen now. ownCover: the chosen page is
  // the cover even where the shop image or a cover link would otherwise be shown. split: double pages are cut apart.
  // coverOnly: the cover page is only the cover, not a reading page (uploads from before that rule do not have it).
  function selectionOf(exclude,cover,ownCover,split,coverOnly){
    return {exclude:Array.from(new Set((exclude||[]).map(Number))).sort((a,b)=>a-b),cover:cover==null?null:Number(cover),ownCover:!!ownCover,split:!!split,coverOnly:cover!=null&&!!coverOnly};
  }
  const sameSelection=(a,b)=>a.cover===b.cover&&a.ownCover===b.ownCover&&a.split===b.split&&a.coverOnly===b.coverOnly&&a.exclude.join(",")===b.exclude.join(",");
  // Is this stored version exactly the chosen file with the chosen pages?
  function sameUpload(version,fileId,selection){
    return !!version&&!!fileId&&version.fileId===fileId&&sameSelection(selectionOf(version.excludePages,version.coverPage,version.ownCover,version.splitPages,version.coverOnly),selectionOf(selection.exclude,selection.cover,selection.ownCover,selection.split,selection.coverOnly));
  }

  /**
   * Resumable multipart upload of one PDF. `deps`:
   *   rpc(name,args)                        -> {data,error}   (Supabase RPC as the signed-in admin)
   *   http.post(path,{signal})              -> {status,body}  (Worker JSON POST, with its own time limit)
   *   http.putPart(path,blob,onBytes,signal) -> {status,body} (stops when nothing moves, or when signal aborts)
   * opts.fileId and opts.selection ({exclude,cover,ownCover,split,coverOnly}) are bound to the upload. An unfinished upload is resumed only for
   * the same file; opts.decide({canResume,sameFile,sent,total,saved}) asks the owner: "resume" (same choice), "resume-saved"
   * (same file, the choice stored with the upload, e.g. after a reload lost it), "new" or "cancel".
   */
  async function uploadPdf(opts){
    const {editionId,file,deps}=opts;
    const signal=opts.signal||null;
    const onProgress=opts.onProgress||function(){};
    const bad=validatePdfFile(file);
    if(bad)throw Object.assign(new Error(bad),{fatal:true,userMessage:bad});
    const call=async(name,args)=>{
      stopIfAborted(signal);
      const r=await withTimeout(deps.rpc(name,args),opts.rpcTimeout||RPC_TIMEOUT_MS);
      if(r.error)throw Object.assign(new Error(r.error.message||name),{fatal:true,userMessage:dbErrorText(r.error),code:r.error.code});
      return r.data;
    };
    const post=async path=>{
      stopIfAborted(signal);
      try{return await deps.http.post(path,{signal})}catch(e){stopIfAborted(signal);throw e}
    };
    const fileId=opts.fileId||await fileIdentity(file,{signal});
    const picked=opts.selection||{};
    let sel=selectionOf(picked.exclude,picked.cover,picked.ownCover,picked.split,picked.coverOnly);
    let session=null;
    const open=await call("reading_admin_open_upload",{p_edition_id:editionId});
    if(open&&open.status==="open"){
      const parts=open.parts||[];
      const sameFile=open.declaredBytes===file.size&&open.fileId===fileId;
      const canResume=sameUpload(open,fileId,sel)&&open.declaredBytes===file.size;
      // an upload that never got a file bound to it and holds nothing is simply replaced; anything else is the owner's call
      let choice=!open.fileId&&!parts.length?"new":null;
      if(!choice){
        const sent=parts.reduce((t,p)=>t+(p.bytes||0),0);
        const saved=selectionOf(open.excludePages,open.coverPage,open.ownCover,open.splitPages,open.coverOnly);
        choice=opts.decide?await opts.decide({canResume,sameFile,sent,total:open.declaredBytes,saved}):(canResume?"resume":"new");
      }
      stopIfAborted(signal);
      if(choice==="cancel")throw aborted();
      if(choice==="resume-saved"&&sameFile)sel=selectionOf(open.excludePages,open.coverPage,open.ownCover,open.splitPages,open.coverOnly);
      if((choice==="resume"&&canResume)||(choice==="resume-saved"&&sameFile)){
        session={uploadId:open.uploadId,versionId:open.versionId,partSize:open.partSize,done:new Map(parts.map(p=>[p.partNumber,p]))};
      }else{
        // discards the parts already in storage as well as the database record
        const r=await post("/api/reading/upload/"+open.uploadId+"/abort");
        if(r.status!==200)await call("reading_admin_abort_upload",{p_upload_id:open.uploadId});
      }
    }
    if(!session){
      const begun=await call("reading_admin_begin_version",{p_edition_id:editionId,p_filename:file.name,p_bytes:file.size,p_part_size:opts.partSize||PART_SIZE});
      session={uploadId:begun.uploadId,versionId:begun.versionId,partSize:begun.partSize,done:new Map()};
    }
    if(opts.onSession)await opts.onSession({versionId:session.versionId,uploadId:session.uploadId});
    // the version exists and is still uploading: the file and the page choice are fixed to it now (repeating is harmless)
    await call("reading_admin_bind_upload",{p_version_id:session.versionId,p_file_id:fileId,p_exclude:sel.exclude,p_cover_page:sel.cover,p_own_cover:sel.ownCover,p_split_pages:sel.split,p_cover_only:sel.coverOnly});
    const init=await post("/api/reading/upload/"+session.uploadId+"/init");
    if(init.status!==200)throw Object.assign(new Error("init"),{fatal:true,userMessage:errorText(init.body&&init.body.error)});
    const total=Math.ceil(file.size/session.partSize);
    const resumed=session.done.size>0;
    // Several parts at once through the same Worker path. Parts already stored are skipped, so a dropped connection resumes.
    const concurrency=Math.max(1,Math.min(MAX_PARALLEL_PARTS,Math.floor(opts.concurrency||PARALLEL_PARTS)));
    let sent=0;
    for(const p of session.done.values())sent+=p.bytes;
    const pending=[];
    for(let n=1;n<=total;n++)if(!session.done.has(n))pending.push(n);
    const inFlight=new Map(); // part number -> bytes of that part sent so far
    const report=()=>{let s=sent;for(const b of inFlight.values())s+=b;onProgress({sent:s,total:file.size,part:session.done.size,parts:total});};
    report();
    const sendPart=async(n)=>{
      const start=(n-1)*session.partSize,end=Math.min(file.size,start+session.partSize);
      const blob=file.slice(start,end);
      await withRetry(async()=>{
        stopIfAborted(signal);
        inFlight.set(n,0);
        let res;
        try{res=await deps.http.putPart("/api/reading/upload/"+session.uploadId+"/part/"+n,blob,bytes=>{inFlight.set(n,bytes);report();},signal)}
        catch(e){stopIfAborted(signal);throw Object.assign(new Error("network"),{userMessage:ERRORS.network})}
        if(res.status===200)return;
        const code=res.body&&res.body.error;
        if(res.status>=400&&res.status<500&&res.status!==408&&res.status!==429)throw Object.assign(new Error(code||"part"),{fatal:true,userMessage:errorText(code)});
        throw Object.assign(new Error(code||"part"),{userMessage:errorText(code||"network")});
      },opts);
      inFlight.delete(n);
      sent+=end-start;
      session.done.set(n,{partNumber:n,bytes:end-start});
      report();
    };
    let stop=null,next=0;
    const worker=async()=>{
      while(!stop&&next<pending.length){
        if(signal&&signal.aborted){stop=aborted();return;}
        const n=pending[next++];
        try{await sendPart(n);}catch(e){if(!stop)stop=e;return;}
      }
    };
    await Promise.all(Array.from({length:Math.min(concurrency,pending.length)},worker));
    if(stop)throw stop;
    // Finishing is safe to repeat: when the reply is lost, the same request is simply sent again.
    await withRetry(async()=>{
      const done=await post("/api/reading/upload/"+session.uploadId+"/complete");
      if(done.status===200)return;
      const code=done.body&&done.body.error;
      if(done.status>=400&&done.status<500&&done.status!==408&&done.status!==429)throw Object.assign(new Error("complete"),{fatal:true,userMessage:errorText(code)});
      throw Object.assign(new Error("complete"),{userMessage:errorText(code||"network")});
    },opts);
    return {versionId:session.versionId,uploadId:session.uploadId,resumed};
  }

  // ---------------------------------------------------------------- the admin reading list: its order and its status tabs
  // Uyghur alphabetical order. The browsers' own sorting does not know it, so the letters are ranked here.
  const ALPHABET="\u0627\u06d5\u0628\u067e\u062a\u062c\u0686\u062e\u062f\u0631\u0632\u0698\u0633\u0634\u063a\u0641\u0642\u0643\u06af\u06ad\u0644\u0645\u0646\u06be\u0648\u06c7\u06c6\u06c8\u06cb\u06d0\u0649\u064a";
  // A title as a row of ranks: a gap, then numbers (by value), then Uyghur letters, then everything else.
  function titleKey(title){
    const text=String(title==null?"":title).normalize("NFKC").toLowerCase()
      .replace(/[\u00ad\u0610-\u061a\u0640\u064b-\u065f\u0670\u06d6-\u06ed\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g,"")
      .replace(/[\u0660-\u0669]/g,d=>String(d.charCodeAt(0)-0x660)).replace(/[\u06f0-\u06f9]/g,d=>String(d.charCodeAt(0)-0x6f0))
      // the hamza seat before a vowel is not a letter of the alphabet
      .replace(/\u0626/g,"")
      .replace(/[\u0647\u0629]/g,"\u06d5").replace(/\u06c1/g,"\u06be").replace(/\u06a9/g,"\u0643").replace(/\u06cc/g,"\u0649")
      .replace(/[\u0622\u0623\u0625\u0671]/g,"\u0627")
      .replace(/[^\p{L}\p{N}]+/gu," ").trim();
    return (text.match(/\d+|[\s\S]/g)||[]).map(part=>{
      if(part===" ")return [0,0];
      if(/^\d/.test(part))return [1,Number(part)];
      const at=ALPHABET.indexOf(part);
      return at>=0?[2,at]:[3,part.codePointAt(0)];
    });
  }
  // by title, then author; the id last, so two books of the same name always keep their places
  function compareBooks(a,b){
    for(const field of ["title","author"]){
      const x=titleKey(a&&a[field]),y=titleKey(b&&b[field]);
      for(let i=0;i<x.length&&i<y.length;i++){
        const d=x[i][0]-y[i][0]||x[i][1]-y[i][1];
        if(d)return d<0?-1:1;
      }
      if(x.length!==y.length)return x.length<y.length?-1:1;
    }
    const i=String(a&&a.editionId||""),j=String(b&&b.editionId||"");
    return i<j?-1:(i>j?1:0);
  }
  // What is wrong with a reading book's details, for the admin's filter: "title", "author", "cover".
  // A title is odd when it is empty, holds no letter, looks like a file name, carries broken or ready-shaped letters, or has
  // «ئ» without the vowel that always follows it.
  const NO_AUTHOR=["","نامەلۇم","يېزىلمىغان"];
  function oddTitle(title){
    const t=String(title||"").trim();
    if(!t||!/\p{L}/u.test(t))return true;
    if(/[\uFFFD\uFB50-\uFDEF\uFE70-\uFEFF]/.test(t))return true;
    if(/_|\.(?:pdf|docx?|jpe?g|png)$/i.test(t))return true;
    return /ئ(?![اەوۇۆۈېى])/.test(t);
  }
  // A cover is missing when no picture was chosen: nothing at all, or only a picture taken from the PDF by itself.
  // rawCover is the database's answer, kept before the list swaps in signed addresses.
  function attention(p){
    const out=[];
    if(oddTitle(p&&p.title))out.push("title");
    if(NO_AUTHOR.includes(String(p&&p.author||"").trim()))out.push("author");
    const cover=String(p&&(p.rawCover!==undefined?p.rawCover:p.cover)||""),v=(p&&p.version)||{};
    const chosenPage=!!v.isPublished&&v.ownCover===true;
    if(!String(p&&p.shopImage||"").trim()&&(!cover||(cover.indexOf("/api/reading/asset/")===0&&!chosenPage)))out.push("cover");
    return out;
  }

  // Which tabs a reading book belongs to. Every book is published, hidden or still being prepared; a lock comes on top.
  function listTabs(p){
    const published=!!p&&p.audience==="public"&&!!p.published,hidden=!!p&&p.status==="hidden";
    return {all:true,published,hidden,locked:!!p&&p.locked===true,preparing:!published&&!hidden};
  }

  // The admin's list: books still being prepared or uploaded stand on top, then the newest upload first.
  // Being prepared also covers a published book whose new PDF is being read. Without an upload time (or when two
  // are the same) the alphabet decides.
  const BEING_MADE=["uploading","uploaded","queued","preparing"];
  function compareUploaded(a,b){
    const first=p=>listTabs(p).preparing||BEING_MADE.includes(p&&p.version&&p.version.status)?0:1;
    const at=p=>Date.parse((p&&p.createdAt)||"")||0;
    return first(a)-first(b)||at(b)-at(a)||compareBooks(a,b);
  }

  return {compareUploaded,titleKey,compareBooks,listTabs,attention,oddTitle,PART_SIZE,PARALLEL_PARTS,MAX_PARALLEL_PARTS,MAX_PDF_BYTES,VERSION_STATUS,EDITION_STATUS,AUDIENCE,BASIS,errorText,dbErrorText,failureText,validatePdfFile,publishBlockers,nextStep,describe,fingerprint,matchFilter,sortPicks,formerCopies,withRetry,uploadPdf,fileIdentity,selectionOf,sameUpload};
});

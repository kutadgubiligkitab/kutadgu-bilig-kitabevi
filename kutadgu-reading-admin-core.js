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
  const ERRORS={
    forbidden:"بۇ مەشغۇلات ئۈچۈن باشقۇرغۇچى ھوقۇقى ۋە ئىككى باسقۇچلۇق دەلىللەش لازىم.",
    unauthorized:"قايتا كىرىڭ.",
    invalid_state:"ھازىرقى ھالەتتە بۇ مەشغۇلاتنى قىلغىلى بولمايدۇ.",
    upload_incomplete:"يۈكلەش تامام بولمىدى. قايتا داۋاملاشتۇرۇڭ.",
    not_a_pdf:"بۇ ھۆججەت PDF ئەمەس.",
    size_mismatch:"يۈكلەنگەن ھۆججەتنىڭ چوڭلۇقى توغرا ئەمەس. قايتا يۈكلەڭ.",
    reading_storage_unconfigured:"ئوقۇش ئامبىرى تېخى تەڭشەلمىگەن.",
    storage_error:"ساقلاشتا خاتالىق چىقتى. قايتا سىناڭ.",
    invalid_part_size:"بۆلەك چوڭلۇقى خاتا.",
    network:"تور ئۇلىنىشى ئۈزۈلدى. قايتا سىناڭ."
  };

  // Preparation errors come from the runner in English; staff see a Uyghur summary and the original text as detail.
  function failureText(raw){
    const t=String(raw||"");
    if(/not a PDF/i.test(t))return "بۇ ھۆججەت PDF ئەمەس.";
    if(/damaged|xref|trailer/i.test(t))return "PDF ھۆججىتى بۇزۇلغان ياكى تولۇق ئەمەس. ئەسلى ھۆججەتتىن قايتا چىقىرىپ يۈكلەڭ.";
    if(/encrypted/i.test(t))return "PDF مەخپىي نومۇرلۇق. مەخپىي نومۇرسىز نەشرىنى يۈكلەڭ.";
    if(/disk space/i.test(t))return "تەييارلاش ئۈسكۈنىسىدە بوشلۇق يېتىشمىدى. قايتا سىناڭ.";
    if(/unusable size|Page count/i.test(t))return "PDF بەت چوڭلۇقى ياكى بەت سانى توغرا ئەمەس.";
    if(/Verification failed|stored size/i.test(t))return "ساقلانغان بەتلەر تەكشۈرۈشتىن ئۆتمىدى. قايتا سىناڭ.";
    if(/stopped responding|timed out/i.test(t))return "تەييارلاش ۋاقتى ئېشىپ كەتتى. قايتا سىناڭ.";
    return "تەييارلاش مەغلۇپ بولدى. قايتا سىناڭ، ئەگەر يەنە مەغلۇپ بولسا PDF نى تەكشۈرۈڭ.";
  }

  function errorText(code){return ERRORS[code]||"مەشغۇلات مەغلۇپ بولدى. قايتا سىناڭ."}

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
    const labels={published:"ئېلان قىلىنغان",working:p.intent?"تەييارلىنىۋاتىدۇ…":"تەييارلىنىۋاتىدۇ (ئېلان قىلىنمايدۇ)",publishing:"ئېلان قىلىنىۋاتىدۇ…",failed:"تەييارلاش مەغلۇپ بولدى",ready:"تەييار — كۆرسىتىلمىدى",hidden:"يوشۇرۇلغان",empty:"PDF يوق"};
    const tones={published:"ok",working:"busy",publishing:"busy",failed:"warn",ready:"idle",hidden:"idle",empty:"idle"};
    return {state,tone:tones[state],label:labels[state],
      canRetry:state==="failed"&&st==="failed",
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
  function rankMatches(rank,rows,query,limit){
    const list=(rows||[]).filter(r=>r&&r.id!=null);
    const ranked=rank&&rank.rankHits?rank.rankHits(list,query):list;
    return ranked.slice(0,limit||5);
  }

  function sleep(ms){return new Promise(resolve=>setTimeout(resolve,ms))}

  async function withRetry(fn,opts){
    const wait=(opts&&opts.sleep)||sleep;
    let last;
    for(let attempt=1;attempt<=MAX_ATTEMPTS;attempt++){
      try{return await fn(attempt)}catch(err){
        last=err;
        if(err&&err.fatal)throw err;
        if(attempt<MAX_ATTEMPTS)await wait(Math.min(8000,500*Math.pow(2,attempt-1)));
      }
    }
    throw last;
  }

  /**
   * Resumable multipart upload of one PDF. `deps`:
   *   rpc(name,args)            -> {data,error}   (Supabase RPC as the signed-in admin)
   *   http.post(path)           -> {status,body}  (Worker JSON POST)
   *   http.putPart(path,blob,onBytes) -> {status,body}
   * Resumes an existing open upload of the same edition when the file matches what was declared.
   */
  async function uploadPdf(opts){
    const {editionId,file,deps}=opts;
    const onProgress=opts.onProgress||function(){};
    const bad=validatePdfFile(file);
    if(bad)throw Object.assign(new Error(bad),{fatal:true,userMessage:bad});
    const call=async(name,args)=>{
      const r=await deps.rpc(name,args);
      if(r.error)throw Object.assign(new Error(r.error.message||name),{fatal:true,userMessage:r.error.message,code:r.error.code});
      return r.data;
    };
    let session=null;
    const open=await call("reading_admin_open_upload",{p_edition_id:editionId});
    if(open&&open.status==="open"&&open.declaredBytes===file.size){
      session={uploadId:open.uploadId,versionId:open.versionId,partSize:open.partSize,done:new Map((open.parts||[]).map(p=>[p.partNumber,p]))};
    }else if(open){
      await call("reading_admin_abort_upload",{p_upload_id:open.uploadId});
    }
    if(!session){
      const begun=await call("reading_admin_begin_version",{p_edition_id:editionId,p_filename:file.name,p_bytes:file.size,p_part_size:opts.partSize||PART_SIZE});
      session={uploadId:begun.uploadId,versionId:begun.versionId,partSize:begun.partSize,done:new Map()};
    }
    // the version exists and is still uploading: the last moment its page choice can be stored
    if(opts.onSession)await opts.onSession({versionId:session.versionId,uploadId:session.uploadId,call});
    const init=await deps.http.post("/api/reading/upload/"+session.uploadId+"/init");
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
        inFlight.set(n,0);
        const res=await deps.http.putPart("/api/reading/upload/"+session.uploadId+"/part/"+n,blob,bytes=>{inFlight.set(n,bytes);report();});
        if(res.status===200)return;
        const code=res.body&&res.body.error;
        if(res.status>=400&&res.status<500&&res.status!==408&&res.status!==429)throw Object.assign(new Error(code||"part"),{fatal:true,userMessage:errorText(code)});
        throw new Error(code||"part");
      },opts);
      inFlight.delete(n);
      sent+=end-start;
      session.done.set(n,{partNumber:n,bytes:end-start});
      report();
    };
    let stop=null,next=0;
    const worker=async()=>{
      while(!stop&&next<pending.length){
        if(opts.signal&&opts.signal.aborted){stop=Object.assign(new Error("aborted"),{fatal:true,aborted:true,userMessage:"يۈكلەش توختىتىلدى."});return;}
        const n=pending[next++];
        try{await sendPart(n);}catch(e){if(!stop)stop=e;return;}
      }
    };
    await Promise.all(Array.from({length:Math.min(concurrency,pending.length)},worker));
    if(stop)throw stop;
    const done=await deps.http.post("/api/reading/upload/"+session.uploadId+"/complete");
    if(done.status!==200)throw Object.assign(new Error("complete"),{fatal:true,userMessage:errorText(done.body&&done.body.error)});
    return {versionId:session.versionId,uploadId:session.uploadId,resumed};
  }

  return {PART_SIZE,PARALLEL_PARTS,MAX_PARALLEL_PARTS,MAX_PDF_BYTES,VERSION_STATUS,EDITION_STATUS,AUDIENCE,BASIS,errorText,failureText,validatePdfFile,publishBlockers,nextStep,describe,fingerprint,matchFilter,rankMatches,withRetry,uploadPdf};
});

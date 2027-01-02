(function(root){
  "use strict";
  // Reading admin, owner workflow in four steps: PDF, pages, details, send.
  //   * Title and author are suggested from the file; staff explicitly pick a matching store book, nothing is linked silently.
  //   * A prepared book stays hidden from customers until the owner presses «ئېلان قىلىش». A new reading book is prepared
  //     for the preview audience; for a book that is already public the old version stays as it is until the owner
  //     publishes the new one. The database enforces this, so closing the browser is safe. Publishing always names the
  //     version the owner was shown; «كۆرسىتىش» only brings back a hidden book as it was.
  //   * «يوللاش» moves the book into its own card (with its own progress and «بىكار قىلىش») and opens an empty form at once.
  //     PDFs are sent one after another; once one is on the server its card closes and the list row shows the page count.
  //   * The rights confirmation is one checkbox inside the form. No holder / basis / evidence is invented.
  const Core=root.KutadguReadingAdminCore;
  const TXT={
    edit:"تەھرىرلەش",editTitle:"كىتابنى تەھرىرلەش",saveEdit:"ساقلاش",saved:"ساقلاندى.",kidsBook:"بالىلار كىتابى",kidsPick:"بالىڭىزغا تەۋسىيە",
    kidsChip:"بالىلار",kidsFilter:"بالىلار كىتابى",kidsAll:"ھەممىسى",kidsYes:"ھەئە",kidsNo:"ياق",
    pdf:"PDF تاللاش",noFile:"ھۆججەت تاللانمىدى",title:"كىتاب نامى",author:"ئاپتورى",go:"يوللاش",cancel:"بىكار قىلىش",stopAsk:"راستتىنلا توختىتامسىز؟",stopYes:"ھەئە، توختىتىلسۇن",stopNo:"ياق، داۋاملاشسۇن",stopping:"توختىتىلىۋاتىدۇ…",cancelledClean:"بىكار قىلىندى. تىزىمدا قۇرۇق قۇر قالمىدى.",cancelledKept:"بىكار قىلىندى. تىزىمدىكى ئېلان قىلىنمىغان قۇرنى «ئۆچۈرۈش» بىلەن ئۆچۈرەلەيسىز.",retry:"قايتا سىناش",view:"كۆرۈش",
    matches:"دۇكاندا بار كىتابلار",matchFound:"كىتاب تېپىلدى",matchNone:"تېپىلمىدى",pick:"تاللاش",change:"ئۆزگەرتىش",cover:"مۇقاۋا (ئىختىيارىي)",
    confirm:"بۇ كىتابنى ئەپتە ھەقسىز ئوقۇشقا ئېچىشقا رۇخسەت بار.",cancelled:"بىكار قىلىندى — ئېلان قىلىنمايدۇ.",
    uploading:"يۈكلىنىۋاتىدۇ",
    dispatchOff:"تەييارلاش ئاپتوماتىك باشلانمىدى (تەڭشەلمىگەن). باشقۇرغۇچىغا ئېيتىڭ؛ يوللانغان PDF ساقلانغان.",
    queueNext:"كېيىنكى ھۆججەت:",
    lock:"قۇلۇپلاش",unlock:"قۇلۇپنى ئېچىش",lockNote:"قۇلۇپ ئىزاھى (ئىختىيارىي)",readers:"ئوقۇرمەن",locked:"قۇلۇپلانغان",
    noticeTitle:"ئوقۇش بۆلۈمىنىڭ ئۈستىدىكى ئۇقتۇرۇش",noticeOn:"ئۇقتۇرۇشنى كۆرسىتىش",noticeSave:"ساقلاش",noticeSaved:"ساقلاندى",noticeFail:"ساقلىيالمىدۇق. قايتا سىناڭ.",
    listTitle:"ھەقسىز ئوقۇشتىكى كىتابلار",recommend:"تەۋسىيە",total:"جەمئىي N كىتاب",publishAll:"ھەممىسىنى ئېلان قىلىش",publishAllAsk:"N كىتاب ئېلان قىلىنامدۇ؟",publishing:"ئېلان قىلىنىۋاتىدۇ…",found:"تېپىلدى: N",noMatch:"ھېچقانداق كىتاب تېپىلمىدى",search:"كىتاب ياكى ئاپتور ئىزدەش",clearSearch:"ئىزدەشنى تازىلاش",tabsLabel:"ھالىتى",
    tabs:{all:"ھەممىسى",published:"ئېلان قىلىنغان",hidden:"يوشۇرۇلغان",locked:"قۇلۇپلانغان",preparing:"تەييارلىنىۋاتقان"},attention:"تۈزىتىشكە تېگىشلىك",
    reasons:{title:"نامىنى تەكشۈرۈڭ",author:"ئاپتور يوق",cover:"مۇقاۋا تاللانمىغان"},pages:"بەتلەر",prevPage:"ئالدىنقى بەت",nextPage:"كېيىنكى بەت",hide:"يوشۇرۇش",show:"كۆرسىتىش",noQueue:"تېخى يوق.",
    steps:["PDF","بەتلەر","ئۇچۇرلار","يوللاش"],next:"كېيىنكى",back:"ئالدىنقى",
    pickHelp:"كىتابنىڭ PDF ھۆججىتىنى تاللاڭ. ئاندىن بەتلەرنى كۆرۈپ، كېرەكسىزلىرىنى ئۆچۈرىسىز.",
    autoFilled:"نامى ۋە ئاپتورى ھۆججەتتىن ئاپتوماتىك تولدۇرۇلدى. تەكشۈرۈپ، خاتا بولسا تۈزىتىڭ.",
    sendCount:"بەت يوللىنىدۇ",coverNow:"مۇقاۋا",bigFile:"ھۆججەت بەك چوڭ. يۈكلەش ئۇزۇن ۋاقىت ئالىدۇ؛ بۇ بەتنى ئوچۇق تۇتۇڭ.",
    keepOpen:"يۈكلەنگۈچە بۇ بەتنى تاقىماڭ.",
    saving:"بەتلەر تەييار، ساقلىنىۋاتىدۇ…",
    checking:"ھۆججەت تەكشۈرۈلۈۋاتىدۇ…",resume:"داۋاملاشتۇرۇش",fresh:"يېڭىدىن باشلاش",
    resumeAsk:"بۇ كىتابنىڭ تاماملانمىغان بىر يۈكلىشى بار (PCT% يوللانغان). قالغان يېرىدىن داۋاملاشتۇرامسىز ياكى يېڭىدىن باشلامسىز؟",
    resumeOtherFile:"تاماملانمىغان بىر يۈكلەش بار، ئەمما ئۇ باشقا ھۆججەتكە تەۋە. يېڭىدىن باشلىسىڭىز كونا يۈكلەش تاشلىنىدۇ.",
    resumeSaved:"بۇ PDF نىڭ تاماملانمىغان بىر يۈكلىشى بار (PCT% يوللانغان)، ئەمما بەت ياكى مۇقاۋا تاللىشى ھازىرقىغا ئوخشىمايدۇ. «داۋاملاشتۇرۇش» ئالدىنقى تاللاشنى ئىشلىتىدۇ (NUM بەت ئۆچۈرۈلگەن). «يېڭىدىن باشلاش» ھازىرقى تاللاشنى ئىشلىتىدۇ ۋە كونا يۈكلەشنى تاشلايدۇ.",
    coverShop:"خېرىدارلار كۆرىدىغان مۇقاۋا: دۇكاندىكى كىتاب رەسىمى",coverLink:"خېرىدارلار كۆرىدىغان مۇقاۋا: سىز يازغان ئادرېستىكى رەسىم",
    coverOwn:"خېرىدارلار كۆرىدىغان مۇقاۋا: PDF نىڭ تاللانغان بېتى",zoom:"مۇقاۋىنى چوڭ كۆرۈش",zoomClose:"تاقاش",crop:"كېسىش",cropShop:"دۇكاندىكى كىتابقا كېسىلگەن مۇقاۋا ئىشلىتىلمەيدۇ.",coverFailed:"كېسىلگەن مۇقاۋا يوللانمىدى. قايتا سىناڭ ياكى «بىكار قىلىش» نى بېسىڭ.",useOwnCover:"بۇنىڭ ئورنىغا PDF نىڭ تاللانغان بېتىنى مۇقاۋا قىلىش",
    editPages:"بەت تاللاشنى ئۆزگەرتىش",newPdf:"PDF نى قايتا يوللاش",
    busyPreparing:"بۇ كىتابنىڭ بىر PDF ى تەييارلىنىۋاتىدۇ. ئۇ تۈگىگىچە ساقلاپ، ئاندىن قايتا سىناڭ.",
    waitTurn:"نۆۋەت كۈتۈلۈۋاتىدۇ. ئالدىنقى كىتاب يوللانغاندىن كېيىن باشلىنىدۇ — بۇ بەتنى تاقىماڭ.",close:"تاقاش",
    rowWaiting:"نۆۋەت كۈتۈلۈۋاتىدۇ…",rowStarting:"تەييارلىنىۋاتىدۇ…",rowPages:"بەت",rowAgain:"ئالدىنقى قېتىم مەغلۇپ بولدى، قايتا سىنىلىۋاتىدۇ.",chipUnfinished:"يۈكلەش تاماملانمىدى",
    tooLate:"بۇ كىتاب تەييار بولۇپ بولدى. كېرەك بولمىسا، قۇردىكى «ئۆچۈرۈش» نى بېسىڭ.",
    chipHidden:"تەييار — خېرىدارلاردىن يوشۇرۇن",chipNew:"يېڭى نۇسخا تېخى ئېلان قىلىنمىدى"
  };
  const esc=s=>String(s==null?"":s).replace(/[&<>"']/g,ch=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[ch]));
  const fmtBytes=n=>{n=Number(n)||0;return n>=1048576?(n/1048576).toFixed(1)+" MB":Math.max(1,Math.round(n/1024))+" KB"};
  const safeImg=u=>{const t=String(u||"").trim();return /^https:\/\//i.test(t)||(t.charAt(0)==="/"&&t.charAt(1)!=="/")?t:""};
  // One picture or a list to try, first choice first. An empty place is only for a book with none (or none that loads).
  const coverImg=(u,cls)=>{const list=(Array.isArray(u)?u:[u]).map(safeImg).filter(Boolean);return list.length?'<img class="'+cls+'" src="'+esc(list[0])+'" alt="" loading="lazy" data-cover data-next="'+esc(JSON.stringify(list.slice(1)))+'">':'<span class="'+cls+' rf-nocover" aria-hidden="true"></span>'};
  // A picture that does not load gives way to the book's next one. A signed link that ran out is signed again, once.
  async function coverFailed(img){
    let next=[];try{next=JSON.parse(img.getAttribute("data-next")||"[]")}catch(e){}
    const src=img.getAttribute("src")||"";
    if(!img.hasAttribute("data-resigned")&&/^\/api\/reading\/asset\/[^?]+\?/.test(src)){
      img.setAttribute("data-resigned","");
      const path=src.split("?")[0],signed=await signPaths([path]);
      if(signed[path]&&signed[path]!==src){img.setAttribute("src",signed[path]);return}
    }
    if(next.length){img.setAttribute("data-next",JSON.stringify(next.slice(1)));img.removeAttribute("data-resigned");img.setAttribute("src",next[0]);return}
    const blank=root.document.createElement("span");blank.className=img.className+" rf-nocover";blank.setAttribute("aria-hidden","true");(img.closest(".rf-zoom")||img).replaceWith(blank);
  }
  if(root.document&&root.document.addEventListener)root.document.addEventListener("error",ev=>{const img=ev.target;if(img&&img.tagName==="IMG"&&img.hasAttribute("data-cover"))coverFailed(img)},true);
  const sget=k=>{try{return root.sessionStorage.getItem(k)}catch(e){return null}};
  const sset=(k,v)=>{try{root.sessionStorage.setItem(k,v)}catch(e){}};
  const uuid=()=>{try{return root.crypto.randomUUID()}catch(e){return "k"+Date.now().toString(36)+Math.random().toString(36).slice(2,12)}};

  // Books being sent from this page (edition id -> its card): the list does not repeat them.
  const sending=new Map();
  // Books already on the server, whose PDF and page choice are still in this page: a permanent failure can be corrected.
  const handed=new Map();
  // the reading list shows 20 books at a time; a book just sent is shown on whichever page holds it
  const PER_PAGE=20;let follow=null;
  // One PDF is sent at a time; the others wait for their turn in the order they were sent.
  const line={busy:false,wait:[]};
  function takeTurn(signal){
    return new Promise((resolve,reject)=>{
      const stop=()=>reject(Object.assign(new Error("aborted"),{aborted:true}));
      if(signal.aborted)return stop();
      if(!line.busy){line.busy=true;return resolve()}
      line.wait.push(resolve);
      signal.addEventListener("abort",()=>{const i=line.wait.indexOf(resolve);if(i>=0){line.wait.splice(i,1);stop()}},{once:true});
    });
  }
  function giveTurn(){const next=line.wait.shift();if(next)next();else line.busy=false}
  // Asks the Worker to start preparation; harmless when nothing is queued. False when the Worker cannot dispatch.
  let lastKick=0;
  async function kick(){
    lastKick=Date.now();
    try{const r=await api().http.post("/api/reading/prepare");return r.status!==501}catch(e){return true}
  }
  function askStop(){
    const ui=root.KutadguAdminNew;
    if(ui&&ui.openDialog)return ui.openDialog({title:TXT.stopAsk,actions:[{label:TXT.stopYes,value:true,kind:"danger"},{label:TXT.stopNo,value:false,kind:"primary"}],cancelValue:false});
    return Promise.resolve(root.confirm(TXT.stopAsk));
  }
  function api(){return root.KutadguAdminReading&&root.KutadguAdminReading._api}

  // A cancelled upload leaves no empty line behind: a book that was never published and holds no finished upload is
  // deleted (the same delete as the button in the list). Anything else stays, with its «ئۆچۈرۈش» button.
  // Returns "removed", "kept" (an unpublished line stays) or "live" (the book customers see is unchanged).
  async function discardLeftover(editionId,keepUpload){
    const A=api();
    try{
      if(!keepUpload){
        const o=await A.rpc("reading_admin_open_upload",{p_edition_id:editionId});
        if(o.data&&o.data.status==="open"){
          const r=await A.http.post("/api/reading/upload/"+o.data.uploadId+"/abort");
          if(r.status!==200)await A.rpc("reading_admin_abort_upload",{p_upload_id:o.data.uploadId});
        }
      }
      const r=await A.rpc("reading_admin_progress",{p_edition_id:editionId});
      const p=r.data;
      if(r.error||!p)return "kept";
      if(p.publishedVersionId||p.audience==="public")return "live";
      const empty=!p.version&&p.status==="draft"&&p.audience==="preview"&&!p.locked&&!p.totalReaders;
      if(!empty)return "kept";
      const failed=await callAdminOps("delete",editionId,null,{onlyEmpty:true});
      // a "!" reply means the line is gone and only its files are still being cleared
      return failed&&failed.charAt(0)!=="!"?"kept":"removed";
    }catch(e){return "kept"}
  }

  // ------------------------------------------------------------------ author names already on the website
  // Suggested under «ئاپتورى»: the «ئاپتورلار» list (it knows merged spellings), and the authors only a free-reading
  // book carries. Only the name is saved, and the site links a book to an author by that exact name.
  let authorsAsked=null,authorsKnown=[],readingAuthors=[];
  const NO_AUTHOR=["نامەلۇم","يېزىلمىغان"];
  // asked once: the database works out every author's book count, which takes a few seconds. A failure is asked again.
  function loadAuthors(){
    if(!authorsAsked)authorsAsked=Promise.resolve(api().rpc("reading_admin_authors")).then(r=>{
      if(r.error||!Array.isArray(r.data))throw new Error("authors");
      authorsKnown=r.data;return true;
    }).catch(()=>{authorsAsked=null;return false});
    return authorsAsked;
  }
  function authorNames(){
    const S=root.KutadguBookEntrySuggest,key=S&&S.matchKey||(v=>String(v).trim());
    const names=[],counts={},also={},seen=new Set(),extra={};
    authorsKnown.forEach(a=>{
      const name=String(a.name||"").trim();if(!name)return;
      names.push(name);counts[name]=Number(a.books)||0;also[name]=(a.merged||[]).map(m=>String(m.name||""));
      [name,...also[name]].forEach(v=>seen.add(key(v)));
    });
    readingAuthors.forEach(name=>{if(!seen.has(key(name)))extra[name]=(extra[name]||0)+1});
    Object.keys(extra).forEach(name=>{names.push(name);counts[name]=extra[name]});
    names.sort((a,b)=>counts[b]-counts[a]||a.localeCompare(b,"ug"));
    names.counts=counts;names.also=also;
    return names;
  }
  // the same list and look as the book editor's author field; without the shared helper the field stays a plain one
  function suggestAuthors(input){
    const S=root.KutadguBookEntrySuggest;
    if(!S||!S.attachCombobox)return;
    input.setAttribute("aria-label",TXT.author);
    const list=S.attachCombobox(input,authorNames,{manual:true});
    if(list)input.addEventListener("focus",()=>loadAuthors().then(ok=>{if(ok&&root.document.activeElement===input)list.render()}));
  }

  // ------------------------------------------------------------------ the form
  function formHtml(){
    return '<form class="rf rf-wizard" novalidate data-step="1">'+
      '<ol class="rf-steps">'+TXT.steps.map((t,i)=>'<li data-rf-dot="'+(i+1)+'"><b>'+(i+1)+'</b><span>'+t+'</span></li>').join("")+'</ol>'+
      '<section data-rf="step1"><p class="rf-help">'+TXT.pickHelp+'</p>'+
      '<div class="rf-row"><label class="rf-file rf-drop"><input type="file" accept="application/pdf,.pdf" multiple data-rf="file" hidden><span>'+TXT.pdf+'</span></label>'+
      '<span class="rf-filename" data-rf="filename">'+TXT.noFile+'</span></div>'+
      '<div class="rf-actions"><button type="button" class="admin-secondary" data-rf="leave">'+TXT.cancel+'</button></div></section>'+
      '<section data-rf="step2" hidden><p class="rf-help" data-rf="bigfile" hidden>'+TXT.bigFile+'</p><div class="rp" data-rf="pages"></div>'+
      '<div class="rf-actions"><button type="button" class="admin-secondary" data-rf="back">'+TXT.back+'</button><button type="button" class="admin-primary" data-rf="next">'+TXT.next+'</button><button type="button" class="admin-secondary" data-rf="leave">'+TXT.cancel+'</button></div></section>'+
      '<section data-rf="step3" hidden>'+
      '<figure class="rf-coverpreview" data-rf="coverfig" hidden><button type="button" class="rf-zoom" data-rf="zoomcover" aria-label="'+TXT.zoom+'"><img data-rf="coverimg" alt=""></button><figcaption data-rf="covercap">'+TXT.coverNow+'</figcaption>'+
      '<button type="button" class="admin-secondary" data-rf="cropcover" hidden>'+TXT.crop+'</button></figure>'+
      '<p class="rf-help" data-rf="cropnote" hidden>'+TXT.cropShop+'</p>'+
      '<label class="rf-confirm" data-rf="owncoverbox" hidden><input type="checkbox" data-rf="owncover"><span>'+TXT.useOwnCover+'</span></label>'+
      '<p class="rf-help" data-rf="autonote" hidden>'+TXT.autoFilled+'</p>'+
      '<div class="rf-row rf-grid"><label><span>'+TXT.title+'</span><input data-rf="title" maxlength="300" autocomplete="off"></label>'+
      '<label><span>'+TXT.author+'</span><input data-rf="author" maxlength="200" autocomplete="off"></label></div>'+
      '<div class="rf-matches" data-rf="matches" hidden><div class="rf-matches-head"><span class="rf-matches-title">'+TXT.matches+'</span><span class="pick-count" data-rf="matchcount" role="status"></span></div><ul data-rf="matchlist"></ul></div>'+
      '<div class="rf-picked" data-rf="picked" hidden></div>'+
      '<div class="rf-cover" data-rf="coverbox"><input data-rf="cover" type="url" dir="ltr" placeholder="'+TXT.cover+' https://" aria-label="'+TXT.cover+'" maxlength="2000"></div>'+
      '<label class="rf-confirm" data-rf="confirmbox"><input type="checkbox" data-rf="confirm"><span>'+TXT.confirm+'</span></label>'+
      '<p class="rf-help" data-rf="summary"></p>'+
      '<div class="rf-actions"><button type="button" class="admin-secondary" data-rf="back">'+TXT.back+'</button><button type="submit" class="admin-primary" data-rf="go" disabled>'+TXT.go+'</button><button type="button" class="admin-secondary" data-rf="leave">'+TXT.cancel+'</button></div></section>'+
      '<div class="rf-status" data-rf="status" role="status" aria-live="polite" hidden><strong data-rf="cardname" hidden></strong><progress data-rf="bar" max="100" value="0" hidden></progress><span data-rf="text"></span> '+
      '<span class="rf-actions"><button type="button" class="admin-primary" data-rf="resume" hidden>'+TXT.resume+'</button>'+
      '<button type="button" class="admin-secondary" data-rf="fresh" hidden>'+TXT.fresh+'</button>'+
      '<button type="button" class="admin-secondary" data-rf="retry" hidden>'+TXT.retry+'</button>'+
      '<button type="button" class="admin-secondary" data-rf="cancel" hidden>'+TXT.cancel+'</button>'+
      '<button type="button" class="admin-secondary" data-rf="close" hidden>'+TXT.close+'</button></span></div>'+
      '</form>';
  }

  // The place for the form, and under it one card per book that is being sent.
  function createFlow(host,opts){
    host.innerHTML='<div data-rf-form></div><div class="rf-outbox" data-rf-outbox></div>';
    const forms=host.querySelector("[data-rf-form]"),outbox=host.querySelector("[data-rf-outbox]");
    const flow={form:null};
    const show=()=>{[...forms.children].forEach((el,i,all)=>{el.hidden=i!==all.length-1})};
    function fresh(files){
      const slot=document.createElement("div");forms.appendChild(slot);
      const card=createForm(slot,files?{}:(opts||{}),{
        // «يوللاش»: this book goes to its card and an empty form (or the next chosen PDF) takes its place
        sent(rest){
          slot.className="rf-card";slot.hidden=false;outbox.appendChild(slot);
          if(!forms.children.length)fresh(rest);
          show();
          if(host.scrollIntoView)host.scrollIntoView({block:"start"});
        },
        // a sent book whose pages are chosen again: its form is shown until it is sent or dropped
        reopen(){slot.className="";forms.appendChild(slot);show();if(host.scrollIntoView)host.scrollIntoView({block:"start"})},
        remove(){slot.remove();show()}
      });
      flow.form=card;
      if(files)card.next(files);
      show();
    }
    fresh(null);
    return {get state(){return flow.form.state},destroy(){flow.form.destroy()}};
  }

  function createForm(host,opts,place){
    const A=api();
    const q=sel=>host.querySelector('[data-rf="'+sel+'"]');
    // queue: PDFs chosen together after the current one; each is prepared in turn, with its own title, author and store book.
    const S={file:null,book:null,existing:null,seq:0,ctl:null,editionId:null,busy:false,confirmedAlready:false,queue:[],queueTotal:0,queueDone:0,pages:null,pagesSeq:0,step:1,auto:{title:"",author:""},wake:null,uploading:false,uploadId:null,answer:null,runSeq:0,hash:null,coverSeq:0,reupload:false,resumeWith:"resume",running:null,orphan:null,stopping:false,sent:false,away:null,copies:null};
    host.innerHTML=formHtml();
    const form=host.querySelector("form");
    suggestAuthors(q("author"));

    function setStatus(text,o){
      o=o||{};
      const box=q("status");box.hidden=!text&&!o.keep;q("text").textContent=text||"";
      box.dataset.tone=o.tone||"busy";
      const bar=q("bar");bar.hidden=o.pct==null;if(o.pct!=null)bar.value=o.pct;
      q("retry").hidden=!o.retry;q("resume").hidden=!o.resume;q("fresh").hidden=!o.fresh;q("cancel").hidden=!o.cancel;q("close").hidden=!o.close;
    }
    // Steps 1-3 are the owner's choices; step 4 is the sending and its result, shown in the status box.
    function go(step){
      S.step=step;form.dataset.step=String(step);
      for(let i=1;i<=3;i++)q("step"+i).hidden=i!==step;
      form.querySelectorAll("[data-rf-dot]").forEach(li=>{
        const n=Number(li.getAttribute("data-rf-dot"));
        li.classList.toggle("is-done",n<step);
        if(n===step)li.setAttribute("aria-current","step");else li.removeAttribute("aria-current");
      });
      if(step===3)showDetails();
      refresh();
    }
    // Ticking «use the PDF page as the cover» marks that page as the cover too: then it is not a reading page.
    const ownCover=()=>!q("owncoverbox").hidden&&q("owncover").checked;
    const readingPages=()=>S.pages.kept(ownCover());
    // Shows the cover customers will actually see: the shop picture or a typed link wins over the PDF page unless the owner
    // ticks the box.
    async function showDetails(){
      const fig=q("coverfig"),img=q("coverimg"),cap=q("covercap"),own=q("owncoverbox"),pages=S.pages,mine=++S.coverSeq;
      const other=safeImg(S.book?S.book.image_url:q("cover").value);
      const page=pages?pages.shownCover():null;
      own.hidden=!(other&&page);
      const count=pages?readingPages():0;
      q("summary").textContent=count?count+" "+TXT.sendCount:"";
      // only a book that is not in the shop can have its cover cropped
      if(pages&&pages.allowCrop)pages.allowCrop(!S.book);
      q("cropnote").hidden=!(S.book&&pages&&pages.cropUrl&&pages.cropUrl());
      q("cropcover").hidden=true;
      if(!page||(other&&!q("owncover").checked)){
        if(!other){fig.hidden=true;return}
        img.src=other;cap.textContent=S.book?TXT.coverShop:TXT.coverLink;fig.hidden=false;return;
      }
      try{
        const url=(!S.book&&pages.cropUrl&&pages.cropUrl())||await pages.thumb(page);
        if(url&&S.pages===pages&&mine===S.coverSeq){img.src=url;cap.textContent=other?TXT.coverOwn:TXT.coverNow;fig.hidden=false;q("cropcover").hidden=!!S.book||!pages.openCrop}
      }catch(e){fig.hidden=true}
    }
    // Fill title and author from the file, without ever replacing what the owner typed.
    function fill(name,value){
      const input=q(name);
      if(value&&(!input.value.trim()||input.value===S.auto[name])){input.value=value;S.auto[name]=value;return true}
      return false;
    }
    async function autofill(doc){
      const Pages=root.KutadguReadingPages,file=S.file;
      if(!Pages||!file||S.book)return;
      const found=await Pages.suggest(doc,file.name).catch(()=>null);
      if(!found||S.file!==file||S.book)return;
      const a=fill("title",found.title),b=fill("author",found.author);
      if(a||b){q("autonote").hidden=false;scheduleSearch();refresh()}
    }
    function refresh(){
      const hasText=S.book||q("title").value.trim();
      const pagesLeft=!S.pages||(readingPages()>0&&!S.pages.tooLong());
      // nothing moves on while the pages are being searched for blanks
      const scanning=!!(S.pages&&S.pages.busy());
      const ok=!!S.file&&!!hasText&&(q("confirm").checked||S.confirmedAlready)&&!S.busy&&pagesLeft&&!scanning;
      q("go").disabled=!ok;
      q("next").disabled=!pagesLeft||scanning;
      q("confirmbox").hidden=S.confirmedAlready;
      q("coverbox").hidden=!!S.book;
      // Title and author stay editable after a store book is picked: the pick fills them in, the owner may still correct them.
      q("title").disabled=S.busy;q("author").disabled=S.busy;
      q("filename").textContent=S.file?S.file.name+" · "+fmtBytes(S.file.size):TXT.noFile;
      q("bigfile").hidden=!(S.file&&S.file.size>300*1048576);
    }
    // -- page thumbnails of the chosen PDF (admin-reading-pages.js). If they cannot be shown, the whole PDF can still be sent.
    function showPages(){
      const Pages=root.KutadguReadingPages,box=q("pages"),file=S.file,mine=++S.pagesSeq;
      if(S.pages){S.pages.destroy();S.pages=null}
      box.innerHTML="";
      if(!file)return;
      if(!Pages){autofill(null);return}
      const holder=document.createElement("div");box.appendChild(holder);
      Pages.open(holder,{file,onChange:refresh}).then(chooser=>{
        if(mine!==S.pagesSeq){chooser.destroy();return}
        S.pages=chooser;refresh();autofill(chooser.doc);
        if(S.busy)chooser.release();
        if(S.step===3)showDetails();
      }).catch(()=>{if(mine===S.pagesSeq)autofill(null)});
    }
    // The cover page sent is the page shown here, so the preparation never picks a different one.
    async function choice(){
      const pages=S.pages;
      let cover=null;
      if(pages){try{cover=await pages.resolveCover()}catch(e){cover=pages.coverPage()}}
      return {exclude:pages?pages.excluded():[],cover,ownCover:ownCover(),coverOnly:cover!=null&&(cover===pages.coverPage()||ownCover()),split:!!(pages&&pages.split&&pages.split())};
    }
    function renderPicked(){
      const p=q("picked");
      if(!S.book){p.hidden=true;p.innerHTML="";return}
      p.hidden=false;
      p.innerHTML=coverImg(S.book.image_url,"rf-thumb")+'<span class="rf-picked-text"><strong>'+esc(S.book.title)+'</strong><small>'+esc(S.book.author||"")+'</small></span>'+
        '<button type="button" class="admin-secondary" data-rf="unpick">'+TXT.change+'</button>';
    }
    // rows: the matches, an empty list when nothing was found, or nothing at all to put the box away
    function renderMatches(rows){
      const box=q("matches"),list=q("matchlist"),count=q("matchcount");
      if(!rows||S.book){box.hidden=true;list.innerHTML="";list.__rows=[];count.textContent="";return}
      box.hidden=false;
      count.textContent=rows.length?rows.length+" "+TXT.matchFound:TXT.matchNone;
      list.innerHTML=rows.map(r=>'<li>'+coverImg(r.image_url,"rf-thumb")+'<span class="rf-picked-text"><strong>'+esc(r.title)+'</strong><small>'+esc(r.author||"")+'</small></span>'+
        '<button type="button" class="admin-secondary" data-rf="pick" data-id="'+esc(r.id)+'">'+TXT.pick+'</button></li>').join("");
      list.__rows=rows;
      list.scrollTop=0;
    }

    // -- explicit catalog matching (never silent)
    let tmr=null;
    function scheduleSearch(){
      clearTimeout(tmr);
      if(S.book)return;
      tmr=setTimeout(search,300);
    }
    // read once for each book being added; without the answer every book is offered and the database still refuses
    function copiedElsewhere(){
      if(!S.copies)S.copies=A.rpc("reading_admin_books",{p_limit:500}).then(r=>new Set(Core.formerCopies(r.data).map(c=>c.bookId))).catch(()=>new Set());
      return S.copies;
    }
    async function search(){
      const t=q("title").value.trim(),a=q("author").value.trim();
      const query=t||a;
      const Rank=root.KutadguSearchRank;
      const f=Core.matchFilter(Rank,query);
      // counted first, so a slower answer for longer words cannot bring the box back
      const mine=++S.seq;
      if(!f){renderMatches(null);return}
      // the database's spelling rules find names the plain pattern misses (letter forms, one typo)
      let extra="";
      try{const near=await A.db.rpc("search_admin_books",{p_q:query});const ids=near&&near.data&&Array.isArray(near.data.ids)?near.data.ids.filter(id=>/^[1-9]\d*$/.test(String(id))):[];if(ids.length)extra=",id.in.("+ids.join(",")+")"}catch(e){extra=""}
      if(mine!==S.seq||S.book)return;
      // every match, read a thousand at a time (the most the database gives at once)
      const found=[];
      for(let from=0;;from+=1000){
        const res=await A.db.from("books").select("id,title,author,image_url").eq("submission_status","approved").or(f.or+extra).order("id",{ascending:true}).range(from,from+999);
        if(mine!==S.seq||S.book)return;
        if(res.error){renderMatches(null);return}
        const part=res.data||[];
        found.push(...part);
        if(part.length<1000)break;
      }
      const gone=await copiedElsewhere();
      if(mine!==S.seq||S.book)return;
      renderMatches(Core.sortPicks(Rank,found.filter(r=>!gone.has(String(r.id))),query,t&&a?a:""));
    }
    async function pick(row){
      S.book=row;S.seq++;renderMatches(null);renderPicked();q("coverfig").hidden=true;q("autonote").hidden=true;
      if(S.step===3)showDetails();
      q("title").value=row.title;q("author").value=row.author||"";refresh();
      // an existing reading edition of this book: reuse its confirmation, and show where it stands
      S.existing=null;S.confirmedAlready=false;
      const r=await A.rpc("reading_admin_get_for_book",{p_book_id:Number(row.id)});
      if(!r.error&&r.data&&r.data.edition){
        const p=await A.rpc("reading_admin_progress",{p_edition_id:r.data.edition.id});
        if(!p.error){S.existing=p.data;S.confirmedAlready=!!p.data.permissionConfirmed;
          const d=Core.describe(p.data);setStatus(d.state==="published"&&p.data.audience==="preview"?TXT.chipHidden:d.label,{tone:d.tone,keep:true})}
      }
      refresh();
    }
    function unpick(){
      S.book=null;S.existing=null;S.confirmedAlready=false;renderPicked();setStatus("");refresh();if(S.step===3){showDetails();q("title").focus()}scheduleSearch();
    }
    // The next PDF of a multi-file selection: the form is cleared for it, the owner picks or types its title and author.
    function clearBook(){
      S.book=null;S.existing=null;S.confirmedAlready=false;S.editionId=null;S.uploadId=null;S.hash=null;S.auto={title:"",author:""};S.copies=null;
      q("title").value="";q("author").value="";q("cover").value="";q("confirm").checked=false;q("owncover").checked=false;q("owncoverbox").hidden=true;q("autonote").hidden=true;q("coverfig").hidden=true;
      renderPicked();renderMatches(null);
    }
    function loadNextFromQueue(){
      if(!S.queue.length||S.busy)return;
      clearBook();
      S.file=S.queue.shift();S.queueDone++;
      setStatus(TXT.queueNext+" "+S.queueDone+" / "+S.queueTotal+" · "+S.file.name,{tone:"idle",keep:true});
      showPages();
      go(2);
    }
    // the PDFs chosen together with the book just sent
    function next(q0){
      S.queue=q0.files;S.queueTotal=q0.total;S.queueDone=q0.done;
      loadNextFromQueue();
    }
    function startOver(){
      clearBook();S.reupload=false;S.file=null;S.queue=[];S.queueTotal=0;S.queueDone=0;q("file").value="";
      setStatus("");showPages();go(1);
      if(opts&&opts.book)pick(opts.book);
    }

    // -- the single submit
    function clientKey(){
      // a store book is one edition by book id; a digital-only edition is identified by its title+author, so a corrected PDF becomes a new version of it
      const fp=Core.fingerprint(S.book?["b"+S.book.id]:["d",q("title").value,q("author").value]);
      const k="reading-flow:"+fp;
      let v=sget(k);if(!v){v=uuid();sset(k,v)}
      return v;
    }
    // The file's identity, computed once per chosen file: it decides what may be resumed or reused.
    async function identity(signal){
      if(S.hash&&S.hash.file===S.file)return S.hash.id;
      const file=S.file;
      const id=await Core.fileIdentity(file,{signal,onProgress:pct=>setStatus(TXT.checking+" "+pct+"%",{pct,cancel:true})});
      S.hash={file,id};
      return id;
    }
    // A cropped cover is a picture of its own, uploaded like a shop photo. Its name says which file and page it was cut
    // from, so a later upload of the same book knows whether it still belongs.
    async function sendCover(picture,page,split,fileId){
      try{
        const key="book-covers/reading-crop/p"+page+"s"+(split?1:0)+"-"+fileId.slice(-16)+"-"+uuid().slice(0,8)+".jpg";
        const session=await A.db.auth.getSession();
        return await root.KutadguCoverImage.postR2CoverUpload({token:session.data.session.access_token,objectKey:key,contentType:"image/jpeg",body:await picture.arrayBuffer()});
      }catch(e){throw Object.assign(new Error("cover"),{userMessage:TXT.coverFailed})}
    }
    // Sending a book again keeps the same reading book, and the database keeps the cover it was first given: set the one
    // that belongs now. A public book is left alone, because uploading must not change what customers see.
    async function keepCover(p,o){
      // a linked book is shown with the shop's picture and is not written from here
      if(p.audience==="public"||p.bookId)return;
      const have=p.cover||"",old=/\/book-covers\/reading-crop\/p(\d+)s([01])-([0-9a-f]{16})-/.exec(have);
      let want;
      if(o.cutUrl){if(have&&have!==o.cutUrl)want=o.cutUrl}
      else if(old&&(o.taken||Number(old[1])!==o.page||(old[2]==="1")!==o.split||old[3]!==o.fileId.slice(-16)))want=o.typed;
      if(want===undefined)return;
      const r=await A.rpc("reading_admin_update_digital",{p_edition_id:p.editionId,p_title:p.title||q("title").value,p_author:p.author||q("author").value,p_cover_url:want});
      if(r.error)throw Object.assign(new Error(r.error.message),{userMessage:Core.dbErrorText(r.error)});
    }
    // An unfinished upload exists: the owner decides. Resolves "resume", "new" or "cancel".
    function askResume(info){
      return new Promise(resolve=>{
        S.answer=resolve;
        const pct=info.total?Math.round(100*info.sent/info.total):0;
        // the same file with another page choice (a reload forgets the choice) can still continue with the stored one
        S.resumeWith=info.canResume?"resume":"resume-saved";
        const text=info.canResume?TXT.resumeAsk.replace("PCT",pct):(info.sameFile?TXT.resumeSaved.replace("PCT",pct).replace("NUM",info.saved.exclude.length):TXT.resumeOtherFile);
        setStatus(text,{tone:"warn",resume:info.canResume||info.sameFile,fresh:true,cancel:true});
      });
    }
    function answer(choice){
      const resolve=S.answer;S.answer=null;
      if(resolve){if(choice!=="cancel")setStatus(TXT.uploading,{pct:0,cancel:true});resolve(choice)}
    }
    async function run(){
      if(S.busy||(S.pages&&S.pages.busy()))return;
      const mine=++S.runSeq;
      S.busy=true;S.uploadId=null;S.sent=true;S.ctl=new AbortController();
      const signal=S.ctl.signal;
      q("cardname").textContent=q("title").value.trim();q("cardname").hidden=false;
      go(4);setStatus(TXT.checking,{pct:0,cancel:true});
      const rest={files:S.queue,total:S.queueTotal,done:S.queueDone};
      S.queue=[];S.queueTotal=0;S.queueDone=0;
      place.sent(rest);
      let held=false;
      const give=()=>{if(held){held=false;giveTurn()}};
      const take=async()=>{
        if(line.busy)setStatus(TXT.waitTurn,{tone:"idle",cancel:true});
        await takeTurn(signal);held=true;
      };
      try{
        const chosen=await choice();
        // The cropped cover of a book that is not in the shop, unless a typed link is what customers will see.
        const typed=S.book?null:(q("cover").value.trim()||null);
        const cut=!S.book&&S.pages&&S.pages.coverCrop&&(!typed||chosen.ownCover)?S.pages.coverCrop():null;
        const cutPicture=cut&&cut.rect?await S.pages.croppedCover():null;
        if(cutPicture)chosen.ownCover=false;
        if(S.pages)await S.pages.release();   // the PDF worker's memory is not needed while waiting and uploading
        await keepAwake(true);
        await take();
        const fileId=await identity(signal);
        setStatus(TXT.uploading,{pct:0,cancel:true});
        const cutUrl=cutPicture?await sendCover(cutPicture,cut.page,chosen.split,fileId):null;
        if(signal.aborted||mine!==S.runSeq)return;
        const sub=await A.rpc("reading_admin_submit",{p_client_key:clientKey(),p_book_id:S.book?Number(S.book.id):null,p_title:q("title").value,p_author:q("author").value,
          p_cover_url:cutUrl||typed,p_confirm:!!q("confirm").checked||S.confirmedAlready,p_publish_ready:false,p_edition_id:null});
        if(sub.error)throw Object.assign(new Error(sub.error.message),{userMessage:Core.dbErrorText(sub.error)});
        if(mine!==S.runSeq){S.orphan=sub.data.editionId;return}
        const p=sub.data;S.editionId=p.editionId;sending.set(p.editionId,card);
        if(!S.book)await keepCover(p,{cutUrl,typed,taken:!!(cut&&!cut.rect),page:chosen.cover,split:chosen.split,fileId});
        const v=p.version;
        // the same file with the same pages, already on the server: nothing has to be sent again
        const same=Core.sameUpload(v,fileId,chosen);
        // A public book keeps its current version whatever is uploaded: the database never gives it a publish intent.
        const isPublic=p.audience==="public";
        if(same&&["uploaded","queued","preparing"].includes(v.status)){/* already uploaded earlier */}
        else if(same&&!isPublic&&v.status==="prepared"&&v.verified&&!v.isPublished){
          const fin=await A.rpc("reading_admin_submit",{p_client_key:null,p_book_id:null,p_title:null,p_author:null,p_cover_url:null,p_confirm:!!q("confirm").checked||S.confirmedAlready||p.permissionConfirmed,p_publish_ready:true,p_edition_id:p.editionId});
          if(fin.error)throw Object.assign(new Error(fin.error.message),{userMessage:Core.dbErrorText(fin.error)});
        }
        else if(same&&v.status==="prepared"&&v.verified){/* prepared earlier: it waits for «publish», or is already live */}
        else if(same&&v.status==="failed"&&v.retryable!==false&&v.sourceKept!==false&&!/does not match the chosen file/i.test(v.error||"")){
          const rr=await A.rpc("reading_admin_retry_preparation",{p_version_id:v.id});
          if(rr.error)throw Object.assign(new Error(rr.error.message),{userMessage:Core.dbErrorText(rr.error)});
        }
        else{
          await Core.uploadPdf({editionId:p.editionId,file:S.file,fileId,selection:chosen,signal,deps:{rpc:A.rpc,http:A.http},
            // a question to the owner does not hold the other books back
            decide:async info=>{give();const picked=await askResume(info);if(picked!=="cancel"){await take();setStatus(TXT.uploading,{pct:0,cancel:true})}return picked},
            onSession:s=>{S.uploadId=s.uploadId},
            onProgress:pr=>{
              const pct=Math.round(100*pr.sent/pr.total);setStatus(TXT.uploading+" \u2066"+pct+"%\u2069 · \u2066"+fmtBytes(pr.sent)+" / "+fmtBytes(pr.total)+"\u2069 — "+TXT.keepOpen,{pct,cancel:true});
            }});
          S.uploadId=null;
        }
        give();
        if(signal.aborted||mine!==S.runSeq)return;
        const started=await kick();
        if(signal.aborted||mine!==S.runSeq)return;
        S.ctl=null;S.busy=false;await keepAwake(false);
        // the list row takes over: it shows the pages, and its own cancel, publish and delete
        release();handed.set(p.editionId,card);follow=p.editionId;
        if(started)place.remove();else setStatus(TXT.dispatchOff,{tone:"warn",close:true});
        A.afterChange();
      }catch(err){
        if(mine!==S.runSeq)return;
        S.busy=false;S.ctl=null;S.answer=null;S.uploadId=null;await keepAwake(false);
        if(err&&err.aborted)setStatus(TXT.cancelled,{tone:"idle",close:true});
        else if(/unfinished version/i.test(err&&err.message||"")){release();A.afterChange();setStatus(TXT.busyPreparing,{tone:"warn",retry:true,close:true})}
        else setStatus((err&&err.userMessage)||Core.errorText("network"),{tone:"warn",retry:true,cancel:true});
        refresh();
      }finally{give()}
    }
    // the list may show this book again
    function release(){if(S.editionId&&sending.get(S.editionId)===card)sending.delete(S.editionId)}
    function close(){clearTimeout(S.away);release();place.remove();A.afterChange()}
    // While the PDF is uploading: keep the phone's screen on, and ask before the page is closed.
    const warnLeave=ev=>{ev.preventDefault();ev.returnValue=""};
    async function lockScreen(){
      try{if(root.navigator.wakeLock)S.wake=await root.navigator.wakeLock.request("screen")}catch(e){}
    }
    // the phone drops the screen lock when the owner switches away: ask for it again on return
    const lockAgain=()=>{if(S.uploading&&root.document.visibilityState==="visible")lockScreen()};
    async function keepAwake(on){
      S.uploading=on;
      if(on){
        root.addEventListener("beforeunload",warnLeave);
        root.document.addEventListener("visibilitychange",lockAgain);
        await lockScreen();
      }else{
        root.removeEventListener("beforeunload",warnLeave);
        root.document.removeEventListener("visibilitychange",lockAgain);
        try{if(S.wake)await S.wake.release()}catch(e){}
        S.wake=null;
      }
    }
    // «بىكار قىلىش» before anything is sent: the chosen PDF is dropped and nothing is saved.
    function leave(){
      S.seq++;clearTimeout(tmr);S.hash=null;
      if(S.sent){destroy();place.remove();return}   // a book reopened from the list: the form behind it comes back
      startOver();
      if(host.scrollIntoView)host.scrollIntoView({block:"start"});
    }
    // Cancel stops the work in hand: running requests are cut, and an upload in progress is discarded on the server.
    // While something is being sent or prepared, it asks first.
    async function cancel(){
      if(S.stopping)return;
      const run0=S.runSeq;
      if(S.busy&&!S.answer){
        S.stopping=true;
        const yes=await askStop();
        S.stopping=false;
        if(!yes||run0!==S.runSeq)return;
      }
      const uploadId=S.uploadId,asked=!!S.answer,running=S.running;
      let editionId=S.editionId;
      S.runSeq++;
      if(S.ctl)S.ctl.abort();
      S.ctl=null;answer("cancel");
      S.uploadId=null;S.busy=true;refresh();
      setStatus(TXT.stopping,{tone:"busy"});
      await keepAwake(false);
      // an unfinished upload that was only asked about stays where it is, so it can still be resumed later
      if(uploadId&&!asked){try{await A.http.post("/api/reading/upload/"+uploadId+"/abort")}catch(e){}}
      // the requests in flight end first, so nothing is created after the clean-up
      try{await running}catch(e){}
      editionId=S.orphan||editionId;S.orphan=null;
      let left=null;
      if(editionId){
        try{await A.rpc("reading_admin_cancel_publish",{p_edition_id:editionId})}catch(e){}
        left=await discardLeftover(editionId,asked);
      }
      release();
      S.busy=false;
      setStatus(left==="removed"?TXT.cancelledClean:(left==="kept"?TXT.cancelledKept:TXT.cancelled),{tone:"idle",close:true});
      refresh();A.afterChange();
      S.away=setTimeout(close,8000);
    }
    form.addEventListener("input",ev=>{
      const t=ev.target;
      if(t&&(t.getAttribute("data-rf")==="title"||t.getAttribute("data-rf")==="author"))scheduleSearch();
      if(t&&(t.getAttribute("data-rf")==="cover"||t.getAttribute("data-rf")==="owncover")&&S.step===3)showDetails();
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
        // sending a PDF again after a failure keeps the same book, so it stays one reading book with a new version
        const keep=S.reupload||(opts&&opts.book&&S.book)?{book:S.book,existing:S.existing,confirmed:S.confirmedAlready,title:q("title").value,author:q("author").value}:null;
        S.reupload=false;
        clearBook();
        if(keep){S.book=keep.book;S.existing=keep.existing;S.confirmedAlready=keep.confirmed;q("title").value=keep.title;q("author").value=keep.author;renderPicked()}
        if(!good.length){S.file=null;if(bad)setStatus(bad,{tone:"warn"})}
        else{S.file=good[0];setStatus(bad,{tone:"warn"})}
        showPages();
        if(S.file){loadAuthors();go(2);return}
      }
      refresh();
    });
    form.addEventListener("click",ev=>{
      const b=ev.target.closest&&ev.target.closest("[data-rf]");if(!b)return;
      const act=b.getAttribute("data-rf");
      if(act==="pick"){const rows=q("matchlist").__rows||[];const row=rows.find(r=>String(r.id)===b.getAttribute("data-id"));if(row)pick(row)}
      else if(act==="unpick")unpick();
      else if(act==="zoomcover"||act==="coverimg"){
        // a page of the PDF is drawn again at full size; a shop picture or a link is already what it is
        const pages=S.pages,shown=q("coverimg").getAttribute("src")||"";
        if(pages&&pages.largeCover&&/^(blob|data):/.test(shown)){
          pages.largeCover().then(blob=>{
            if(S.pages!==pages||S.step!==3)return;
            const big=blob?URL.createObjectURL(blob):"";
            zoomCover(big||shown,big?()=>URL.revokeObjectURL(big):null);
          }).catch(()=>zoomCover(shown));
        }else zoomCover(shown);
      }
      else if(act==="cropcover"){const pages=S.pages;if(pages)pages.openCrop().then(()=>{if(S.pages===pages&&S.step===3)showDetails()}).catch(()=>{})}
      else if(act==="cancel")cancel();
      else if(act==="leave")leave();
      else if(act==="retry"){if(S.file)S.running=run()}
      else if(act==="resume")answer(S.resumeWith);
      else if(act==="fresh")answer("new");
      else if(act==="next")go(3);
      else if(act==="back")go(S.step-1);
      else if(act==="close")close();
    });
    form.addEventListener("submit",ev=>{ev.preventDefault();if(S.step===3&&!q("go").disabled)S.running=run()});
    go(1);
    if(opts&&opts.book)pick(opts.book);
    function destroy(){S.runSeq++;if(S.ctl)S.ctl.abort();clearTimeout(tmr);S.pagesSeq++;if(S.pages)S.pages.destroy();keepAwake(false)}
    // called from the list after a permanent failure: choose other pages of the same PDF, or another PDF of the same book
    function reopen(newPdf){
      S.busy=false;q("cardname").hidden=true;setStatus("");place.reopen();
      if(newPdf){S.reupload=true;q("file").value="";go(1)}else go(2);
    }
    const card={state:S,next,reopen,destroy};
    return card;
  }

  // ------------------------------------------------------------------ the existing-books list (the only list)
  // One compact row per edition: cover, title, author, one status chip and the one applicable action:
  //   visible to customers -> «يوشۇرۇش»   a prepared version customers do not see yet -> «كۆرۈش» + «ئېلان قىلىش»
  //   a hidden book -> «كۆرسىتىش» (brings back the version it was showing, nothing newer)   failed -> «قايتا سىناش»
  // Uyghur texts for the publish and delete actions. Error codes come from the reading admin endpoints.
  const OPS_TXT={
    publish:"ئېلان قىلىش",del:"ئۆچۈرۈش",
    publishConfirm:"بۇ ئەسەرنى ئېلان قىلامسىز؟ خېرىدارلار سىز كۆرگەن نۇسخىنى كۆرەلەيدۇ.",
    publishNewConfirm:"يېڭى نۇسخىنى ئېلان قىلامسىز؟ خېرىدارلار كونا نۇسخىنىڭ ئورنىغا مۇشۇ نۇسخىنى كۆرىدۇ.",
    deleted:"ئەسەر ئۆچۈرۈلدى.",deletedLater:"ئەسەر ئۆچۈرۈلدى. قېلىپ قالغان ھۆججەتلەر كېيىن ئاپتوماتىك تازىلىنىدۇ.",
    failed:"مەشغۇلات مەغلۇپ بولدى. بەتنى يېڭىلاپ، قايتا سىناڭ.",network:"تور ئۇلىنىشى ئۈزۈلدى. تورنى تەكشۈرۈپ، قايتا سىناڭ.",
    codes:{
      forbidden:"ھوقۇق يوق ياكى كىرىش تەكشۈرۈشى تاماملانمىدى. بەتنى يېڭىلاپ، ئىككى باسقۇچلۇق كود بىلەن قايتا كىرىڭ.",
      unauthorized:"كىرىش ۋاقتى توشتى. بەتنى يېڭىلاپ، قايتا كىرىڭ.",
      reading_disabled:"ھەقسىز ئوقۇش ۋاقتىنچە تاقالغان. كېيىن قايتا سىناڭ.",
      reading_admin_unconfigured:"ئېلان قىلىش مۇلازىمېتىرى تەڭشەلمىگەن. مۇلازىمېتىر تەڭشىكىنى تەكشۈرۈش كېرەك.",
      reading_storage_unconfigured:"ئوقۇش ئامبىرى تەڭشەلمىگەن. مۇلازىمېتىر تەڭشىكىنى تەكشۈرۈش كېرەك.",
      reading_admin_service_key_missing:"مۇلازىمېتىردا مەخپىي ئاچقۇچ تەڭشەلمىگەن (SUPABASE_SECRET_KEY). ھېچنېمە ئۆزگەرمىدى.",
      public_edition_protected:"بۇ ئەسەرنى ئۆزگەرتكىلى ياكى ئۆچۈرگىلى بولمايدۇ. ئۇنىڭ ئورنىغا «يوشۇرۇش» نى ئىشلىتىڭ.",
      copy_failed:"سەھىپىلەرنى كۆچۈرگەندە خاتالىق يۈز بەردى. ئەسەر ئوچۇق قىلىنمىدى. قايتا بېسىڭ.",
      copy_verify_failed:"كۆچۈرۈلگەن سەھىپىلەر تەكشۈرۈشتىن ئۆتمىدى. ئەسەر ئوچۇق قىلىنمىدى. قايتا بېسىڭ.",
      mark_public_failed:"ئەسەرنى ئوچۇق قىلالمىدى. ئالدىنقى ھالەت ساقلاندى. بىر ئازدىن كېيىن قايتا بېسىڭ.",
      public_verify_failed:"ئوچۇق مۇلازىمەت تەكشۈرۈشتىن ئۆتمىدى. ئەسەر ئالدىنقى ھالەتكە قايتۇرۇلدى. قايتا بېسىڭ.",
      public_listing_missing:"ئەسەر ئوچۇق تىزىملىكتە كۆرۈنمىدى. بەتنى يېڭىلاپ، ھالىتىنى تەكشۈرۈڭ.",
      revert_unconfirmed:"ئوچۇق مۇلازىمەت تەكشۈرۈشتىن ئۆتمىدى، ئالدىنقى ھالەتكە قايتقانلىقى جەزملەنمىدى. تىزىملىكتىن تەكشۈرۈپ، كېرەك بولسا «يوشۇرۇش» نى بېسىڭ.",
      publish_busy:"بۇ ئەسەر ھازىر ئېلان قىلىنىۋاتىدۇ ياكى ئۆچۈرۈلۈۋاتىدۇ. بىر نەچچە مىنۇتتىن كېيىن قايتا سىناڭ.",
      inventory_mismatch:"ئېلان قىلىش خاتىرىسى سەھىپىلەر بىلەن ماس كەلمىدى. ئەسەر ئوچۇق قىلىنمىدى. PDF نى قايتا يۈكلەڭ.",
      inventory_missing:"ئېلان قىلىش خاتىرىسى يوق. ئەسەرنى يوشۇرۇپ، PDF نى قايتا يۈكلەڭ.",
      checksum_mismatch:"سەھىپىنىڭ مەزمۇنى ئۆزگەرگەن. ئەسەر ئوچۇق قىلىنمىدى. PDF نى قايتا يۈكلەڭ.",
      storage_cleanup_incomplete:"ئەسەر ئۆچۈرۈلدى. قېلىپ قالغان ھۆججەتلەر كېيىن ئاپتوماتىك تازىلىنىدۇ.",
      lease_lost:"ئېلان قىلىش ۋاقتى توشۇپ، ئىش توختاپ قالدى. قايتا بېسىڭ، قالغان يېرىدىن داۋاملىشىدۇ.",
      stale_job:"بۇ كىتابنىڭ نۇسخىسى ئۆزگىرىپتۇ. بەتنى يېڭىلاپ، قايتا سىناڭ.",
      state_changed:"ئەسەرنىڭ ھالىتى ئۆزگەرگەن. بەتنى يېڭىلاپ، قايتا سىناڭ.",
      version_required:"قايسى نۇسخىنى ئېلان قىلىش ئېنىق ئەمەس. بەتنى يېڭىلاپ، قايتا سىناڭ.",
      version_in_use:"بۇ نۇسخىنى باشقا ئەسەر ئىشلىتىۋاتىدۇ، شۇڭا ئۆچۈرۈلمىدى. «يوشۇرۇش» نى ئىشلىتىڭ.",
      unexpected_audience:"ئەسەرنىڭ ھالىتى كۈتكەندەك ئەمەس. بەتنى يېڭىلاپ، قايتا سىناڭ.",
      source_incomplete:"بەت رەسىملىرى تولۇق ئەمەس (مۇقاۋا ياكى بەت يوق). ئەسەر ئوچۇق قىلىنمىدى. PDF نى قايتا يۈكلەڭ.",
      already_public_but_copy_incomplete:"ئەسەر ئوچۇق، ئەمما بەت رەسىملىرى تولۇق ئەمەس. «يوشۇرۇش» نى بېسىپ، PDF نى قايتا يۈكلەڭ.",
      too_many_files:"سەھىپە سانى چەكتىن ئاشتى. كىتابنى ئىككى قىسىمغا بۆلۈپ يۈكلەڭ.",
      not_published:"ئەسەر ئېلان قىلىنمىغان. ئاۋال «ئېلان قىلىش» نى بېسىڭ.",
      no_published_version:"ئەسەرنىڭ ئېلان قىلىنغان نۇسخىسى يوق. ئاۋال «ئېلان قىلىش» نى بېسىڭ.",
      no_source_pages:"بەت رەسىملىرى تېپىلمىدى. PDF نى قايتا يۈكلەڭ.",
      confirmation_required:"ئاۋال جەزملەش كاتەكچىسىنى بەلگىلەڭ.",
      not_found:"بۇ ئەسەر تېپىلمىدى. بەتنى يېڭىلاڭ.",
      invalid_request:"تەلەپ توغرا ئەمەس. بەتنى يېڭىلاپ، قايتا سىناڭ.",
      invalid_state:"ھازىرقى ھالەتتە بۇ مەشغۇلاتنى قىلغىلى بولمايدۇ. بەتنى يېڭىلاپ، قايتا سىناڭ.",
      backend_error:"مۇلازىمېتىردا خاتالىق چىقتى. بىر ئازدىن كېيىن قايتا سىناڭ.",
      internal_error:"مۇلازىمېتىردا خاتالىق چىقتى. بىر ئازدىن كېيىن قايتا سىناڭ.",
      delete_failed:"ئۆچۈرگەندە خاتالىق يۈز بەردى. قايتا بېسىڭ."
    }
  };
  const OPS_WARN={preview_cleanup_incomplete:"ئوچۇق قىلىندى. ئەمما سىناق ھۆججەتلىرىنى تازىلاش تامام بولمىدى؛ قايتا ئېلان قىلىپ تازىلاڭ.",job_not_recorded:"ئوچۇق قىلىندى، ئەمما خاتىرىگە ئېلىنمىدى."};
  // Publishes exactly versionId. A preview edition goes through the publish job (files checked, then made public);
  // an already public book switches to the new version in one database call. Returns "" or a message ("!" = warning).
  async function publishVersion(id,versionId,preview,permissionConfirmed){
    const A=api();
    // A public book switches versions in the database alone, so the Worker first checks that every page image and the
    // cover of this version are stored.
    if(!preview){const missing=await callAdminOps("check",id,versionId);if(missing)return missing}
    if(!permissionConfirmed){
      const c=await A.rpc("reading_admin_publish_confirmed",{p_edition_id:id,p_version_id:versionId,p_confirm:true});
      if(c.error)return Core.dbErrorText(c.error);
      if(!preview)return "";
    }
    if(preview)return callAdminOps("publish",id,versionId);
    const r=await A.rpc("reading_admin_publish",{p_edition_id:id,p_version_id:versionId});
    return r.error?Core.dbErrorText(r.error):"";
  }
  async function callAdminOps(kind,id,versionId,extra){
    const A=api();
    let token="";
    try{const s=await A.db.auth.getSession();token=s&&s.data&&s.data.session?s.data.session.access_token:""}catch(e){}
    if(!token)return OPS_TXT.failed;
    let res;
    try{
      res=await fetch("/api/reading/admin/"+kind+"/"+encodeURIComponent(id),{method:"POST",headers:{Authorization:"Bearer "+token,"Content-Type":"application/json"},body:JSON.stringify(Object.assign({confirm:true},versionId?{versionId}:{},extra||{}))});
    }catch(e){return OPS_TXT.network}
    let body=null;try{body=await res.json()}catch(e){}
    if(res.ok)return body&&body.warning?"!"+(OPS_WARN[body.warning]||body.warning):"";
    // The Worker sends the reason in "error" for admin refusals and in "code" for database results; show whichever is set.
    const code=(body&&(body.code||body.error))||"";
    if(body&&body.rolledBack)return (OPS_TXT.codes[code]||OPS_TXT.failed);
    return OPS_TXT.codes[code]||OPS_TXT.failed;
  }
  var AUDIENCE_LABELS={preview:"خېرىدارلار كۆرەلمەيدۇ",public:"ئوچۇق (خېرىدارلار كۆرەلەيدۇ)"};
  // How far a waiting book is: its turn, then "120 / 300 بەت", then the saving of the finished pages.
  function progressHtml(p){
    const v=p.version||{},job=v.job||{};
    if(!["uploaded","queued","preparing"].includes(v.status))return "";
    const counted=v.status==="preparing"&&job.total>0,done=Math.min(Number(job.done)||0,Number(job.total)||0);
    const text=!counted?esc(v.status==="preparing"?TXT.rowStarting:TXT.rowWaiting):
      (done<job.total?'<bdi dir="ltr">'+done+" / "+Number(job.total)+"</bdi> "+esc(TXT.rowPages):esc(TXT.saving));
    return '<span class="rf-progress"><progress max="100" value="'+(counted?Math.round(100*done/job.total):0)+'" aria-label="'+esc(p.title)+'"></progress><small>'+text+'</small></span>';
  }
  function rowHtml(p,recommended,kids,reasons){
    const d=Core.describe(p),v=p.version||{};
    const audience=AUDIENCE_LABELS[p.audience]?p.audience:"";
    const acts=[];
    const isPublic=audience==="public",isPreview=audience==="preview";
    const prepared=v.status==="prepared"&&!!v.verified;
    const visible=isPublic&&!!p.published;                                  // customers can see it now
    const hiddenReady=isPreview&&d.state==="published";
    const newWaiting=isPublic&&prepared&&v.isPublished===false;             // a new version customers do not see yet
    const canPublish=prepared&&(isPreview||newWaiting);
    const restore=p.status==="hidden"&&!!p.publishedVersionId;
    const chip=newWaiting?TXT.chipNew:(hiddenReady?TXT.chipHidden:d.label);
    const need=p.permissionConfirmed?"":" disabled data-needs-confirm";
    // «تەۋسىيە» (Stage 173): an on and off switch, the first thing in every row
    if(recommended)acts.push('<button type="button" class="admin-secondary rf-rec" data-row="recommend" aria-pressed="'+recommended.has(p.editionId)+'">'+TXT.recommend+'</button>');
    if(prepared)acts.push('<button type="button" class="admin-secondary" data-row="view" data-v="'+esc(v.id)+'">'+TXT.view+'</button>');
    // «تەھرىرلەش» (Stage 176): the kids switches. Left out when they could not be read.
    if(kids&&root.KutadguReadingLink)acts.push('<button type="button" class="admin-secondary" data-row="edit">'+TXT.edit+'</button>');
    // the rights tick is a sentence, not a button: it has its own line, so the buttons stay on one
    const ask=(canPublish||restore)&&!p.permissionConfirmed?'<span class="rf-item-ask"><label class="rf-confirm rf-inline"><input type="checkbox" data-row="confirm"><span>'+TXT.confirm+'</span></label></span>':"";
    if(canPublish)acts.push('<button type="button" class="admin-primary" data-row="publish" data-v="'+esc(v.id)+'"'+need+'>'+OPS_TXT.publish+'</button>');
    if(restore)acts.push('<button type="button" class="admin-secondary" data-row="show"'+need+'>'+TXT.show+'</button>');
    if(visible)acts.push('<button type="button" class="admin-secondary" data-row="hide">'+TXT.hide+'</button>');
    if(visible&&p.locked!==true&&root.KutadguAdminCommunity)acts.push('<button type="button" class="admin-secondary" data-row="notify">ئۇقتۇرۇش ئەۋەتىش</button>');
    // A reading book that is not from the shop can be linked to its printed copy, and unlinked again (Stage 170).
    const link=root.KutadguReadingLink;
    if(link&&p.kind==="digital")acts.push('<button type="button" class="admin-secondary" data-row="'+(p.bookId?"unlink":"link")+'">'+(p.bookId?link.TXT.unlink:link.TXT.manual)+'</button>');
    const working=d.state==="working",unfinished=v.status==="uploading",failed=d.state==="failed";
    if(working)acts.push('<button type="button" class="admin-secondary" data-row="cancel">'+TXT.cancel+'</button>');
    const isLocked=p.locked===true;
    acts.push('<span class="rf-lockline"><input type="text" maxlength="200" data-row="lock-note" class="rf-lock-note" placeholder="'+TXT.lockNote+'" value="'+esc(p.lockedNote||"")+'">'+
      '<button type="button" class="admin-secondary" data-row="lock" data-locked="'+(isLocked?"0":"1")+'">'+(isLocked?TXT.unlock:TXT.lock)+'</button></span>');
    if(d.canRetry)acts.push('<button type="button" class="admin-secondary" data-row="retry" data-v="'+esc(v.id)+'">'+TXT.retry+'</button>');
    if(failed&&!d.canRetry&&handed.has(p.editionId))acts.push('<button type="button" class="admin-primary" data-row="editpages">'+TXT.editPages+'</button><button type="button" class="admin-secondary" data-row="newpdf">'+TXT.newPdf+'</button>');
    // every book can be deleted: last in the line, away from the others
    acts.push('<button type="button" class="admin-danger rf-del" data-row="delete">'+OPS_TXT.del+'</button>');
    const thumb=safeImg(p.cover)?'<button type="button" class="rf-zoom" data-zoom="row" aria-label="'+esc(TXT.zoom)+'">'+coverImg(p.covers||p.cover,"rf-thumb")+'</button>':coverImg("","rf-thumb");
    return '<li class="rf-item" data-edition="'+esc(p.editionId)+'" data-state="'+d.state+'">'+thumb+
      '<span class="rf-item-text"><strong>'+esc(p.title)+'</strong><small>'+esc(p.author||"")+'</small>'+
      (link&&p.bookId?'<small class="rf-shoplink">'+esc(link.TXT.shopBook+": "+(p.shopTitle||"№"+p.bookId))+'</small>':'')+
      (failed&&v.status==="failed"?'<small class="rf-failnote">'+esc(Core.failureText(v.error,!d.canRetry)+(d.canRetry?"":" "+TXT.newPdf+"."))+'</small>':'')+
      // a book back in the queue after a failed try says so, instead of looking like its first wait
      ((v.status==="queued"||v.status==="preparing")&&v.error?'<small class="rf-failnote">'+esc(TXT.rowAgain)+'</small>':'')+progressHtml(p)+'</span>'+
      '<span class="rf-item-chips"><span class="rf-chip" data-tone="'+(unfinished?"warn":(hiddenReady||newWaiting?"busy":d.tone))+'">'+esc(unfinished?TXT.chipUnfinished:chip)+'</span>'+
      '<span class="rf-chip">'+esc(TXT.readers)+': '+(Number(p.totalReaders)||0)+'</span>'+
      (isLocked?'<span class="rf-chip" data-tone="warn">'+esc(TXT.locked)+'</span>':'')+
      (kids&&kids.kids.has(p.editionId)?'<span class="rf-chip rf-kids">'+esc(TXT.kidsChip)+'</span>':'')+
      (reasons||[]).map(r=>'<span class="rf-chip rf-reason" data-reason="'+r+'">'+esc(TXT.reasons[r])+'</span>').join("")+
      (audience?'<span class="rf-chip rf-audience" data-audience="'+audience+'">'+esc(AUDIENCE_LABELS[visible?"public":"preview"])+'</span>':'')+
      '</span>'+ask+'<span class="rf-item-actions">'+acts.join("")+'</span></li>';
  }

  // «تەھرىرلەش»: the book's details (Stage 202, admin-reading-edit.js) and the two kids switches (Stage 176).
  // «بالىڭىزغا تەۋسىيە» can be on only for a kids book. Resolves "saved", "restored", or false after «بىكار قىلىش».
  async function editKids(p,state){
    const E=root.KutadguReadingEdit,details=E?await E.read(p):null;
    let part=null;
    const L=root.KutadguReadingLink,doc=root.document;
    let kids,pick;
    const act=async()=>{
      // changed details and the switches are saved together (one transaction): both, or neither
      const sw={kids:kids.checked,recommended:kids.checked&&pick.checked};
      if(part){const saved=await part.save(sw);if(saved.error)return saved.error;if(saved.done)return null}
      const r=await api().rpc("reading_admin_kids_set",{p_edition_id:p.editionId,p_kids:sw.kids,p_recommended:sw.recommended});
      return r.error?L.errorText(r.error):null;
    };
    const saved=await L.ask({title:TXT.editTitle,ok:TXT.saveEdit,act,fill(ctl){
      const list=doc.createElement("div");list.className="rl-switches";
      const one=(text,key,on)=>{
        const line=doc.createElement("label");line.className="kn-switch";
        line.innerHTML='<span>'+esc(text)+'</span><input type="checkbox" data-rl="'+key+'">';
        list.appendChild(line);
        const box=line.querySelector("input");box.checked=!!on;
        return box;
      };
      kids=one(TXT.kidsBook,"kids",state.kids);pick=one(TXT.kidsPick,"kidspick",state.recommended);
      const gate=()=>{pick.disabled=!kids.checked;if(!kids.checked)pick.checked=false};
      kids.addEventListener("change",gate);gate();
      if(details)part=E.build(ctl,p,details,{coverImg,suggestAuthors:input=>{suggestAuthors(input);loadAuthors()}});
      else ctl.body.appendChild(L.bookLine(p.covers||p.cover,p.title,p.author));
      ctl.body.appendChild(list);
      if(part)part.gate();else ctl.ready(true);
    }});
    return saved?"saved":(part&&part.restored?"restored":false);
  }

  // A book's pictures are chosen by the one rule for reading covers (kutadgu-reading-cover.js), as everywhere: the shop
  // picture, unless the book is set to show its PDF page (useOwnCover); the others stand behind it.
  async function shopPictures(list){
    const A=api(),byId={};
    const ids=Array.from(new Set((list||[]).filter(function(p){return p&&p.bookId}).map(function(p){return String(p.bookId)})));
    if(!ids.length||!A||!A.db)return byId;
    try{
      const r=await A.db.from("books").select("id,image_url,title").in("id",ids);
      if(!r.error&&Array.isArray(r.data))r.data.forEach(function(b){if(b)byId[String(b.id)]=b});
    }catch(e){}
    return byId;
  }
  // The database gives each edition's cover as an unsigned asset path, which the image route refuses. The server signs those paths
  // for this admin list (the signing secret never reaches the browser). Unsigned or failed paths are left as they are.
  async function signPaths(paths){
    const A=api();
    if(!paths.length||!A)return {};
    let token="";
    try{const s=await A.db.auth.getSession();token=s&&s.data&&s.data.session?s.data.session.access_token:""}catch(e){}
    if(!token)return {};
    try{
      const res=await fetch("/api/reading/admin/sign-covers",{method:"POST",headers:{Authorization:"Bearer "+token,"Content-Type":"application/json"},body:JSON.stringify({urls:paths})});
      if(!res.ok)return {};
      const body=await res.json();
      return (body&&body.urls)||{};
    }catch(e){return {}}
  }
  // Sets p.covers (every picture to try) and p.cover (the first) on the rows of a reading list.
  async function resolveCovers(list){
    const Covers=root.KutadguReadingCover,books=await shopPictures(list);
    (list||[]).forEach(function(p){
      if(!p)return;
      if(p.rawCover===undefined)p.rawCover=p.cover||"";
      const b=p.bookId?books[String(p.bookId)]:null,v=p.version||{},served=!!v.isPublished;
      if(b)p.shopTitle=b.title;
      p.covers=Covers.coverSources({editionKey:p.editionKey,cover:p.cover,shop:b?b.image_url:"",
        pdfCover:served&&!Covers.isPdfCover(p.cover)?Covers.pdfCoverPath(p.editionKey,v.version):"",ownCover:served?v.ownCover===true:undefined});
    });
    const signed=await signPaths(Array.from(new Set([].concat.apply([],(list||[]).map(function(p){return p?p.covers:[]})).filter(function(u){return u.indexOf("/api/reading/asset/")===0}))));
    (list||[]).forEach(function(p){if(!p)return;p.covers=p.covers.map(function(u){return signed[u]||u});p.cover=p.covers[0]||""});
  }
  function createList(host,opts){
    const A=api(),one=opts&&opts.editionId;let timer=null,rows=[],seq=0,message="",page=1,scrollUp=false;
    let query="",tab="all",typing=null,drawSeq=0,notice="",recommended=null,kids=null,kidsOnly="",attentionOnly=false;
    const covered=new WeakSet();   // rows whose picture and shop title have been fetched
    const bulk={busy:false,done:0,total:0,failed:[]};   // «ھەممىسىنى ئېلان قىلىش»
    // the button, and while it works how far it is; nothing when no book is ready and hidden
    function bulkHtml(){
      if(!bulk.total&&!rows.some(readyHidden))return "";
      return (bulk.total?'<small role="status">'+esc(TXT.publishing)+' <bdi dir="ltr">'+bulk.done+" / "+bulk.total+'</bdi></small>':'')+
        '<button type="button" class="admin-primary" data-bulk="publish"'+(bulk.busy?" disabled":"")+'>'+TXT.publishAll+'</button>';
    }
    function failedHtml(){
      if(!bulk.failed.length)return "";
      return '<div class="rf-bulkfail" role="alert"><ul>'+bulk.failed.map(x=>'<li><strong>'+esc(x.title)+'</strong> — '+esc(x.why)+'</li>').join("")+
        '</ul><button type="button" data-bulk="close" aria-label="'+esc(TXT.close)+'">\u00d7</button></div>';
    }
    function paintBulk(){const box=host.querySelector(".rf-bulk");if(box)box.innerHTML=bulkHtml()}
    async function publishAll(){
      if(bulk.busy)return;
      bulk.busy=true;paintBulk();
      try{
        // read anew, so the number asked about is the number of books published
        const r=await fetchRows();
        if(r.error){message=Core.dbErrorText(r.error);return}
        const books=rowsOf(r.data).filter(readyHidden);
        if(!books.length||!(await askPublishAll(books.length)))return;
        message="";bulk.failed=[];bulk.total=books.length;
        bulk.failed=await publishBooks(books,i=>{bulk.done=i;paintBulk()});
      }finally{
        bulk.busy=false;bulk.done=0;bulk.total=0;
        await load();
      }
    }
    host.addEventListener("click",ev=>{
      const t=ev.target.closest&&ev.target.closest("[data-bulk]");if(!t||t.disabled)return;
      if(t.getAttribute("data-bulk")==="close"){bulk.failed=[];draw();return}
      publishAll();
    });
    const fetchRows=()=>one?A.rpc("reading_admin_progress",{p_edition_id:one}):A.rpc("reading_admin_books",{p_limit:500});
    // books being prepared stand on top, then the newest upload first; hiding or locking a published book moves nothing
    const rowsOf=data=>one?[data]:(data||[]).filter(p=>!sending.has(p.editionId)).sort(Core.compareUploaded);
    // what a row's buttons depend on; a page count alone only moves the bar
    const shape=list=>list.map(p=>{const v=p.version||{};return [p.editionId,Core.describe(p).state,v.id,v.status,v.isPublished,p.published,p.audience,p.locked,p.title,p.bookId].join("|")}).join("\n");
    const busyRows=()=>rows.filter(p=>["working","publishing"].includes(Core.describe(p).state)&&p.version&&p.version.status!=="uploading");
    // Asking for the whole list every few seconds made the database work out every book each time. Only the books that can
    // change next are asked for: those being prepared and the next in line. Now and then the whole list is read again.
    const WATCH=6,FULL_EVERY=15;let ticks=0;
    async function freshRows(){
      if(one||++ticks%FULL_EVERY===0)return fetchRows();
      const waits=p=>p.version.status==="queued"?1:0;
      const watch=busyRows().sort((a,b)=>waits(a)-waits(b)||String(a.createdAt||"").localeCompare(String(b.createdAt||""))).slice(0,WATCH);
      const got=await Promise.all(watch.map(p=>A.rpc("reading_admin_progress",{p_edition_id:p.editionId})));
      if(got.some(r=>r.error||!r.data))return fetchRows();      // a book may be gone: the list says which
      const byId=new Map(got.map((r,i)=>[watch[i].editionId,r.data]));
      return {data:rows.map(p=>byId.get(p.editionId)||p),error:null};
    }
    function schedule(){
      clearTimeout(timer);
      const busy=busyRows();
      if(!busy.length)return;
      if(Date.now()-lastKick>60000)kick();   // a start that was missed is repeated
      timer=setTimeout(tick,4000);
    }
    async function tick(){
      if(!host.isConnected)return;
      const mine=seq,r=await freshRows();
      if(mine!==seq)return;
      if(r.error){schedule();return}         // a dropped connection keeps what is shown
      const next=rowsOf(r.data);
      if(shape(next)!==shape(rows)){load();return}
      rows=keepCovers(next);
      rows.forEach(p=>{
        const box=host.querySelector('li[data-edition="'+p.editionId+'"] .rf-progress');if(!box)return;
        const fresh=document.createElement("span");fresh.innerHTML=progressHtml(p);
        const bar=fresh.querySelector("progress"),text=fresh.querySelector("small");
        if(bar){box.querySelector("progress").value=bar.value;box.querySelector("small").innerHTML=text.innerHTML}
      });
      schedule();
    }
    function keepCovers(next){next.forEach(p=>{const old=rows.find(x=>x.editionId===p.editionId);if(old){p.rawCover=p.cover||"";p.shopImage=old.shopImage;p.cover=old.cover;p.covers=old.covers;p.shopTitle=old.shopTitle;if(covered.has(old))covered.add(p)}});return next}
    // Text being typed (a lock note, the notice) and ticks survive a redraw of the list.
    const keyOf=el=>{const li=el.closest("li");return (li?li.getAttribute("data-edition"):"")+"/"+(el.getAttribute("data-row")||el.getAttribute("data-notice"))};
    function typed(){
      return [...host.querySelectorAll("input,textarea")].filter(el=>!el.hasAttribute("data-search")).filter(el=>el===document.activeElement||(el.type==="checkbox"?el.checked!==el.defaultChecked:el.value!==el.defaultValue))
        .map(el=>({key:keyOf(el),value:el.value,checked:el.checked,at:el===document.activeElement?[el.selectionStart,el.selectionEnd]:null}));
    }
    function restore(list){
      host.querySelectorAll("input,textarea").forEach(el=>{
        const was=list.find(x=>x.key===keyOf(el));if(!was)return;
        if(el.type==="checkbox"){el.checked=was.checked;el.dispatchEvent(new Event("change",{bubbles:true}))}else el.value=was.value;
        if(was.at){el.focus({preventScroll:true});if(el.type!=="checkbox")try{el.setSelectionRange(was.at[0],was.at[1])}catch(e){}}
      });
    }
    // ------------------------------------------------------------------ search, tabs and pages
    // the books of the chosen tab whose title or author holds what is typed (spaces, punctuation and spelling aside)
    function matching(){
      const link=root.KutadguReadingLink,squeeze=t=>(link?link.normalizeTitle(t):String(t||"").toLowerCase()).replace(/ /g,"");
      const want=squeeze(query);
      const chosen=rows.filter(p=>Core.listTabs(p)[tab]&&(!attentionOnly||Core.attention(p).length)&&(!kids||!kidsOnly||kids.kids.has(p.editionId)===(kidsOnly==="yes")));
      if(!want)return chosen;
      const rank=root.KutadguSearchRank,holds=p=>squeeze(p.title).includes(want)||squeeze(p.author).includes(want);
      return rank&&rank.searchList?rank.searchList(chosen,query,p=>p.title+" "+(p.author||""),holds).items:chosen.filter(holds);
    }
    const pageCount=list=>Math.max(1,Math.ceil(list.length/PER_PAGE));
    function toolsHtml(){
      return '<div class="rf-tools"><span class="rf-search"><input type="search" data-search maxlength="200" autocomplete="off" placeholder="'+TXT.search+'" aria-label="'+TXT.search+'" value="'+esc(query)+'">'+
        '<button type="button" class="rf-clear" data-clear aria-label="'+esc(TXT.clearSearch)+'"'+(query?"":" hidden")+'>\u00d7</button></span>'+
        '<span class="rf-tabs" role="group" aria-label="'+esc(TXT.tabsLabel)+'">'+
        Object.keys(TXT.tabs).map(k=>'<button type="button" data-tab="'+k+'" aria-pressed="false">'+esc(TXT.tabs[k])+'</button>').join("")+'</span>'+
        '<select class="rf-kidsfilter" data-kids aria-label="'+esc(TXT.kidsFilter)+'" hidden>'+[["",TXT.kidsAll],["yes",TXT.kidsYes],["no",TXT.kidsNo]].map(o=>'<option value="'+o[0]+'">'+esc(TXT.kidsFilter+": "+o[1])+'</option>').join("")+'</select>'+
        '<button type="button" class="rf-attention" data-attention aria-pressed="false"></button></div>';
    }
    // The search box stays in place while the books under it are redrawn, so typing is never interrupted.
    function frame(){
      if(host.querySelector('[data-part="books"]'))return;
      host.innerHTML=one?'<div data-part="books"></div>':
        '<div data-part="notice"></div><h3 class="rf-queue-title">'+TXT.listTitle+'</h3>'+toolsHtml()+'<div data-part="books"></div>';
    }
    // Draws the page of books that the tab and the search leave. Nothing is read from the database here but their covers.
    async function draw(reset){
      const mine=++drawSeq;
      let found=one?rows:matching();
      page=Math.min(page,pageCount(found));
      let shown=one?found:found.slice((page-1)*PER_PAGE,page*PER_PAGE);
      // covers are fetched for the books on that page only
      const bare=shown.filter(p=>!covered.has(p));
      if(bare.length){
        await resolveCovers(bare);
        if(mine!==drawSeq||!host.isConnected)return;
        bare.forEach(p=>covered.add(p));
      }
      frame();
      const kept=typed().filter(x=>x.key.indexOf(reset+"/")!==0);
      const said=message?'<p class="admin-help rf-listmsg" role="status">'+esc(message)+'</p>':"";
      let total="",list;
      if(!one){
        // the count, and at the other end of its line the button for all ready books (whatever the tab or the search shows)
        const count=found.length?'<p class="rf-total">'+esc((query.trim()||attentionOnly||kids&&kidsOnly?TXT.found:TXT.total).replace("N",found.length))+'</p>':"",all=bulkHtml();
        if(count||all)total='<div class="rf-totalrow">'+count+'<span class="rf-bulk">'+all+'</span></div>';
        total+=failedHtml();
      }
      if(found.length)list='<ul class="rf-queue">'+shown.map(p=>rowHtml(p,recommended,kids,attentionOnly?Core.attention(p):null)).join("")+'</ul>';
      else list='<p class="admin-help">'+(rows.length?TXT.noMatch:TXT.noQueue)+'</p>';
      if(!one){
        // the notice is rewritten only when it was read anew: typing in it and its «saved» line stay through a search
        const above=host.querySelector('[data-part="notice"]');
        if(above.__html!==notice){above.innerHTML=notice;above.__html=notice}
        host.querySelectorAll("[data-tab]").forEach(b=>{
          const k=b.getAttribute("data-tab");
          b.textContent=TXT.tabs[k]+" ("+rows.filter(p=>Core.listTabs(p)[k]).length+")";
          b.setAttribute("aria-pressed",String(k===tab));
        });
        host.querySelector("[data-clear]").hidden=!query;
        const pick=host.querySelector("[data-kids]");pick.hidden=!kids;pick.value=kidsOnly;
        // the books whose title, author or cover needs looking at, whatever tab is open
        const look=host.querySelector("[data-attention]");
        look.textContent=TXT.attention+" ("+rows.filter(p=>Core.attention(p).length).length+")";
        look.setAttribute("aria-pressed",String(attentionOnly));
      }
      host.querySelector('[data-part="books"]').innerHTML=total+said+list+(one?"":pagerHtml(found));
      restore(kept);
      if(scrollUp){
        scrollUp=false;
        const top=host.querySelector(".rf-queue-title");if(top)top.scrollIntoView({block:"start"});
      }
    }
    async function load(reset){
      clearTimeout(timer);
      if(!host.isConnected)return;
      const mine=++seq;
      const r=await fetchRows();
      if(mine!==seq)return;
      if(r.error){drawSeq++;host.innerHTML='<p class="admin-status warn">'+esc(Core.dbErrorText(r.error))+'</p>';return}
      const next=rowsOf(r.data);
      if(!one)readingAuthors=(r.data||[]).filter(p=>!p.bookId).map(p=>String(p.author||"").trim()).filter(a=>a&&!NO_AUTHOR.includes(a));
      let said="";
      if(!one){
        const n=await A.rpc("reading_admin_notice");
        const cur=n.data&&typeof n.data==="object"?n.data:{active:false,body:""};
        said='<section class="rf-notice"><h3>'+esc(TXT.noticeTitle)+'</h3><label><input type="checkbox" data-notice="active"'+(cur.active?" checked":"")+'> '+esc(TXT.noticeOn)+'</label>'+
          '<textarea data-notice="body" maxlength="500" rows="2">'+esc(cur.body||"")+'</textarea>'+
          '<div class="rf-notice-save"><button type="button" class="admin-primary" data-notice="save">'+esc(TXT.noticeSave)+'</button><span class="admin-help" data-notice="status"></span></div></section>';
      }
      // which books are recommended; without an answer the switch is left out and the list works as before
      let marked=null;
      if(!one){
        const m=await A.rpc("reading_admin_recommended");
        if(!m.error)marked=new Set(Array.isArray(m.data)?m.data:[]);
      }
      // the kids switches, the same way
      const k=await A.rpc("reading_admin_kids");
      const flags=!k.error&&k.data&&Array.isArray(k.data.kids)?{kids:new Set(k.data.kids),recommended:new Set(k.data.recommended||[])}:null;
      const linked=next.filter(p=>p.bookId&&p.kind==="digital"),shop=await shopPictures(linked);
      linked.forEach(p=>{p.shopImage=String((shop[String(p.bookId)]||{}).image_url||"")});
      if(mine!==seq)return;
      rows=next;notice=said;recommended=marked;kids=flags;
      // a book just sent is shown where it stands in the list, even if a tab or a search would leave it out
      if(follow&&!one&&rows.some(p=>p.editionId===follow)){
        if(!matching().some(p=>p.editionId===follow)){tab="all";query="";kidsOnly="";attentionOnly=false;const box=host.querySelector("[data-search]");if(box)box.value=""}
        page=Math.floor(matching().findIndex(p=>p.editionId===follow)/PER_PAGE)+1;
        follow=null;
      }
      await draw(reset);
      if(mine===seq)schedule();
    }
    function pagerHtml(found){
      const pages=Math.ceil(found.length/PER_PAGE);
      if(pages<2)return "";
      const button=(n,label,now)=>'<button type="button" class="'+(now?"admin-primary":"admin-secondary")+'" data-page="'+n+'"'+(now?' aria-current="page"':"")+'>'+label+'</button>';
      return '<nav class="rf-pager" aria-label="'+esc(TXT.pages)+'">'+(page>1?button(page-1,TXT.prevPage):"")+
        Array.from({length:pages},(x,i)=>button(i+1,String(i+1),i+1===page)).join("")+(page<pages?button(page+1,TXT.nextPage):"")+'</nav>';
    }
    // a changed search or tab starts again at the first page
    function narrow(){page=1;message="";draw()}
    host.addEventListener("input",ev=>{
      const box=ev.target;if(!box||!box.hasAttribute||!box.hasAttribute("data-search"))return;
      host.querySelector("[data-clear]").hidden=!box.value;
      clearTimeout(typing);
      typing=setTimeout(()=>{if(box.value!==query){query=box.value;narrow()}},200);
    });
    host.addEventListener("change",ev=>{
      const pick=ev.target;if(!pick||!pick.hasAttribute||!pick.hasAttribute("data-kids"))return;
      kidsOnly=pick.value;narrow();
    });
    host.addEventListener("click",ev=>{
      const t=ev.target.closest&&ev.target.closest("[data-tab],[data-clear],[data-attention]");if(!t)return;
      if(t.hasAttribute("data-attention")){attentionOnly=!attentionOnly;narrow()}
      else if(t.hasAttribute("data-clear")){
        const box=host.querySelector("[data-search]");
        clearTimeout(typing);box.value="";query="";narrow();box.focus();
      }else if(t.getAttribute("data-tab")!==tab){tab=t.getAttribute("data-tab");narrow()}
    });
    // Stops a book that is waiting, being prepared or half sent. What customers see never changes.
    async function cancelRow(p){
      const v=p.version||{};
      if(v.status!=="uploading"){
        let r;try{r=await A.http.post("/api/reading/prepare/cancel/"+p.editionId)}catch(e){return Core.errorText("network")}
        if(r.status!==200)return Core.errorText(r.body&&r.body.error||"network");
        if(r.body&&r.body.state==="prepared"){message=TXT.tooLate;return null}
      }
      const left=await discardLeftover(p.editionId,false);
      handed.delete(p.editionId);
      message=left==="removed"?TXT.cancelledClean:(left==="kept"?TXT.cancelledKept:TXT.cancelled);
      return null;
    }
    host.addEventListener("click",ev=>{
      const z=ev.target.closest&&ev.target.closest('[data-zoom="row"]');if(!z)return;
      const img=z.querySelector("img");if(img)zoomCover(img.getAttribute("src"));
    });
    host.addEventListener("change",ev=>{
      const c=ev.target;if(!c||c.getAttribute("data-row")!=="confirm")return;
      const li=c.closest("li");if(li)li.querySelectorAll("[data-needs-confirm]").forEach(b=>{b.disabled=!c.checked});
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
      const turn=ev.target.closest&&ev.target.closest("[data-page]");
      if(turn){
        const n=Number(turn.getAttribute("data-page"));
        if(n!==page){page=n;scrollUp=true;message="";await draw()}
        return;
      }
      const b=ev.target.closest&&ev.target.closest("[data-row]");if(!b||b.disabled||b.tagName!=="BUTTON")return;
      const li=b.closest("li"),id=li.getAttribute("data-edition"),act=b.getAttribute("data-row");
      const p=rows.find(x=>x.editionId===id);if(!p)return;
      if(act==="view"){A.preview(b.getAttribute("data-v"));return}
      if(act==="link"||act==="unlink"){
        const L=root.KutadguReadingLink;
        if(await (act==="link"?L.openPicker(p):L.openUnlink(p))){message=act==="link"?L.TXT.linked:L.TXT.unlinked;await load(id)}
        return;
      }
      if(act==="edit"){
        if(!kids)return;
        b.disabled=true;
        let done=false;
        try{done=await editKids(p,{kids:kids.kids.has(id),recommended:kids.recommended.has(id)})}finally{b.disabled=false}
        if(done){message=done==="restored"?root.KutadguReadingEdit.TXT.restored:TXT.saved;await load(id)}
        return;
      }
      if(act==="notify"){b.disabled=true;try{await root.KutadguAdminCommunity.notifyNewBook(id)}finally{b.disabled=false}return}
      if(act==="publish"&&!window.confirm(p.audience==="preview"?OPS_TXT.publishConfirm:OPS_TXT.publishNewConfirm))return;
      if(act==="delete"){
        const L=root.KutadguReadingLink;
        let late=false;
        const gone=await L.openDelete(p,async()=>{
          const said=(await callAdminOps("delete",id))||null;
          // the book is gone even when a few files are left: the scheduled pass removes those
          if(said===OPS_TXT.codes.storage_cleanup_incomplete){late=true;return null}
          return said;
        });
        if(gone){handed.delete(id);message=late?OPS_TXT.deletedLater:OPS_TXT.deleted}
        await load(gone?undefined:id);
        return;
      }
      if(act==="editpages"||act==="newpdf"){const card=handed.get(id);handed.delete(id);if(card)card.reopen(act==="newpdf");load();return}
      if(act==="cancel"&&!(await askStop()))return;
      b.disabled=true;message="";
      let err=null;
      try{
        if(act==="cancel")err=await cancelRow(p);else
        if(act==="recommend"){
          const res=await A.rpc("reading_admin_recommend_set",{p_edition_id:id,p_on:b.getAttribute("aria-pressed")!=="true"});
          if(res.error)err=Core.dbErrorText(res.error);
        }else
        if(act==="lock"){
          const note=li.querySelector('[data-row="lock-note"]');
          const res=await A.rpc("reading_admin_lock",{p_edition_id:id,p_locked:b.getAttribute("data-locked")==="1",p_note:note?note.value:null});
          if(res.error)err=Core.dbErrorText(res.error);
        }else if(act==="show"){
          // restore only: the button is enabled after the rights tick when that record is still missing
          const res=await A.rpc("reading_admin_show",{p_edition_id:id,p_confirm:true});
          if(res.error)err=Core.dbErrorText(res.error);
        }else if(act==="hide"){
          const res=await A.rpc("reading_admin_hide",{p_edition_id:id});
          if(res.error)err=Core.dbErrorText(res.error);
        }else if(act==="publish"){
          err=(await publishVersion(id,b.getAttribute("data-v"),p.audience==="preview",p.permissionConfirmed))||null;
        }else if(act==="retry"){
          const rr=await A.rpc("reading_admin_retry_preparation",{p_version_id:b.getAttribute("data-v")});
          if(rr.error)err=Core.dbErrorText(rr.error);else await kick();
        }
      }finally{await load(id);if(err){const c=host.querySelector('li[data-edition="'+id+'"] .rf-chip');if(c){c.textContent=String(err).replace(/^!/,"");c.dataset.tone="warn"}}}
    });
    return {load:()=>load()};
  }

  // A book that is prepared and kept from customers («تەييار – خېرىدارلاردىن يوشۇرۇن») and whose «ئېلان قىلىش» can be pressed
  // as it stands. One whose rights are not confirmed yet needs its own tick first, so it is left to its own button.
  function readyHidden(p){
    const v=(p&&p.version)||{};
    return !!p&&p.audience==="preview"&&v.status==="prepared"&&!!v.verified&&p.permissionConfirmed===true&&Core.describe(p).state==="published";
  }
  // Publishes the books one after another, each exactly as its own button does. A book that was hidden, published or sent
  // anew since the question is passed over. onStep runs before each book. Resolves to the books that could not be done.
  async function publishBooks(books,onStep){
    const A=api(),failed=[];
    for(let i=0;i<books.length;i++){
      const p=books[i];onStep(i);
      let said="";
      try{
        const now=await A.rpc("reading_admin_progress",{p_edition_id:p.editionId});
        if(now.error)said=Core.dbErrorText(now.error);
        else if(readyHidden(now.data)&&now.data.version.id===p.version.id)said=await publishVersion(p.editionId,p.version.id,true,true);
      }catch(e){said=Core.errorText("network")}
      if(said)failed.push({title:p.title,why:String(said).replace(/^!/,"")});
    }
    return failed;
  }
  function askPublishAll(count){
    const title=TXT.publishAllAsk.replace("N",count),ui=root.KutadguAdminNew;
    if(ui&&ui.openDialog)return ui.openDialog({title,actions:[{label:OPS_TXT.publish,value:true,kind:"primary"},{label:TXT.cancel,value:false}],cancelValue:false});
    return Promise.resolve(root.confirm(title));
  }

  // A cover on its own, as large as the screen allows. Closed by the X, a tap on the dark ground, or Esc: nothing changes.
  function zoomCover(url,onClose){
    const src=/^(blob:|data:image\/)/.test(String(url||""))?String(url):safeImg(url),doc=root.document;
    if(!src||!doc||doc.querySelector(".rf-zoomview"))return;
    const back=doc.activeElement,view=doc.createElement("div");
    view.className="rf-zoomview";view.setAttribute("role","dialog");view.setAttribute("aria-modal","true");view.setAttribute("aria-label",TXT.zoom);view.dir="rtl";
    view.innerHTML='<button type="button" class="rf-zoomx" aria-label="'+esc(TXT.zoomClose)+'">\u00d7</button><img alt="" src="'+esc(src)+'">';
    const close=()=>{
      doc.removeEventListener("keydown",keys,true);view.remove();
      if(onClose)onClose();
      if(back&&back.isConnected&&back.focus)back.focus({preventScroll:true});
    };
    const keys=e=>{if(e.key==="Escape"){e.preventDefault();e.stopPropagation();close()}};
    view.addEventListener("click",e=>{if(e.target.tagName!=="IMG")close()});
    doc.addEventListener("keydown",keys,true);
    doc.body.appendChild(view);
    view.firstChild.focus();
  }

  root.KutadguReadingFlow={createFlow,createList,TXT,coverImg,showCovers:resolveCovers,zoomCover};
})(typeof self!=="undefined"?self:this);

(function(root){
  "use strict";
  // Reading admin, owner workflow in four steps: PDF, pages, details, send.
  //   * Title and author are suggested from the file; staff explicitly pick a matching store book, nothing is linked silently.
  //   * A prepared book stays hidden from customers until the owner presses «ئېلان قىلىش». A new reading book is prepared
  //     for the preview audience; for a book that is already public the old version stays as it is until the owner
  //     publishes the new one. The database enforces this, so closing the browser is safe. Publishing always names the
  //     version the owner was shown; «كۆرسىتىش» only brings back a hidden book as it was.
  //   * The rights confirmation is one checkbox inside the form. No holder / basis / evidence is invented.
  const Core=root.KutadguReadingAdminCore;
  const TXT={
    pdf:"PDF تاللاش",noFile:"ھۆججەت تاللانمىدى",title:"كىتاب نامى",author:"ئاپتورى",go:"يوللاش",cancel:"بىكار قىلىش",stopAsk:"راستتىنلا توختىتامسىز؟",stopYes:"ھەئە، توختىتىلسۇن",stopNo:"ياق، داۋاملاشسۇن",stopping:"توختىتىلىۋاتىدۇ…",cancelledClean:"بىكار قىلىندى. تىزىمدا قۇرۇق قۇر قالمىدى.",cancelledKept:"بىكار قىلىندى. تىزىمدىكى ئېلان قىلىنمىغان قۇرنى «ئۆچۈرۈش» بىلەن ئۆچۈرەلەيسىز.",retry:"قايتا سىناش",view:"كۆرۈش",
    matches:"دۇكاندا بار كىتابلار",pick:"تاللاش",change:"ئۆزگەرتىش",cover:"مۇقاۋا (ئىختىيارىي)",
    confirm:"بۇ كىتابنى ئەپتە ھەقسىز ئوقۇشقا ئېچىشقا رۇخسەت بار.",done:"ئوقۇشقا قوشۇلدى",cancelled:"بىكار قىلىندى — ئېلان قىلىنمايدۇ.",
    uploading:"يۈكلىنىۋاتىدۇ",preparing:"تەييارلىنىۋاتىدۇ… بۇ بىر نەچچە مىنۇت ئالىدۇ، بەتنى تاقىسىڭىزمۇ داۋاملىشىدۇ.",publishing:"ئېلان قىلىنىۋاتىدۇ…",
    dispatchOff:"تەييارلاش ئاپتوماتىك باشلانمىدى (تەڭشەلمىگەن). باشقۇرغۇچىغا ئېيتىڭ؛ يوللانغان PDF ساقلانغان.",
    queueNext:"كېيىنكى ھۆججەت:",queueDone:"ھەممە ھۆججەت يوللىنىپ بولدى.",
    lock:"قۇلۇپلاش",unlock:"قۇلۇپنى ئېچىش",lockNote:"قۇلۇپ ئىزاھى (ئىختىيارىي)",readers:"ئوقۇرمەن",locked:"قۇلۇپلانغان",
    noticeTitle:"ئوقۇش بۆلۈمىنىڭ ئۈستىدىكى ئۇقتۇرۇش",noticeOn:"ئۇقتۇرۇشنى كۆرسىتىش",noticeSave:"ساقلاش",noticeSaved:"ساقلاندى",noticeFail:"ساقلىيالمىدۇق. قايتا سىناڭ.",
    listTitle:"ھەقسىز ئوقۇشتىكى كىتابلار",hide:"يوشۇرۇش",show:"كۆرسىتىش",noQueue:"تېخى يوق.",
    steps:["PDF","بەتلەر","ئۇچۇرلار","يوللاش"],next:"كېيىنكى",back:"ئالدىنقى",another:"يېڭى كىتاب قوشۇش",
    pickHelp:"كىتابنىڭ PDF ھۆججىتىنى تاللاڭ. ئاندىن بەتلەرنى كۆرۈپ، كېرەكسىزلىرىنى ئۆچۈرىسىز.",
    autoFilled:"نامى ۋە ئاپتورى ھۆججەتتىن ئاپتوماتىك تولدۇرۇلدى. تەكشۈرۈپ، خاتا بولسا تۈزىتىڭ.",
    sendCount:"بەت يوللىنىدۇ",coverNow:"مۇقاۋا",bigFile:"ھۆججەت بەك چوڭ. يۈكلەش ئۇزۇن ۋاقىت ئالىدۇ؛ بۇ بەتنى ئوچۇق تۇتۇڭ.",
    keepOpen:"يۈكلەنگۈچە بۇ بەتنى تاقىماڭ.",
    hidden:"كىتاب تەييار. خېرىدارلار تېخى كۆرەلمەيدۇ. «ئېلان قىلىش» نى باسقاندىلا كۆرۈنىدۇ.",
    hiddenNew:"يېڭى نۇسخا تەييار، تېخى ئېلان قىلىنمىدى. خېرىدارلار ھازىرچە كونا نۇسخىنى كۆرۈۋاتىدۇ.",
    hiddenNewOff:"يېڭى نۇسخا تەييار، تېخى ئېلان قىلىنمىدى. بۇ كىتاب ھازىر يوشۇرۇن، خېرىدارلار كۆرەلمەيدۇ.",
    pagesDone:"بەت تەييار بولدى",saving:"بەتلەر تەييار، ساقلىنىۋاتىدۇ…",waiting:"نۆۋەت كۈتۈلۈۋاتىدۇ…",
    live:"كىتاب ئېلان قىلىندى. خېرىدارلار كۆرەلەيدۇ.",publishingNow:"ئېلان قىلىنىۋاتىدۇ…",
    held:"تەييارلىنىۋاتىدۇ… تۈگىگەندىن كېيىنمۇ خېرىدارلارغا كۆرۈنمەيدۇ. بەتنى تاقىسىڭىزمۇ داۋاملىشىدۇ.",
    checking:"ھۆججەت تەكشۈرۈلۈۋاتىدۇ…",resume:"داۋاملاشتۇرۇش",fresh:"يېڭىدىن باشلاش",
    resumeAsk:"بۇ كىتابنىڭ تاماملانمىغان بىر يۈكلىشى بار (PCT% يوللانغان). قالغان يېرىدىن داۋاملاشتۇرامسىز ياكى يېڭىدىن باشلامسىز؟",
    resumeOtherFile:"تاماملانمىغان بىر يۈكلەش بار، ئەمما ئۇ باشقا ھۆججەتكە تەۋە. يېڭىدىن باشلىسىڭىز كونا يۈكلەش تاشلىنىدۇ.",
    resumeSaved:"بۇ PDF نىڭ تاماملانمىغان بىر يۈكلىشى بار (PCT% يوللانغان)، ئەمما بەت ياكى مۇقاۋا تاللىشى ھازىرقىغا ئوخشىمايدۇ. «داۋاملاشتۇرۇش» ئالدىنقى تاللاشنى ئىشلىتىدۇ (NUM بەت ئۆچۈرۈلگەن). «يېڭىدىن باشلاش» ھازىرقى تاللاشنى ئىشلىتىدۇ ۋە كونا يۈكلەشنى تاشلايدۇ.",
    coverShop:"خېرىدارلار كۆرىدىغان مۇقاۋا: دۇكاندىكى كىتاب رەسىمى",coverLink:"خېرىدارلار كۆرىدىغان مۇقاۋا: سىز يازغان ئادرېستىكى رەسىم",
    coverOwn:"خېرىدارلار كۆرىدىغان مۇقاۋا: PDF نىڭ تاللانغان بېتى",useOwnCover:"بۇنىڭ ئورنىغا PDF نىڭ تاللانغان بېتىنى مۇقاۋا قىلىش",
    permanent:"«قايتا سىناش» پايدا قىلمايدۇ: بەت تاللاشنى ئۆزگەرتىڭ ياكى PDF نى قايتا يوللاڭ.",editPages:"بەت تاللاشنى ئۆزگەرتىش",newPdf:"PDF نى قايتا يوللاش",
    busyPreparing:"بۇ كىتابنىڭ بىر PDF ى تەييارلىنىۋاتىدۇ. ئۇ تۈگىگىچە ساقلاپ، ئاندىن قايتا سىناڭ.",
    chipHidden:"تەييار — خېرىدارلاردىن يوشۇرۇن",chipNew:"يېڭى نۇسخا تېخى ئېلان قىلىنمىدى"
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
    return '<form class="rf rf-wizard" novalidate data-step="1">'+
      '<ol class="rf-steps">'+TXT.steps.map((t,i)=>'<li data-rf-dot="'+(i+1)+'"><b>'+(i+1)+'</b><span>'+t+'</span></li>').join("")+'</ol>'+
      '<section data-rf="step1"><p class="rf-help">'+TXT.pickHelp+'</p>'+
      '<div class="rf-row"><label class="rf-file rf-drop"><input type="file" accept="application/pdf,.pdf" multiple data-rf="file" hidden><span>'+TXT.pdf+'</span></label>'+
      '<span class="rf-filename" data-rf="filename">'+TXT.noFile+'</span></div>'+
      '<div class="rf-actions"><button type="button" class="admin-secondary" data-rf="leave">'+TXT.cancel+'</button></div></section>'+
      '<section data-rf="step2" hidden><p class="rf-help" data-rf="bigfile" hidden>'+TXT.bigFile+'</p><div class="rp" data-rf="pages"></div>'+
      '<div class="rf-actions"><button type="button" class="admin-secondary" data-rf="back">'+TXT.back+'</button><button type="button" class="admin-primary" data-rf="next">'+TXT.next+'</button><button type="button" class="admin-secondary" data-rf="leave">'+TXT.cancel+'</button></div></section>'+
      '<section data-rf="step3" hidden>'+
      '<figure class="rf-coverpreview" data-rf="coverfig" hidden><img data-rf="coverimg" alt=""><figcaption data-rf="covercap">'+TXT.coverNow+'</figcaption></figure>'+
      '<label class="rf-confirm" data-rf="owncoverbox" hidden><input type="checkbox" data-rf="owncover"><span>'+TXT.useOwnCover+'</span></label>'+
      '<p class="rf-help" data-rf="autonote" hidden>'+TXT.autoFilled+'</p>'+
      '<div class="rf-row rf-grid"><label><span>'+TXT.title+'</span><input data-rf="title" maxlength="300" autocomplete="off"></label>'+
      '<label><span>'+TXT.author+'</span><input data-rf="author" maxlength="200" autocomplete="off"></label></div>'+
      '<div class="rf-matches" data-rf="matches" hidden><div class="rf-matches-title">'+TXT.matches+'</div><ul data-rf="matchlist"></ul></div>'+
      '<div class="rf-picked" data-rf="picked" hidden></div>'+
      '<div class="rf-cover" data-rf="coverbox"><input data-rf="cover" type="url" dir="ltr" placeholder="'+TXT.cover+' https://" aria-label="'+TXT.cover+'" maxlength="2000"></div>'+
      '<label class="rf-confirm" data-rf="confirmbox"><input type="checkbox" data-rf="confirm"><span>'+TXT.confirm+'</span></label>'+
      '<p class="rf-help" data-rf="summary"></p>'+
      '<div class="rf-actions"><button type="button" class="admin-secondary" data-rf="back">'+TXT.back+'</button><button type="submit" class="admin-primary" data-rf="go" disabled>'+TXT.go+'</button><button type="button" class="admin-secondary" data-rf="leave">'+TXT.cancel+'</button></div></section>'+
      '<div class="rf-status" data-rf="status" role="status" aria-live="polite" hidden><progress data-rf="bar" max="100" value="0" hidden></progress><span data-rf="text"></span> '+
      '<span class="rf-actions"><button type="button" class="admin-primary" data-rf="publish" hidden>'+OPS_TXT.publish+'</button>'+
      '<button type="button" class="admin-secondary" data-rf="view" hidden>'+TXT.view+'</button>'+
      '<button type="button" class="admin-primary" data-rf="resume" hidden>'+TXT.resume+'</button>'+
      '<button type="button" class="admin-secondary" data-rf="fresh" hidden>'+TXT.fresh+'</button>'+
      '<button type="button" class="admin-secondary" data-rf="retry" hidden>'+TXT.retry+'</button>'+
      '<button type="button" class="admin-primary" data-rf="editpages" hidden>'+TXT.editPages+'</button>'+
      '<button type="button" class="admin-secondary" data-rf="newpdf" hidden>'+TXT.newPdf+'</button>'+
      '<button type="button" class="admin-secondary" data-rf="cancel" hidden>'+TXT.cancel+'</button>'+
      '<button type="button" class="admin-secondary" data-rf="another" hidden>'+TXT.another+'</button></span></div>'+
      '</form>';
  }

  function createFlow(host,opts){
    const A=api();
    const q=sel=>host.querySelector('[data-rf="'+sel+'"]');
    // queue: PDFs chosen together after the current one; each is prepared in turn, with its own title, author and store book.
    const S={file:null,book:null,existing:null,seq:0,timer:null,ctl:null,editionId:null,versionId:null,ready:null,busy:false,confirmedAlready:false,lastKick:0,queue:[],queueTotal:0,queueDone:0,pages:null,pagesSeq:0,step:1,sent:false,hold:false,auto:{title:"",author:""},wake:null,uploading:false,uploadId:null,answer:null,runSeq:0,retryMode:"send",hash:null,coverSeq:0,reupload:false,resumeWith:"resume",running:null,orphan:null,stopping:false};
    host.innerHTML=formHtml();
    const form=host.querySelector("form");

    function setStatus(text,o){
      o=o||{};
      const box=q("status");box.hidden=!text&&!o.keep;q("text").textContent=text||"";
      box.dataset.tone=o.tone||"busy";
      const bar=q("bar");bar.hidden=o.pct==null;if(o.pct!=null)bar.value=o.pct;
      q("retry").hidden=!o.retry;q("view").hidden=!o.view;
      q("editpages").hidden=!o.editpages;q("newpdf").hidden=!o.newpdf;
      q("resume").hidden=!o.resume;q("fresh").hidden=!o.fresh;
      q("cancel").hidden=!o.cancel;q("publish").hidden=!o.publish;q("publish").disabled=false;q("another").hidden=!o.another;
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
    // Shows the cover customers will actually see: the shop picture or a typed link wins over the PDF page unless the owner
    // ticks the box.
    async function showDetails(){
      const fig=q("coverfig"),img=q("coverimg"),cap=q("covercap"),own=q("owncoverbox"),pages=S.pages,mine=++S.coverSeq;
      const count=pages?pages.pageCount-pages.excluded().length:0;
      q("summary").textContent=count?count+" "+TXT.sendCount:"";
      const other=safeImg(S.book?S.book.image_url:q("cover").value);
      const page=pages?pages.shownCover():null;
      own.hidden=!(other&&page);
      if(!page||(other&&!q("owncover").checked)){
        if(!other){fig.hidden=true;return}
        img.src=other;cap.textContent=S.book?TXT.coverShop:TXT.coverLink;fig.hidden=false;return;
      }
      try{
        const url=await pages.thumb(page);
        if(url&&S.pages===pages&&mine===S.coverSeq){img.src=url;cap.textContent=other?TXT.coverOwn:TXT.coverNow;fig.hidden=false}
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
      const pagesLeft=!S.pages||(S.pages.excluded().length<S.pages.pageCount&&!S.pages.tooLong());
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
      return {exclude:pages?pages.excluded():[],cover,ownCover:!q("owncoverbox").hidden&&q("owncover").checked};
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
      S.book=row;S.seq++;renderMatches([]);renderPicked();q("coverfig").hidden=true;q("autonote").hidden=true;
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
      stopPoll();
      S.book=null;S.existing=null;S.confirmedAlready=false;S.editionId=null;S.versionId=null;S.ready=null;S.sent=false;S.uploadId=null;S.hash=null;S.retryMode="send";S.hold=false;S.auto={title:"",author:""};
      q("title").value="";q("author").value="";q("cover").value="";q("confirm").checked=false;q("owncover").checked=false;q("owncoverbox").hidden=true;q("autonote").hidden=true;q("coverfig").hidden=true;
      renderPicked();renderMatches([]);
    }
    function loadNextFromQueue(){
      if(!S.queue.length||S.busy)return;
      clearBook();
      S.file=S.queue.shift();S.queueDone++;
      setStatus(TXT.queueNext+" "+S.queueDone+" / "+S.queueTotal+" · "+S.file.name,{tone:"idle",keep:true});
      showPages();
      go(2);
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
      if(r.error){S.retryMode="poll";setStatus(Core.errorText(r.error.code==="42501"?"forbidden":"network"),{tone:"warn",retry:true});return}
      const p=r.data,d=Core.describe(p);
      S.versionId=p.version?p.version.id:null;
      active.id=["working","publishing","failed"].includes(d.state)&&p.intent?S.editionId:null;
      const v=p.version,preview=p.audience==="preview";
      // prepared and hidden: a preview edition, or a new version of a public book whose old version is still the visible one
      const heldNew=!preview&&!!v&&!v.isPublished&&v.status==="prepared"&&(p.published||(S.sent&&d.state==="hidden"));
      if(d.state==="published"||heldNew||(d.state==="ready"&&!p.intent&&S.sent)){
        S.busy=false;refresh();A.afterChange();
        // what «publish» will publish: the version shown here, the one «view» opens
        S.ready=v&&v.status==="prepared"?{versionId:v.id,audience:p.audience,permissionConfirmed:!!p.permissionConfirmed}:null;
        if(d.state==="published"&&!preview){setStatus("✓ "+TXT.live,{tone:"ok",view:true,another:true})}
        else setStatus("✓ "+(heldNew?(p.status==="hidden"?TXT.hiddenNewOff:TXT.hiddenNew):TXT.hidden),{tone:"ok",view:!!v,publish:!!S.ready,another:true});
        if(S.queue.length)setTimeout(loadNextFromQueue,2500);
        return;
      }
      if(d.state==="failed"){
        S.busy=false;
        const failed=p.version||{};
        const mismatch=/does not match the chosen file/i.test(failed.error||"");
        // a permanent failure would only repeat: the owner changes the page choice or sends the PDF again
        const permanent=!mismatch&&(failed.retryable===false||failed.sourceKept===false);
        S.retryMode=mismatch?"send":"prepare";
        setStatus(Core.failureText(failed.error,permanent)+(permanent?" "+TXT.permanent:""),{tone:"warn",retry:!permanent,editpages:permanent&&!!S.file,newpdf:permanent,cancel:true,another:true});
        refresh();A.afterChange();return;
      }
      if(!p.intent&&!(S.hold&&d.state==="working")){S.busy=false;setStatus(TXT.cancelled,{tone:"idle",another:true});refresh();A.afterChange();return}
      let text=S.hold||preview?TXT.held:(d.state==="publishing"?TXT.publishing:TXT.preparing),pct=null;
      if(d.state==="working"){
        const j=await A.rpc("reading_admin_job_progress",{p_edition_id:S.editionId});
        const job=!j.error&&j.data?j.data:{};
        if(job.status==="queued")text=TXT.waiting+" "+text;
        else if(job.total){
          pct=Math.round(100*job.done/job.total);
          text=(job.done<job.total?job.done+" / "+job.total+" "+TXT.pagesDone:TXT.saving)+" — "+text;
        }
      }
      setStatus(text,{tone:"busy",cancel:true,pct});
      if(d.state==="working"&&p.version&&p.version.status!=="uploading"&&Date.now()-S.lastKick>60000)kick();
      S.timer=setTimeout(poll,4000);
    }
    // The file's identity, computed once per chosen file: it decides what may be resumed or reused.
    async function identity(signal){
      if(S.hash&&S.hash.file===S.file)return S.hash.id;
      const file=S.file;
      const id=await Core.fileIdentity(file,{signal,onProgress:pct=>setStatus(TXT.checking+" "+pct+"%",{pct,cancel:true})});
      S.hash={file,id};
      return id;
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
      S.busy=true;S.versionId=null;S.uploadId=null;S.retryMode="send";go(4);setStatus(TXT.checking,{pct:0,cancel:true});
      S.ctl=new AbortController();
      const signal=S.ctl.signal;
      try{
        const chosen=await choice();
        if(S.pages)await S.pages.release();   // the PDF worker's memory is not needed while uploading
        const fileId=await identity(signal);
        setStatus(TXT.uploading,{pct:0,cancel:true});
        const sub=await A.rpc("reading_admin_submit",{p_client_key:clientKey(),p_book_id:S.book?Number(S.book.id):null,p_title:q("title").value,p_author:q("author").value,
          p_cover_url:S.book?null:(q("cover").value.trim()||null),p_confirm:!!q("confirm").checked||S.confirmedAlready,p_publish_ready:false,p_edition_id:null});
        if(sub.error)throw Object.assign(new Error(sub.error.message),{userMessage:Core.dbErrorText(sub.error)});
        if(mine!==S.runSeq){S.orphan=sub.data.editionId;return}
        const p=sub.data;S.editionId=p.editionId;active.id=p.editionId;
        const v=p.version;
        // the same file with the same pages, already on the server: nothing has to be sent again
        const same=Core.sameUpload(v,fileId,chosen);
        // A public book keeps its current version whatever is uploaded: the database never gives it a publish intent.
        S.hold=p.audience==="public";S.sent=true;S.ready=null;
        if(same&&["uploaded","queued","preparing"].includes(v.status)){/* already uploaded earlier */}
        else if(same&&!S.hold&&v.status==="prepared"&&v.verified&&!v.isPublished){
          const fin=await A.rpc("reading_admin_submit",{p_client_key:null,p_book_id:null,p_title:null,p_author:null,p_cover_url:null,p_confirm:!!q("confirm").checked||S.confirmedAlready||p.permissionConfirmed,p_publish_ready:true,p_edition_id:p.editionId});
          if(fin.error)throw Object.assign(new Error(fin.error.message),{userMessage:Core.dbErrorText(fin.error)});
        }
        else if(same&&v.status==="prepared"&&v.verified){/* prepared earlier: it waits for «publish», or is already live */}
        else if(same&&v.status==="failed"&&v.retryable!==false&&v.sourceKept!==false&&!/does not match the chosen file/i.test(v.error||"")){
          const rr=await A.rpc("reading_admin_retry_preparation",{p_version_id:v.id});
          if(rr.error)throw Object.assign(new Error(rr.error.message),{userMessage:Core.dbErrorText(rr.error)});
          await kick();
        }
        else{
          await keepAwake(true);
          await Core.uploadPdf({editionId:p.editionId,file:S.file,fileId,selection:chosen,signal,decide:askResume,deps:{rpc:A.rpc,http:A.http},
            onSession:s=>{S.uploadId=s.uploadId},
            onProgress:pr=>{
              const pct=Math.round(100*pr.sent/pr.total);setStatus(TXT.uploading+" "+pct+"% · "+fmtBytes(pr.sent)+" / "+fmtBytes(pr.total)+" — "+TXT.keepOpen,{pct,cancel:true});
            }});
          S.uploadId=null;
          await keepAwake(false);
          const k=await kick();if(!k)setStatus(TXT.dispatchOff,{tone:"warn",cancel:true,keep:true});
        }
        if(signal.aborted||mine!==S.runSeq)return;
        S.ctl=null;
        await poll();
      }catch(err){
        if(mine!==S.runSeq)return;
        S.busy=false;S.ctl=null;S.answer=null;await keepAwake(false);
        if(err&&err.aborted){setStatus(TXT.cancelled,{tone:"idle",another:true})}
        else if(/unfinished version/i.test(err&&err.message||""))setStatus(TXT.busyPreparing,{tone:"warn",retry:true,another:true});
        else setStatus((err&&err.userMessage)||Core.errorText("network"),{tone:"warn",retry:true,cancel:true,another:true});
        refresh();
      }
    }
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
    async function publishNow(){
      const id=S.editionId,r=S.ready;if(!id||!r)return;
      const preview=r.audience==="preview";
      if(!root.confirm(preview?OPS_TXT.publishConfirm:OPS_TXT.publishNewConfirm))return;
      q("publish").disabled=true;setStatus(TXT.publishingNow,{tone:"busy"});
      const err=await publishVersion(id,r.versionId,preview,r.permissionConfirmed);
      A.afterChange();
      if(err&&err.charAt(0)!=="!")setStatus(err,{tone:"warn",publish:true,view:true,another:true});
      else setStatus("✓ "+TXT.live+(err?" "+err.slice(1):""),{tone:"ok",another:true});
    }
    // «بىكار قىلىش» before anything is sent: the chosen PDF is dropped and nothing is saved.
    function leave(){
      S.seq++;clearTimeout(tmr);S.hash=null;
      startOver();
      if(host.scrollIntoView)host.scrollIntoView({block:"start"});
    }
    function askStop(){
      const ui=root.KutadguAdminNew;
      if(ui&&ui.openDialog)return ui.openDialog({title:TXT.stopAsk,actions:[{label:TXT.stopYes,value:true,kind:"danger"},{label:TXT.stopNo,value:false,kind:"primary"}],cancelValue:false});
      return Promise.resolve(root.confirm(TXT.stopAsk));
    }
    // A cancelled upload leaves no empty line behind: a book that was never published and holds no finished upload is
    // deleted (the same delete as the button in the list). Anything else stays, with its «ئۆچۈرۈش» button.
    // Returns "removed", "kept" (an unpublished line stays) or "live" (the book customers see is unchanged).
    async function discardLeftover(editionId,keepUpload){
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
      const uploadId=S.uploading?S.uploadId:null,asked=!!S.answer,running=S.running;
      let editionId=S.editionId;
      S.runSeq++;
      if(S.ctl)S.ctl.abort();
      S.ctl=null;answer("cancel");
      stopPoll();
      S.queue=[];S.queueTotal=0;S.queueDone=0;S.uploadId=null;S.busy=true;refresh();
      go(4);setStatus(TXT.stopping,{tone:"busy"});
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
      if(left==="removed")S.editionId=null;
      active.id=null;S.busy=false;S.sent=false;
      setStatus(left==="removed"?TXT.cancelledClean:(left==="kept"?TXT.cancelledKept:TXT.cancelled),{tone:"idle",another:true});
      refresh();A.afterChange();
    }
    async function retry(){
      stopPoll();
      if(S.retryMode==="poll"&&S.editionId){setStatus(TXT.preparing,{tone:"busy",cancel:true});await poll()}
      else if(S.retryMode==="prepare"&&S.versionId&&S.editionId){
        S.busy=true;refresh();setStatus(TXT.preparing,{tone:"busy",cancel:true});
        const rr=await A.rpc("reading_admin_retry_preparation",{p_version_id:S.versionId});
        if(rr.error){S.busy=false;setStatus(Core.dbErrorText(rr.error),{tone:"warn",retry:true});refresh();return}
        await kick();await poll();
      }else if(S.file)S.running=run();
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
        if(S.file){go(2);return}
      }
      refresh();
    });
    form.addEventListener("click",ev=>{
      const b=ev.target.closest&&ev.target.closest("[data-rf]");if(!b)return;
      const act=b.getAttribute("data-rf");
      if(act==="pick"){const rows=q("matchlist").__rows||[];const row=rows.find(r=>String(r.id)===b.getAttribute("data-id"));if(row)pick(row)}
      else if(act==="unpick")unpick();
      else if(act==="cancel")cancel();
      else if(act==="leave")leave();
      else if(act==="retry")retry();
      else if(act==="resume")answer(S.resumeWith);
      else if(act==="editpages"){setStatus("");go(2)}
      else if(act==="newpdf"){setStatus("");S.reupload=true;q("file").value="";go(1)}
      else if(act==="fresh")answer("new");
      else if(act==="view"&&(S.ready||S.versionId))A.preview(S.ready?S.ready.versionId:S.versionId);
      else if(act==="next")go(3);
      else if(act==="back")go(S.step-1);
      else if(act==="publish")publishNow();
      else if(act==="another")startOver();
    });
    form.addEventListener("submit",ev=>{ev.preventDefault();if(S.step===3&&!q("go").disabled)S.running=run()});
    go(1);
    if(opts&&opts.book)pick(opts.book);
    return {state:S,destroy:function(){S.runSeq++;if(S.ctl)S.ctl.abort();stopPoll();clearTimeout(tmr);S.pagesSeq++;if(S.pages)S.pages.destroy();keepAwake(false)}};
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
    deleteConfirm:"\"TITLE\" ناملىق سىناق ئەسەرنى ئۆچۈرەمسىز؟ بۇنى ئەسلىگە قايتۇرغىلى بولمايدۇ.",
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
      storage_cleanup_incomplete:"ئەسەر ئۆچۈرۈلدى، ئەمما ھۆججەتلىرىنىڭ بىر قىسمى قېلىپ قالدى. «ئۆچۈرۈش» نى قايتا بېسىڭ.",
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
  function rowHtml(p){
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
    if(prepared)acts.push('<button type="button" class="admin-secondary" data-row="view" data-v="'+esc(v.id)+'">'+TXT.view+'</button>');
    if((canPublish||restore)&&!p.permissionConfirmed)acts.push('<label class="rf-confirm rf-inline"><input type="checkbox" data-row="confirm"><span>'+TXT.confirm+'</span></label>');
    if(canPublish)acts.push('<button type="button" class="admin-primary" data-row="publish" data-v="'+esc(v.id)+'"'+need+'>'+OPS_TXT.publish+'</button>');
    if(restore)acts.push('<button type="button" class="admin-secondary" data-row="show"'+need+'>'+TXT.show+'</button>');
    if(isPreview)acts.push('<button type="button" class="admin-danger" data-row="delete-preview">'+OPS_TXT.del+'</button>');
    if(visible)acts.push('<button type="button" class="admin-secondary" data-row="hide">'+TXT.hide+'</button>');
    const isLocked=p.locked===true;
    acts.push('<span class="rf-lockline"><input type="text" maxlength="200" data-row="lock-note" class="rf-lock-note" placeholder="'+TXT.lockNote+'" value="'+esc(p.lockedNote||"")+'">'+
      '<button type="button" class="admin-secondary" data-row="lock" data-locked="'+(isLocked?"0":"1")+'">'+(isLocked?TXT.unlock:TXT.lock)+'</button></span>');
    if(d.canRetry&&active.id!==p.editionId)acts.push('<button type="button" class="admin-secondary" data-row="retry" data-v="'+esc(v.id)+'">'+TXT.retry+'</button>');
    return '<li class="rf-item" data-edition="'+esc(p.editionId)+'" data-state="'+d.state+'">'+coverImg(p.cover,"rf-thumb")+
      '<span class="rf-item-text"><strong>'+esc(p.title)+'</strong><small>'+esc(p.author||"")+'</small>'+
      (d.state==="failed"&&v.status==="failed"&&!d.canRetry?'<small class="rf-failnote">'+esc(Core.failureText(v.error,true)+" "+TXT.newPdf+".")+'</small>':'')+'</span>'+
      '<span class="rf-item-chips"><span class="rf-chip" data-tone="'+(hiddenReady||newWaiting?"busy":d.tone)+'">'+esc(chip)+'</span>'+
      '<span class="rf-chip">'+esc(TXT.readers)+': '+(Number(p.totalReaders)||0)+'</span>'+
      (isLocked?'<span class="rf-chip" data-tone="warn">'+esc(TXT.locked)+'</span>':'')+
      (audience?'<span class="rf-chip rf-audience" data-audience="'+audience+'">'+esc(AUDIENCE_LABELS[visible?"public":"preview"])+'</span>':'')+
      '</span><span class="rf-item-actions">'+acts.join("")+'</span></li>';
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
      if(r.error){host.innerHTML='<p class="admin-status warn">'+esc(Core.dbErrorText(r.error))+'</p>';return}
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
      const b=ev.target.closest&&ev.target.closest("[data-row]");if(!b||b.disabled||b.tagName!=="BUTTON")return;
      const li=b.closest("li"),id=li.getAttribute("data-edition"),act=b.getAttribute("data-row");
      const p=rows.find(x=>x.editionId===id);if(!p)return;
      if(act==="view"){A.preview(b.getAttribute("data-v"));return}
      if(act==="publish"&&!window.confirm(p.audience==="preview"?OPS_TXT.publishConfirm:OPS_TXT.publishNewConfirm))return;
      if(act==="delete-preview"&&!window.confirm(OPS_TXT.deleteConfirm.replace("TITLE",p.title||"")))return;
      b.disabled=true;
      let err=null;
      try{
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
        }else if(act==="delete-preview"){
          err=(await callAdminOps("delete",id))||null;
        }else if(act==="retry"){
          const rr=await A.rpc("reading_admin_retry_preparation",{p_version_id:b.getAttribute("data-v")});
          if(rr.error)err=Core.dbErrorText(rr.error);else{try{await A.http.post("/api/reading/prepare")}catch(e){/* the queue is durable */}}
        }
      }finally{await load();if(err){const c=host.querySelector('li[data-edition="'+id+'"] .rf-chip');if(c){c.textContent=String(err).replace(/^!/,"");c.dataset.tone="warn"}}}
    });
    return {load};
  }

  root.KutadguReadingFlow={createFlow,createList,TXT,_active:active};
})(typeof self!=="undefined"?self:this);

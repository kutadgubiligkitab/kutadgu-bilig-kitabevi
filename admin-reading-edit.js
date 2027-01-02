(function(root,factory){
  "use strict";
  const api=factory(root);
  if(typeof module==="object"&&module.exports)module.exports=api;
  else root.KutadguReadingEdit=api;
})(typeof self!=="undefined"?self:this,function(root){
  "use strict";
  // The details part of a reading book's «تەھرىرلەش» window (Stage 202). A book that is not linked to a shop book: its
  // title, author and cover can be changed, and the last change taken back. A linked book: they are only shown, because
  // they are changed on the shop's edit page. Nothing is uploaded or saved before the window's «ساقلاش».
  const TXT={title:"كىتاب نامى",author:"ئاپتورى",linkedNote:"بۇ كىتاب دۇكاندىكى كىتابقا ئۇلانغان. نامى ۋە ئاپتورىنى دۇكاندىكى كىتابنى تەھرىرلەش بېتىدە ئۆزگەرتىڭ.",currentCover:"ھازىرقى مۇقاۋا",newCover:"يېڭى مۇقاۋا",
    chooseImage:"رەسىم تاللاش",pickPage:"PDF بېتىدىن تاللاش",pdfCover:"PDF مۇقاۋىسى",prevPage:"ئالدىنقى بەت",nextPage:"كېيىنكى بەت",page:"بەت",
    cancel:"بىكار قىلىش",previous:"ئالدىنقى",restore:"ئەسلىگە قايتۇرۇش",restored:"ئەسلىگە قايتۇرۇلدى.",
    badType:"پەقەت JPEG / PNG / WebP رەسىم قوبۇل قىلىنىدۇ. SVG يوق.",tooBig:"رەسىم بەك چوڭ، 10 MB دىن ئاشمىسۇن.",uploadFailed:"مۇقاۋا يوللانمىدى. قايتا سىناڭ.",titleRequired:"كىتاب نامىنى يېزىڭ.",
    pageFailed:"بۇ بەتنى ئاچالمىدۇق. بەتنى يېڭىلاپ، قايتا سىناڭ.",
    stale:"ئەسەرنىڭ ھالىتى ئۆزگەرگەن. بەتنى يېڭىلاپ، قايتا سىناڭ."};
  const TYPES=["image/jpeg","image/png","image/webp"],MAX_BYTES=10*1024*1024;
  const api=()=>root.KutadguAdminReading&&root.KutadguAdminReading._api;

  async function token(){const s=await api().db.auth.getSession();return (s&&s.data&&s.data.session&&s.data.session.access_token)||""}
  const errorText=error=>/state_changed/.test(String(error&&error.message||""))?TXT.stale:root.KutadguReadingAdminCore.dbErrorText(error);

  // What the window shows; null when it cannot be read, and then the window keeps to its switches.
  async function read(p){
    try{
      const r=await api().rpc("reading_admin_details",{p_edition_id:p.editionId});
      return r.error||!r.data||typeof r.data!=="object"?null:r.data;
    }catch(e){return null}
  }

  function el(tag,cls,text){const node=root.document.createElement(tag);if(cls)node.className=cls;if(text!=null)node.textContent=text;return node}
  function button(cls,name,text){const b=el("button","re-btn "+cls,text);b.type="button";b.dataset.re=name;return b}

  // Fills ctl.body. deps: coverImg(list, class), suggestAuthors(input).
  // Returns {save, gate, restored}: save({kids, recommended}) resolves to {error, done}. done: the two children's switches
  // were saved in the same transaction as the details, so they must not be sent again.
  function build(ctl,p,details,deps){
    const doc=root.document,linked=!!details.linked,part={restored:false};
    const box=el("div","re");
    const covers=el("div","re-covers");
    const figure=(cls,caption)=>{const f=el("figure","re-figure "+cls),pic=el("span","re-pic");f.appendChild(pic);f.appendChild(el("figcaption","",caption));covers.appendChild(f);return {f,pic}};
    const now=figure("re-now",TXT.currentCover);
    now.pic.innerHTML=deps.coverImg(p.covers||p.cover,"re-cover");
    box.appendChild(covers);
    const line=(label,name,max,value)=>{
      const wrap=el("div","re-field"),lab=el("label","",label),input=el("input");
      input.type="text";input.maxLength=max;input.id="re-"+name;input.dataset.re=name;input.dir="rtl";input.value=value||"";
      lab.htmlFor=input.id;wrap.appendChild(lab);wrap.appendChild(input);box.appendChild(wrap);
      return input;
    };

    if(linked){
      const shop=details.shop||{};
      line(TXT.title,"title",300,shop.title||p.title).readOnly=true;
      line(TXT.author,"author",200,shop.title?shop.author:p.author).readOnly=true;
      box.appendChild(el("p","re-note",TXT.linkedNote));
      ctl.body.appendChild(box);
      part.gate=()=>ctl.ready(true);
      part.save=async()=>({error:null,done:false});
      return part;
    }

    // ------------------------------------------------------------------ a new cover, chosen but not yet stored
    const next=figure("re-next",TXT.newCover);next.f.hidden=true;
    const drop=button("re-drop","drop",TXT.cancel);next.f.appendChild(drop);
    const source=details.source||null;
    let choice=null,shown="",pages=null,at=0,ask=0;
    const release=()=>{if(shown){root.URL.revokeObjectURL(shown);shown=""}};
    let title=null;
    // «ساقلاش» waits for a title and, when a new cover is chosen, for its picture to be on screen.
    part.gate=()=>ctl.ready(!!title&&!!title.value.trim()&&(!choice||choice.ready));
    // Puts the chosen picture on screen. Resolves true only once the browser has really decoded it.
    const preview=blob=>new Promise(resolve=>{
      release();next.pic.textContent="";
      shown=root.URL.createObjectURL(blob);
      const img=el("img","re-cover");img.alt="";
      img.onload=()=>resolve(img.naturalWidth>0);
      img.onerror=()=>resolve(false);
      img.src=shown;next.pic.appendChild(img);
    });
    // While a picture is being stored or saved nothing can be chosen, so what is saved is what was on screen.
    const freeze=on=>box.querySelectorAll("button,input").forEach(n=>{n.disabled=on});
    const clear=()=>{choice=null;ask++;release();next.pic.textContent="";next.f.hidden=true;stepper.hidden=true;file.value="";ctl.status("");part.gate()};

    const choose=el("div","re-choose");
    const pickFile=button("","file",TXT.chooseImage),pickPage=button("","pdf",TXT.pickPage);
    const file=el("input");file.type="file";file.accept=TYPES.join(",");file.hidden=true;file.dataset.re="input";
    pickPage.hidden=!source;
    choose.appendChild(pickFile);choose.appendChild(pickPage);choose.appendChild(file);
    box.appendChild(choose);
    const stepper=el("div","re-pages");stepper.hidden=true;
    const prev=button("re-step","prev","\u2039"),nextPage=button("re-step","next","\u203a"),where=el("span","re-at");
    prev.setAttribute("aria-label",TXT.prevPage);nextPage.setAttribute("aria-label",TXT.nextPage);
    const own=button("","pdfcover",TXT.pdfCover);own.hidden=!(source&&source.hasCover);
    stepper.appendChild(prev);stepper.appendChild(where);stepper.appendChild(nextPage);stepper.appendChild(own);
    box.appendChild(stepper);

    pickFile.addEventListener("click",()=>file.click());
    file.addEventListener("change",()=>{
      const f=file.files&&file.files[0];if(!f)return;
      if(TYPES.indexOf(f.type)===-1){clear();ctl.status(TXT.badType);return}
      if(f.size>MAX_BYTES){clear();ctl.status(TXT.tooBig);return}
      const mine=++ask;stepper.hidden=true;ctl.status("");
      const picked=choice={type:f.type,body:f,url:"",ready:false};next.f.hidden=false;part.gate();
      preview(f).then(ok=>{
        if(mine!==ask)return;
        if(!ok){clear();ctl.status(TXT.badType);return}
        picked.ready=true;part.gate();
      });
    });

    // The pictures of the PDF are private: the server reads the one of the named version, for the preview here and again for
    // the save, so that what is shown is what becomes the cover.
    const sendCover=async(type,body)=>root.fetch("/api/reading/admin/cover/"+p.editionId,{method:"POST",
      headers:{Authorization:"Bearer "+await token(),"Content-Type":type},body});
    async function showPage(page){
      const mine=++ask,asked={versionId:source.versionId,page:page?page.id:null};
      const picked=choice={type:"application/json",body:JSON.stringify(asked),url:"",ready:false};
      next.f.hidden=false;next.pic.textContent="";release();ctl.status("");part.gate();
      where.textContent=page?(at+1)+" / "+pages.length+" "+TXT.page:TXT.pdfCover;
      own.setAttribute("aria-pressed",String(!page));
      let blob=null;
      try{
        const res=await sendCover("application/json",JSON.stringify(Object.assign({preview:true},asked)));
        blob=res.ok?await res.blob():null;
      }catch(e){blob=null}
      if(mine!==ask)return;
      const ok=!!blob&&await preview(blob);
      if(mine!==ask)return;
      if(!ok){release();next.pic.textContent="";ctl.status(TXT.pageFailed);return}
      picked.ready=true;part.gate();
    }
    pickPage.addEventListener("click",async()=>{
      file.value="";stepper.hidden=false;ctl.status("");
      if(!pages){
        const r=await api().rpc("reading_admin_preview_manifest",{p_version_id:source.versionId});
        if(r.error||!r.data||!(r.data.pages||[]).length){stepper.hidden=true;ctl.status(errorText(r.error));return}
        pages=r.data.pages;
      }
      await showPage(pages[at]);
    });
    const step=d=>{if(!pages)return;const to=Math.min(pages.length-1,Math.max(0,at+d));at=to;showPage(pages[to])};
    prev.addEventListener("click",()=>step(-1));
    nextPage.addEventListener("click",()=>step(1));
    own.addEventListener("click",()=>showPage(null));
    drop.addEventListener("click",clear);

    // ------------------------------------------------------------------ title and author
    title=line(TXT.title,"title",300,details.title);
    const author=line(TXT.author,"author",200,details.author);
    if(deps.suggestAuthors)deps.suggestAuthors(author);

    // ------------------------------------------------------------------ the previous version
    const was=details.previous;
    if(was){
      const row=el("div","re-previous"),text=el("span","re-was");
      text.appendChild(el("small","",TXT.previous));
      text.appendChild(el("span","",[was.title,was.author].filter(Boolean).join(" — ")));
      if(was.cover!==details.cover&&was.cover){const pic=el("span","re-was-pic");pic.innerHTML=deps.coverImg(was.cover,"rl-cover");row.appendChild(pic)}
      row.appendChild(text);
      const back=button("","restore",TXT.restore);
      row.appendChild(back);box.appendChild(row);
      back.addEventListener("click",async()=>{
        if(ctl.busy)return;
        freeze(true);ctl.ready(false);ctl.status("");
        let error=null;
        try{error=(await api().rpc("reading_admin_restore_details",{p_edition_id:p.editionId,p_event_id:was.eventId})).error}catch(e){error=e}
        if(!ctl.open)return;
        if(error){freeze(false);part.gate();ctl.status(errorText(error));return}
        part.restored=true;release();ctl.close(false);
      });
    }

    ctl.body.appendChild(box);
    title.addEventListener("input",()=>{part.gate();ctl.status(title.value.trim()?"":TXT.titleRequired)});
    // The database rules this window relies on come with Stage 205. Until they are in, nothing here can be changed or
    // restored, and «ساقلاش» saves the two switches alone.
    if(details.stage205!==true){
      freeze(true);
      ctl.status(root.KutadguReadingAdminCore.dbErrorText({code:"55006"}));
      part.gate=()=>ctl.ready(true);
      part.save=async()=>({error:null,done:false});
      return part;
    }

    // The picture is stored only now; a second try after a failed save uses the one already stored.
    async function store(picked){
      if(picked.url)return null;
      let res=null,body=null;
      try{
        res=await sendCover(picked.type,picked.body);
        body=await res.json();
      }catch(e){body=null}
      if(res&&res.ok&&body&&body.url){picked.url=body.url;return null}
      if(res&&res.status===413)return TXT.tooBig;
      if(res&&res.status===415)return TXT.badType;
      return TXT.uploadFailed;
    }
    const saveAll=async(switches,picked)=>{
      const stop=error=>({error,done:false});
      const t=title.value.trim(),a=author.value.trim();
      if(!t)return stop(TXT.titleRequired);
      if(picked&&!picked.ready)return stop(TXT.pageFailed);
      if(picked){const error=await store(picked);if(error)return stop(error)}
      if(!picked&&t===String(details.title||"")&&a===String(details.author||""))return stop(null);
      const r=await api().rpc("reading_admin_save_details",{p_edition_id:p.editionId,p_title:t,p_author:a,p_cover_url:picked?picked.url:null,
        p_seen:{title:details.title,author:details.author,cover:details.cover,own:details.own||[]},
        p_kids:!!switches.kids,p_recommended:!!switches.recommended});
      if(!r.error)return {error:null,done:true};
      // the stored picture was removed as unused (left open too long): the next press stores it again
      if(/cover_not_stored/.test(String(r.error.message||""))){picked.url="";return stop(TXT.uploadFailed)}
      return stop(errorText(r.error));
    };
    part.save=async switches=>{
      freeze(true);
      try{return await saveAll(switches,choice)}finally{freeze(false)}
    };
    return part;
  }

  return {TXT,MAX_BYTES,read,build};
});

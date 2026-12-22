(function(root,factory){
  "use strict";
  const api=factory(root);
  if(typeof module==="object"&&module.exports)module.exports=api;
  else root.KutadguReadingPages=api;
})(typeof self!=="undefined"?self:this,function(root){
  "use strict";
  // Page thumbnails of a PDF before upload: the owner leaves pages out and picks the cover page. The PDF itself is never
  // changed or rewritten; only the page numbers to leave out are sent, and the preparation runner skips them.
  // Memory (iPhone Safari): the file is read in pieces (never whole), one page is drawn at a time, only thumbnails near the
  // screen are drawn and only a bounded number are kept, the blank scan keeps no images, and the PDF worker is let go
  // before the upload starts (it reopens by itself if the owner comes back to the pages).
  const PDFJS="/vendor/pdfjs/";
  const THUMB_WIDTH=200,BIG_WIDTH=900,MAX_PAGES=5000;
  const CACHE_LIMIT=48,MAX_CANVAS_PIXELS=2000000,RECYCLE_EVERY=100;
  const TXT={
    opening:"PDF ئېچىلىۋاتىدۇ…",openFailed:"بۇ PDF نى ئاچالمىدۇق. ھۆججەت بۇزۇلغان ياكى مەخپىي نومۇرلۇق بولۇشى مۇمكىن. باشقا PDF تاللاڭ.",
    hint:"كېرەكسىز بەتنىڭ ئاستىدىكى «ئۆچۈرۈش» نى بېسىڭ. ئەسلى ھۆججىتىڭىز ئۆزگەرمەيدۇ. رەسىمنى بېسىپ چوڭايتىپ كۆرەلەيسىز.",
    blankBtn:"بوش بەتلەرنى ئىزدەش",blankWork:"بوش بەتلەر ئىزدىلىۋاتىدۇ، تۈگىگۈچە كۈتۈڭ",blankNone:"بوش بەت تېپىلمىدى.",
    blankFound:"بەت بوش بولۇشى مۇمكىن. ھېچقايسىسى تېخى ئۆچۈرۈلمىدى: كۆرۈپ چىقىپ قارار قىلىڭ.",blankFailed:"بوش بەتلەرنى ئىزدەش توختاپ قالدى. قايتا بېسىڭ.",
    suspect:"بوش بولۇشى مۇمكىن",removeAll:"ھەممىسىنى ئۆچۈرۈش",reviewDone:"تەكشۈرۈپ بولدۇم",
    coverGone:"مۇقاۋا قىلىنغان بەت ئۆچۈرۈلدى. مۇقاۋا قالغان بىرىنچى بەتكە يۆتكەلدى؛ خالىسىڭىز باشقا بەتنى تاللاڭ.",
    range:"بەت نومۇرى (مەسىلەن 1-3, 8)",rangeBtn:"ئۆچۈرۈش",rangeBad:"بەت نومۇرى توغرا ئەمەس.",restoreAll:"ھەممىنى ئەسلىگە قايتۇرۇش",
    del:"ئۆچۈرۈش",undo:"ئەسلىگە",cover:"مۇقاۋا",setCover:"مۇقاۋا قىلىش",removed:"ئۆچۈرۈلىدۇ",page:"-بەت",close:"تاقاش",
    kept:"بەت قالىدۇ",gone:"بەت ئۆچۈرۈلىدۇ",none:"ھېچ بولمىغاندا بىر بەت قېلىشى كېرەك.",
    tooLong:"بەت سانى بەك كۆپ: ئەڭ كۆپ 5000 بەت. كىتابنى ئىككى قىسىمغا بۆلۈپ يۈكلەڭ."
  };

  // "1-3, 8" -> [1,2,3,8] within 1..max; null when the text is not a page list. Arabic-Indic digits and ، are accepted.
  function parseRange(text,max){
    const t=String(text||"").replace(/[٠-٩]/g,d=>d.charCodeAt(0)-0x660).replace(/[۰-۹]/g,d=>d.charCodeAt(0)-0x6f0)
      .replace(/[،;]/g,",").replace(/[–—]/g,"-").trim();
    if(!t)return null;
    const out=new Set();
    for(const part of t.split(",")){
      if(!part.trim())continue;
      const m=/^\s*(\d+)\s*(?:-\s*(\d+)\s*)?$/.exec(part);
      if(!m)return null;
      let a=Number(m[1]),b=m[2]?Number(m[2]):a;
      if(a>b){const s=a;a=b;b=s}
      if(a<1||b>max)return null;
      for(let n=a;n<=b;n++)out.add(n);
    }
    return out.size?Array.from(out).sort((x,y)=>x-y):null;
  }
  // A page is blank when almost no pixel is clearly darker than paper. A 4% border (scan shadows) is ignored.
  function isBlankPixels(data,width,height){
    let dark=0,total=0;
    const x0=Math.floor(width*0.04),x1=Math.ceil(width*0.96),y0=Math.floor(height*0.04),y1=Math.ceil(height*0.96);
    for(let y=y0;y<y1;y++)for(let x=x0;x<x1;x++){
      const i=(y*width+x)*4;total++;
      if((data[i]*299+data[i+1]*587+data[i+2]*114)/1000<160)dark++;
    }
    return total>0&&dark/total<0.0008;
  }

  // ------------------------------------------------------------------ title and author suggestions
  const JUNK=/^(scan(ned)?( ?(image|copy|document))?|img|image|document|doc|untitled|new|book|file|kitap|kitab|microsoft( word)?|unknown|user|admin(istrator)?|owner|pc|hp|lenovo|asus|acer|windows|office|author)[\s\d()._-]*$/i;
  // Returns "" for text that is not worth suggesting: empty, a placeholder, only digits/ids, or wrongly encoded.
  function cleanText(value,max){
    let t=String(value==null?"":value);
    try{t=t.normalize("NFKC")}catch(e){}
    t=t.replace(/[\u200e\u200f\u202a-\u202e]/g,"").replace(/\s+/g," ").trim();
    if(t.length<2||t.length>(max||300))return "";
    if(/[\u0000-\u001f\ufffd]|[\u00c2-\u00df][\u0080-\u00bf]|[\u00c0-\u00ff]{3}/.test(t))return "";
    if(JUNK.test(t)||/^[\d\s._()-]+$/.test(t)||/^[0-9a-f-]{16,}$/i.test(t)||/\.(docx?|indd|pdf|pages|cdr)$/i.test(t))return "";
    return t;
  }
  function titleFromFileName(name){
    return cleanText(String(name||"").replace(/\.pdf$/i,"").replace(/_+/g," ").replace(/\s*\(\d+\)$/,"").replace(/(\S)-(?=\S)/g,"$1 "));
  }
  // The biggest line of text on the first pages. Arabic-script text often comes out of a PDF out of order, so it is not used.
  async function headline(doc,pages){
    for(const n of pages){
      const page=await doc.getPage(n),content=await page.getTextContent();
      const lines=new Map();
      content.items.forEach(item=>{
        if(!item.str||!item.str.trim())return;
        const y=Math.round(item.transform[5]),size=Math.round(Math.abs(item.transform[3]));
        const line=lines.get(y)||{size:0,text:""};
        line.size=Math.max(line.size,size);line.text+=(line.text?" ":"")+item.str.trim();lines.set(y,line);
      });
      page.cleanup();
      const best=Array.from(lines.values()).sort((a,b)=>b.size-a.size)[0];
      const text=best?cleanText(best.text,120):"";
      if(text&&text.length>=3&&!/[\u0600-\u06ff]/.test(text))return text;
    }
    return "";
  }
  /** {title, author} guessed from the file name, the PDF's own metadata and the first pages' text. Either may be "". */
  async function suggest(doc,fileName){
    let title=titleFromFileName(fileName),author="",meta={};
    if(doc){
      try{meta=(await doc.getMetadata()).info||{}}catch(e){}
      author=cleanText(meta.Author,200);
      if(!title)title=cleanText(meta.Title);
      if(!title){try{title=await headline(doc,[1,2,3].filter(n=>n<=doc.numPages))}catch(e){}}
    }
    return {title,author};
  }

  let libPromise=null;
  function loadLib(){
    if(!libPromise)libPromise=import(PDFJS+"pdf.min.mjs").then(lib=>{lib.GlobalWorkerOptions.workerSrc=PDFJS+"pdf.worker.min.mjs";return lib});
    return libPromise;
  }
  async function openDocument(file){
    const lib=await loadLib();
    class FileRange extends lib.PDFDataRangeTransport{
      requestDataRange(begin,end){file.slice(begin,end).arrayBuffer().then(b=>this.onDataRange(begin,new Uint8Array(b)))}
    }
    const task=lib.getDocument({range:new FileRange(file.size,null),length:file.size,disableAutoFetch:true,disableStream:true,rangeChunkSize:1<<20,
      isEvalSupported:false,cMapUrl:PDFJS+"cmaps/",cMapPacked:true,standardFontDataUrl:PDFJS+"standard_fonts/"});
    return task.promise;
  }

  /**
   * Shows the grid in `host`. opts: file, onChange(). Resolves to the chooser:
   *   pageCount, excluded(), coverPage() (the owner's pick or null), shownCover() (page that will be the cover),
   *   resolveCover() -> Promise<page|null> (the same, after looking at as many pages as it takes to know it),
   *   thumb(n) -> Promise<url>, busy() (a blank scan is running), release() (frees the PDF until needed again), doc, destroy()
   */
  async function open(host,opts){
    const file=opts.file,onChange=opts.onChange||function(){};
    host.innerHTML='<p class="rp-wait" role="status">'+TXT.opening+'</p>';
    let pdf;
    try{pdf=await openDocument(file)}catch(e){host.innerHTML='<p class="rp-wait" role="alert">'+TXT.openFailed+'</p>';throw e}
    const total=pdf.numPages,gone=new Set(),cache=new Map(),blank=new Map(),visible=new Set(),suspects=new Set();
    let coverPick=null,dead=false,chain=Promise.resolve(),observer=null,scanning=false;

    // one drawing at a time: parallel renders of large scans run a phone out of memory
    function queued(job){const next=chain.then(()=>dead?null:job());chain=next.catch(()=>{});return next}
    async function doc(){if(!pdf)pdf=await openDocument(file);return pdf}
    function drop(){const d=pdf;pdf=null;if(d){try{d.destroy()}catch(e){}}}
    // Draws page n about `width` pixels wide (never larger than the canvas limit) and hands the canvas to `use`.
    async function render(n,width,use){
      const page=await (await doc()).getPage(n);
      const base=page.getViewport({scale:1});
      const scale=Math.min(width/base.width,Math.sqrt(MAX_CANVAS_PIXELS/(base.width*base.height)));
      const viewport=page.getViewport({scale});
      const canvas=document.createElement("canvas");
      canvas.width=Math.max(1,Math.round(viewport.width));canvas.height=Math.max(1,Math.round(viewport.height));
      try{
        const ctx=canvas.getContext("2d",{willReadFrequently:width===THUMB_WIDTH});
        ctx.fillStyle="#fff";ctx.fillRect(0,0,canvas.width,canvas.height);
        await page.render({canvasContext:ctx,viewport}).promise;
        if(width===THUMB_WIDTH)blank.set(n,isBlankPixels(ctx.getImageData(0,0,canvas.width,canvas.height).data,canvas.width,canvas.height));
        return await use(canvas);
      }finally{
        canvas.width=canvas.height=0;   // Safari keeps canvas memory until the size is cleared
        page.cleanup();
      }
    }
    const picture=(n,width)=>render(n,width,canvas=>new Promise(res=>canvas.toBlob(blob=>res(blob?URL.createObjectURL(blob):null),"image/jpeg",0.8)));
    const imgOf=n=>host.querySelector('[data-rp-page="'+n+'"] img');
    function forget(n){
      const entry=cache.get(n);if(!entry)return;
      cache.delete(n);
      const img=imgOf(n);if(img){img.removeAttribute("src");img.hidden=true}
      if(entry.url)URL.revokeObjectURL(entry.url);
    }
    // keep a bounded number of thumbnails: the oldest ones that are not on the screen go first (never the cover)
    function trim(){
      const cover=shownCover();
      for(const [n,entry] of cache){
        if(cache.size<=CACHE_LIMIT)break;
        if(entry.url&&!visible.has(n)&&n!==cover)forget(n);
      }
    }
    // The thumbnail of page n. With `ifVisible`, a page that has been scrolled past before its turn is not drawn.
    function thumb(n,ifVisible){
      const have=cache.get(n);
      if(have){cache.delete(n);cache.set(n,have);return have.promise}
      const entry={url:null,promise:null};
      cache.set(n,entry);
      entry.promise=queued(()=>ifVisible&&!visible.has(n)?null:picture(n,THUMB_WIDTH)).then(url=>{
        if(!url){if(cache.get(n)===entry)cache.delete(n);return null}
        if(cache.get(n)!==entry){URL.revokeObjectURL(url);return null}
        entry.url=url;
        const img=imgOf(n);
        if(img){img.src=url;img.hidden=false}
        trim();
        return url;
      });
      entry.promise.catch(()=>{if(cache.get(n)===entry)cache.delete(n)});
      return entry.promise;
    }
    // Is page n blank? Looks at it without keeping an image.
    async function look(n){
      if(!blank.has(n))await queued(()=>render(n,THUMB_WIDTH,()=>null));
      return blank.get(n)===true;
    }
    // Lets the PDF and its worker go (after whatever is being drawn now). They reopen when a page is needed again.
    function release(){
      return queued(()=>{
        const cover=shownCover();
        Array.from(cache.keys()).forEach(n=>{if(n!==cover&&cache.get(n).url)forget(n)});
        drop();
      }).catch(()=>{});
    }

    const tiles=[];
    for(let n=1;n<=total;n++)tiles.push('<div class="rp-tile" data-rp-page="'+n+'">'+
      '<button type="button" class="rp-pic" data-rp="zoom" aria-label="'+n+TXT.page+'"><img alt="" hidden></button>'+
      '<span class="rp-mark"></span><span class="rp-n">'+n+TXT.page+'</span>'+
      '<button type="button" class="rp-act" data-rp="toggle">'+TXT.del+'</button>'+
      '<button type="button" class="rp-cov" data-rp="cover">'+TXT.setCover+'</button></div>');
    host.innerHTML='<p class="rp-hint">'+TXT.hint+'</p>'+
      '<div class="rp-tools"><button type="button" class="rp-btn" data-rp="blank">'+TXT.blankBtn+'</button>'+
      '<span class="rp-range"><input data-rp="rangetext" inputmode="text" dir="ltr" placeholder="1-3, 8" aria-label="'+TXT.range+'">'+
      '<button type="button" class="rp-btn" data-rp="range">'+TXT.rangeBtn+'</button></span>'+
      '<button type="button" class="rp-btn" data-rp="restore">'+TXT.restoreAll+'</button></div>'+
      '<p class="rp-note" data-rp="note" role="status"></p>'+
      '<div class="rp-tools rp-review" data-rp="review" hidden><button type="button" class="rp-btn" data-rp="review-remove">'+TXT.removeAll+'</button>'+
      '<button type="button" class="rp-btn" data-rp="review-done">'+TXT.reviewDone+'</button></div>'+
      '<div class="rp-grid">'+tiles.join("")+'</div>'+
      '<p class="rp-count" data-rp="count" aria-live="polite"></p>';
    const q=name=>host.querySelector('[data-rp="'+name+'"]');
    const note=text=>{q("note").textContent=text||""};

    // the first kept page that is not blank; a book whose kept pages are all blank uses its first kept page
    function firstKept(){
      let any=null;
      for(let n=1;n<=total;n++)if(!gone.has(n)){if(blank.get(n)!==true)return n;if(!any)any=n}
      return any;
    }
    function shownCover(){return coverPick||firstKept()}
    function paint(){
      const cover=shownCover();
      host.querySelectorAll(".rp-tile").forEach(tile=>{
        const n=Number(tile.getAttribute("data-rp-page")),off=gone.has(n),isCover=n===cover,maybe=suspects.has(n);
        tile.classList.toggle("is-off",off);tile.classList.toggle("is-cover",isCover);tile.classList.toggle("is-suspect",maybe);
        tile.querySelector(".rp-mark").textContent=off?TXT.removed:(isCover?TXT.cover:(maybe?TXT.suspect:""));
        const act=tile.querySelector(".rp-act");act.textContent=off?TXT.undo:TXT.del;act.setAttribute("aria-pressed",off?"true":"false");
        tile.querySelector(".rp-cov").hidden=off||isCover;
      });
      host.querySelector(".rp-grid").classList.toggle("is-review",suspects.size>0);
      q("review").hidden=!suspects.size;
      const kept=total-gone.size;
      q("count").textContent=(kept?kept+" "+TXT.kept+" · "+gone.size+" "+TXT.gone:TXT.none)+(kept>MAX_PAGES?" — "+TXT.tooLong:"");
    }
    // the default cover is the first kept page that is not blank: look until it is known
    let seeking=false;
    async function findCover(){
      if(seeking||scanning)return;
      seeking=true;
      try{
        for(let n=1;n<=total&&!dead&&!coverPick;n++){
          if(gone.has(n))continue;
          if(!(await look(n))){if(!dead){paint();onChange()}break}
        }
      }catch(e){}finally{seeking=false}
    }
    // The page that will be sent as the cover, so the customer sees exactly the page shown here.
    async function resolveCover(){
      if(coverPick)return coverPick;
      for(let n=1;n<=total&&!dead;n++)if(!gone.has(n)&&!(await look(n)))return n;
      return firstKept();
    }
    function changed(){
      if(coverPick&&gone.has(coverPick)){coverPick=null;note(TXT.coverGone)}
      paint();onChange();findCover();
    }

    // Suspected blank pages are only shown for review: the owner decides what is left out.
    async function scanBlanks(){
      if(scanning)return;
      scanning=true;
      const button=q("blank");button.disabled=true;suspects.clear();paint();onChange();
      let failed=false;
      try{
        let looked=0;
        for(let n=1;n<=total&&!dead;n++){
          if(!blank.has(n)){
            note(TXT.blankWork+" "+n+" / "+total);
            await look(n);
            // a long book: start the PDF afresh now and then, so the worker's memory does not keep growing
            if(++looked%RECYCLE_EVERY===0)await queued(drop);
          }
          if(blank.get(n)===true&&!gone.has(n))suspects.add(n);
        }
      }catch(e){failed=true}
      scanning=false;
      if(dead)return;
      button.disabled=false;
      note(failed?TXT.blankFailed:(suspects.size?suspects.size+" "+TXT.blankFound:TXT.blankNone));
      paint();onChange();findCover();
    }
    async function zoom(n){
      const overlay=document.createElement("div");
      overlay.className="rp-zoom";overlay.setAttribute("role","dialog");overlay.setAttribute("aria-modal","true");
      overlay.innerHTML='<button type="button" class="rp-btn" data-rp="zclose">'+TXT.close+'</button><span>'+n+TXT.page+'</span><div><img alt=""></div>';
      host.appendChild(overlay);
      let url=null,closed=false;
      overlay.addEventListener("click",ev=>{if(ev.target===overlay||ev.target.getAttribute("data-rp")==="zclose"){closed=true;if(url)URL.revokeObjectURL(url);overlay.remove()}});
      url=await queued(()=>closed?null:picture(n,BIG_WIDTH));
      if(!url)return;
      if(closed)URL.revokeObjectURL(url);else overlay.querySelector("img").src=url;
    }
    host.onclick=ev=>{
      const b=ev.target.closest&&ev.target.closest("button[data-rp]");if(!b)return;
      const act=b.getAttribute("data-rp");
      const tile=b.closest(".rp-tile"),n=tile?Number(tile.getAttribute("data-rp-page")):0;
      if(act==="toggle"){if(gone.has(n))gone.delete(n);else gone.add(n);note("");changed()}
      else if(act==="cover"){coverPick=n;changed()}
      else if(act==="zoom")zoom(n);
      else if(act==="blank")scanBlanks();
      else if(act==="review-remove"){suspects.forEach(p=>gone.add(p));suspects.clear();note("");changed()}
      else if(act==="review-done"){suspects.clear();note("");changed()}
      else if(act==="restore"){gone.clear();suspects.clear();note("");changed()}
      else if(act==="range"){
        const pages=parseRange(q("rangetext").value,total);
        if(!pages){note(TXT.rangeBad);return}
        pages.forEach(p=>gone.add(p));q("rangetext").value="";note("");changed();
      }
    };
    host.onkeydown=ev=>{if(ev.key==="Enter"&&ev.target.getAttribute("data-rp")==="rangetext"){ev.preventDefault();q("range").click()}};

    if("IntersectionObserver" in root){
      observer=new IntersectionObserver(entries=>{
        entries.forEach(e=>{
          const n=Number(e.target.getAttribute("data-rp-page"));
          if(e.isIntersecting){visible.add(n);thumb(n,true)}else visible.delete(n);
        });
      },{rootMargin:"600px 0px"});
      host.querySelectorAll(".rp-tile").forEach(t=>observer.observe(t));
    }else for(let n=1;n<=Math.min(total,CACHE_LIMIT);n++)thumb(n);
    paint();
    findCover();

    return {
      pageCount:total,doc:pdf,thumb:n=>thumb(n),
      tooLong:()=>total>MAX_PAGES,
      excluded:()=>Array.from(gone).sort((a,b)=>a-b),
      coverPage:()=>coverPick,
      shownCover,
      resolveCover,
      busy:()=>scanning,
      release,
      destroy(){
        dead=true;if(observer)observer.disconnect();
        Array.from(cache.keys()).forEach(forget);
        host.onclick=null;host.onkeydown=null;host.innerHTML="";
        drop();
      }
    };
  }
  return {open,parseRange,isBlankPixels,cleanText,titleFromFileName,suggest,TXT,MAX_PAGES};
});

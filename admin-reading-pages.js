(function(root,factory){
  "use strict";
  const api=factory(root);
  if(typeof module==="object"&&module.exports)module.exports=api;
  else root.KutadguReadingPages=api;
})(typeof self!=="undefined"?self:this,function(root){
  "use strict";
  // Page choice of a PDF before upload: the owner leaves pages out and picks the cover page. The PDF itself is never
  // changed or rewritten; only the page numbers to leave out are sent, and the preparation runner skips them.
  // The upload page shows one summary line and a button. The button opens a full-screen picker.
  // Double pages (admin-reading-split.js): when the PDF has landscape pages, the owner is offered «قوش بەتلەرنى ئايرىش»
  // (on by itself when both halves are the same page) with a before/after preview. Only that choice is sent; the runner
  // does the cutting. Thumbnails and the big view then show the pages as they will be.
  // Memory (iPhone Safari): the file is read in pieces (never whole), one page is drawn at a time, the picker adds pages
  // in batches as the owner scrolls, only thumbnails near the screen are drawn, far ones are freed, the blank scan keeps
  // no images, and the PDF worker is let go before the upload starts (it reopens by itself if needed again).
  const PDFJS="/vendor/pdfjs/";
  const THUMB_WIDTH=200,BIG_WIDTH=900,MAX_PAGES=5000;
  const CACHE_LIMIT=48,MAX_CANVAS_PIXELS=2000000,RECYCLE_EVERY=100,BATCH=20;
  const TXT={
    opening:"PDF ئېچىلىۋاتىدۇ…",openFailed:"بۇ PDF نى ئاچالمىدۇق. ھۆججەت بۇزۇلغان ياكى مەخپىي نومۇرلۇق بولۇشى مۇمكىن. باشقا PDF تاللاڭ.",
    hint:"كېرەكسىز بەتنىڭ ئاستىدىكى «ئۆچۈرۈش» نى بېسىڭ. ئەسلى ھۆججىتىڭىز ئۆزگەرمەيدۇ. رەسىمنى بېسىپ چوڭايتىپ كۆرەلەيسىز.",
    choose:"بەتلەرنى تاللاش",done:"تامام",cancel:"بىكار قىلىش",pages:"بەت",leftOut:"بەت چىقىرىۋېتىلدى",
    blankWork:"بوش بەتلەر ئىزدىلىۋاتىدۇ…",blankNone:"بوش بەت تېپىلمىدى.",blankFailed:"بوش بەتلەرنى ئىزدەش توختاپ قالدى.",again:"قايتا سىناش",
    suspects:"بوش بولۇشى مۇمكىن",suspectHelp:"ھېچقايسىسى تېخى ئۆچۈرۈلمىدى: كۆرۈپ چىقىپ قارار قىلىڭ.",
    suspect:"بوش بولۇشى مۇمكىن",removeAll:"ھەممىسىنى ئۆچۈرۈش",reviewDone:"تەكشۈرۈپ بولدۇم",
    coverGone:"مۇقاۋا قىلىنغان بەت ئۆچۈرۈلدى. مۇقاۋا قالغان بىرىنچى بەتكە يۆتكەلدى؛ خالىسىڭىز باشقا بەتنى تاللاڭ.",
    range:"بەت نومۇرى (مەسىلەن 1-3, 8)",rangeBtn:"ئۆچۈرۈش",rangeBad:"بەت نومۇرى توغرا ئەمەس.",restoreAll:"ھەممىنى ئەسلىگە قايتۇرۇش",
    del:"ئۆچۈرۈش",undo:"ئەسلىگە",cover:"مۇقاۋا",setCover:"مۇقاۋا قىلىش",removed:"ئۆچۈرۈلىدۇ",page:"-بەت",close:"تاقاش",
    kept:"بەت قالىدۇ",gone:"بەت ئۆچۈرۈلىدۇ",none:"ھېچ بولمىغاندا بىر بەت قېلىشى كېرەك.",
    tooLong:"بەت سانى بەك كۆپ: ئەڭ كۆپ 5000 بەت. كىتابنى ئىككى قىسىمغا بۆلۈپ يۈكلەڭ.",
    split:"قوش بەتلەرنى ئايرىش",splitLooking:"قوش بەتلەر تەكشۈرۈلۈۋاتىدۇ…",
    splitFound:"بۇ PDF دا بىر ۋاراققا يانمۇيان ئىككى بەت بېسىلغان. ئىككى يېرىمى ئوخشاش بەتنىڭ بىر يېرىمىلا ساقلىنىدۇ.",
    splitNotSame:"ياتقۇزۇلغان بەتلەرنىڭ ئىككى يېرىمى ئوخشاش ئەمەس، شۇڭا ئاپتوماتىك ئايرىلمىدى.",
    splitRule:"ئىككى يېرىمى ئوخشىمايدىغان بەت كېسىلمەيدۇ، «تەكشۈرۈڭ» دەپ كۆرسىتىلىدۇ.",
    before:"ئەسلى",after:"ئايرىلغاندا",check:"تەكشۈرۈڭ",uncut:"ئايرىلمايدۇ"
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
   * Shows the summary line and the picker button in `host`. opts: file, onChange(). Resolves to the chooser:
   *   pageCount, excluded(), coverPage() (the owner's pick or null), shownCover() (page that will be the cover),
   *   resolveCover() -> Promise<page|null> (the same, after looking at as many pages as it takes to know it),
   *   thumb(n) -> Promise<url>, busy() (a blank scan is running), release() (frees the PDF until needed again), doc, destroy()
   */
  async function open(host,opts){
    const file=opts.file,onChange=opts.onChange||function(){},Split=root.KutadguReadingSplit;
    host.innerHTML='<p class="rp-wait" role="status">'+TXT.opening+'</p>';
    let pdf;
    try{pdf=await openDocument(file)}catch(e){host.innerHTML='<p class="rp-wait" role="alert">'+TXT.openFailed+'</p>';throw e}
    const total=pdf.numPages,gone=new Set(),cache=new Map(),blank=new Map(),near=new Map(),suspects=new Set(),reviewed=new Set();
    let coverPick=null,dead=false,chain=Promise.resolve(),observers=[],scanning=false,shown=false,added=0,scrollAt=0,saved=null;
    // double pages: what each looked-at landscape page holds (null: not landscape), the crop shared by the book, the choice
    const sheets=new Map(),previews=[];
    let splitOn=false,splitSeen=false,detecting=!!Split,cropWindow={width:1,y0:0,y1:1};

    // one drawing at a time: parallel renders of large scans run a phone out of memory
    function queued(job){const next=chain.then(()=>dead?null:job());chain=next.catch(()=>{});return next}
    async function doc(){if(!pdf)pdf=await openDocument(file);return pdf}
    function drop(){const d=pdf;pdf=null;if(d){try{d.destroy()}catch(e){}}}
    // What the double-page rules say about page n: null for a page that is not landscape. Looked at once, then remembered.
    async function sheet(page,n){
      if(sheets.has(n))return sheets.get(n);
      const base=page.getViewport({scale:1});
      let found=null;
      if(Split.isLandscape(base.width,base.height)){
        const viewport=page.getViewport({scale:Split.ANALYSIS_WIDTH/base.width}),canvas=document.createElement("canvas");
        canvas.width=Split.ANALYSIS_WIDTH;canvas.height=Math.max(1,Math.round(viewport.height));
        try{
          const ctx=canvas.getContext("2d",{willReadFrequently:true});
          ctx.fillStyle="#fff";ctx.fillRect(0,0,canvas.width,canvas.height);
          await page.render({canvasContext:ctx,viewport}).promise;
          found=Split.analyze(Split.grayFromRGBA(ctx.getImageData(0,0,canvas.width,canvas.height).data,canvas.width,canvas.height));
        }finally{canvas.width=canvas.height=0}
      }
      sheets.set(n,found);
      return found;
    }
    // the part of a cut page that stays: the book's crop, never tighter than this page's own content
    function partOf(found){
      const box=found.box;
      if(!box)return Split.region(found,cropWindow);
      const own=Split.bookWindow([box],1);
      return Split.region(found,{width:Math.max(cropWindow.width,box[2]-box[0]),y0:Math.min(cropWindow.y0,own.y0),y1:Math.max(cropWindow.y1,own.y1)});
    }
    // Draws page n about `width` pixels wide (never larger than the canvas limit) and hands the canvas to `use`.
    // With the split on, a double page is drawn as the single page it becomes (`whole` keeps it as it is in the PDF).
    async function render(n,width,use,whole){
      const page=await (await doc()).getPage(n);
      const found=splitOn&&!whole?await sheet(page,n):null;
      const full=page.getViewport({scale:1});
      const part=found&&found.cut?partOf(found):[0,0,1,1];
      const base={width:full.width*(part[2]-part[0]),height:full.height*(part[3]-part[1])};
      const scale=Math.min(width/base.width,Math.sqrt(MAX_CANVAS_PIXELS/(base.width*base.height)));
      const viewport=page.getViewport({scale,offsetX:-part[0]*full.width*scale,offsetY:-part[1]*full.height*scale});
      const canvas=document.createElement("canvas");
      canvas.width=Math.max(1,Math.round(base.width*scale));canvas.height=Math.max(1,Math.round(base.height*scale));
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
    const picture=(n,width,whole)=>render(n,width,canvas=>new Promise(res=>canvas.toBlob(blob=>res(blob?URL.createObjectURL(blob):null),"image/jpeg",0.8)),whole);
    // a page can be on screen twice: in the blank-page group at the top and in the full list
    const tilesOf=n=>host.querySelectorAll('.rp-tile[data-rp-page="'+n+'"]');
    const isNear=n=>(near.get(n)||0)>0;
    function show(n,url){
      tilesOf(n).forEach(tile=>{const img=tile.querySelector("img");if(url){img.src=url;img.hidden=false}else{img.removeAttribute("src");img.hidden=true}});
    }
    function forget(n){
      const entry=cache.get(n);if(!entry)return;
      cache.delete(n);
      show(n,null);
      if(entry.url)URL.revokeObjectURL(entry.url);
    }
    // keep a bounded number of thumbnails: the oldest ones that are not on the screen go first (never the cover)
    function trim(){
      const cover=shownCover();
      for(const [n,entry] of cache){
        if(cache.size<=CACHE_LIMIT)break;
        if(entry.url&&!isNear(n)&&n!==cover)forget(n);
      }
    }
    // The thumbnail of page n. With `ifNear`, a page that has been scrolled past before its turn is not drawn.
    function thumb(n,ifNear){
      const have=cache.get(n);
      if(have){cache.delete(n);cache.set(n,have);if(have.url)show(n,have.url);return have.promise}
      const entry={url:null,promise:null};
      cache.set(n,entry);
      entry.promise=queued(()=>ifNear&&!isNear(n)?null:picture(n,THUMB_WIDTH)).then(url=>{
        if(!url){if(cache.get(n)===entry)cache.delete(n);return null}
        if(cache.get(n)!==entry){URL.revokeObjectURL(url);return null}
        entry.url=url;
        show(n,url);
        if(splitOn)tilesOf(n).forEach(el=>paintTile(el,shownCover()));
        trim();
        return url;
      });
      entry.promise.catch(()=>{if(cache.get(n)===entry)cache.delete(n)});
      return entry.promise;
    }
    // Is page n blank? Looks at it without keeping an image.
    async function look(n){
      if(!blank.has(n))await queued(()=>render(n,THUMB_WIDTH,()=>null,true));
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

    const tile=n=>'<div class="rp-tile" data-rp-page="'+n+'">'+
      '<button type="button" class="rp-pic" data-rp="zoom" aria-label="'+n+TXT.page+'"><img alt="" hidden></button>'+
      '<span class="rp-mark"></span><span class="rp-n">'+n+TXT.page+'</span>'+
      '<button type="button" class="rp-act" data-rp="toggle">'+TXT.del+'</button>'+
      '<button type="button" class="rp-cov" data-rp="cover">'+TXT.setCover+'</button></div>';
    host.innerHTML='<div class="rp-summary"><p class="rp-line" data-rp="summary" aria-live="polite"></p>'+
      '<button type="button" class="rp-btn" data-rp="pick">'+TXT.choose+'</button></div>'+
      '<div class="rp-split" data-rp="splitbox" hidden><p class="rp-hint" data-rp="splitlooking" role="status">'+TXT.splitLooking+'</p>'+
      '<div data-rp="splitchoice" hidden><label class="rf-confirm"><input type="checkbox" data-rp="split"><span>'+TXT.split+'</span></label>'+
      '<p class="rp-hint" data-rp="splitnote"></p><div class="rp-preview" data-rp="preview" hidden></div>'+
      '<button type="button" class="rp-btn" data-rp="splitcancel" hidden>'+TXT.cancel+'</button></div></div>'+
      '<div class="rp-screen" data-rp="screen" role="dialog" aria-modal="true" aria-label="'+TXT.choose+'" hidden>'+
      '<div class="rp-head"><button type="button" class="rp-btn" data-rp="pcancel">'+TXT.cancel+'</button><h3>'+TXT.choose+'</h3>'+
      '<button type="button" class="rp-btn rp-main" data-rp="pdone">'+TXT.done+'</button></div>'+
      '<div class="rp-body" data-rp="body"><p class="rp-hint">'+TXT.hint+'</p>'+
      '<p class="rp-scan"><span data-rp="scan" role="status"></span> <button type="button" class="rp-btn" data-rp="rescan" hidden>'+TXT.again+'</button></p>'+
      '<section class="rp-suspects" data-rp="suspects" hidden><h4 data-rp="suspecthead"></h4><p class="rp-hint">'+TXT.suspectHelp+'</p>'+
      '<div class="rp-grid" data-rp="sgrid"></div>'+
      '<div class="rp-tools"><button type="button" class="rp-btn" data-rp="review-remove">'+TXT.removeAll+'</button>'+
      '<button type="button" class="rp-btn" data-rp="review-done">'+TXT.reviewDone+'</button></div></section>'+
      '<div class="rp-tools"><span class="rp-range"><input data-rp="rangetext" inputmode="text" dir="ltr" placeholder="1-3, 8" aria-label="'+TXT.range+'">'+
      '<button type="button" class="rp-btn" data-rp="range">'+TXT.rangeBtn+'</button></span>'+
      '<button type="button" class="rp-btn" data-rp="restore">'+TXT.restoreAll+'</button></div>'+
      '<p class="rp-note" data-rp="note" role="status"></p>'+
      '<div class="rp-grid rp-all" data-rp="grid"></div><div class="rp-more" data-rp="more"></div></div>'+
      '<p class="rp-count" data-rp="count" aria-live="polite"></p></div>';
    const q=name=>host.querySelector('[data-rp="'+name+'"]');
    const note=text=>{q("note").textContent=text||""};

    // the first kept page that is not blank; a book whose kept pages are all blank uses its first kept page
    function firstKept(){
      let any=null;
      for(let n=1;n<=total;n++)if(!gone.has(n)){if(blank.get(n)!==true)return n;if(!any)any=n}
      return any;
    }
    function shownCover(){return coverPick||firstKept()}
    function paintTile(el,cover){
      const n=Number(el.getAttribute("data-rp-page")),off=gone.has(n),isCover=n===cover,maybe=suspects.has(n);
      el.classList.toggle("is-off",off);el.classList.toggle("is-cover",isCover);el.classList.toggle("is-suspect",maybe);
      const found=splitOn?sheets.get(n):null,unsure=!!found&&!found.cut;
      el.classList.toggle("is-check",unsure&&!off);
      el.querySelector(".rp-mark").textContent=off?TXT.removed:(isCover?TXT.cover:(maybe?TXT.suspect:(unsure?TXT.check:"")));
      const act=el.querySelector(".rp-act");act.textContent=off?TXT.undo:TXT.del;act.setAttribute("aria-pressed",off?"true":"false");
      el.querySelector(".rp-cov").hidden=off||isCover;
    }
    function paint(){
      const cover=shownCover(),kept=total-gone.size;
      host.querySelectorAll(".rp-tile").forEach(el=>paintTile(el,cover));
      q("suspects").hidden=!suspects.size;
      q("suspecthead").textContent=TXT.suspects+": "+suspects.size+" "+TXT.pages;
      const trouble=(kept?"":" — "+TXT.none)+(kept>MAX_PAGES?" — "+TXT.tooLong:"");
      q("summary").textContent=total+" "+TXT.pages+"، "+gone.size+" "+TXT.leftOut+trouble;
      q("count").textContent=(kept?kept+" "+TXT.kept+" · "+gone.size+" "+TXT.gone:TXT.none)+(kept>MAX_PAGES?" — "+TXT.tooLong:"");
    }

    // -- thumbnails only for tiles near the screen; far ones are freed
    const nearTiles=new Set();
    function setNear(el,on){
      if(on===nearTiles.has(el))return;
      const n=Number(el.getAttribute("data-rp-page"));
      if(on)nearTiles.add(el);else nearTiles.delete(el);
      near.set(n,(near.get(n)||0)+(on?1:-1));
    }
    function watch(el){
      if(!observers.length){thumb(Number(el.getAttribute("data-rp-page")));return}
      observers.forEach(o=>o.observe(el));
    }
    function startObservers(){
      if(!("IntersectionObserver" in root))return;
      const scroller=q("body");
      const draw=new IntersectionObserver(entries=>entries.forEach(e=>{
        setNear(e.target,e.isIntersecting);
        if(e.isIntersecting)thumb(Number(e.target.getAttribute("data-rp-page")),true);
      }),{root:scroller,rootMargin:"600px 0px"});
      const free=new IntersectionObserver(entries=>entries.forEach(e=>{
        const n=Number(e.target.getAttribute("data-rp-page"));
        if(!e.isIntersecting&&!isNear(n)&&n!==shownCover())forget(n);
      }),{root:scroller,rootMargin:"2400px 0px"});
      const more=new IntersectionObserver(entries=>{
        if(!entries.some(e=>e.isIntersecting)||added>=total)return;
        addBatch();
        // ask again: the end of the list may still be on the screen
        more.unobserve(q("more"));more.observe(q("more"));
      },{root:scroller,rootMargin:"600px 0px"});
      observers=[draw,free,more];
      host.querySelectorAll(".rp-tile").forEach(el=>{draw.observe(el);free.observe(el)});
      more.observe(q("more"));
    }
    function stopObservers(){
      observers.forEach(o=>o.disconnect());observers=[];
      nearTiles.clear();near.clear();
    }
    function append(grid,n){
      grid.insertAdjacentHTML("beforeend",tile(n));
      const el=grid.lastElementChild;
      paintTile(el,shownCover());
      const have=cache.get(n);
      if(have&&have.url){const img=el.querySelector("img");img.src=have.url;img.hidden=false}
      if(observers.length){observers[0].observe(el);observers[1].observe(el)}else if(!("IntersectionObserver" in root))watch(el);
    }
    function addBatch(){
      const grid=q("grid"),to=Math.min(total,added+BATCH);
      while(added<to)append(grid,++added);
    }
    function removeSuspectTiles(){
      q("sgrid").querySelectorAll(".rp-tile").forEach(el=>{setNear(el,false);observers.forEach(o=>o.unobserve(el))});
      q("sgrid").innerHTML="";
      suspects.clear();
    }
    function settleSuspects(){suspects.forEach(n=>reviewed.add(n));removeSuspectTiles()}

    // -- double pages
    // a few pages from the start, the rest spread over the book
    function samplePages(){
      const out=[];
      for(let n=1;n<=Math.min(4,total);n++)out.push(n);
      for(let k=1;k<=8;k++){const n=Math.max(1,Math.round(total*k/9));if(out.indexOf(n)<0)out.push(n)}
      if(out.indexOf(total)<0)out.push(total);
      return out;
    }
    const snapshot=(n,part)=>queued(()=>render(n,420,canvas=>new Promise(res=>canvas.toBlob(blob=>res(blob?URL.createObjectURL(blob):null),"image/jpeg",0.8)),!part));
    function pairHtml(n,cut){
      return '<figure class="rp-pair'+(cut?"":" is-check")+'" data-rp-sample="'+n+'"><figcaption>'+n+TXT.page+(cut?"":" — "+TXT.check+"، "+TXT.uncut)+'</figcaption>'+
        '<div><span><img alt="" data-rp="before"><small>'+TXT.before+'</small></span>'+
        (cut?'<b aria-hidden="true">←</b><span><img alt="" data-rp="after"><small>'+TXT.after+'</small></span>':'')+'</div></figure>';
    }
    // up to three cut pages, and one that stays whole if there is one
    async function drawPreview(){
      const box=q("preview");
      previews.splice(0).forEach(u=>URL.revokeObjectURL(u));
      box.innerHTML="";box.hidden=!splitOn;
      if(!splitOn)return;
      const looked=Array.from(sheets.keys()).filter(n=>sheets.get(n)).sort((a,b)=>a-b);
      const cut=looked.filter(n=>sheets.get(n).cut),uncut=looked.filter(n=>!sheets.get(n).cut);
      const chosen=cut.slice(0,3).concat(uncut.slice(0,1)).sort((a,b)=>a-b);
      box.innerHTML=chosen.map(n=>pairHtml(n,sheets.get(n).cut)).join("");
      for(const n of chosen){
        const wanted=sheets.get(n).cut?["before","after"]:["before"];
        for(const which of wanted){
          const url=await snapshot(n,which==="after").catch(()=>null);
          const img=box.querySelector('[data-rp-sample="'+n+'"] [data-rp="'+which+'"]');
          if(!url)continue;
          if(dead||!splitOn||!img){URL.revokeObjectURL(url);return}
          previews.push(url);img.src=url;
        }
      }
    }
    // the option, the preview and every page image follow the choice; the cover is looked for again
    function setSplit(on){
      splitOn=!!on&&splitSeen;
      q("split").checked=splitOn;
      q("splitcancel").hidden=!splitOn;
      Array.from(cache.keys()).forEach(forget);
      paint();onChange();
      drawPreview();
      findCover().then(()=>{if(shown)host.querySelectorAll(".rp-tile").forEach(el=>{if(nearTiles.has(el)||!observers.length)thumb(Number(el.getAttribute("data-rp-page")),false)})});
    }
    async function detectSplit(){
      if(!Split)return;
      let looked=0,same=0;
      try{
        for(const n of samplePages()){
          if(dead)break;
          const found=await queued(async()=>sheet(await (await doc()).getPage(n),n));
          if(!found)continue;
          if(!looked&&!dead)q("splitbox").hidden=false;
          looked++;
          if(found.cut)same++;
        }
      }catch(e){}
      detecting=false;
      if(dead)return;
      splitSeen=looked>0;
      q("splitbox").hidden=!splitSeen;
      if(splitSeen){
        const found=Array.from(sheets.values()).filter(f=>f&&f.cut);
        const ratio=await queued(async()=>{const n=Array.from(sheets.keys()).find(k=>sheets.get(k));const v=(await (await doc()).getPage(n)).getViewport({scale:1});return v.width/2/v.height}).catch(()=>1);
        cropWindow=Split.bookWindow(found.map(f=>f.box),ratio||1);
        q("splitlooking").hidden=true;q("splitchoice").hidden=false;
        q("splitnote").textContent=(same?TXT.splitFound:TXT.splitNotSame)+" "+TXT.splitRule;
        setSplit(same>0);
      }else onChange();
    }

    // the default cover is the first kept page that is not blank: look until it is known
    let seeking=false;
    async function findCover(){
      if(seeking||scanning||dead)return;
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

    // Runs while the picker is open. Suspected blank pages are only shown for review: the owner decides what is left out.
    async function scanBlanks(){
      if(scanning)return;
      scanning=true;q("rescan").hidden=true;onChange();
      let failed=false,looked=0;
      try{
        for(let n=1;n<=total&&!dead&&shown;n++){
          if(!blank.has(n)){
            q("scan").textContent=TXT.blankWork+" "+n+" / "+total;
            await look(n);
            // a long book: start the PDF afresh now and then, so the worker's memory does not keep growing
            if(++looked%RECYCLE_EVERY===0)await queued(drop);
          }
          if(!dead&&blank.get(n)===true&&!gone.has(n)&&!reviewed.has(n)&&!suspects.has(n)){suspects.add(n);append(q("sgrid"),n);paint()}
        }
      }catch(e){failed=true}
      scanning=false;
      if(dead)return;
      // closed before the end: it goes on when the picker is opened again
      q("scan").textContent=failed?TXT.blankFailed:(!shown||suspects.size||reviewed.size?"":TXT.blankNone);
      q("rescan").hidden=!failed;
      paint();onChange();findCover();
    }

    function openScreen(){
      if(shown||dead)return;
      shown=true;saved={gone:new Set(gone),reviewed:new Set(reviewed),coverPick};
      q("screen").hidden=false;note("");
      if(!added)addBatch();
      startObservers();
      if(!observers.length)host.querySelectorAll(".rp-tile").forEach(watch);
      q("body").scrollTop=scrollAt;
      paint();scanBlanks();
    }
    function closeScreen(keep){
      if(!shown)return;
      shown=false;
      if(!keep&&saved){
        gone.clear();saved.gone.forEach(n=>gone.add(n));
        reviewed.clear();saved.reviewed.forEach(n=>reviewed.add(n));
        coverPick=saved.coverPick;removeSuspectTiles();
      }
      saved=null;scrollAt=q("body").scrollTop;
      stopObservers();
      const zoomed=host.querySelector(".rp-zoom");if(zoomed)zoomed.querySelector('[data-rp="zclose"]').click();
      q("screen").hidden=true;
      paint();
      const cover=shownCover();
      Array.from(cache.keys()).forEach(n=>{if(n!==cover)forget(n)});
      onChange();findCover();
    }
    async function zoom(n){
      const overlay=document.createElement("div");
      overlay.className="rp-zoom";overlay.setAttribute("role","dialog");overlay.setAttribute("aria-modal","true");
      overlay.innerHTML='<button type="button" class="rp-btn" data-rp="zclose">'+TXT.close+'</button><span>'+n+TXT.page+'</span><div><img alt=""></div>';
      q("screen").appendChild(overlay);
      let url=null,closed=false;
      overlay.addEventListener("click",ev=>{if(ev.target===overlay||ev.target.getAttribute("data-rp")==="zclose"){closed=true;if(url)URL.revokeObjectURL(url);overlay.remove()}});
      url=await queued(()=>closed?null:picture(n,BIG_WIDTH));
      if(!url)return;
      if(closed)URL.revokeObjectURL(url);else overlay.querySelector("img").src=url;
    }
    host.onclick=ev=>{
      const b=ev.target.closest&&ev.target.closest("button[data-rp]");if(!b)return;
      const act=b.getAttribute("data-rp");
      const el=b.closest(".rp-tile"),n=el?Number(el.getAttribute("data-rp-page")):0;
      if(act==="pick")openScreen();
      else if(act==="pdone")closeScreen(true);
      else if(act==="pcancel")closeScreen(false);
      else if(act==="toggle"){if(gone.has(n))gone.delete(n);else gone.add(n);note("");changed()}
      else if(act==="cover"){coverPick=n;changed()}
      else if(act==="zoom")zoom(n);
      else if(act==="rescan")scanBlanks();
      else if(act==="splitcancel")setSplit(false);
      else if(act==="review-remove"){suspects.forEach(p=>gone.add(p));settleSuspects();note("");changed()}
      else if(act==="review-done"){settleSuspects();note("");changed()}
      else if(act==="restore"){gone.clear();note("");changed()}
      else if(act==="range"){
        const pages=parseRange(q("rangetext").value,total);
        if(!pages){note(TXT.rangeBad);return}
        pages.forEach(p=>gone.add(p));q("rangetext").value="";note("");changed();
      }
    };
    host.onchange=ev=>{if(ev.target&&ev.target.getAttribute("data-rp")==="split")setSplit(ev.target.checked)};
    host.onkeydown=ev=>{
      if(ev.key==="Enter"&&ev.target.getAttribute("data-rp")==="rangetext"){ev.preventDefault();q("range").click()}
      else if(ev.key==="Escape"&&shown){ev.preventDefault();const zoomed=host.querySelector(".rp-zoom");if(zoomed)zoomed.querySelector('[data-rp="zclose"]').click();else closeScreen(false)}
    };
    paint();
    // «next» waits until it is known whether there are double pages (busy), so the choice is never sent half made
    detectSplit().then(findCover);

    return {
      pageCount:total,doc:pdf,thumb:n=>thumb(n),
      tooLong:()=>total>MAX_PAGES,
      excluded:()=>Array.from(gone).sort((a,b)=>a-b),
      coverPage:()=>coverPick,
      shownCover,
      resolveCover,
      busy:()=>scanning||detecting,
      split:()=>splitOn,
      release,
      destroy(){
        dead=true;shown=false;stopObservers();
        Array.from(cache.keys()).forEach(forget);
        previews.splice(0).forEach(u=>URL.revokeObjectURL(u));
        host.onclick=null;host.onkeydown=null;host.onchange=null;host.innerHTML="";
        drop();
      }
    };
  }
  return {open,parseRange,isBlankPixels,cleanText,titleFromFileName,suggest,TXT,MAX_PAGES};
});

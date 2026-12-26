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
  // The page the owner marks as the cover («مۇقاۋا قىلىش», or by cropping it) is only the cover: it is not a reading page.
  // With no page marked, the first kept page is also used as the cover picture and stays in the book.
  // Cover crop (admin-reading-crop.js): the cover page can be cut to the cover itself. Only the cover picture changes.
  // Double pages (admin-reading-split.js): when the PDF has landscape pages, «قوش بەتلەرنى ئايرىش» is switched on with a
  // before/after preview: each of them will be cut in the middle and its left half kept. Only that choice is sent; the
  // runner does the cutting. Thumbnails and the big view then show the pages as they will be.
  // Memory (iPhone Safari): the file is read in pieces (never whole), one page is drawn at a time, the picker adds pages
  // in batches as the owner scrolls, only thumbnails near the screen are drawn, far ones are freed, the blank scan keeps
  // no images, and the PDF worker is let go before the upload starts (it reopens by itself if needed again).
  const PDFJS="/vendor/pdfjs/";
  const THUMB_WIDTH=200,BIG_WIDTH=900,MAX_PAGES=5000;
  // the cover crop: the page as it is framed, the copy the strips are looked for in, and the saved picture's longest side
  const CROP_WIDTH=1100,DETECT_EDGE=500,COVER_EDGE=1600,COVER_PIXELS=2600000;
  const CACHE_LIMIT=48,MAX_CANVAS_PIXELS=2000000,RECYCLE_EVERY=100,BATCH=20;
  const TXT={
    opening:"PDF ئېچىلىۋاتىدۇ…",openFailed:"بۇ PDF نى ئاچالمىدۇق. ھۆججەت بۇزۇلغان ياكى مەخپىي نومۇرلۇق بولۇشى مۇمكىن. باشقا PDF تاللاڭ.",
    hint:"كېرەكسىز بەتنىڭ ئاستىدىكى «ئۆچۈرۈش» نى بېسىڭ. ئەسلى ھۆججىتىڭىز ئۆزگەرمەيدۇ. رەسىمنى بېسىپ چوڭايتىپ كۆرەلەيسىز.",
    choose:"بەتلەرنى تاللاش",done:"تامام",cancel:"بىكار قىلىش",pages:"بەت",leftOut:"بەت چىقىرىۋېتىلدى",out:"چىقىرىۋېتىلدى",
    blankWork:"بوش بەتلەر ئىزدىلىۋاتىدۇ…",blankNone:"بوش بەت تېپىلمىدى.",blankFailed:"بوش بەتلەرنى ئىزدەش توختاپ قالدى.",again:"قايتا سىناش",
    suspects:"بوش بولۇشى مۇمكىن",suspectHelp:"ھېچقايسىسى تېخى ئۆچۈرۈلمىدى: كۆرۈپ چىقىپ قارار قىلىڭ.",
    suspect:"بوش بولۇشى مۇمكىن",removeAll:"ھەممىسىنى ئۆچۈرۈش",reviewDone:"تەكشۈرۈپ بولدۇم",
    coverGone:"مۇقاۋا قىلىنغان بەت ئۆچۈرۈلدى. مۇقاۋا قالغان بىرىنچى بەتكە يۆتكەلدى؛ خالىسىڭىز باشقا بەتنى تاللاڭ.",
    range:"بەت نومۇرى (مەسىلەن 1-3, 8)",rangeBtn:"ئۆچۈرۈش",rangeBad:"بەت نومۇرى توغرا ئەمەس.",restoreAll:"ھەممىنى ئەسلىگە قايتۇرۇش",
    del:"ئۆچۈرۈش",undo:"ئەسلىگە",cover:"مۇقاۋا",setCover:"مۇقاۋا قىلىش",crop:"كېسىش",cropped:"كېسىلدى",removed:"ئۆچۈرۈلىدۇ",page:"-بەت",close:"تاقاش",
    kept:"بەت قالىدۇ",gone:"بەت ئۆچۈرۈلىدۇ",none:"ھېچ بولمىغاندا بىر بەت قېلىشى كېرەك.",
    tooLong:"بەت سانى بەك كۆپ: ئەڭ كۆپ 5000 بەت. كىتابنى ئىككى قىسىمغا بۆلۈپ يۈكلەڭ.",
    split:"قوش بەتلەرنى ئايرىش",splitLooking:"قوش بەتلەر تەكشۈرۈلۈۋاتىدۇ…",
    splitHelp:"ياتقۇزۇلغان بەتلەر ئوتتۇرىسىدىن كېسىلىپ، سول تەرىپى قالىدۇ",
    before:"ئەسلى",after:"ئايرىلغاندا"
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
   *   pageCount, excluded(), coverPage() (the owner's pick or null: it is not a reading page),
   *   kept(also) (number of reading pages; with `also`, the page shown as the cover is left out even when nobody picked it), shownCover() (page that will be the cover),
   *   resolveCover() -> Promise<page|null> (the same, after looking at as many pages as it takes to know it),
   *   thumb(n) -> Promise<url>, busy() (a blank scan is running), release() (frees the PDF until needed again), doc, destroy()
   */
  async function open(host,opts){
    const file=opts.file,onChange=opts.onChange||function(){},Split=root.KutadguReadingSplit,Crop=root.KutadguReadingCrop;
    host.innerHTML='<p class="rp-wait" role="status">'+TXT.opening+'</p>';
    let pdf;
    try{pdf=await openDocument(file)}catch(e){host.innerHTML='<p class="rp-wait" role="alert">'+TXT.openFailed+'</p>';throw e}
    const total=pdf.numPages,gone=new Set(),cache=new Map(),blank=new Map(),near=new Map(),suspects=new Set(),reviewed=new Set();
    let coverPick=null,dead=false,chain=Promise.resolve(),observers=[],scanning=false,shown=false,added=0,scrollAt=0,saved=null;
    // double pages: the landscape pages shown in the before/after preview, and the choice
    const previews=[];
    let splitOn=false,splitSeen=false,detecting=!!Split,samples=[];
    // the cover crop: {page, rect, url}; rect null when the owner took an earlier crop back
    let crop=null,cropScreen=null,cropping=false,cropAllowed=true;

    // one drawing at a time: parallel renders of large scans run a phone out of memory
    function queued(job){const next=chain.then(()=>dead?null:job());chain=next.catch(()=>{});return next}
    async function doc(){if(!pdf)pdf=await openDocument(file);return pdf}
    // whether page n is blank depends on the split: a sheet with an empty left half is an empty book page
    function blankKey(n){return splitOn?"half-"+n:n}
    function drop(){const d=pdf;pdf=null;if(d){try{d.destroy()}catch(e){}}}
    // Draws page n about `width` pixels wide (never larger than the canvas limit) and hands the canvas to `use`.
    // With the split on, a landscape page is drawn as the book page it becomes: its left half, on an A5 shape (`whole`
    // keeps it as it is in the PDF).
    async function render(n,width,use,whole){
      const page=await (await doc()).getPage(n);
      const key=blankKey(n),full=page.getViewport({scale:1});
      const cut=splitOn&&!whole&&Split.isLandscape(full.width,full.height);
      const part=cut?Split.LEFT_HALF:[0,0,1,1];
      const base={width:full.width*(part[2]-part[0]),height:full.height*(part[3]-part[1])};
      const sheet=cut?Split.a5Page(base.width,base.height):[base.width,base.height];
      const scale=Math.min(width/sheet[0],Math.sqrt(MAX_CANVAS_PIXELS/(sheet[0]*sheet[1])));
      const viewport=page.getViewport({scale,offsetX:-part[0]*full.width*scale,offsetY:-part[1]*full.height*scale});
      const make=(w,h)=>{
        const c=document.createElement("canvas");
        c.width=Math.max(1,Math.round(w));c.height=Math.max(1,Math.round(h));
        const ctx=c.getContext("2d",{willReadFrequently:width===THUMB_WIDTH});
        ctx.fillStyle="#fff";ctx.fillRect(0,0,c.width,c.height);
        return c;
      };
      // the canvas is the size of the part kept, so the other half is never drawn into the white strips
      let canvas=make(base.width*scale,base.height*scale);
      try{
        await page.render({canvasContext:canvas.getContext("2d"),viewport}).promise;
        if(sheet[0]!==base.width||sheet[1]!==base.height){
          const out=make(sheet[0]*scale,sheet[1]*scale);
          out.getContext("2d").drawImage(canvas,Math.floor((out.width-canvas.width)/2),Math.floor((out.height-canvas.height)/2));
          canvas.width=canvas.height=0;canvas=out;
        }
        if(width===THUMB_WIDTH)blank.set(key,isBlankPixels(canvas.getContext("2d").getImageData(0,0,canvas.width,canvas.height).data,canvas.width,canvas.height));
        return await use(canvas);
      }finally{
        canvas.width=canvas.height=0;   // Safari keeps canvas memory until the size is cleared
        page.cleanup();
      }
    }
    // Draws only the framed part of the book page n, sharp: straight from the PDF, not from a smaller picture of it.
    async function region(n,rect,longEdge){
      const page=await (await doc()).getPage(n);
      const full=page.getViewport({scale:1});
      const cut=splitOn&&Split.isLandscape(full.width,full.height);
      const part=cut?Split.LEFT_HALF:[0,0,1,1];
      const base={width:full.width*(part[2]-part[0]),height:full.height*(part[3]-part[1])};
      const sheet=cut?Split.a5Page(base.width,base.height):[base.width,base.height];
      const wide=rect.w*sheet[0],high=rect.h*sheet[1];
      const scale=Math.min(longEdge/Math.max(wide,high),Math.sqrt(COVER_PIXELS/(wide*high)));
      const make=(w,h)=>{
        const c=document.createElement("canvas");
        c.width=Math.max(1,Math.round(w));c.height=Math.max(1,Math.round(h));
        const ctx=c.getContext("2d");ctx.fillStyle="#fff";ctx.fillRect(0,0,c.width,c.height);
        return c;
      };
      const out=make(wide*scale,high*scale);
      // where the page itself lies on the sheet, and the part of it inside the frame
      const padX=(sheet[0]-base.width)/2,padY=(sheet[1]-base.height)/2;
      const x0=Math.max(rect.x*sheet[0],padX),y0=Math.max(rect.y*sheet[1],padY);
      const x1=Math.min(rect.x*sheet[0]+wide,padX+base.width),y1=Math.min(rect.y*sheet[1]+high,padY+base.height);
      const inner=make((x1-x0)*scale,(y1-y0)*scale);
      try{
        const viewport=page.getViewport({scale,offsetX:-(x0-padX+part[0]*full.width)*scale,offsetY:-(y0-padY+part[1]*full.height)*scale});
        await page.render({canvasContext:inner.getContext("2d"),viewport}).promise;
        out.getContext("2d").drawImage(inner,Math.round((x0-rect.x*sheet[0])*scale),Math.round((y0-rect.y*sheet[1])*scale));
        return out;
      }finally{
        inner.width=inner.height=0;
        page.cleanup();
      }
    }
    const jpeg=(canvas,q)=>new Promise((res,rej)=>canvas.toBlob(blob=>blob?res(blob):rej(new Error("toBlob")),"image/jpeg",q));
    const regionBlob=(n,rect,longEdge,q)=>queued(async()=>{const c=await region(n,rect,longEdge);try{return await jpeg(c,q)}finally{c.width=c.height=0}});
    const picture=(n,width,whole)=>render(n,width,canvas=>new Promise(res=>canvas.toBlob(blob=>res(blob?URL.createObjectURL(blob):null),"image/jpeg",0.8)),whole);
    // a page can be on screen twice: in the blank-page group at the top and in the full list
    const tilesOf=n=>host.querySelectorAll('.rp-tile[data-rp-page="'+n+'"]');
    const isNear=n=>(near.get(n)||0)>0;
    // the saved crop, only while it belongs to the page that is the cover
    function cropNow(){return crop&&crop.page===shownCover()?crop:null}
    function setImg(tile,url){
      const n=Number(tile.getAttribute("data-rp-page")),cut=crop&&crop.url&&n===crop.page&&cropNow(),img=tile.querySelector("img");
      const src=cut?crop.url:url;
      if(src){if(img.getAttribute("src")!==src)img.src=src;img.hidden=false}else{img.removeAttribute("src");img.hidden=true}
    }
    function show(n,url){tilesOf(n).forEach(tile=>setImg(tile,url))}
    function dropCrop(){if(crop&&crop.url)URL.revokeObjectURL(crop.url);crop=null}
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
        trim();
        return url;
      });
      entry.promise.catch(()=>{if(cache.get(n)===entry)cache.delete(n)});
      return entry.promise;
    }
    // Is page n blank? Looks at it without keeping an image.
    async function look(n){
      if(!blank.has(blankKey(n)))await queued(()=>render(n,THUMB_WIDTH,()=>null));
      return blank.get(blankKey(n))===true;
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
      '<button type="button" class="rp-cov" data-rp="cover">'+TXT.setCover+'</button>'+
      '<button type="button" class="rp-cov rp-cut" data-rp="crop" hidden>'+TXT.crop+'</button></div>';
    host.innerHTML='<div class="rp-summary"><p class="rp-line" data-rp="summary" aria-live="polite"></p>'+
      '<button type="button" class="rp-btn" data-rp="pick">'+TXT.choose+'</button></div>'+
      '<div class="rp-split" data-rp="splitbox" hidden><p class="rp-hint" data-rp="splitlooking" role="status">'+TXT.splitLooking+'</p>'+
      '<div data-rp="splitchoice" hidden><label class="rf-confirm"><input type="checkbox" data-rp="split"><span>'+TXT.split+'</span></label>'+
      '<p class="rp-hint" data-rp="splitnote">'+TXT.splitHelp+'</p><div class="rp-preview" data-rp="preview" hidden></div>'+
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
      for(let n=1;n<=total;n++)if(!gone.has(n)){if(blank.get(blankKey(n))!==true)return n;if(!any)any=n}
      return any;
    }
    function shownCover(){return coverPick||firstKept()}
    // the pages customers will read: neither the deleted ones nor the page picked as the cover
    function kept(also){return total-gone.size-(coverPick||(also&&shownCover())?1:0)}
    function paintTile(el,cover){
      const n=Number(el.getAttribute("data-rp-page")),off=gone.has(n),isCover=n===cover,only=n===coverPick&&!off,maybe=suspects.has(n);
      el.classList.toggle("is-off",off);el.classList.toggle("is-cover",isCover);el.classList.toggle("is-coveronly",only);el.classList.toggle("is-suspect",maybe);
      const cut=isCover&&!off&&crop&&crop.url&&crop.page===n;
      el.querySelector(".rp-mark").textContent=off?TXT.removed:(isCover?[TXT.cover,cut&&TXT.cropped,only&&TXT.out].filter(Boolean).join(" · "):(maybe?TXT.suspect:""));
      const act=el.querySelector(".rp-act");act.textContent=off||only?TXT.undo:TXT.del;act.setAttribute("aria-pressed",off||only?"true":"false");
      el.querySelector('[data-rp="cover"]').hidden=off||only;
      el.querySelector('[data-rp="crop"]').hidden=off||!isCover||!cropAllowed||!Crop;
      const have=cache.get(n);
      setImg(el,have&&have.url);
    }
    function paint(){
      const cover=shownCover(),left=kept(),marked=coverPick?TXT.cover+": "+coverPick+TXT.page:"";
      host.querySelectorAll(".rp-tile").forEach(el=>paintTile(el,cover));
      q("suspects").hidden=!suspects.size;
      q("suspecthead").textContent=TXT.suspects+": "+suspects.size+" "+TXT.pages;
      const trouble=(left?"":" — "+TXT.none)+(left>MAX_PAGES?" — "+TXT.tooLong:"");
      q("summary").textContent=total+" "+TXT.pages+"، "+gone.size+" "+TXT.leftOut+(marked&&"، "+marked)+trouble;
      q("count").textContent=(left?left+" "+TXT.kept+" · "+gone.size+" "+TXT.gone+(marked&&" · "+marked):TXT.none)+(left>MAX_PAGES?" — "+TXT.tooLong:"");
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
    function pairHtml(n){
      return '<figure class="rp-pair" data-rp-sample="'+n+'"><figcaption>'+n+TXT.page+'</figcaption>'+
        '<div><span><img alt="" data-rp="before"><small>'+TXT.before+'</small></span><b aria-hidden="true">←</b>'+
        '<span><img alt="" data-rp="after"><small>'+TXT.after+'</small></span></div></figure>';
    }
    async function drawPreview(){
      const box=q("preview");
      previews.splice(0).forEach(u=>URL.revokeObjectURL(u));
      box.innerHTML="";box.hidden=!splitOn;
      if(!splitOn)return;
      box.innerHTML=samples.map(pairHtml).join("");
      for(const n of samples){
        for(const which of ["before","after"]){
          const url=await snapshot(n,which==="after").catch(()=>null);
          const img=box.querySelector('[data-rp-sample="'+n+'"] [data-rp="'+which+'"]');
          if(!url)continue;
          if(dead||!splitOn||!img){URL.revokeObjectURL(url);return}
          previews.push(url);img.src=url;
        }
      }
    }
    // the option, the preview and every page image follow the choice; blank pages and the cover are looked for again
    function setSplit(on){
      splitOn=!!on&&splitSeen;
      q("split").checked=splitOn;
      q("splitcancel").hidden=!splitOn;
      dropCrop();
      Array.from(cache.keys()).forEach(forget);
      removeSuspectTiles();
      paint();onChange();
      drawPreview();
      findCover().then(()=>{if(shown)host.querySelectorAll(".rp-tile").forEach(el=>{if(nearTiles.has(el)||!observers.length)thumb(Number(el.getAttribute("data-rp-page")),false)})});
    }
    const isWide=n=>queued(async()=>{const v=(await (await doc()).getPage(n)).getViewport({scale:1});return Split.isLandscape(v.width,v.height)});
    // Is any page landscape? A few pages spread over the book answer it for most PDFs; if none of those is, every other
    // page is asked (its size only, nothing is drawn), because a single landscape page is cut too.
    async function detectSplit(){
      if(!Split)return;
      const wide=[];
      try{
        const first=samplePages();
        for(const n of first){
          if(dead)break;
          if(await isWide(n))wide.push(n);
        }
        for(let n=1,asked=0;n<=total&&!wide.length&&!dead;n++){
          if(first.indexOf(n)>=0)continue;
          if(await isWide(n))wide.push(n);
          else if(++asked%RECYCLE_EVERY===0)await queued(drop);
        }
      }catch(e){}
      detecting=false;
      if(dead)return;
      wide.sort((a,b)=>a-b);
      // the preview: the first of them (the cover, when it is landscape) and three more spread over the book
      samples=Array.from(new Set([0,1,2,3].map(k=>wide[Math.round(k*(wide.length-1)/3)]))).filter(Boolean);
      splitSeen=wide.length>0;
      q("splitbox").hidden=!splitSeen;
      if(splitSeen){
        q("splitlooking").hidden=true;q("splitchoice").hidden=false;
        setSplit(true);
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
      if(crop&&crop.page!==shownCover())dropCrop();
      paint();onChange();findCover();
    }
    // The crop screen for the cover page. «بىكار قىلىش» there leaves everything as it was.
    async function openCrop(){
      if(!Crop||cropping||dead||!cropAllowed)return;
      cropping=true;
      let url=null;
      try{
        const n=await resolveCover();
        if(!n||dead)return;
        let found=null;
        url=await queued(()=>render(n,CROP_WIDTH,async canvas=>{
          if(!(crop&&crop.page===n)){
            const k=DETECT_EDGE/Math.max(canvas.width,canvas.height),small=document.createElement("canvas");
            small.width=Math.round(canvas.width*k);small.height=Math.round(canvas.height*k);
            const ctx=small.getContext("2d",{willReadFrequently:true});
            ctx.drawImage(canvas,0,0,small.width,small.height);
            found=Crop.detectFrame(ctx.getImageData(0,0,small.width,small.height));
            small.width=small.height=0;
          }
          return URL.createObjectURL(await jpeg(canvas,0.9));
        }));
        if(!url||dead)return;
        cropScreen=Crop.open({url,rect:crop&&crop.page===n?(crop.rect||Crop.FULL):found});
        const rect=await cropScreen.result;
        cropScreen=null;
        if(!rect||dead)return;
        const next={page:n,rect:Crop.isFull(rect)?null:rect,url:null};
        if(next.rect)next.url=URL.createObjectURL(await regionBlob(n,next.rect,600,0.85));
        dropCrop();crop=next;
        // the cover that was cropped stays the cover
        coverPick=n;
        paint();onChange();
      }finally{
        if(url)URL.revokeObjectURL(url);
        cropping=false;
      }
    }

    // Runs while the picker is open. Suspected blank pages are only shown for review: the owner decides what is left out.
    async function scanBlanks(){
      if(scanning)return;
      scanning=true;q("rescan").hidden=true;onChange();
      let failed=false,looked=0;
      try{
        for(let n=1;n<=total&&!dead&&shown;n++){
          if(!blank.has(blankKey(n))){
            q("scan").textContent=TXT.blankWork+" "+n+" / "+total;
            await look(n);
            // a long book: start the PDF afresh now and then, so the worker's memory does not keep growing
            if(++looked%RECYCLE_EVERY===0)await queued(drop);
          }
          if(!dead&&blank.get(blankKey(n))===true&&!gone.has(n)&&!reviewed.has(n)&&!suspects.has(n)){suspects.add(n);append(q("sgrid"),n);paint()}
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
      shown=true;saved={gone:new Set(gone),reviewed:new Set(reviewed),coverPick,crop:crop&&{page:crop.page,rect:crop.rect}};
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
        restoreCrop(saved.crop);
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
    // back to the crop from before the page screen was opened
    async function restoreCrop(old){
      if((crop&&crop.rect)===(old&&old.rect)&&(crop&&crop.page)===(old&&old.page))return;
      dropCrop();
      if(!old){paint();onChange();return}
      const next={page:old.page,rect:old.rect,url:null};
      crop=next;
      if(next.rect){
        const blob=await regionBlob(next.page,next.rect,600,0.85).catch(()=>null);
        if(!blob||crop!==next||dead)return;
        next.url=URL.createObjectURL(blob);
      }
      paint();onChange();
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
      else if(act==="toggle"){if(n===coverPick){coverPick=null;dropCrop()}else if(gone.has(n))gone.delete(n);else gone.add(n);note("");changed()}
      else if(act==="cover"){coverPick=n;changed()}
      else if(act==="zoom")zoom(n);
      else if(act==="crop")openCrop().catch(()=>{});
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
      kept,
      shownCover,
      resolveCover,
      // the cover crop. coverCrop(): what the owner saved for the page that is the cover ({page, rect}; rect null when a
      // crop was taken back), or null. cropUrl(): a picture of it. croppedCover(): the file to upload.
      openCrop,
      coverCrop:()=>{const c=cropNow();return c?{page:c.page,rect:c.rect}:null},
      cropUrl:()=>{const c=cropNow();return c?c.url:null},
      croppedCover:()=>{const c=cropNow();return c&&c.rect?regionBlob(c.page,c.rect,COVER_EDGE,0.9):Promise.resolve(null)},
      // the cover as large as it is stored, for looking at it: cropped when a crop was saved
      largeCover:async()=>{const c=cropNow(),n=(c&&c.rect&&c.page)||await resolveCover();return n?regionBlob(n,(c&&c.rect)||{x:0,y:0,w:1,h:1},COVER_EDGE,0.92):null},
      allowCrop(on){if(cropAllowed!==!!on){cropAllowed=!!on;paint()}},
      busy:()=>scanning||detecting,
      split:()=>splitOn,
      release,
      destroy(){
        dead=true;shown=false;stopObservers();
        if(cropScreen)cropScreen.close();
        dropCrop();
        Array.from(cache.keys()).forEach(forget);
        previews.splice(0).forEach(u=>URL.revokeObjectURL(u));
        host.onclick=null;host.onkeydown=null;host.onchange=null;host.innerHTML="";
        drop();
      }
    };
  }
  return {open,parseRange,isBlankPixels,cleanText,titleFromFileName,suggest,TXT,MAX_PAGES};
});

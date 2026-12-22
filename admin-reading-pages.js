(function(root,factory){
  "use strict";
  const api=factory(root);
  if(typeof module==="object"&&module.exports)module.exports=api;
  else root.KutadguReadingPages=api;
})(typeof self!=="undefined"?self:this,function(root){
  "use strict";
  // Page thumbnails of a PDF before upload: the owner leaves pages out and picks the cover page. The PDF itself is never
  // changed or rewritten; only the page numbers to leave out are sent, and the preparation runner skips them.
  // Memory: the file is read in pieces (never whole), one page is drawn at a time, and only thumbnails near the screen are
  // drawn, so a book of several hundred pages works in iPhone Safari.
  const PDFJS="/vendor/pdfjs/";
  const THUMB_WIDTH=200,BIG_WIDTH=900,MAX_PUBLISH_PAGES=740;
  const TXT={
    opening:"PDF ئېچىلىۋاتىدۇ…",openFailed:"بۇ PDF نى ئاچالمىدۇق. ھۆججەت بۇزۇلغان ياكى مەخپىي نومۇرلۇق بولۇشى مۇمكىن.",
    hint:"كېرەكسىز بەتنىڭ ئاستىدىكى «ئۆچۈرۈش» نى بېسىڭ. ئەسلى ھۆججىتىڭىز ئۆزگەرمەيدۇ. رەسىمنى بېسىپ چوڭايتىپ كۆرەلەيسىز.",
    blankBtn:"بوش بەتلەرنى تاللاش",blankWork:"بوش بەتلەر ئىزدىلىۋاتىدۇ",blankNone:"بوش بەت تېپىلمىدى.",blankFound:"بوش بەت ئۆچۈرۈلىدۇ دەپ بەلگىلەندى:",
    range:"بەت نومۇرى (مەسىلەن 1-3, 8)",rangeBtn:"ئۆچۈرۈش",rangeBad:"بەت نومۇرى توغرا ئەمەس.",restoreAll:"ھەممىنى ئەسلىگە قايتۇرۇش",
    del:"ئۆچۈرۈش",undo:"ئەسلىگە",cover:"مۇقاۋا",setCover:"مۇقاۋا قىلىش",removed:"ئۆچۈرۈلىدۇ",page:"-بەت",close:"تاقاش",
    kept:"بەت قالىدۇ",gone:"بەت ئۆچۈرۈلىدۇ",none:"ھېچ بولمىغاندا بىر بەت قېلىشى كېرەك.",
    tooLong:"بەت سانى بەك كۆپ: 740 بەتتىن ئۇزۇن كىتابنى ئېلان قىلالماسلىقىڭىز مۇمكىن."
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
   *   thumb(n) -> Promise<url>, doc, destroy()
   */
  async function open(host,opts){
    const file=opts.file,onChange=opts.onChange||function(){};
    host.innerHTML='<p class="rp-wait" role="status">'+TXT.opening+'</p>';
    let pdf;
    try{pdf=await openDocument(file)}catch(e){host.innerHTML='<p class="rp-wait" role="alert">'+TXT.openFailed+'</p>';throw e}
    const total=pdf.numPages,gone=new Set(),thumbs=new Map(),blank=new Map();
    let coverPick=null,dead=false,chain=Promise.resolve(),observer=null;

    // one drawing at a time: parallel renders of large scans run a phone out of memory
    function queued(job){const next=chain.then(()=>dead?null:job());chain=next.catch(()=>{});return next}
    async function draw(n,width){
      const page=await pdf.getPage(n);
      const base=page.getViewport({scale:1});
      const viewport=page.getViewport({scale:width/base.width});
      const canvas=document.createElement("canvas");
      canvas.width=Math.round(viewport.width);canvas.height=Math.round(viewport.height);
      const ctx=canvas.getContext("2d",{willReadFrequently:width===THUMB_WIDTH});
      ctx.fillStyle="#fff";ctx.fillRect(0,0,canvas.width,canvas.height);
      await page.render({canvasContext:ctx,viewport}).promise;
      if(width===THUMB_WIDTH)blank.set(n,isBlankPixels(ctx.getImageData(0,0,canvas.width,canvas.height).data,canvas.width,canvas.height));
      const blob=await new Promise(res=>canvas.toBlob(res,"image/jpeg",0.8));
      canvas.width=canvas.height=0;   // Safari keeps canvas memory until the size is cleared
      page.cleanup();
      return URL.createObjectURL(blob);
    }
    function thumb(n){
      if(thumbs.has(n))return thumbs.get(n);
      const p=queued(()=>draw(n,THUMB_WIDTH)).then(url=>{
        const img=host.querySelector('[data-rp-page="'+n+'"] img');
        if(img&&url){img.src=url;img.hidden=false}
        return url;
      });
      thumbs.set(n,p);
      p.catch(()=>thumbs.delete(n));
      return p;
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
      '<div class="rp-grid">'+tiles.join("")+'</div>'+
      '<p class="rp-count" data-rp="count" aria-live="polite"></p>';
    const q=name=>host.querySelector('[data-rp="'+name+'"]');
    const note=text=>{q("note").textContent=text||""};

    function firstKept(){
      for(let n=1;n<=total;n++)if(!gone.has(n)&&blank.get(n)!==true)return n;
      return null;
    }
    function shownCover(){return coverPick||firstKept()}
    function paint(){
      const cover=shownCover();
      host.querySelectorAll(".rp-tile").forEach(tile=>{
        const n=Number(tile.getAttribute("data-rp-page")),off=gone.has(n),isCover=n===cover;
        tile.classList.toggle("is-off",off);tile.classList.toggle("is-cover",isCover);
        tile.querySelector(".rp-mark").textContent=off?TXT.removed:(isCover?TXT.cover:"");
        const act=tile.querySelector(".rp-act");act.textContent=off?TXT.undo:TXT.del;act.setAttribute("aria-pressed",off?"true":"false");
        tile.querySelector(".rp-cov").hidden=off||isCover;
      });
      const kept=total-gone.size;
      q("count").textContent=(kept?kept+" "+TXT.kept+" · "+gone.size+" "+TXT.gone:TXT.none)+(kept>MAX_PUBLISH_PAGES?" — "+TXT.tooLong:"");
    }
    function changed(){if(coverPick&&gone.has(coverPick))coverPick=null;paint();onChange()}

    async function markBlanks(){
      const button=q("blank");button.disabled=true;
      let found=0;
      try{
        for(let n=1;n<=total&&!dead;n++){
          if(!blank.has(n)){note(TXT.blankWork+" "+n+" / "+total);await thumb(n)}
          if(blank.get(n)===true){if(!gone.has(n))found++;gone.add(n)}
        }
        note(found?TXT.blankFound+" "+found:TXT.blankNone);
      }finally{button.disabled=false;changed()}
    }
    async function zoom(n){
      const overlay=document.createElement("div");
      overlay.className="rp-zoom";overlay.setAttribute("role","dialog");overlay.setAttribute("aria-modal","true");
      overlay.innerHTML='<button type="button" class="rp-btn" data-rp="zclose">'+TXT.close+'</button><span>'+n+TXT.page+'</span><div><img alt=""></div>';
      host.appendChild(overlay);
      let url=null,closed=false;
      overlay.addEventListener("click",ev=>{if(ev.target===overlay||ev.target.getAttribute("data-rp")==="zclose"){closed=true;if(url)URL.revokeObjectURL(url);overlay.remove()}});
      url=await queued(()=>draw(n,BIG_WIDTH));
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
      else if(act==="blank")markBlanks();
      else if(act==="restore"){gone.clear();note("");changed()}
      else if(act==="range"){
        const pages=parseRange(q("rangetext").value,total);
        if(!pages){note(TXT.rangeBad);return}
        pages.forEach(p=>gone.add(p));q("rangetext").value="";note("");changed();
      }
    };
    host.onkeydown=ev=>{if(ev.key==="Enter"&&ev.target.getAttribute("data-rp")==="rangetext"){ev.preventDefault();q("range").click()}};

    if("IntersectionObserver" in root){
      observer=new IntersectionObserver(entries=>{
        entries.forEach(e=>{if(e.isIntersecting){observer.unobserve(e.target);thumb(Number(e.target.getAttribute("data-rp-page")))}});
      },{rootMargin:"600px 0px"});
      host.querySelectorAll(".rp-tile").forEach(t=>observer.observe(t));
    }else for(let n=1;n<=Math.min(total,60);n++)thumb(n);
    // the default cover is the first non-blank page: draw until it is known
    (async()=>{for(let n=1;n<=total&&!dead;n++){await thumb(n);if(blank.get(n)===false)break}if(!dead)paint()})().catch(()=>{});
    paint();

    return {
      pageCount:total,doc:pdf,thumb,
      excluded:()=>Array.from(gone).sort((a,b)=>a-b),
      coverPage:()=>coverPick,
      shownCover,
      destroy(){
        dead=true;if(observer)observer.disconnect();
        thumbs.forEach(p=>p.then(u=>{if(u)URL.revokeObjectURL(u)}).catch(()=>{}));
        host.onclick=null;host.onkeydown=null;host.innerHTML="";
        try{pdf.destroy()}catch(e){}
      }
    };
  }
  return {open,parseRange,isBlankPixels,cleanText,titleFromFileName,suggest,TXT,MAX_PUBLISH_PAGES};
});

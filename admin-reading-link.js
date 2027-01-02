(function(root,factory){
  "use strict";
  const api=factory(root);
  if(typeof module==="object"&&module.exports)module.exports=api;
  else root.KutadguReadingLink=api;
})(typeof self!=="undefined"?self:this,function(root){
  "use strict";
  // Linking a reading book that was added on its own to the printed book that is in the shop now. Nothing is ever
  // linked without a press on «باغلاش», and linking changes only the reading book's shop book (Stage 170).
  const TXT={ask:"بۇ كىتابنىڭ ئوقۇش نۇسخىسى بار، باغلايمۇ؟",link:"باغلاش",cancel:"بىكار قىلىش",unlink:"ئايرىۋېتىش",
    manual:"دۇكان كىتابىغا باغلاش",shopBook:"دۇكان كىتابى",readingBook:"ئوقۇش نۇسخىسى",author:"ئاپتور",pickOne:"بىرنى تاللاڭ.",
    search:"دۇكان كىتابىنىڭ نامىنى يېزىڭ",loading:"ئوقۇلۇۋاتىدۇ...",found:"كىتاب تېپىلدى",none:"تېپىلمىدى",taken:"ئوقۇش نۇسخىسى بار",
    saving:"ساقلىنىۋاتىدۇ...",linked:"باغلاندى.",unlinked:"ئايرىۋېتىلدى.",unlinkAsk:"دۇكان كىتابىدىن ئايرىۋېتەمسىز؟",
    unlinkNote:"ھېچقايسى كىتاب ئۆچۈرۈلمەيدۇ. پەقەت «باسما نۇسخىسى بار» قۇرى يوقايدۇ.",
    takenError:"بۇ دۇكان كىتابىغا باشقا ئوقۇش كىتابى باغلانغان.",already:"بۇ ئوقۇش كىتابى ئاللىقاچان دۇكان كىتابىغا باغلانغان. بەتنى يېڭىلاڭ.",
    notApproved:"تەستىقلانمىغان كىتابنى باغلاشقا بولمايدۇ.",checkFailed:"ئوقۇش نۇسخىسىنى تەكشۈرگىلى بولمىدى. «ھەقسىز ئوقۇش» بۆلىكىدىن قولدا باغلىيالايسىز.",
    loadFailed:"دۇكان كىتابلىرىنى ئوقۇيالمىدۇق. بىكار قىلىپ، قايتا سىناڭ.",
    deleteAsk:"راستىنلا ئۆچۈرەمسىز؟",deleteNote:"بۇ كىتاب ئوقۇرمەنلەردىن دەرھال يوقايدۇ، قايتۇرغىلى بولمايدۇ.",del:"ئۆچۈرۈش",deleting:"ئۆچۈرۈلۈۋاتىدۇ..."};
  const core=root.KutadguReadingAdminCore||(typeof require==="function"?require("./kutadgu-reading-admin-core.js"):null);

  // ------------------------------------------------------------------ comparing titles
  // Two titles are the same when they differ only in spaces, punctuation, marks, or letters people type for each other:
  // ى ې ي ی, then ۇ ۈ, then ە ھ ه ة, then ك ک, then ا أ إ آ, and ئ at the start of a word. A person still confirms.
  function normalizeTitle(value){
    return String(value==null?"":value).normalize("NFKC").toLowerCase()
      .replace(/[\u00ad\u0610-\u061a\u0640\u064b-\u065f\u0670\u06d6-\u06ed\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g,"")
      .replace(/[\u0660-\u0669]/g,d=>String(d.charCodeAt(0)-0x660)).replace(/[\u06f0-\u06f9]/g,d=>String(d.charCodeAt(0)-0x6f0))
      .replace(/[^\p{L}\p{N}]+/gu," ").trim()
      .replace(/[\u064a\u06cc\u06d0]/g,"\u0649").replace(/\u06c8/g,"\u06c7")
      .replace(/[\u0647\u06be\u0629\u06c0\u06c1]/g,"\u06d5").replace(/\u0643/g,"\u06a9")
      .replace(/[\u0622\u0623\u0625\u0671]/g,"\u0627").replace(/(^| )\u0626/g,"$1");
  }
  // reading books that are not linked yet and carry the new shop book's title
  function findMatches(title,editions){
    const want=normalizeTitle(title);
    if(!want)return [];
    return (editions||[]).filter(e=>e&&e.kind==="digital"&&!e.bookId&&normalizeTitle(e.title)===want);
  }
  // the search box: every book that matches, by the shop search's rules; part of a title with the spaces left out too
  const WORDS=["title","author","translator","publisher","category","isbn"];
  function searchBooks(query,books){
    const squeeze=t=>normalizeTitle(t).replace(/ /g,""),want=squeeze(query);
    if(!want)return [];
    const rank=root.KutadguSearchRank,holds=b=>squeeze(b.title).includes(want);
    const found=rank&&rank.searchList?rank.searchList(books,query,b=>WORDS.map(k=>b[k]||"").join(" "),holds).items:(books||[]).filter(holds);
    return core.sortPicks(rank,found,query);
  }

  // ------------------------------------------------------------------ the database
  const api=()=>root.KutadguAdminReading&&root.KutadguAdminReading._api;
  const errorText=error=>{
    const code=String(error&&error.code||"");
    if(/reading_copy_exists/.test(String(error&&error.message||"")))return TXT.taken;
    if(code==="23505")return TXT.takenError;
    if(code==="55006")return TXT.already;
    if(code==="22023")return TXT.notApproved;
    return root.KutadguReadingAdminCore.dbErrorText(error);
  };
  async function rows(asked){
    const r=await asked;
    if(r.error)throw r.error;
    return Array.isArray(r.data)?r.data:[];
  }
  const readingList=()=>rows(api().rpc("reading_admin_books",{p_limit:500}));
  // every reading book linked to a shop book or named after one, however long the list above is (Stage 204)
  const reservedBooks=()=>rows(api().rpc("reading_admin_reserved_books"));
  async function shopBooks(){
    const all=[];
    for(let from=0;;from+=1000){
      const r=await api().db.from("books").select("id,title,author,translator,publisher,category,isbn,image_url").eq("submission_status","approved").order("id",{ascending:true}).range(from,from+999);
      if(r.error)throw r.error;
      const part=Array.isArray(r.data)?r.data:[];
      all.push(...part);
      if(part.length<1000)return all;
    }
  }
  // Writes the link (or removes it with null). Returns the message to show, or null when it is done.
  async function save(editionId,bookId){
    const r=await api().rpc("reading_admin_link_book",{p_edition_id:editionId,p_book_id:bookId==null?null:Number(bookId)});
    if(r.error)return errorText(r.error);
    api().afterChange();
    return null;
  }

  // ------------------------------------------------------------------ the dialogs
  const el=(tag,cls,text)=>{const n=root.document.createElement(tag);if(cls)n.className=cls;if(text!=null)n.textContent=text;return n};
  function bookLine(cover,title,author,note){
    const line=el("span","rl-book"),pic=el("span","rl-pic");
    pic.innerHTML=root.KutadguReadingFlow.coverImg(cover,"rl-cover");
    const text=el("span","rl-text");
    text.appendChild(el("strong","",title||""));
    if(String(author||"").trim())text.appendChild(el("small","",TXT.author+": "+author));
    if(note)text.appendChild(el("small","rl-note",note));
    line.appendChild(pic);line.appendChild(text);
    return line;
  }
  // One dialog at a time. Resolves true when the change was made, false when it was cancelled.
  let queue=Promise.resolve();
  function inTurn(work){
    const run=queue.then(work);
    queue=run.catch(()=>{});
    return run;
  }
  function dialog(o){
    return new Promise(resolve=>{
      const doc=root.document,box=el("div","kn-dialog rl"),card=el("div","kn-dialog-card rl-card"+(o.warn?" rl-warn":""));
      box.setAttribute("role","dialog");box.setAttribute("aria-modal","true");box.setAttribute("aria-label",o.title);box.dir="rtl";
      const body=el("div","rl-body"),status=el("p","rl-status"),actions=el("div","kn-dialog-actions");
      status.setAttribute("role","status");
      const ok=el("button","kn-btn kn-btn-block "+(o.danger?"kn-btn-danger":"kn-btn-primary"),o.ok);
      const cancel=el("button","kn-btn kn-btn-block",TXT.cancel);
      ok.type=cancel.type="button";ok.dataset.rl="ok";cancel.dataset.rl="cancel";
      actions.appendChild(ok);actions.appendChild(cancel);
      card.appendChild(el("h3","",o.title));card.appendChild(body);card.appendChild(status);card.appendChild(actions);
      box.appendChild(card);
      let busy=false,ready=false,open=true;
      const close=done=>{open=false;doc.removeEventListener("keydown",keys,true);box.remove();resolve(done)};
      const keys=e=>{
        if(e.key!=="Escape"||e.defaultPrevented)return;
        // an open list of suggestions takes the first Escape
        if(e.target&&e.target.getAttribute&&e.target.getAttribute("aria-expanded")==="true")return;
        e.preventDefault();e.stopPropagation();
        if(!busy)close(false);
      };
      const ctl={body,status:text=>{status.textContent=text||""},ready:on=>{ready=!!on;ok.disabled=busy||!ready},close:done=>close(done),get open(){return open},get busy(){return busy}};
      ok.disabled=true;
      cancel.addEventListener("click",()=>close(false));
      ok.addEventListener("click",async()=>{
        if(busy||!ready)return;
        busy=true;ok.disabled=cancel.disabled=true;ctl.status(o.busyText||TXT.saving);
        let error=null;
        try{error=await o.act()}catch(e){error=errorText(e)}
        busy=false;cancel.disabled=false;ok.disabled=!ready;
        if(error)ctl.status(error);else close(true);
      });
      doc.addEventListener("keydown",keys,true);
      doc.body.appendChild(box);
      cancel.focus();
      o.fill(ctl);
    });
  }

  function askLink(book,matches){
    let picked=matches.length===1?matches[0]:null;
    return dialog({title:TXT.ask,ok:TXT.link,act:()=>save(picked.editionId,book.id),fill(ctl){
      const shop=el("p","rl-shop",TXT.shopBook+": "+book.title+(String(book.author||"").trim()?" · "+TXT.author+": "+book.author:""));
      const list=el("div","rl-list");
      list.setAttribute("role","radiogroup");list.setAttribute("aria-label",TXT.readingBook);
      matches.forEach(e=>{
        const item=el("label","rl-item"),radio=el("input");
        radio.type="radio";radio.name="rl-match";radio.value=e.editionId;radio.checked=picked===e;
        radio.addEventListener("change",()=>{picked=e;ctl.ready(true);ctl.status("")});
        item.appendChild(radio);item.appendChild(bookLine(e.covers||e.cover,e.title,e.author));
        list.appendChild(item);
      });
      ctl.body.appendChild(shop);ctl.body.appendChild(list);
      ctl.ready(!!picked);
      if(!picked)ctl.status(TXT.pickOne);
    }});
  }

  // After a new shop book is saved. Reading books with the same title are offered; without any, nothing appears.
  function offerForBooks(ids){
    const want=(ids||[]).map(Number).filter(n=>Number.isSafeInteger(n)&&n>0);
    return inTurn(async()=>{
      const A=api();
      if(!want.length||!A||!A.db)return;
      let books=[];
      try{
        const r=await A.db.from("books").select("id,title,author,submission_status").in("id",want);
        if(r.error)throw r.error;
        books=(r.data||[]).filter(b=>want.includes(Number(b.id))&&(!b.submission_status||b.submission_status==="approved"));
        for(const book of books){
          const [list,reserved]=await Promise.all([readingList(),reservedBooks()]);
          // a shop book that has, or once had, a reading copy cannot take a second one
          if(reserved.some(p=>Number(p.bookId)===Number(book.id))||core.formerCopies(reserved).some(c=>c.bookId===String(book.id)))continue;
          const matches=findMatches(book.title,list);
          if(!matches.length)continue;
          await root.KutadguReadingFlow.showCovers(matches);
          await askLink(book,matches);
        }
      }catch(e){if(root.KnUi)root.KnUi.showMessage(TXT.checkFailed)}
    });
  }

  // The manual way, from a reading book's row: search the shop books, pick one, confirm.
  function openPicker(edition){
    return inTurn(()=>{
      let picked=null;
      return dialog({title:TXT.manual,ok:TXT.link,act:()=>save(edition.editionId,picked.id),async fill(ctl){
        const mine=bookLine(edition.covers||edition.cover,edition.title,edition.author,TXT.readingBook);
        const field=el("label","rl-search"),input=el("input"),list=el("div","rl-list rl-results");
        field.appendChild(el("span","",TXT.search));
        input.type="search";input.autocomplete="off";input.value=edition.title||"";
        field.appendChild(input);
        const count=el("p","pick-count");
        count.setAttribute("role","status");
        ctl.body.appendChild(mine);ctl.body.appendChild(field);ctl.body.appendChild(count);ctl.body.appendChild(list);
        ctl.status(TXT.loading);
        let books,taken;
        try{
          const [all,editions]=await Promise.all([shopBooks(),reservedBooks()]);
          books=all;
          // linked to another reading book, or made into one that has since lost its link
          taken=new Set(editions.filter(e=>e.bookId&&e.editionId!==edition.editionId).map(e=>String(e.bookId))
            .concat(core.formerCopies(editions).filter(c=>c.editionId!==edition.editionId).map(c=>c.bookId)));
        }catch(e){ctl.status(TXT.loadFailed);return}
        if(!ctl.open)return;
        const show=()=>{
          const found=searchBooks(input.value,books);
          if(picked&&!found.includes(picked))picked=null;
          list.textContent="";
          found.forEach(b=>{
            const item=el("button","rl-item");
            item.type="button";item.dataset.book=String(b.id);item.disabled=taken.has(String(b.id));
            item.setAttribute("aria-pressed",String(picked===b));
            item.appendChild(bookLine(b.image_url,b.title,b.author,item.disabled?TXT.taken:""));
            item.addEventListener("click",()=>{
              picked=b;
              list.querySelectorAll(".rl-item").forEach(x=>x.setAttribute("aria-pressed",String(x===item)));
              ctl.ready(true);ctl.status("");
            });
            list.appendChild(item);
          });
          ctl.ready(!!picked);
          list.scrollTop=0;
          count.textContent=found.length?found.length+" "+TXT.found:(input.value.trim()?TXT.none:"");
          ctl.status("");
        };
        let typing=0;
        input.addEventListener("input",()=>{clearTimeout(typing);typing=setTimeout(show,250)});
        show();
        input.focus();input.select();
      }});
    });
  }

  function openUnlink(edition){
    return inTurn(()=>dialog({title:TXT.unlinkAsk,ok:TXT.unlink,danger:true,act:()=>save(edition.editionId,null),fill(ctl){
      ctl.body.appendChild(bookLine(edition.covers||edition.cover,edition.title,edition.author,TXT.readingBook));
      ctl.body.appendChild(el("p","rl-shop",TXT.shopBook+": "+(edition.shopTitle||"№"+edition.bookId)));
      ctl.body.appendChild(el("p","rl-shop",TXT.unlinkNote));
      ctl.ready(true);
    }}));
  }

  // Deleting a reading book, whatever its state. work() returns a message to show, or null when the book is gone.
  function openDelete(edition,work){
    return inTurn(()=>dialog({title:TXT.deleteAsk,ok:TXT.del,danger:true,warn:true,busyText:TXT.deleting,act:work,fill(ctl){
      ctl.body.appendChild(bookLine(edition.covers||edition.cover,edition.title,edition.author));
      ctl.body.appendChild(el("p","rl-shop rl-warning",TXT.deleteNote));
      ctl.ready(true);
    }}));
  }

  if(root.document){
    root.document.addEventListener("kutadgu:admin-book-saved",e=>{
      const d=e.detail||{};
      if(d.mode==="create"&&d.id)offerForBooks([d.id]);
    });
    root.document.addEventListener("kutadgu:admin-set-saved",e=>{
      const ids=e.detail&&e.detail.bookIds;
      if(ids&&ids.length)offerForBooks(ids);
    });
  }

  // the same dialog, one at a time, for the other reading screens
  const ask=o=>inTurn(()=>dialog(o));
  return {TXT,normalizeTitle,findMatches,searchBooks,offerForBooks,openPicker,openUnlink,openDelete,ask,bookLine,errorText};
});

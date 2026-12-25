/*
  «كىتاب تەلەپلىرى»: the books members asked for in the app, most asked first. A row can be linked to a book of the reading
  section (everyone who asked is told, and the notification opens that book), put together with another spelling of the same book,
  closed quietly (nobody is told) or deleted. Every step asks first and can be left with «بىكار قىلىش». Linked and closed requests
  stand folded away under «تاماملانغانلار». How many asked is shown here only.
*/
(function(root){
  "use strict";
  const CANCEL="بىكار قىلىش";
  const FAILED="مەشغۇلات مەغلۇپ بولدى. قايتا سىناڭ.";
  const GONE="بۇ تەلەپ ئاللىبۇرۇن يېپىلغان.";
  const state={host:null,rpc:null,imageUrl:null,items:[],done:[],total:0,books:null,panel:null,seq:0,busy:false};

  function esc(v){return String(v==null?"":v).replace(/[&<>"']/g,m=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[m]))}
  function when(v){try{return v?new Date(v).toLocaleDateString("ug-CN"):""}catch(e){return ""}}
  const errorText=error=>error&&error.code==="42501"?"بۇنىڭ ئۈچۈن ئىككى باسقۇچلۇق كىرىش كېرەك.":FAILED;
  async function call(name,args){
    try{return await state.rpc(name,args)}catch(e){return {data:null,error:{message:"network"}}}
  }
  function ask(title,text,label,kind){
    const actions=[{label,value:true,kind:kind||"primary"},{label:CANCEL,value:false}];
    const ui=root.KnUi;
    if(ui&&ui.openDialog)return ui.openDialog({title,text,actions});
    return Promise.resolve(root.confirm(title+"\n"+text));
  }
  function say(text){const el=state.host&&state.host.querySelector("[data-rq-status]");if(el){el.textContent=text||"";el.hidden=!text}}
  const find=id=>state.items.find(x=>x.id===id)||state.done.find(x=>x.id===id);

  function shell(){
    if(state.host.querySelector(".rq"))return;
    state.host.innerHTML='<details class="rq"><summary>كىتاب تەلەپلىرى <b data-rq-count></b></summary>'+
      '<p class="admin-help">ئەپتىن كەلگەن تەلەپلەر. كۆپ سورالغىنى ئۈستىدە تۇرىدۇ.</p>'+
      '<p class="admin-status" role="status" data-rq-status hidden></p><ul class="rq-list"></ul>'+
      '<details class="rq-done" hidden><summary>تاماملانغانلار</summary><ul class="rq-done-list"></ul></details></details>';
    state.host.addEventListener("click",onClick);
    state.host.addEventListener("input",ev=>{if(ev.target.matches("[data-rq-search]"))drawChoices(ev.target.value)});
  }
  const button=(act,label,extra)=>'<button type="button" class="kn-btn'+(extra||"")+'" data-rq="'+act+'">'+label+'</button>';
  // the photo of the cover a member sent with the request, small; a tap shows it large
  function thumb(x){
    const url=x.image&&state.imageUrl?state.imageUrl(x.image):"";
    return url?'<button type="button" class="rq-thumb" data-rq="zoom" aria-label="مۇقاۋا رەسىمىنى چوڭايتىش"><img src="'+esc(url)+'" alt="" loading="lazy"></button>':'';
  }
  function head(x,meta){
    return '<div class="rq-head">'+thumb(x)+'<div class="rq-words"><p class="rq-title"><strong dir="auto">'+esc(x.title)+'</strong>'+(x.author?'<span dir="auto">'+esc(x.author)+'</span>':'')+'</p>'+
      '<p class="rq-meta">'+meta+'</p></div></div>';
  }
  // a date stays whole and reads year first, also on a narrow screen
  const day=v=>'<bdi dir="ltr" class="rq-day">'+esc(when(v))+'</bdi>';
  const dates=x=>'تۇنجى: '+day(x.createdAt)+(x.lastAt?' · ئاخىرقى: '+day(x.lastAt):'');
  function rowHtml(x){
    const spellings=Array.isArray(x.spellings)&&x.spellings.length?' · باشقا يېزىلىشى: '+x.spellings.map(esc).join("، "):"";
    return '<li class="kn-card rq-item" data-id="'+esc(x.id)+'">'+head(x,esc(x.count)+' ئەزا سورىدى · '+dates(x)+spellings)+
      '<div class="rq-actions">'+button("added","كىتابقا باغلاش"," kn-btn-primary")+(state.items.length>1?button("merge","بىرلەشتۈرۈش"):"")+
        button("reject","يېپىش")+button("delete","ئۆچۈرۈش"," kn-btn-danger")+'</div>'+
      '<div class="rq-panel" hidden></div></li>';
  }
  function doneHtml(x){
    const what=x.status==="added"?'باغلاندى'+(x.bookTitle?': <bdi>'+esc(x.bookTitle)+'</bdi>':''):'يېپىلدى';
    return '<li class="kn-card rq-item" data-id="'+esc(x.id)+'">'+head(x,what+' · '+esc(x.count)+' ئەزا سورىدى · '+dates(x))+
      (x.note?'<p class="rq-note" dir="auto">'+esc(x.note)+'</p>':'')+
      '<div class="rq-actions">'+button("delete","ئۆچۈرۈش"," kn-btn-danger")+'</div></li>';
  }
  function draw(){
    state.panel=null;
    state.host.querySelector("[data-rq-count]").textContent=state.total?String(state.total):"";
    state.host.querySelector(".rq-list").innerHTML=state.items.map(rowHtml).join("")||'<li class="kn-empty">ھازىر كىتاب تەلىپى يوق.</li>';
    const done=state.host.querySelector(".rq-done");
    done.hidden=!state.done.length;
    done.querySelector(".rq-done-list").innerHTML=state.done.map(doneHtml).join("");
  }
  function zoom(url){
    const old=root.document.getElementById("rqZoom");if(old)old.remove();
    const box=root.document.createElement("div");
    box.id="rqZoom";box.className="rq-zoom";box.setAttribute("role","dialog");box.setAttribute("aria-modal","true");box.setAttribute("aria-label","مۇقاۋا رەسىمى");
    box.innerHTML='<img alt="مۇقاۋا رەسىمى"><button type="button" class="kn-btn">تاقاش</button>';
    box.querySelector("img").src=url;
    const shut=()=>{box.remove();root.document.removeEventListener("keydown",onKey)};
    const onKey=ev=>{if(ev.key==="Escape")shut()};
    box.addEventListener("click",shut);
    root.document.addEventListener("keydown",onKey);
    root.document.body.appendChild(box);
    box.querySelector("button").focus();
  }

  async function load(host,rpc,imageUrl){
    if(!host||!rpc)return;
    state.host=host;state.rpc=rpc;if(imageUrl)state.imageUrl=imageUrl;
    const seq=++state.seq;
    const r=await call("reading_admin_requests",{});
    if(seq!==state.seq)return;
    // a project without the table, or a session that may not read it, shows nothing rather than an empty promise
    if(r.error||!r.data||!Array.isArray(r.data.items)){host.hidden=true;return}
    host.hidden=false;shell();
    state.items=r.data.items;state.done=Array.isArray(r.data.done)?r.data.done:[];state.total=Number(r.data.total)||0;state.books=null;
    draw();
  }
  const reload=()=>load(state.host,state.rpc);

  function closePanel(){
    if(!state.panel)return;
    const p=state.panel.li.querySelector(".rq-panel");
    p.hidden=true;p.innerHTML="";state.panel=null;
  }
  // the chooser under a row: a book of the reading section (added) or another request (merge)
  function openPanel(li,mode){
    closePanel();
    state.panel={li,mode};
    const p=li.querySelector(".rq-panel");
    p.innerHTML='<p class="rq-pick">'+(mode==="added"?"قوشۇلغان كىتابنى تاللاڭ":"بۇنىڭغا قوشۇلىدىغان تەلەپنى تاللاڭ")+'</p>'+
      (mode==="added"?'<input type="text" data-rq-note maxlength="300" dir="auto" placeholder="ئەزالارغا قىسقا ئىزاھات (ئىختىيارىي)" aria-label="ئىزاھات" autocomplete="off">'+
        '<input type="search" data-rq-search placeholder="كىتاب ئىزدەش" aria-label="كىتاب ئىزدەش" autocomplete="off">':'')+
      '<p class="pick-count" data-rq-found role="status" hidden></p><ul class="rq-choices"></ul><button type="button" class="kn-btn" data-rq="close">'+CANCEL+'</button>';
    p.hidden=false;
    drawChoices("");
  }
  const plain=v=>{const n=root.KutadguReadingLink&&root.KutadguReadingLink.normalizeTitle;return n?n(v):String(v||"").toLowerCase()};
  function drawChoices(query){
    if(!state.panel)return;
    const {li,mode}=state.panel,list=li.querySelector(".rq-choices"),id=li.getAttribute("data-id");
    const choice=(key,title,sub)=>'<li><button type="button" class="rq-choice" data-rq="pick" data-key="'+esc(key)+'"><span dir="auto">'+esc(title)+'</span>'+(sub?'<small dir="auto">'+esc(sub)+'</small>':'')+'</button></li>';
    if(mode==="merge"){list.innerHTML=state.items.filter(x=>x.id!==id).map(x=>choice(x.id,x.title,x.count+" ئەزا")).join("");return}
    if(!state.books){list.innerHTML='<li class="kn-empty">يۈكلىنىۋاتىدۇ…</li>';return}
    const want=plain(query);
    // with nothing typed, the books whose name is nearest the request come first
    const title=plain((find(id)||{}).title);
    const near=b=>{const t=plain(b.title);return t&&title&&(t===title||t.indexOf(title)>=0||title.indexOf(t)>=0)?0:1};
    const rank=root.KutadguSearchRank,holds=b=>plain(b.title+" "+(b.author||"")).indexOf(want)>=0;
    const matched=!want?state.books:rank&&rank.searchList?rank.searchList(state.books,query,b=>b.title+" "+(b.author||""),holds).items:state.books.filter(holds);
    // all of them, in the same order as the other pickers; with nothing typed, the nearest names stay first
    const core=root.KutadguReadingAdminCore,ordered=core?core.sortPicks(rank,matched,query):matched.slice();
    const books=want?ordered:ordered.sort((a,b)=>near(a)-near(b));
    const found=li.querySelector("[data-rq-found]");
    found.hidden=!!books.length&&!want;
    found.textContent=books.length?books.length+" كىتاب تېپىلدى":"تېپىلمىدى";
    list.innerHTML=books.map(b=>choice(b.editionId,b.title,b.author)).join("");
    list.scrollTop=0;
  }
  async function loadBooks(){
    if(state.books)return;
    const r=await call("reading_admin_books",{p_limit:500});
    if(r.error||!Array.isArray(r.data)){say(errorText(r.error));closePanel();return}
    state.books=r.data.filter(b=>b.status==="published"&&b.audience==="public");
    const input=state.panel&&state.panel.li.querySelector("[data-rq-search]");
    drawChoices(input?input.value:"");
  }

  async function finish(name,args,done){
    state.busy=true;
    const r=await call(name,args);
    state.busy=false;
    const result=r.data&&r.data.result;
    await reload();
    say(r.error?errorText(r.error):result==="ok"?done(r.data):result==="gone"?GONE:FAILED);
  }
  async function onClick(ev){
    const b=ev.target.closest("[data-rq]");if(!b||state.busy)return;
    const li=b.closest(".rq-item");if(!li)return;
    const item=find(li.getAttribute("data-id"));if(!item)return;
    const what=b.getAttribute("data-rq");
    if(what==="zoom"){zoom(b.querySelector("img").src);return}
    say("");
    if(what==="close"){closePanel();return}
    if(what==="added"){openPanel(li,"added");await loadBooks();return}
    if(what==="merge"){openPanel(li,"merge");return}
    if(what==="reject"){
      closePanel();
      if(!(await ask("بۇ تەلەپنى ياپامسىز؟",item.title+"\nئەزالارغا ئۇقتۇرۇش ئەۋەتىلمەيدۇ.","يېپىش")))return;
      await finish("reading_admin_request_reject",{p_id:item.id},()=>"يېپىلدى.");
      return;
    }
    if(what==="delete"){
      closePanel();
      if(!(await ask("بۇ تەلەپنى ئۆچۈرەمسىز؟",item.title+"\nتەلەپ پۈتۈنلەي ئۆچۈرۈلىدۇ. ئەزالارغا ئۇقتۇرۇش ئەۋەتىلمەيدۇ.","ئۆچۈرۈش","danger")))return;
      await finish("reading_admin_request_delete",{p_id:item.id},()=>"ئۆچۈرۈلدى.");
      return;
    }
    if(what!=="pick"||!state.panel)return;
    const key=b.getAttribute("data-key");
    if(state.panel.mode==="merge"){
      const other=find(key);if(!other)return;
      if(!(await ask("بىرلەشتۈرەمسىز؟","«"+other.title+"» دېگەن تەلەپ «"+item.title+"» غا قوشۇلىدۇ.","بىرلەشتۈرۈش")))return;
      await finish("reading_admin_request_merge",{p_into:item.id,p_from:other.id},()=>"بىرلەشتۈرۈلدى.");
      return;
    }
    const book=(state.books||[]).find(x=>x.editionId===key);if(!book)return;
    // the database wants the reading key of the book, which the list carries beside its id
    const editionKey=book.editionKey||book.editionId;
    const field=li.querySelector("[data-rq-note]"),note=field?field.value.trim():"";
    if(!(await ask("ئۇقتۇرۇش ئەۋەتەمسىز؟","تەلەپ قىلغان كىتابىڭىز كەلدى\n"+book.title+(note?"\n\nئىزاھات: "+note:"")+"\n\nسورىغان ئەزا: "+item.count,"ئەۋەتىش")))return;
    await finish("reading_admin_request_added",Object.assign({p_id:item.id,p_edition_key:editionKey},note?{p_note:note}:{}),()=>"باغلاندى. سورىغان ئەزالارغا خەۋەر قىلىندى.");
  }

  root.KutadguReadingRequests={load,clear(){state.seq+=1;state.items=[];state.done=[];state.total=0;state.books=null;state.panel=null;if(state.host)state.host.querySelectorAll(".rq-list,.rq-done-list").forEach(h=>{h.innerHTML=""})}};
})(typeof self!=="undefined"?self:this);

/*
  «كىتاب تەلەپلىرى»: the books members asked for in the app, most asked first. A row can be closed as added (everyone who asked
  is told, and the notification opens that book), rejected (nobody is told) or put together with another spelling of the same book.
  Every step asks first and can be left with «بىكار قىلىش».
*/
(function(root){
  "use strict";
  const CANCEL="بىكار قىلىش";
  const FAILED="مەشغۇلات مەغلۇپ بولدى. قايتا سىناڭ.";
  const GONE="بۇ تەلەپ ئاللىبۇرۇن يېپىلغان.";
  const state={host:null,rpc:null,items:[],total:0,books:null,panel:null,seq:0,busy:false};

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
  const find=id=>state.items.find(x=>x.id===id);

  function shell(){
    if(state.host.querySelector(".rq"))return;
    state.host.innerHTML='<details class="rq"><summary>كىتاب تەلەپلىرى <b data-rq-count></b></summary>'+
      '<p class="admin-help">ئەپتىن كەلگەن تەلەپلەر. كۆپ سورالغىنى ئۈستىدە تۇرىدۇ.</p>'+
      '<p class="admin-status" role="status" data-rq-status hidden></p><ul class="rq-list"></ul></details>';
    state.host.addEventListener("click",onClick);
    state.host.addEventListener("input",ev=>{if(ev.target.matches("[data-rq-search]"))drawChoices(ev.target.value)});
  }
  function rowHtml(x){
    const spellings=Array.isArray(x.spellings)&&x.spellings.length?' · باشقا يېزىلىشى: '+x.spellings.map(esc).join("، "):"";
    const button=(act,label,extra)=>'<button type="button" class="kn-btn'+(extra||"")+'" data-rq="'+act+'">'+label+'</button>';
    return '<li class="kn-card rq-item" data-id="'+esc(x.id)+'">'+
      '<p class="rq-title"><strong dir="auto">'+esc(x.title)+'</strong>'+(x.author?'<span dir="auto">'+esc(x.author)+'</span>':'')+'</p>'+
      '<p class="rq-meta">'+esc(x.count)+' ئەزا سورىدى · '+esc(when(x.createdAt))+spellings+'</p>'+
      '<div class="rq-actions">'+button("added","قوشۇلدى"," kn-btn-primary")+button("reject","رەت قىلىش"," kn-btn-danger")+
        (state.items.length>1?button("merge","بىرلەشتۈرۈش"):"")+'</div>'+
      '<div class="rq-panel" hidden></div></li>';
  }
  function draw(){
    state.panel=null;
    state.host.querySelector("[data-rq-count]").textContent=state.total?String(state.total):"";
    state.host.querySelector(".rq-list").innerHTML=state.items.map(rowHtml).join("")||'<li class="kn-empty">ھازىر كىتاب تەلىپى يوق.</li>';
  }

  async function load(host,rpc){
    if(!host||!rpc)return;
    state.host=host;state.rpc=rpc;
    const seq=++state.seq;
    const r=await call("reading_admin_requests",{});
    if(seq!==state.seq)return;
    // a project without the table, or a session that may not read it, shows nothing rather than an empty promise
    if(r.error||!r.data||!Array.isArray(r.data.items)){host.hidden=true;return}
    host.hidden=false;shell();
    state.items=r.data.items;state.total=Number(r.data.total)||0;state.books=null;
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
      (mode==="added"?'<input type="search" data-rq-search placeholder="كىتاب ئىزدەش" aria-label="كىتاب ئىزدەش" autocomplete="off">':'')+
      '<ul class="rq-choices"></ul><button type="button" class="kn-btn" data-rq="close">'+CANCEL+'</button>';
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
    const books=state.books.filter(b=>!want||plain(b.title+" "+(b.author||"")).indexOf(want)>=0).sort((a,b)=>near(a)-near(b)).slice(0,30);
    list.innerHTML=books.map(b=>choice(b.editionId,b.title,b.author)).join("")||'<li class="kn-empty">كىتاب تېپىلمىدى.</li>';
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
    say("");
    if(what==="close"){closePanel();return}
    if(what==="added"){openPanel(li,"added");await loadBooks();return}
    if(what==="merge"){openPanel(li,"merge");return}
    if(what==="reject"){
      closePanel();
      if(!(await ask("رەت قىلامسىز؟",item.title+"\nئەزالارغا ئۇقتۇرۇش ئەۋەتىلمەيدۇ.","رەت قىلىش","danger")))return;
      await finish("reading_admin_request_reject",{p_id:item.id},()=>"رەت قىلىندى.");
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
    if(!(await ask("ئۇقتۇرۇش ئەۋەتەمسىز؟","سىز تەلەپ قىلغان كىتاب قوشۇلدى: "+book.title+"\n\nسورىغان ئەزا: "+item.count,"ئەۋەتىش")))return;
    await finish("reading_admin_request_added",{p_id:item.id,p_edition_key:editionKey},()=>"قوشۇلدى. سورىغان ئەزالارغا خەۋەر قىلىندى.");
  }

  root.KutadguReadingRequests={load,clear(){state.seq+=1;state.items=[];state.total=0;state.books=null;state.panel=null;if(state.host){const h=state.host.querySelector(".rq-list");if(h)h.innerHTML=""}}};
})(typeof self!=="undefined"?self:this);

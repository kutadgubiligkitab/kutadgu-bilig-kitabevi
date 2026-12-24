/*
  «ئاپتورلار»: a photo and short biography for an author's page, and merging two spellings of one author.
  Merging only changes how the author pages group names. Books, prices, orders and stock are never touched.
*/
(function(root){
  "use strict";
  const $=s=>document.querySelector(s);
  const CANCEL="بىكار قىلىش",BUCKET="reading-avatars",PAGE=40;
  const state={db:null,seq:0,authors:[],groups:[],picked:new Set(),editing:null,file:null,removePhoto:false,q:"",shown:PAGE};

  function esc(v){return String(v==null?"":v).replace(/[&<>"']/g,m=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[m]))}
  async function rpc(name,args){
    if(!state.db)return {data:null,error:{message:"no_db"}};
    let timer=null;
    const slow=new Promise(resolve=>{timer=setTimeout(()=>resolve({data:null,error:{message:"network",code:"timeout"}}),30000)});
    try{return await Promise.race([state.db.rpc(name,args||{}),slow])}
    catch(e){return {data:null,error:{message:"network"}}}
    finally{clearTimeout(timer)}
  }
  const errorText=error=>error&&error.code==="42501"?"بۇنىڭ ئۈچۈن ئىككى باسقۇچلۇق كىرىش كېرەك.":
    error&&error.code==="P0608"?"بۇ ئىسىم باشقا ئىسىمغا بىرلەشتۈرۈلگەن. بەتنى يېڭىلاڭ.":"مەشغۇلات مەغلۇپ بولدى. قايتا سىناڭ.";
  function ask(title,text,label,kind){
    const ui=root.KnUi,actions=[{label,value:true,kind:kind||"primary"},{label:CANCEL,value:false}];
    if(ui&&ui.openDialog)return ui.openDialog({title,text,actions});
    return Promise.resolve(root.confirm(title+"\n"+text));
  }
  const host=()=>$("#knAuthorsHost");
  function say(text){const el=host()&&host().querySelector("[data-au-status]");if(el){el.textContent=text||"";el.hidden=!text}}
  function photoUrl(path){
    try{return path?state.db.storage.from(BUCKET).getPublicUrl(path).data.publicUrl:""}catch(e){return ""}
  }
  const byId=id=>state.authors.find(a=>a.id===id);

  function shell(h){
    if(h.querySelector("[data-au-list]"))return;
    h.innerHTML='<div class="kn-card"><h2>ئاپتورلار</h2><p class="kn-hint">ئاپتور بېتىدە كۆرۈنىدىغان رەسىم ۋە قىسقا تەرجىمىھال. ئىككى خىل يېزىلغان بىر ئىسىمنى بىرلەشتۈرۈش كىتاب، باھا، زاكاز ۋە ئامبارنى ئۆزگەرتمەيدۇ.</p>'+
      '<label class="kn-field"><span>ئاپتور ئىزدەش</span><input type="search" data-au-search></label></div>'+
      '<p class="kn-hint" data-au-status role="status" hidden></p>'+
      '<div data-au-merge></div>'+
      '<details class="kn-fold kn-card" data-au-fold><summary>ئوخشاپ قالغان ئىسىملار</summary><p class="kn-hint">بۇلار پەقەت تەۋسىيە. ھېچقايسىسى ئۆزلۈكىدىن بىرلەشتۈرۈلمەيدۇ.</p><div data-au-groups></div></details>'+
      '<ul class="cm-list" data-au-list></ul><button type="button" class="kn-btn" data-au="more" hidden>تېخىمۇ كۆپ</button>';
    h.addEventListener("click",onClick);
    h.addEventListener("change",onChange);
    h.querySelector("[data-au-search]").addEventListener("input",e=>{state.q=e.target.value.trim();state.shown=PAGE;paintList()});
  }

  function matches(a){
    if(!state.q)return true;
    const core=root.KutadguAuthorsCore,q=core.key(state.q);
    return core.key(a.name).includes(q)||(a.merged||[]).some(m=>core.key(m.name).includes(q));
  }

  function editorHtml(a){
    const photo=state.removePhoto?"":photoUrl(a.photo);
    return '<form class="au-editor" data-au-form>'+
      '<div class="au-photo">'+(photo?'<img src="'+esc(photo)+'" alt="" data-au-preview>':'<img alt="" data-au-preview hidden>')+'</div>'+
      '<label class="kn-field"><span>رەسىم (ئىختىيارىي)</span><input type="file" accept="image/*" data-au-file></label>'+
      (a.photo&&!state.removePhoto?'<button type="button" class="kn-btn" data-au="remove-photo">رەسىمنى ئۆچۈرۈش</button>':'')+
      '<label class="kn-field"><span>قىسقا تەرجىمىھال</span><textarea name="bio" rows="5" maxlength="2000">'+esc(a.draft!=null?a.draft:a.bio)+'</textarea></label>'+
      ((a.merged||[]).length?'<div class="au-merged"><p class="cm-reason">بىرلەشتۈرۈلگەن ئىسىملار:</p><ul class="cm-list">'+a.merged.map(m=>'<li class="cm-row"><span>'+esc(m.name)+'</span>'+
        '<button type="button" class="kn-btn" data-au="unmerge" data-merged="'+esc(m.id)+'">ئايرىۋېتىش</button></li>').join("")+'</ul></div>':'')+
      '<div class="cm-actions"><button type="submit" class="kn-btn kn-btn-primary">ساقلاش</button><button type="button" class="kn-btn" data-au="cancel">'+CANCEL+'</button></div></form>';
  }

  function paintList(){
    const h=host();if(!h)return;
    const found=state.authors.filter(matches);
    h.querySelector("[data-au-list]").innerHTML=found.slice(0,state.shown).map(a=>'<li class="kn-card au-row" data-author="'+esc(a.id)+'">'+
      '<div class="au-head"><label class="au-pick"><input type="checkbox" data-au-pick'+(state.picked.has(a.id)?" checked":"")+' aria-label="'+esc(a.name)+' نى تاللاش"></label>'+
      '<span class="au-name">'+esc(a.name)+'</span><span class="cm-reason">'+(Number(a.books)||0)+' كىتاب</span>'+
      (state.editing===a.id?'':'<button type="button" class="kn-btn" data-au="edit">تەھرىرلەش</button>')+'</div>'+
      (state.editing===a.id?editorHtml(a):'')+'</li>').join("")||'<li class="kn-empty">ئاپتور تېپىلمىدى.</li>';
    h.querySelector('[data-au="more"]').hidden=found.length<=state.shown;
  }

  // the names of one merge, with the one that stays chosen by the owner
  function mergeCard(list,name,checked){
    return '<div class="kn-card au-merge" data-au-merge-card><ul class="cm-list">'+list.map((a,i)=>'<li class="cm-row">'+
      '<label><input type="checkbox" data-au-include value="'+esc(a.id)+'"'+(checked?" checked":"")+'> '+esc(a.name)+' <span class="cm-reason">('+(Number(a.books)||0)+' كىتاب)</span></label>'+
      '<label class="au-keep"><input type="radio" name="'+name+'" data-au-keep value="'+esc(a.id)+'"'+(i===0?" checked":"")+'> ئاساسىي ئىسىم</label></li>').join("")+
      '</ul><div class="cm-actions"><button type="button" class="kn-btn kn-btn-primary" data-au="merge">بىرلەشتۈرۈش</button>'+
      '<button type="button" class="kn-btn" data-au="merge-cancel">'+CANCEL+'</button></div></div>';
  }
  function paintMerge(){
    const h=host();if(!h)return;
    const picked=Array.from(state.picked).map(byId).filter(Boolean).sort((a,b)=>(b.books||0)-(a.books||0));
    h.querySelector("[data-au-merge]").innerHTML=picked.length>1?mergeCard(picked,"au-keep-picked",true):
      (picked.length===1?'<p class="kn-hint">بىرلەشتۈرۈش ئۈچۈن يەنە بىر ئىسىمنى تاللاڭ.</p>':"");
    h.querySelector("[data-au-groups]").innerHTML=state.groups.map((g,i)=>mergeCard(g,"au-keep-"+i,false)).join("")||'<p class="kn-empty">ئوخشاپ قالغان ئىسىم تېپىلمىدى.</p>';
  }

  async function load(){
    const h=host();if(!h)return;
    shell(h);
    const mine=++state.seq;
    const r=await rpc("reading_admin_authors");
    if(mine!==state.seq)return;
    say(r.error?errorText(r.error):"");
    if(r.error)return;
    state.authors=r.data||[];
    state.groups=root.KutadguAuthorsCore.suspected(state.authors);
    state.picked=new Set(Array.from(state.picked).filter(byId));
    paintMerge();paintList();
  }

  function closeEditor(){
    const a=state.editing&&byId(state.editing);
    if(a)delete a.draft;
    state.editing=null;state.file=null;state.removePhoto=false;
  }

  // a square photo of at most 512 pixels
  async function shrink(file){
    const bitmap=await createImageBitmap(file);
    const side=Math.min(bitmap.width,bitmap.height),size=Math.min(side,512);
    const canvas=document.createElement("canvas");canvas.width=size;canvas.height=size;
    canvas.getContext("2d").drawImage(bitmap,(bitmap.width-side)/2,(bitmap.height-side)/2,side,side,0,0,size,size);
    if(bitmap.close)bitmap.close();
    return new Promise((resolve,reject)=>canvas.toBlob(b=>b?resolve(b):reject(new Error("image")),"image/jpeg",0.85));
  }

  async function onClick(ev){
    const b=ev.target.closest("[data-au]");if(!b||b.disabled)return;
    const what=b.getAttribute("data-au"),row=b.closest("[data-author]");
    if(what==="more"){state.shown+=PAGE;paintList();return}
    if(what==="edit"){closeEditor();state.editing=row.getAttribute("data-author");say("");paintList();return}
    if(what==="cancel"){closeEditor();say("");paintList();return}
    if(what==="remove-photo"){
      const a=byId(state.editing);a.draft=row.querySelector('[name="bio"]').value;
      state.removePhoto=true;state.file=null;paintList();return;
    }
    if(what==="merge-cancel"){
      const card=b.closest("[data-au-merge-card]");
      if(card.parentNode.hasAttribute("data-au-merge")){state.picked.clear();paintMerge();paintList()}
      else card.querySelectorAll("[data-au-include]").forEach(x=>{x.checked=false});
      return;
    }
    if(what==="unmerge"){
      const id=b.getAttribute("data-merged");
      if(!(await ask("بۇ ئىسىمنى ئايرىۋېتەمسىز؟","ئۇ قايتىدىن ئايرىم ئاپتور بولۇپ كۆرۈنىدۇ.","ئايرىۋېتىش")))return;
      b.disabled=true;
      const r=await rpc("reading_admin_author_unmerge",{p_id:id});
      closeEditor();await load();
      if(r.error)say(errorText(r.error));
      return;
    }
    if(what==="merge"){
      const card=b.closest("[data-au-merge-card]"),keep=card.querySelector("[data-au-keep]:checked").value;
      const others=Array.from(card.querySelectorAll("[data-au-include]:checked")).map(x=>x.value).filter(id=>id!==keep);
      if(!others.length){say("ئاساسىي ئىسىمدىن باشقا كەم دېگەندە بىر ئىسىمنى تاللاڭ.");return}
      const names=others.map(id=>byId(id).name).join("، ");
      if(!(await ask("ئىسىملارنى بىرلەشتۈرەمسىز؟","«"+names+"» → «"+byId(keep).name+"»","بىرلەشتۈرۈش")))return;
      b.disabled=true;
      const r=await rpc("reading_admin_author_merge",{p_keep:keep,p_others:others});
      state.picked.clear();closeEditor();await load();
      say(r.error?errorText(r.error):"بىرلەشتۈرۈلدى.");
    }
  }
  function onChange(ev){
    const pick=ev.target.closest("[data-au-pick]");
    if(pick){
      const id=pick.closest("[data-author]").getAttribute("data-author");
      if(pick.checked)state.picked.add(id);else state.picked.delete(id);
      paintMerge();return;
    }
    const file=ev.target.closest("[data-au-file]");
    if(file&&file.files&&file.files[0]){
      state.file=file.files[0];state.removePhoto=false;
      const img=file.closest("[data-au-form]").querySelector("[data-au-preview]");
      img.src=URL.createObjectURL(state.file);img.hidden=false;
    }
  }
  async function save(ev){
    if(!ev.target.matches("[data-au-form]"))return;
    ev.preventDefault();
    const form=ev.target,a=byId(state.editing);if(!a)return;
    const submit=form.querySelector('[type="submit"]');submit.disabled=true;
    let photo=state.removePhoto?"":(a.photo||"");
    if(state.file){
      try{
        const path="authors/"+root.crypto.randomUUID()+".jpg";
        const up=await state.db.storage.from(BUCKET).upload(path,await shrink(state.file),{contentType:"image/jpeg"});
        if(up.error)throw up.error;
        photo=path;
      }catch(e){submit.disabled=false;say("رەسىمنى يۈكلىگىلى بولمىدى. باشقا رەسىم تاللاڭ.");return}
    }
    const r=await rpc("reading_admin_author_save",{p_author_id:a.id,p_bio:form.bio.value.trim(),p_photo_path:photo});
    submit.disabled=false;
    if(r.error){say(errorText(r.error));return}
    closeEditor();await load();say("ساقلاندى.");
  }

  function init(opts){state.db=opts&&opts.db}
  function clear(){
    state.seq+=1;state.authors=[];state.groups=[];state.picked.clear();state.q="";state.shown=PAGE;
    state.editing=null;state.file=null;state.removePhoto=false;
    const h=host();if(h){const fresh=h.cloneNode(false);h.replaceWith(fresh)}
  }
  if(root.document)root.document.addEventListener("submit",save);

  root.KutadguAdminAuthors={init,clear,load};
})(typeof self!=="undefined"?self:this);

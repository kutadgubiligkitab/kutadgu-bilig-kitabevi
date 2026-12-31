/*
  The reading community on the admin page: reported comments, stopped members, the blocked-word list,
  «بۈگۈنكى سۆز», and the two notifications the owner sends by hand (new reading book, shop pickup).
  Every send shows a preview first; nothing goes out before the owner agrees.
*/
(function(root){
  "use strict";
  const $=s=>document.querySelector(s);
  const state={db:null,seq:0,open:true,editing:null,quotes:[],words:[],posts:[],morePosts:false,reports:[],settings:null,rulesDirty:false};

  const REASONS={political:"سىياسىي",factional:"گۇرۇھۋازلىق",insult:"ھاقارەت",spam:"ئېلان ياكى ئەخلەت ئۇچۇر",abuse:"ھاقارەت ياكى پاراكەندىچىلىك",hate:"ئۆچمەنلىك سۆزى",sexual:"ئەدەپسىز مەزمۇن",
    violence:"زوراۋانلىق ياكى تەھدىت",privacy:"شەخسىي ئۇچۇر",other:"باشقا",blocked:"ئەزا بۇ يازغۇچىنى توسقان"};
  const RESOLVED={hidden:"يوشۇرۇلدى",removed:"ئۆچۈرۈلدى",banned:"يازغۇچى توسۇلدى",dismissed:"مەسىلە يوق"};
  // what the shop can do with a reported text, a member or a topic; every one is asked first
  const ACTIONS={
    hide:{label:"يوشۇرۇش",kind:"",ask:"يوشۇرامسىز؟",text:"باشقىلارغا كۆرۈنمەيدۇ. كېيىن ئەسلىگە قايتۇرغىلى بولىدۇ."},
    delete:{label:"ئۆچۈرۈش",kind:"danger",ask:"بۇنى ئۆچۈرەمسىز؟",text:"ئۇ ئەپتە كۆرۈنمەيدۇ."},
    ok:{label:"مەسىلە يوق",kind:"",ask:"مەسىلە يوق دەپ يېپەمسىز؟",text:"ئەرز يېپىلىدۇ. يوشۇرۇلغان بولسا قايتا كۆرۈنىدۇ."},
    restore:{label:"ئەسلىگە قايتۇرۇش",kind:"",ask:"ئەسلىگە قايتۇرامسىز؟",text:"يوشۇرۇلغان مەزمۇن قايتا ھەممىگە كۆرۈنىدۇ."},
    remove_photo:{label:"رەسىمنى ئۆچۈرۈش",kind:"danger",ask:"ئەزانىڭ رەسىمىنى ئۆچۈرەمسىز؟",text:"ئورنىغا ئىسمىنىڭ بىرىنچى ھەرپى كۆرۈنىدۇ."},
    clear_bio:{label:"تونۇشتۇرۇشنى ئۆچۈرۈش",kind:"danger",ask:"ئەزانىڭ قىسقا تونۇشتۇرۇشىنى ئۆچۈرەمسىز؟",text:"تونۇشتۇرۇش بوش قالىدۇ."},
    ban:{label:"توسۇش",kind:"danger"}
  };
  // the parts of «سۆھبەت» that can be tried by the shop alone before members see them
  const FEATURES={types:"يازما تۈرلىرى ۋە كىتاب تەۋسىيەسى",long_text:"ئۇزۇن يازما ۋە خالىغان ۋاقىتتا تەھرىرلەش",drafts:"داۋاملىشىۋاتقان يازمىلار",
    selected:"تاللانغان يازما",quotes:"ئىنكاستىن نەقىل ئېلىش",rules:"يېڭى قائىدە ئېكرانى",style:"خەت نۇسخىسى ۋە قەغەز رەڭگى",requests:"كىتاب تەلەپلىرى (يېڭى)",notes:"كىتاب خاتىرىلىرىم"};
  // a post's own font and paper (Stage 181); null while that choice is switched off
  const FONTS=["normal","book","calligraphy"],COLORS=["white","green","gold","blue","rose"];
  const MODES={off:"تاقاق",admin:"پەقەت باشقۇرغۇچى",all:"ھەممىگە"};
  const KINDS={comment:"كىتاب ئىنكاسى",post:"سۆھبەت يازمىسى",reply:"سۆھبەت ئىنكاسى",member:"ئوقۇرمەن بېتى",note:"ئەرز قىلىنغان كىتاب خاتىرىسى"};
  const TOPICS={books:"كىتاب ھەققىدە",history:"تارىخ",language:"تىل ۋە ئەدەبىيات",verse:"ئايەت ۋە ھەدىس",sayings:"پايدىلىق سۆزلەر",other:"باشقا",
    poem:"شېئىر",article:"ماقالە",review:"ئوبزور",opinion:"كۆز قاراش",creative:"ئەدەبىي ئىجادىيەت",recommend:"كىتاب تەۋسىيەسى",free:"ئىختىيارىي يازما"};
  const FAILED="مەشغۇلات مەغلۇپ بولدى. قايتا سىناڭ.";
  const CANCEL="بىكار قىلىش";

  function esc(v){return String(v==null?"":v).replace(/[&<>"']/g,m=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[m]))}
  function when(v){try{return v?new Date(v).toLocaleString("ug-CN",{hour12:false}):""}catch(e){return ""}}
  async function rpc(name,args){
    if(!state.db)return {data:null,error:{message:"no_db"}};
    let timer=null;
    const slow=new Promise(resolve=>{timer=setTimeout(()=>resolve({data:null,error:{message:"network",code:"timeout"}}),30000)});
    try{return await Promise.race([state.db.rpc(name,args||{}),slow])}
    catch(e){return {data:null,error:{message:"network"}}}
    finally{clearTimeout(timer)}
  }
  const errorText=error=>error&&error.code==="42501"?"بۇنىڭ ئۈچۈن ئىككى باسقۇچلۇق كىرىش كېرەك.":FAILED;
  function dialog(title,text,actions){
    const ui=root.KnUi;
    if(ui&&ui.openDialog)return ui.openDialog({title,text,actions});
    return Promise.resolve(root.confirm(title+"\n"+text)?actions[0].value:false);
  }
  const ask=(title,text,label,kind)=>dialog(title,text,[{label,value:true,kind:kind||"primary"},{label:CANCEL,value:false}]);
  const tell=(title,text)=>dialog(title,text,[{label:CANCEL,value:false}]);
  function say(host,text){const el=host&&host.querySelector("[data-cm-status]");if(el){el.textContent=text||"";el.hidden=!text}}

  // ---- the number on the menu ----
  async function refreshCount(){
    const r=await rpc("reading_admin_community_counts");
    if(r.error||!r.data)return;
    document.dispatchEvent(new CustomEvent("kutadgu:admin-community-counts",{detail:{openReports:Number(r.data.openReports)||0}}));
  }

  // ---- reported comments, posts and members; stopped members; blocked words ----
  function photoUrl(path){
    try{return path?state.db.storage.from("reading-avatars").getPublicUrl(path).data.publicUrl:""}catch(e){return ""}
  }
  // the picture of a reported post, so it can be judged before deciding
  function postImageUrl(path){
    try{return path?state.db.storage.from("reading-post-images").getPublicUrl(path).data.publicUrl:""}catch(e){return ""}
  }
  const actButton=name=>'<button type="button" class="kn-btn'+(ACTIONS[name].kind==="danger"?" kn-btn-danger":"")+'" data-cm="'+name+'">'+ACTIONS[name].label+'</button>';
  const untilText=until=>until?when(until)+" غىچە":"مەڭگۈ";
  // one card for one text or member, with everyone who reported it
  function reportActions(x){
    const text=x.kind!=="member",open=x.status==="open";
    if(!open)return '<span class="cm-done">'+esc(RESOLVED[x.status]||"")+'</span>'+(text&&x.exists&&x.hidden?actButton("restore")+actButton("delete"):'');
    return (text&&x.exists&&!x.hidden?actButton("hide"):'')+
      (text&&x.exists?actButton("delete"):'')+
      (x.photo?actButton("remove_photo"):'')+
      (x.hasBio?actButton("clear_bio"):'')+
      actButton("ok")+
      (x.authorExists&&!x.banned?actButton("ban"):'');
  }
  function reasonHtml(r){
    return '<li><strong>'+esc(REASONS[r.reason]||r.reason)+'</strong> — '+esc(r.reporter||"ئۆچۈرۈلگەن ھېساب")+
      (r.note?': <bdi>'+esc(r.note)+'</bdi>':'')+' <span>'+esc(when(r.createdAt))+'</span></li>';
  }
  function reportHtml(x){
    const kind=x.kind||"comment",photo=photoUrl(x.photo),picture=postImageUrl(x.image);
    return '<li class="kn-card cm-report" data-kind="'+esc(kind)+'" data-target="'+esc(x.target)+'" data-report="'+esc(x.reportId)+'">'+
      '<p class="cm-meta"><strong>'+esc(x.author)+'</strong><span>'+esc(KINDS[kind]||kind)+'</span>'+(x.title&&kind!=="member"&&x.title!==KINDS[kind]?'<span>'+esc(x.title)+'</span>':'')+
      '<span>'+esc(when(x.createdAt))+'</span></p>'+
      (x.hidden&&x.status==="open"?'<p class="cm-hidden">ئەرز كۆپ بولغانلىقتىن يوشۇرۇلغان. قارار قىلغۇچە باشقىلارغا كۆرۈنمەيدۇ.</p>':'')+
      (x.banned?'<p class="cm-hidden">يازغۇچى توسۇلغان: '+esc(untilText(x.banned.until))+'</p>':'')+
      (photo?'<img class="cm-photo" src="'+esc(photo)+'" alt="">':'')+
      (picture?'<a class="cm-picture" href="'+esc(picture)+'" target="_blank" rel="noopener"><img src="'+esc(picture)+'" alt="يازمىنىڭ رەسىمى"></a>':'')+
      '<p class="cm-body'+lookClass(x.style)+'" dir="auto">'+esc(x.body)+'</p>'+(x.long?fullButton:'')+
      '<ul class="cm-reasons">'+(x.reasons||[]).map(reasonHtml).join("")+'</ul>'+
      '<div class="cm-actions">'+reportActions(x)+'</div></li>';
  }
  // the classes that show a post's text as its writer chose it; a poem and an ayah have their own font by default
  function lookClass(style){
    if(!style)return "";
    const font=FONTS.indexOf(style.font)>=0?style.font:style.topic==="poem"?"calligraphy":style.topic==="verse"?"book":"normal";
    const color=COLORS.indexOf(style.color)>=0?style.color:"white";
    return " cm-look cm-font-"+font+" cm-paper-"+color+(style.topic==="poem"?" cm-centred":"");
  }
  // long texts are sent short; this reads all of one, and shortens it again
  const fullButton='<button type="button" class="kn-btn kn-btn-quiet cm-full" data-cm="full" aria-expanded="false">تولۇق ئوقۇش</button>';
  async function toggleFull(button,host){
    const card=button.closest("li"),body=card.querySelector(".cm-body");
    if(button.getAttribute("aria-expanded")==="true"){
      body.textContent=body.dataset.short;body.classList.remove("is-full");
      button.setAttribute("aria-expanded","false");button.textContent="تولۇق ئوقۇش";return;
    }
    button.disabled=true;
    // a report card opens the copy it shows, by the report's own id; a topic opens the post as it is now
    const post=card.getAttribute("data-post");
    const r=post?await rpc("reading_admin_text",{p_kind:"post",p_target:post}):await rpc("reading_admin_report_text",{p_report_id:card.getAttribute("data-report")});
    button.disabled=false;
    if(r.error||!r.data||!r.data.found){say(host,errorText(r.error));return}
    body.dataset.short=body.textContent;body.textContent=r.data.text;body.classList.add("is-full");
    button.setAttribute("aria-expanded","true");button.textContent="قىسقارتىش";
  }
  // «توسۇش»: how long, or not at all
  async function askBan(name,kind){
    const days=await dialog("بۇ ئەزانى يېزىشتىن توسامسىز؟",name+"\n"+(kind==="member"?"":"بۇ مەزمۇن ئۆچۈرۈلىدۇ. ")+
      "ئەزا ئوقۇيالايدۇ، ئەمما يازالمايدۇ، ئىنكاس يازالمايدۇ، ياقتۇرالمايدۇ ۋە ئەرز قىلالمايدۇ.",
      [{label:"7 كۈن توسۇش",value:"7",kind:"danger"},{label:"30 كۈن توسۇش",value:"30",kind:"danger"},
       {label:"مەڭگۈ توسۇش",value:"forever",kind:"danger"},{label:CANCEL,value:false}]);
    return days==="7"||days==="30"?Number(days):days==="forever"?null:false;
  }
  // asks, then does one thing to a text or its writer; returns the sentence to show, or false when the shop said no
  async function moderate(what,kind,target,name){
    let call;
    if(what==="ban"){
      const days=await askBan(name,kind);
      if(days===false)return false;
      call=()=>rpc("reading_admin_ban",{p_kind:kind,p_target:target,p_days:days});
    }else{
      const a=ACTIONS[what];
      if(!(await ask(a.ask,a.text,a.label,a.kind)))return false;
      call=()=>rpc("reading_admin_moderate",{p_kind:kind,p_target:target,p_action:what==="restore"?"ok":what});
    }
    const r=await call();
    if(r.error)return errorText(r.error);
    const result=r.data&&r.data.result;
    return result==="protected"?"باشقۇرغۇچىنى توسقىلى بولمايدۇ.":result==="no_author"?"يازغۇچى تېپىلمىدى.":"";
  }
  function reportsShell(host){
    if(host.querySelector("[data-cm-reports]"))return;
    host.innerHTML='<div class="kn-tabs" role="group" aria-label="ئەرز ھالىتى"><button type="button" class="kn-tab is-on" data-cm="open">يېڭى</button>'+
      '<button type="button" class="kn-tab" data-cm="closed">بىر تەرەپ قىلىنغان</button></div>'+
      '<p class="kn-hint" data-cm-status role="status" hidden></p><ul class="cm-list" data-cm-reports></ul>'+
      '<details class="kn-fold kn-card" data-cm-fold="bans"><summary>توسۇلغان ئەزالار</summary><ul class="cm-list" data-cm-bans></ul></details>'+
      '<details class="kn-fold kn-card" data-cm-fold="words"><summary>چەكلەنگەن سۆزلەر</summary>'+
      '<form data-cm-words-form><label class="kn-field"><span>يېڭى سۆز (بىر نەچچە سۆزنى پەش ياكى يېڭى قۇر بىلەن ئايرىڭ)</span><textarea name="words" rows="2" maxlength="2000" dir="auto"></textarea></label>'+
      '<small class="kn-hint">سۆزنىڭ ئاخىرىغا * قويسىڭىز، شۇنىڭ بىلەن باشلانغان سۆزلەرمۇ چەكلىنىدۇ.</small>'+
      '<div class="cm-actions"><button type="submit" class="kn-btn kn-btn-primary">قوشۇش</button><button type="button" class="kn-btn" data-cm="words-cancel">'+CANCEL+'</button></div></form>'+
      '<ul class="cm-words" data-cm-words></ul></details>';
    host.addEventListener("click",onReportsClick);
    host.querySelector("[data-cm-words-form]").addEventListener("submit",addWords);
  }
  async function loadReports(){
    const host=$("#knCommunityHost");if(!host)return;
    reportsShell(host);
    const mine=++state.seq,open=state.open;
    const [reports,bans,words]=await Promise.all([rpc("reading_admin_report_cards",{p_open:open}),rpc("reading_admin_bans"),rpc("reading_admin_words")]);
    if(mine!==state.seq)return;
    const list=host.querySelector("[data-cm-reports]");
    const failed=reports.error||bans.error||words.error;
    say(host,failed?errorText(failed):"");
    state.reports=reports.error?[]:(reports.data||[]);
    if(reports.error)list.innerHTML="";
    else list.innerHTML=state.reports.map(reportHtml).join("")||'<li class="kn-empty">'+(open?"يېڭى ئەرز يوق.":"تېخى يوق.")+'</li>';
    host.querySelector("[data-cm-bans]").innerHTML=(bans.data||[]).map(b=>'<li class="cm-row" data-user="'+esc(b.userId)+'"><span>'+esc(b.name)+' <small>'+esc(untilText(b.until))+'</small></span>'+
      '<button type="button" class="kn-btn" data-cm="unban">توسۇشنى ئېلىش</button></li>').join("")||'<li class="kn-empty">توسۇلغان ئەزا يوق.</li>';
    state.words=words.data||[];
    host.querySelector("[data-cm-words]").innerHTML=state.words.map(w=>'<li data-word="'+esc(w.id)+'"><bdi>'+esc(w.word)+'</bdi>'+
      '<button type="button" class="kn-btn kn-btn-quiet" data-cm="word-delete">ئۆچۈرۈش</button></li>').join("")||'<li class="kn-empty">سۆز يوق.</li>';
    refreshCount();
  }
  async function onReportsClick(ev){
    const b=ev.target.closest("[data-cm]");if(!b||b.disabled)return;
    const host=ev.currentTarget,what=b.getAttribute("data-cm");
    if(what==="open"||what==="closed"){
      state.open=what==="open";
      host.querySelectorAll('[data-cm="open"],[data-cm="closed"]').forEach(t=>t.classList.toggle("is-on",t===b));
      loadReports();return;
    }
    if(what==="words-cancel"){host.querySelector("[data-cm-words-form]").reset();host.querySelector('[data-cm-fold="words"]').open=false;return}
    if(what==="full"){toggleFull(b,host);return}
    let call=null;
    if(ACTIONS[what]){
      const li=b.closest("[data-target]");
      const x=li&&state.reports.find(c=>c.kind===li.getAttribute("data-kind")&&String(c.target)===li.getAttribute("data-target"));
      if(!x)return;
      // a member's picture and words about themselves are taken down through the report
      if(what==="remove_photo"||what==="clear_bio"){
        const a=ACTIONS[what];
        if(!(await ask(a.ask,a.text,a.label,a.kind)))return;
        call=()=>rpc("reading_admin_resolve_report",{p_report_id:x.reportId,p_action:what});
      }else{
        const said=await moderate(what,x.kind,x.target,x.author);
        if(said===false)return;
        await loadReports();say(host,said);return;
      }
    }else if(what==="unban"){
      if(!(await ask("توسۇشنى ئېلىۋېتەمسىز؟","ئەزا قايتا يازالايدۇ.","توسۇشنى ئېلىش")))return;
      call=()=>rpc("reading_admin_unban",{p_user_id:b.closest("[data-user]").getAttribute("data-user")});
    }else if(what==="word-delete"){
      const li=b.closest("[data-word]");
      if(!(await ask("بۇ سۆزنى تىزىمدىن ئۆچۈرەمسىز؟",li.querySelector("bdi").textContent,"ئۆچۈرۈش","danger")))return;
      call=()=>rpc("reading_admin_word_delete",{p_id:Number(li.getAttribute("data-word"))});
    }else return;
    b.disabled=true;
    const r=await call();
    await loadReports();
    if(r.error)say(host,errorText(r.error));
  }
  async function addWords(ev){
    ev.preventDefault();
    const form=ev.currentTarget,host=$("#knCommunityHost"),text=form.words.value.trim();
    if(!text)return;
    const submit=form.querySelector('[type="submit"]');submit.disabled=true;
    const r=await rpc("reading_admin_word_add",{p_words:text});
    submit.disabled=false;
    if(r.error){say(host,errorText(r.error));return}
    form.reset();
    await loadReports();
    say(host,(Number(r.data&&r.data.added)||0)+" سۆز قوشۇلدى.");
  }

  // ---- forum topics: close a topic to new replies, or open it again (Stage 173) ----
  function postHtml(x){
    return '<li class="kn-card cm-report" data-post="'+esc(x.id)+'">'+
      '<p class="cm-meta"><strong>'+esc(x.author)+'</strong><span>'+esc(TOPICS[x.topic]||x.topic)+'</span><span>'+esc(when(x.createdAt))+'</span>'+
      (x.selected?'<span class="cm-selected">تاللانغان</span>':'')+
      '<span>ئىنكاس: '+(Number(x.replyCount)||0)+'</span></p>'+
      '<p class="cm-body'+lookClass(x.style)+'" dir="auto">'+esc(x.text)+'</p>'+fullButton+
      (x.hidden?'<p class="cm-hidden">يوشۇرۇلغان.</p>':'')+
      (x.closed?'<p class="cm-closed">بۇ تېمىغا ئىنكاس يېزىش تاقالدى</p>':'')+
      '<div class="cm-actions"><button type="button" class="kn-btn" data-cm="'+(x.closed?"post-open":"post-close")+'">'+
      (x.closed?"قايتا ئېچىش":"ئىنكاسنى تاقاش")+'</button>'+
      (x.hidden?'':'<button type="button" class="kn-btn" data-cm="'+(x.selected?"unselect":"select")+'">'+(x.selected?"تاللانغاننى ئېلىش":"تاللاش")+'</button>')+actButton(x.hidden?"restore":"hide")+actButton("delete")+actButton("ban")+'</div></li>';
  }
  function forumShell(host){
    if(host.querySelector("[data-cm-posts]"))return;
    host.innerHTML='<details class="kn-fold kn-card" data-cm-fold="rules"><summary>سۆھبەت قائىدىسى</summary>'+
      '<form data-cm-rules><label class="kn-field"><span>قائىدە</span><textarea name="body" rows="12" maxlength="20000" dir="rtl" required></textarea></label>'+
      '<small class="kn-hint">ھەر بىر قائىدىنى ئايرىم قۇرغا يېزىڭ. سان ئۆزلۈكىدىن قويۇلىدۇ.</small>'+
      '<label class="cm-check"><input type="checkbox" name="askAgain"><span>ئەزالاردىن قايتا قوشۇلۇشنى سوراش</span></label>'+
      '<div class="cm-actions"><button type="submit" class="kn-btn kn-btn-primary">ساقلاش</button><button type="button" class="kn-btn" data-cm="rules-cancel">'+CANCEL+'</button></div></form></details>'+
      '<details class="kn-fold kn-card" data-cm-fold="features"><summary>يېڭى ئىقتىدارلار</summary>'+
      '<p class="kn-hint">«پەقەت باشقۇرغۇچى» تا سىز ئەپتە سىناپ كۆرىسىز، ئوقۇرمەنلەر كۆرمەيدۇ.</p><ul class="cm-list" data-cm-features></ul></details>'+
      '<p class="kn-hint">تېما تاقالسا، ھېچنېمە ئۆچۈرۈلمەيدۇ: يازمىلار كۆرۈنۈۋېرىدۇ، پەقەت يېڭى ئىنكاس يازغىلى بولمايدۇ.</p>'+
      '<p class="kn-hint" data-cm-status role="status" hidden></p><ul class="cm-list" data-cm-posts></ul>'+
      '<button type="button" class="kn-btn kn-btn-block" data-cm="posts-more" hidden>تېخىمۇ كۆپ</button>';
    host.addEventListener("click",onForumClick);
    const rules=host.querySelector("[data-cm-rules]");
    rules.addEventListener("submit",saveRules);
    rules.addEventListener("input",()=>{state.rulesDirty=true});
  }
  function drawSettings(host){
    const s=state.settings;if(!s)return;
    const form=host.querySelector("[data-cm-rules]");
    if(!state.rulesDirty){form.body.value=(s.rules&&s.rules.body)||"";form.askAgain.checked=false}
    // only the switches the database has: one that was taken out there is not offered here
    host.querySelector("[data-cm-features]").innerHTML=Object.keys(FEATURES).filter(key=>(s.features||{})[key]).map(key=>{
      const mode=s.features[key];
      return '<li class="cm-feature" data-feature="'+key+'"><span>'+FEATURES[key]+'</span><div class="cm-actions" role="group" aria-label="'+FEATURES[key]+'">'+
        Object.keys(MODES).map(m=>'<button type="button" class="kn-btn'+(m===mode?" kn-btn-primary":"")+'" data-cm="mode" data-mode="'+m+'" aria-pressed="'+(m===mode)+'">'+MODES[m]+'</button>').join("")+
        '</div></li>';
    }).join("");
  }
  async function loadSettings(){
    const host=$("#knForumHost");if(!host)return;
    const r=await rpc("reading_admin_forum_settings");
    if(r.error){say(host,errorText(r.error));return}
    state.settings=r.data;
    drawSettings(host);
  }
  async function saveRules(ev){
    ev.preventDefault();
    const form=ev.currentTarget,host=$("#knForumHost"),body=form.body.value.trim(),again=form.askAgain.checked;
    if(!body)return;
    if(!(await ask("قائىدىنى ساقلامسىز؟",again?"بارلىق ئەزالار كېيىنكى قېتىم يېزىشتىن بۇرۇن قايتا قوشۇلىدۇ.":"ئەزالاردىن قايتا سورالمايدۇ.","ساقلاش")))return;
    const submit=form.querySelector('[type="submit"]');submit.disabled=true;
    const r=await rpc("reading_admin_rules_save",{p_body:body,p_ask_again:again});
    submit.disabled=false;
    if(r.error){say(host,errorText(r.error));return}
    state.rulesDirty=false;
    await loadSettings();
    say(host,"قائىدە ساقلاندى.");
  }
  function drawPosts(host){
    host.querySelector("[data-cm-posts]").innerHTML=state.posts.map(postHtml).join("")||'<li class="kn-empty">تېخى تېما يوق.</li>';
    host.querySelector('[data-cm="posts-more"]').hidden=!state.morePosts;
  }
  // older topics are read after the last one shown; reload reads the newest page again
  async function loadForum(older){
    const host=$("#knForumHost");if(!host)return;
    forumShell(host);
    const mine=++state.seq,last=older===true&&state.posts[state.posts.length-1];
    if(older!==true)loadSettings();
    const r=await rpc("reading_admin_posts",{p_before:last?last.createdAt:null,p_limit:20});
    if(mine!==state.seq)return;
    say(host,r.error?errorText(r.error):"");
    if(r.error)return;
    const items=(r.data&&r.data.items)||[];
    state.posts=last?state.posts.concat(items):items;
    state.morePosts=!!(r.data&&r.data.more);
    drawPosts(host);
  }
  async function onForumClick(ev){
    const b=ev.target.closest("[data-cm]");if(!b||b.disabled)return;
    const host=ev.currentTarget,what=b.getAttribute("data-cm");
    if(what==="posts-more"){b.disabled=true;await loadForum(true);b.disabled=false;return}
    if(what==="full"){toggleFull(b,host);return}
    if(what==="rules-cancel"){state.rulesDirty=false;drawSettings(host);host.querySelector('[data-cm-fold="rules"]').open=false;return}
    if(what==="mode"){
      const key=b.closest("[data-feature]").getAttribute("data-feature"),mode=b.getAttribute("data-mode");
      if(b.getAttribute("aria-pressed")==="true")return;
      if(!(await ask(FEATURES[key],"«"+MODES[mode]+"» گە ئۆزگەرتەمسىز؟","ئۆزگەرتىش")))return;
      b.disabled=true;
      const r=await rpc("reading_admin_feature_set",{p_feature:key,p_mode:mode});
      await loadSettings();
      say(host,r.error?errorText(r.error):"");
      return;
    }
    const li=b.closest("[data-post]");if(!li)return;
    const x=state.posts.find(p=>p.id===li.getAttribute("data-post"));if(!x)return;
    if(ACTIONS[what]){
      const said=await moderate(what,"post",x.id,x.author);
      if(said===false)return;
      await loadForum(false);say(host,said);return;
    }
    if(what==="select"||what==="unselect"){
      const on=what==="select";
      if(!(await ask(on?"تاللانغان قىلامسىز؟":"تاللانغاندىن چىقىرامسىز؟",on?"يازما «تاللانغان» بەلگىسى بىلەن كۆرۈنىدۇ. يازغۇچى ئۇنى ئۆزگەرتسە، بەلگە ئېلىنىدۇ.":"«تاللانغان» بەلگىسى ئېلىنىدۇ. يازما ئۆچۈرۈلمەيدۇ.",on?"تاللاش":"تاللانغاننى ئېلىش")))return;
      b.disabled=true;
      const r=await rpc("reading_admin_post_select",{p_post_id:x.id,p_on:on});
      if(r.error){b.disabled=false;say(host,errorText(r.error));return}
      say(host,"");
      x.selected=on;drawPosts(host);
      return;
    }
    const close=what==="post-close";
    if(!(await ask(close?"ئىنكاسنى تاقامسىز؟":"قايتا ئاچامسىز؟",
      close?"بۇ تېمىغا يېڭى ئىنكاس يازغىلى بولمايدۇ. ھېچنېمە ئۆچۈرۈلمەيدۇ.":"ئەزالار بۇ تېمىغا قايتا ئىنكاس يازالايدۇ.",
      close?"ئىنكاسنى تاقاش":"قايتا ئېچىش")))return;
    b.disabled=true;
    const r=await rpc("reading_admin_post_close",{p_post_id:x.id,p_closed:close});
    if(r.error){b.disabled=false;say(host,errorText(r.error));return}
    say(host,"");
    x.closed=close;drawPosts(host);
  }

  // ---- «بۈگۈنكى سۆز» ----
  function quotesShell(host){
    if(host.querySelector("[data-cm-quote-form]"))return;
    host.innerHTML='<div class="kn-card"><h2>بۈگۈنكى سۆز</h2><p class="kn-hint">ئەپتە ھەر كۈنى بىر سۆز نۆۋەت بىلەن كۆرۈنىدۇ. تىزىم بوش بولسا، ھېچنېمە كۆرۈنمەيدۇ.</p>'+
      '<p class="cm-today" data-cm-today hidden></p>'+
      '<form data-cm-quote-form><label class="kn-field"><span>سۆز</span><textarea name="body" rows="3" maxlength="500" required></textarea></label>'+
      '<label class="kn-field"><span>مەنبە (كىتاب ۋە ئاپتور)</span><input type="text" name="source" maxlength="160"></label>'+
      '<div class="cm-actions"><button type="submit" class="kn-btn kn-btn-primary">ساقلاش</button><button type="button" class="kn-btn" data-cm="quote-cancel">'+CANCEL+'</button></div></form></div>'+
      '<p class="kn-hint" data-cm-status role="status" hidden></p><ul class="cm-list" data-cm-quotes></ul>';
    host.addEventListener("click",onQuotesClick);
    host.querySelector("[data-cm-quote-form]").addEventListener("submit",saveQuote);
  }
  function resetQuoteForm(){
    const form=$("#knQuotesHost [data-cm-quote-form]");if(!form)return;
    form.reset();state.editing=null;
    form.querySelector('[type="submit"]').textContent="ساقلاش";
  }
  async function loadQuotes(){
    const host=$("#knQuotesHost");if(!host)return;
    quotesShell(host);
    const mine=++state.seq;
    const r=await rpc("reading_admin_quotes");
    if(mine!==state.seq)return;
    say(host,r.error?errorText(r.error):"");
    if(r.error)return;
    state.quotes=(r.data&&r.data.items)||[];
    const today=host.querySelector("[data-cm-today]"),t=r.data&&r.data.today;
    today.hidden=!t;
    today.textContent=t?"بۈگۈن كۆرۈنىدىغىنى: "+t.body:"";
    host.querySelector("[data-cm-quotes]").innerHTML=state.quotes.map(q=>'<li class="kn-card" data-quote="'+esc(q.id)+'">'+
      '<p class="cm-body">'+esc(q.body)+'</p>'+(q.source?'<p class="cm-reason">'+esc(q.source)+'</p>':'')+
      '<div class="cm-actions"><button type="button" class="kn-btn" data-cm="quote-edit">تەھرىرلەش</button>'+
      '<button type="button" class="kn-btn kn-btn-danger" data-cm="quote-delete">ئۆچۈرۈش</button></div></li>').join("")||'<li class="kn-empty">تېخى سۆز قوشۇلمىغان.</li>';
  }
  async function onQuotesClick(ev){
    const b=ev.target.closest("[data-cm]");if(!b||b.disabled)return;
    const host=ev.currentTarget,what=b.getAttribute("data-cm");
    if(what==="quote-cancel"){resetQuoteForm();say(host,"");return}
    const li=b.closest("[data-quote]");if(!li)return;
    const q=state.quotes.find(x=>String(x.id)===li.getAttribute("data-quote"));if(!q)return;
    if(what==="quote-edit"){
      const form=host.querySelector("[data-cm-quote-form]");
      form.body.value=q.body;form.source.value=q.source;state.editing=q.id;
      form.querySelector('[type="submit"]').textContent="ئۆزگەرتىشنى ساقلاش";
      form.scrollIntoView({block:"nearest"});form.body.focus();
      return;
    }
    if(what!=="quote-delete"||!(await ask("بۇ سۆزنى ئۆچۈرەمسىز؟",q.body,"ئۆچۈرۈش","danger")))return;
    b.disabled=true;
    const r=await rpc("reading_admin_quote_delete",{p_id:q.id});
    if(state.editing===q.id)resetQuoteForm();
    await loadQuotes();
    if(r.error)say(host,errorText(r.error));
  }
  async function saveQuote(ev){
    ev.preventDefault();
    const form=ev.currentTarget,host=$("#knQuotesHost"),body=form.body.value.trim();
    if(!body)return;
    const submit=form.querySelector('[type="submit"]');submit.disabled=true;
    const r=await rpc("reading_admin_quote_save",{p_id:state.editing,p_body:body,p_source:form.source.value.trim()});
    submit.disabled=false;
    if(r.error){say(host,errorText(r.error));return}
    resetQuoteForm();
    await loadQuotes();
    say(host,"ساقلاندى.");
  }

  // ---- notifications sent by hand: preview, then confirm ----
  async function send(previewName,sendName,args,notReady){
    const p=await rpc(previewName,args);
    if(p.error){await tell("ئۇقتۇرۇش",errorText(p.error));return}
    const d=p.data||{};
    if(!d.ready){await tell("ئۇقتۇرۇش",notReady);return}
    const preview=d.title+"\n"+d.body;
    if(d.sentAt){await tell("بۇ ئۇقتۇرۇش ئەۋەتىلگەن",preview+"\n\nئەۋەتىلگەن ۋاقتى: "+when(d.sentAt));return}
    const devices=Number(d.devices)||0;
    if(!devices){await tell("ئۇقتۇرۇشنى ئالىدىغان تېلېفون تېخى يوق",preview);return}
    if(!(await ask("بۇ ئۇقتۇرۇشنى ئەۋەتەمسىز؟",preview+"\n\nتېلېفون سانى: "+devices,"ئەۋەتىش")))return;
    const r=await rpc(sendName,args);
    const result=r.data&&r.data.result;
    await tell("ئۇقتۇرۇش",r.error?errorText(r.error):result==="queued"?"ئۇقتۇرۇش بىر مىنۇت ئىچىدە يەتكۈزۈلىدۇ.":result==="already"?"بۇ ئۇقتۇرۇش ئەۋەتىلگەن.":notReady);
  }
  const notifyNewBook=editionId=>send("reading_admin_new_book_preview","reading_admin_new_book_send",{p_edition_id:editionId},
    "ئاۋۋال كىتابنى خېرىدارلارغا ئېلان قىلىڭ.");

  // Only a shop-pickup order of a member gets the button; a parcel order is told by itself when it is shipped.
  function mountPickup(host,order){
    if(!host||!order||!order.user_id||order.delivery_method!=="دۇكاندىن ئېلىش"||order.status==="cancelled")return;
    const box=document.createElement("div");
    box.className="cm-pickup";
    box.innerHTML='<button type="button" class="admin-secondary" data-cm-pickup>دۇكاندىن ئېلىش ئۇقتۇرۇشى</button>';
    box.firstChild.addEventListener("click",async ev=>{
      const b=ev.currentTarget;b.disabled=true;
      try{await send("reading_admin_pickup_preview","reading_admin_pickup_send",{p_order_id:order.id},"بۇ زاكازغا ئۇقتۇرۇش ئەۋەتكىلى بولمايدۇ.")}
      finally{b.disabled=false}
    });
    host.appendChild(box);
  }

  function init(opts){state.db=opts&&opts.db}
  function clear(){
    state.seq+=1;state.open=true;state.editing=null;state.quotes=[];state.words=[];state.posts=[];state.morePosts=false;state.reports=[];state.settings=null;state.rulesDirty=false;
    ["#knCommunityHost","#knQuotesHost","#knForumHost"].forEach(sel=>{const h=$(sel);if(h){const fresh=h.cloneNode(false);h.replaceWith(fresh)}});
  }
  // the approval counts are read after sign-in and then from time to time: the report number follows them
  if(root.document)root.document.addEventListener("kutadgu:admin-approval-counts",e=>{if(e.detail)refreshCount()});

  root.KutadguAdminCommunity={init,clear,loadReports,loadQuotes,loadForum,refreshCount,notifyNewBook,mountPickup};
})(typeof self!=="undefined"?self:this);

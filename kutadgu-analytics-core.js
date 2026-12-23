/*
  Stage 8 — analytics payload helpers (browser + Node tests).
  No names, emails, phones, addresses, passwords, or checkout fields.
  Never writes books.sales_count.
*/
(function(root){
  "use strict";

  const QUERY_MAX=80;
  const NAME_MAX=60;
  const ID_MAX=32;
  const PATH_MAX=180;
  const ALLOWED_EVENTS={
    page_view:1,
    book_view:1,
    book_engagement_detail:1,
    book_engagement_cart:1,
    add_to_cart:1,
    whatsapp_order_click:1,
    search:1,
    zero_result_search:1,
    add_to_favorite:1,
    remove_from_favorite:1,
    contact_click:1,
    filter_apply:1
  };

  function isCanonicalBookId(value){
    return /^\d+$/.test(String(value==null?"":value).trim());
  }

  function clean(value,max){
    return String(value==null?"":value).replace(/\s+/g," ").trim().slice(0,max||120);
  }

  function normalizeSearchQuery(value){
    return clean(value,QUERY_MAX);
  }

  function looksSensitive(query){
    const q=String(query||"");
    if(!q)return true;
    if(q.indexOf("@")>=0)return true;
    if(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/.test(q))return true;
    const digits=q.replace(/\D/g,"");
    const compact=q.replace(/[\s-]/g,"");
    const isbn=/^[0-9]{13}$/.test(compact)||/^[0-9]{9}[0-9Xx]$/i.test(compact);
    if(!isbn&&(digits.length>=11||/^\+[\d\s()-]{9,}$/.test(q)))return true;
    if(/password|passwd|parol|secret|token|email/i.test(q))return true;
    if(/پارول|ئېلېكترونلۇق خەت|ئېلېكتىرونلۇق خەت|تېلېفون|ئادرېس/.test(q))return true;
    return false;
  }

  function shouldTrackSearch(query){
    const normalized=normalizeSearchQuery(query);
    if(!normalized)return false;
    if(looksSensitive(normalized))return false;
    return true;
  }

  function finiteOrNull(value){
    if(value===null||value===undefined||value==="")return null;
    const n=typeof value==="number"?value:Number(value);
    if(!Number.isFinite(n))return null;
    return n;
  }

  function searchEvents(query,resultCount){
    if(!shouldTrackSearch(query))return [];
    const q=normalizeSearchQuery(query);
    const known=finiteOrNull(resultCount);
    const results=known===null?null:Math.max(0,known);
    // One event per search. A search with no results is the same event with results 0
    // (it used to be sent a second time as "zero_result_search", which counted it twice).
    return [{name:"search",data:{query:q,results}}];
  }

  // Logs a search only when it is submitted, or after a pause, and only once per search:
  // half-typed words are replaced by the next result and never sent.
  const SEARCH_PAUSE_MS=1500;
  const SEARCH_REPEAT_MS=60000;
  function createSearchLogger(send,options){
    const opts=options||{};
    const delay=Number.isFinite(opts.delay)?opts.delay:SEARCH_PAUSE_MS;
    const now=typeof opts.now==="function"?opts.now:Date.now;
    let timer=0,pending=null,last=null;
    function flush(){
      clearTimeout(timer);timer=0;
      if(!pending)return false;
      const item=pending;pending=null;
      const key=normalizeSearchQuery(item.query).toLocaleLowerCase();
      if(!key)return false;
      /* The same words sent by the pause timer again within a minute are one search.
         Pressing Enter is always a new search, as it was before. */
      if(last&&last.key===key){
        const age=now()-last.at;
        if(!item.submitted&&age<SEARCH_REPEAT_MS)return false;
      }
      last={key,at:now(),submitted:!!item.submitted};
      send(item.query,item.results);
      return true;
    }
    function record(query,results,submitted){
      if(!shouldTrackSearch(query))return;
      pending={query,results,submitted:!!submitted};
      clearTimeout(timer);timer=0;
      if(submitted)flush();
      else timer=setTimeout(flush,delay);
    }
    function cancel(){clearTimeout(timer);timer=0;pending=null}
    return {record,flush,cancel,pending:()=>pending};
  }

  function canonicalBookId(data){
    const raw=clean(data&&(data.bookId||data.book_id)||"",ID_MAX);
    if(isCanonicalBookId(raw))return raw;
    const list=Array.isArray(data&&data.bookIds)?data.bookIds:[];
    const found=list.map(id=>clean(id,ID_MAX)).find(isCanonicalBookId);
    if(found)return found;
    return raw||"";
  }

  function legacyBookId(data){
    const legacy=clean(data&&(data.legacyId||data.legacy_id)||"",120);
    if(legacy&&!isCanonicalBookId(legacy))return legacy;
    const raw=clean(data&&(data.bookId||data.book_id)||"",120);
    if(raw&&!isCanonicalBookId(raw))return raw;
    return "";
  }

  function metaFor(name,data){
    const ids=[...new Set((Array.isArray(data&&data.bookIds)?data.bookIds:[])
      .map(id=>clean(id,ID_MAX))
      .filter(isCanonicalBookId))];
    if(name==="whatsapp_order_click"&&ids.length)return {book_ids:ids};
    return null;
  }

  function buildRow(name,data,ctx){
    const event=clean(name,NAME_MAX);
    if(!event||!ALLOWED_EVENTS[event])return null;
    const rowData=data&&typeof data==="object"?data:{};
    const searchName=event==="search"||event==="zero_result_search";
    const query=searchName?normalizeSearchQuery(rowData.query||rowData.search_query||""):"";
    if(searchName&&!shouldTrackSearch(query))return null;
    const bookId=canonicalBookId(rowData);
    const legacy=legacyBookId(rowData);
    const row={
      event_name:event,
      book_id:bookId||null,
      search_query:searchName?query||null:null,
      category:clean(rowData.category,100)||null,
      result_count:finiteOrNull(rowData.results),
      item_count:Number.isFinite(Number(rowData.items||rowData.qty))?Number(rowData.items||rowData.qty):null,
      order_total:event==="whatsapp_order_click"&&Number.isFinite(Number(rowData.total))?Number(rowData.total):null,
      path:clean(ctx&&ctx.path||"",PATH_MAX)||null,
      session_id:clean(ctx&&ctx.sessionId||"",100)||null
    };
    if(legacy)row.legacy_id=legacy;
    const meta=metaFor(event,rowData);
    if(meta)row.meta=meta;
    const visitor=String(ctx&&ctx.visitorId||"");
    const eventId=String(ctx&&ctx.eventId||"");
    const host=String(ctx&&ctx.host||"").toLowerCase().replace(/:\d+$/,"");
    if(isUuidV4(visitor))row.visitor_id=visitor.toLowerCase();
    if(isUuidV4(eventId))row.event_id=eventId.toLowerCase();
    if(PRODUCTION_HOSTS[host])row.host=host;
    const seq=Number(ctx&&ctx.actionSeq);
    const occurred=ctx&&ctx.occurredAt?new Date(ctx.occurredAt):null;
    if(Number.isInteger(seq)&&seq>=0&&seq<=1000000&&occurred&&!Number.isNaN(occurred.getTime())){
      row.action_seq=seq;
      row.occurred_at=occurred.toISOString();
    }
    return row;
  }

  function conversionPct(numerator,denominator){
    const n=Number(numerator),d=Number(denominator);
    if(!Number.isFinite(n)||!Number.isFinite(d)||d<=0)return null;
    return Math.round((1000*n)/d)/10;
  }

  function funnelFromCounts(counts){
    const views=Number(counts&&counts.book_views||0);
    const cart=Number(counts&&counts.cart_adds||0);
    const whatsapp=Number(counts&&counts.whatsapp_clicks||0);
    return {
      views,
      cart_adds:cart,
      whatsapp_clicks:whatsapp,
      view_to_cart_pct:conversionPct(cart,views),
      cart_to_whatsapp_pct:conversionPct(whatsapp,cart),
      view_to_whatsapp_pct:conversionPct(whatsapp,views)
    };
  }

  const ISTANBUL_OFFSET_MS=3*60*60*1000;
  const VISITOR_KEY="kutadgu-analytics-visitor";
  const SESSION_KEY="kutadgu-analytics-session";
  const PRODUCTION_HOSTS={
    "www.kutadgubilik.com":1,
    "kutadgubilik.com":1
  };
  const UUID_V4=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

  function isUuidV4(value){
    return UUID_V4.test(String(value||"").trim());
  }

  function cryptoApi(){
    const root=typeof globalThis!=="undefined"?globalThis:typeof window!=="undefined"?window:{};
    if(root.crypto&&(typeof root.crypto.randomUUID==="function"||typeof root.crypto.getRandomValues==="function"))return root.crypto;
    return null;
  }

  function newUuidV4(cryptoObj){
    const c=cryptoObj||cryptoApi();
    if(!c)return "";
    if(typeof c.randomUUID==="function"){
      const id=String(c.randomUUID()||"");
      if(isUuidV4(id))return id.toLowerCase();
    }
    if(typeof c.getRandomValues!=="function")return "";
    const bytes=new Uint8Array(16);
    c.getRandomValues(bytes);
    bytes[6]=(bytes[6]&0x0f)|0x40;
    bytes[8]=(bytes[8]&0x3f)|0x80;
    const hex=Array.from(bytes,b=>b.toString(16).padStart(2,"0")).join("");
    const id=hex.slice(0,8)+"-"+hex.slice(8,12)+"-"+hex.slice(12,16)+"-"+hex.slice(16,20)+"-"+hex.slice(20);
    return isUuidV4(id)?id:"";
  }

  function readId(storage,key,requireUuid){
    if(!storage||typeof storage.getItem!=="function"||typeof storage.setItem!=="function")return "";
    try{
      const existing=String(storage.getItem(key)||"");
      if(requireUuid){
        if(isUuidV4(existing))return existing.toLowerCase();
      }else if(existing){
        return existing.slice(0,100);
      }
      const created=newUuidV4();
      if(!created){
        if(requireUuid)return "";
        const fallback="s-"+Date.now().toString(36)+"-"+Math.random().toString(36).slice(2);
        storage.setItem(key,fallback);
        return String(storage.getItem(key)||fallback).slice(0,100);
      }
      storage.setItem(key,created);
      const stored=String(storage.getItem(key)||"");
      if(requireUuid)return isUuidV4(stored)?stored.toLowerCase():"";
      return stored?stored.slice(0,100):"";
    }catch(err){
      return "";
    }
  }

  function visitorId(storage){
    return readId(storage,VISITOR_KEY,true);
  }

  function sessionId(storage){
    return readId(storage,SESSION_KEY,false);
  }

  function shouldRecordRemote(host,path){
    const name=String(host||"").toLowerCase().replace(/:\d+$/,"");
    if(!PRODUCTION_HOSTS[name])return false;
    const cleanPath=String(path||"").split("?")[0].toLowerCase();
    if(/(^|\/)admin\.html$/.test(cleanPath))return false;
    if(/(^|\/)book-staff(\.html)?$/.test(cleanPath))return false;
    return true;
  }

  const OPTIONAL_COLUMN_LIMIT=7;

  function boundedCount(value,fallback){
    const n=Number(value);
    return Number.isFinite(n)&&n>=0?n:fallback;
  }

  function retryDecision(status,missingColumn,attempt,opts){
    const n=Number(attempt)||0;
    const idempotent=!(opts&&opts.idempotent===false);
    const schemaAttempts=boundedCount(opts&&opts.schemaAttempts,n);
    const networkAttempts=boundedCount(opts&&opts.networkAttempts,n);
    const optionalLimit=boundedCount(opts&&opts.optionalLimit,OPTIONAL_COLUMN_LIMIT)||OPTIONAL_COLUMN_LIMIT;
    // Each recognized optional column may be omitted once. This budget is not
    // the lost-response retry.
    if(missingColumn)return schemaAttempts<optionalLimit?"omit-column":"drop";
    const code=Number(status);
    if(code===409||(code>=200&&code<300))return "stored";
    // A lost response or 5xx can mean the insert already committed.
    // Retry once, and only while event_id uniqueness can ignore that duplicate.
    if((code===0||code>=500)&&networkAttempts<1&&idempotent)return "retry-same-id";
    return "drop";
  }

  function workerAnalyticsResult(status){
    const code=Number(status);
    if(code===409||(code>=200&&code<300))return "stored";
    return "direct";
  }

  function nextActionSeq(storage){
    if(!storage||typeof storage.getItem!=="function"||typeof storage.setItem!=="function")return null;
    try{
      const current=Number(storage.getItem("kutadgu-analytics-action-seq")||0);
      const next=Number.isInteger(current)&&current>=0&&current<1000000?current+1:1;
      storage.setItem("kutadgu-analytics-action-seq",String(next));
      const stored=Number(storage.getItem("kutadgu-analytics-action-seq"));
      return stored===next?next:null;
    }catch(err){
      return null;
    }
  }

  function acceptClientOccurredAt(occurredAt,serverNow){
    const at=Date.parse(occurredAt);
    const now=serverNow instanceof Date?serverNow.getTime():Date.parse(serverNow);
    if(!Number.isFinite(at)||!Number.isFinite(now))return null;
    if(at<now-5*60*1000||at>now+60*1000)return null;
    return new Date(at).toISOString();
  }

  function istanbulParts(date){
    const d=date instanceof Date?date:new Date(date);
    if(Number.isNaN(d.getTime()))return null;
    const shifted=new Date(d.getTime()+ISTANBUL_OFFSET_MS);
    const month=String(shifted.getUTCMonth()+1).padStart(2,"0");
    const day=String(shifted.getUTCDate()).padStart(2,"0");
    return {date:shifted.getUTCFullYear()+"-"+month+"-"+day};
  }

  function istanbulDate(date){
    const parts=istanbulParts(date||new Date());
    return parts?parts.date:"";
  }

  function addCalendarDays(iso,delta){
    const bits=String(iso||"").split("-").map(Number);
    if(bits.length!==3||bits.some(n=>!Number.isFinite(n)))return "";
    const utc=new Date(Date.UTC(bits[0],bits[1]-1,bits[2]+Number(delta||0)));
    const month=String(utc.getUTCMonth()+1).padStart(2,"0");
    const day=String(utc.getUTCDate()).padStart(2,"0");
    return utc.getUTCFullYear()+"-"+month+"-"+day;
  }

  function istanbulRange(days,now){
    const end=istanbulDate(now||new Date());
    const n=Math.max(1,Math.min(365,Number(days)||30));
    return {start:addCalendarDays(end,1-n),end,days:n,timezone:"Europe/Istanbul"};
  }

  function lastSevenEnding(endDate){
    const days=[];
    for(let i=6;i>=0;i-=1)days.push(addCalendarDays(endDate,-i));
    return days.filter(Boolean);
  }

  function hasOwn(obj,key){
    return !!obj&&Object.prototype.hasOwnProperty.call(obj,key);
  }

  function countState(summary,key){
    if(!summary||typeof summary!=="object"||!hasOwn(summary,key)||summary[key]==null||summary[key]===""){
      return {state:"unsupported",value:null};
    }
    const n=Number(summary[key]);
    if(!Number.isFinite(n))return {state:"unsupported",value:null};
    return {state:"value",value:n};
  }

  function listState(summary,key){
    if(!summary||typeof summary!=="object"||!hasOwn(summary,key)||summary[key]==null){
      return {state:"unsupported",rows:null};
    }
    if(!Array.isArray(summary[key]))return {state:"unsupported",rows:null};
    return {state:summary[key].length?"rows":"empty",rows:summary[key]};
  }

  function visitorMetric(day){
    if(!day||typeof day!=="object")return {text:"—",status:"unavailable",visitors:null};
    const status=day.status==="zero"||day.status==="partial"||day.status==="complete"||day.status==="unavailable"
      ?day.status
      :(Number(day.events)===0?"zero":"unavailable");
    if(status==="zero")return {text:"0",status:"zero",visitors:0};
    if(status==="complete"||status==="partial"){
      const n=Number(day.visitors);
      if(!Number.isFinite(n))return {text:"—",status,visitors:null};
      return {text:String(n),status,visitors:n};
    }
    return {text:"—",status:"unavailable",visitors:null};
  }

  function chartDays(summary,now){
    const serverDays=summary&&summary.visitors&&Array.isArray(summary.visitors.daily)?summary.visitors.daily:[];
    const schema=Number(summary&&summary.schema_version)===2;
    const end=schema&&serverDays.length?String(serverDays[serverDays.length-1].date||""):istanbulDate(now||new Date());
    const axis=lastSevenEnding(end||istanbulDate(now||new Date()));
    const by=new Map(serverDays.map(row=>[row&&row.date,row]));
    return axis.map(date=>{
      if(!schema||!by.has(date))return {date,status:"unavailable",visitors:null,events:null};
      const row=by.get(date)||{};
      const metric=visitorMetric(row);
      return {date,status:metric.status,visitors:metric.visitors,events:row.events==null?null:Number(row.events)};
    });
  }

  function pctOrNull(value){
    if(value===null||value===undefined||value==="")return null;
    const n=Number(value);
    return Number.isFinite(n)?n:null;
  }

  function copyFunnel(funnel,kind,accurate){
    return {
      kind,
      order:funnel&&funnel.order||"",
      accurate_user_action_order:accurate,
      views:Number(funnel&&funnel.views||0),
      cart_adds:Number(funnel&&funnel.cart_adds||0),
      whatsapp_clicks:Number(funnel&&funnel.whatsapp_clicks||0),
      view_to_cart_pct:pctOrNull(funnel&&funnel.view_to_cart_pct),
      cart_to_whatsapp_pct:pctOrNull(funnel&&funnel.cart_to_whatsapp_pct),
      view_to_whatsapp_pct:pctOrNull(funnel&&funnel.view_to_whatsapp_pct),
      excluded_without_session:Number(funnel&&funnel.excluded_without_session||0),
      excluded_without_action_seq:Number(funnel&&funnel.excluded_without_action_seq||0)
    };
  }

  function describeFunnel(summary){
    const funnel=summary&&summary.funnel&&typeof summary.funnel==="object"?summary.funnel:null;
    if(funnel&&funnel.kind==="ordered_user_action"){
      return {kind:"ordered_user_action",funnel:copyFunnel(funnel,"ordered_user_action",true)};
    }
    if(funnel&&(funnel.kind==="recorded_arrival"||funnel.kind==="ordered_session")){
      return {kind:"recorded_arrival",funnel:copyFunnel(funnel,"recorded_arrival",false)};
    }
    const counts=funnelFromCounts(summary||{});
    return {kind:"aggregate_ratio",funnel:Object.assign({kind:"aggregate_ratio",accurate_user_action_order:false},counts)};
  }

  function countedVisitMetric(day){
    if(!day||typeof day!=="object")return {text:"—",status:"unavailable",visits:null};
    const status=day.status==="zero"||day.status==="partial"||day.status==="complete"||day.status==="unavailable"
      ?day.status
      :"unavailable";
    if(status==="zero")return {text:"0",status:"zero",visits:0};
    if(status==="complete"||status==="partial"){
      const n=Number(day.visits);
      if(!Number.isFinite(n))return {text:"—",status:"unavailable",visits:null};
      return {text:String(n),status,visits:n};
    }
    return {text:"—",status:"unavailable",visits:null};
  }

  function describeCountedVisits(block,now){
    const src=block&&typeof block==="object"?block:null;
    const end=istanbulDate(now||new Date());
    const axis=lastSevenEnding(end);
    const empty=()=>({
      version:0,
      timezone:"Europe/Istanbul",
      windowHours:3,
      today:{text:"—",status:"unavailable",visits:null},
      yesterday:{text:"—",status:"unavailable",visits:null},
      period:{text:"—",status:"unavailable",visits:null},
      daily:axis.map(date=>({date,status:"unavailable",visits:null}))
    });
    if(!src)return empty();
    const by=new Map((Array.isArray(src.daily)?src.daily:[]).map(row=>[row&&row.date,row]));
    return {
      version:Number(src.version)||1,
      timezone:"Europe/Istanbul",
      windowHours:Number(src.window_hours)||3,
      today:countedVisitMetric(src.today),
      yesterday:countedVisitMetric(src.yesterday),
      period:countedVisitMetric(src.period),
      daily:axis.map(date=>{
        if(!by.has(date))return {date,status:"unavailable",visits:null};
        const metric=countedVisitMetric(by.get(date));
        return {date,status:metric.status,visits:metric.visits};
      })
    };
  }

  function describeAnalytics(summary,now){
    const src=summary&&typeof summary==="object"?summary:{};
    const schema=Number(src.schema_version)===2?2:1;
    const range=schema===2&&src.range_start&&src.range_end
      ?{start:String(src.range_start),end:String(src.range_end),timezone:"Europe/Istanbul"}
      :null;
    const period=schema===2?visitorMetric(src.visitors&&src.visitors.period):{text:"—",status:"unavailable",visitors:null};
    return {
      schema,
      timezone:"Europe/Istanbul",
      range,
      generatedAt:src.generated_at||null,
      counts:{
        page_views:countState(src,"page_views"),
        book_views:countState(src,"book_views"),
        cart_adds:countState(src,"cart_adds"),
        whatsapp_clicks:countState(src,"whatsapp_clicks"),
        zero_result_searches:countState(src,"zero_result_searches"),
        unknown_result_searches:countState(src,"unknown_result_searches"),
        book_engagement_detail:countState(src,"book_engagement_detail"),
        book_engagement_cart:countState(src,"book_engagement_cart")
      },
      lists:{
        top_books:listState(src,"top_books"),
        top_cart_books:listState(src,"top_cart_books"),
        top_whatsapp_books:listState(src,"top_whatsapp_books"),
        top_searches:listState(src,"top_searches"),
        zero_searches:listState(src,"zero_searches")
      },
      visitors:{
        today:schema===2?visitorMetric(src.visitors&&src.visitors.today):{text:"—",status:"unavailable",visitors:null},
        yesterday:schema===2?visitorMetric(src.visitors&&src.visitors.yesterday):{text:"—",status:"unavailable",visitors:null},
        period,
        daily:chartDays(src,now)
      },
      countedVisits:describeCountedVisits(src.counted_visits,now),
      verifiedVisits:describeCountedVisits(src.verified_visits,now),
      visitCountries:describeVisitCountries(src.visit_countries),
      verifiedVisitCountries:describeVisitCountries(src.verified_visit_countries),
      funnel:describeFunnel(src),
      arrival:src.arrival_funnel&&typeof src.arrival_funnel==="object"
        ?describeFunnel({funnel:src.arrival_funnel}).funnel
        :null
    };
  }

  function createAnalyticsLoadGate(){
    let token=0;
    return {
      begin(){token+=1;return token;},
      isCurrent(id){return id===token;}
    };
  }

  function classifyVisitorDay(events,day){
    let total=0;
    let identified=0;
    const ids=new Set();
    (Array.isArray(events)?events:[]).forEach(event=>{
      if(istanbulDate(event&&event.created_at)!==day)return;
      total+=1;
      const id=String(event&&event.visitor_id||"");
      if(isUuidV4(id)){
        identified+=1;
        ids.add(id.toLowerCase());
      }
    });
    if(total===0)return {date:day,status:"zero",visitors:0,events:0,identified_events:0};
    if(identified===0)return {date:day,status:"unavailable",visitors:null,events:total,identified_events:0};
    return {
      date:day,
      status:identified<total?"partial":"complete",
      visitors:ids.size,
      events:total,
      identified_events:identified
    };
  }

  function periodVisitorCount(events,start,end){
    let total=0;
    let identified=0;
    const ids=new Set();
    (Array.isArray(events)?events:[]).forEach(event=>{
      const day=istanbulDate(event&&event.created_at);
      if(!day||day<start||day>end)return;
      total+=1;
      const id=String(event&&event.visitor_id||"");
      if(isUuidV4(id)){
        identified+=1;
        ids.add(id.toLowerCase());
      }
    });
    if(total===0)return {status:"zero",visitors:0,events:0,identified_events:0};
    if(identified===0)return {status:"unavailable",visitors:null,events:total,identified_events:0};
    return {
      status:identified<total?"partial":"complete",
      visitors:ids.size,
      events:total,
      identified_events:identified
    };
  }

  function sessionFunnel(events,mode){
    const userAction=mode==="user_action";
    const rows=Array.isArray(events)?events:[];
    let excludedSession=0;
    let excludedSeq=0;
    const bySession=new Map();
    rows.forEach(event=>{
      const name=event&&event.event_name;
      if(name!=="book_view"&&name!=="add_to_cart"&&name!=="whatsapp_order_click")return;
      const sid=String(event.session_id||"").trim();
      if(!sid){excludedSession+=1;return;}
      let key=null;
      if(userAction){
        const seq=Number(event.action_seq);
        const occurred=Date.parse(event&&event.occurred_at);
        if(!Number.isInteger(seq)||seq<0||seq>1000000||!Number.isFinite(occurred)){
          excludedSeq+=1;
          return;
        }
        key=seq;
      }else{
        key=new Date(event.created_at).getTime();
        if(!Number.isFinite(key))return;
      }
      if(!bySession.has(sid))bySession.set(sid,{views:[],carts:[],clicks:[]});
      const bag=bySession.get(sid);
      if(name==="book_view")bag.views.push(key);
      else if(name==="add_to_cart")bag.carts.push(key);
      else bag.clicks.push(key);
    });
    let views=0,carts=0,clicks=0;
    bySession.forEach(bag=>{
      if(!bag.views.length)return;
      views+=1;
      const firstView=Math.min.apply(null,bag.views);
      const cartsAfter=bag.carts.filter(key=>userAction?key>firstView:key>=firstView);
      if(!cartsAfter.length)return;
      carts+=1;
      const firstCart=Math.min.apply(null,cartsAfter);
      if(bag.clicks.some(key=>userAction?key>firstCart:key>=firstCart))clicks+=1;
    });
    return {
      kind:userAction?"ordered_user_action":"recorded_arrival",
      order:userAction?"validated_client_action_seq":"server_receipt_time",
      accurate_user_action_order:userAction,
      scope:userAction?"sessions_with_validated_action_seq":"sessions_with_session_id",
      views,
      cart_adds:carts,
      whatsapp_clicks:clicks,
      view_to_cart_pct:conversionPct(carts,views),
      cart_to_whatsapp_pct:conversionPct(clicks,carts),
      view_to_whatsapp_pct:conversionPct(clicks,views),
      excluded_without_session:excludedSession,
      excluded_without_action_seq:excludedSeq,
      whatsapp_is:"intent_not_purchase"
    };
  }

  function orderedUserActionFunnel(events){
    return sessionFunnel(events,"user_action");
  }

  function recordedArrivalFunnel(events){
    return sessionFunnel(events,"arrival");
  }

  function resolveBookId(raw,books){
    const token=String(raw==null?"":raw).trim();
    if(!token)return "";
    const list=Array.isArray(books)?books:[];
    const canonical=list.find(book=>String(book&&book.id)!=null&&String(book.id)===token);
    if(canonical)return String(canonical.id);
    const legacy=list.filter(book=>String(book&&book.legacy_id||"")===token)
      .sort((a,b)=>Number(a.id)-Number(b.id));
    if(legacy.length)return String(legacy[0].id);
    return token;
  }

  function whatsappTokens(event){
    const meta=event&&event.meta;
    const fromArray=meta&&Array.isArray(meta.book_ids);
    const source=fromArray?meta.book_ids:[event&&event.book_id];
    return [...new Set(source.map(value=>String(value==null?"":value).trim()).filter(Boolean))];
  }

  const COUNTRY_LABELS={
    TR:"تۈركىيە",
    CN:"جۇڭگو",
    DE:"گېرمانىيە",
    US:"ئامېرىكا",
    GB:"بۈيۈك بىرىتانىيە",
    FR:"فرانسىيە",
    KZ:"قازاقىستان",
    KG:"قىرغىزىستان",
    UZ:"ئۆزبېكىستان",
    SE:"شىۋېتسىيە",
    NL:"گوللاندىيە",
    JP:"ياپونىيە",
    RU:"رۇسىيە",
    CA:"كانادا",
    AU:"ئاۋسترالىيە",
    AZ:"ئەزەربەيجان",
    TM:"تۈركمەنىستان",
    TJ:"تاجىكىستان",
    SA:"سەئۇدى ئەرەبىستان",
    IT:"ئىتالىيە",
    ES:"ئىسپانىيە",
    CH:"شىۋېتسارىيە",
    AT:"ئاۋسترىيە",
    BE:"بېلگىيە",
    NO:"نورۋېگىيە",
    DK:"دانىيە",
    FI:"فىنلاندىيە",
    UA:"ئۇكرائىنا",
    IN:"ھىندىستان",
    PK:"پاكىستان",
    IR:"ئىران",
    IQ:"ئىراق",
    EG:"مىسىر",
    MN:"موڭغۇلىيە",
    QA:"قاتار",
    KW:"كۇۋەيت",
    HK:"خوڭكوڭ"
  };

  function countryLabel(code){
    if(code==null||code==="")return "نامەلۇم";
    const raw=String(code).trim().toUpperCase();
    if(!/^[A-Z]{2}$/.test(raw)||raw==="XX")return "نامەلۇم";
    if(COUNTRY_LABELS[raw])return COUNTRY_LABELS[raw];
    try{
      if(typeof Intl!=="undefined"&&typeof Intl.DisplayNames==="function"){
        const name=new Intl.DisplayNames(["ug"],{type:"region"}).of(raw);
        if(name&&name!==raw&&/[^\u0000-\u007f]/.test(name))return name;
      }
    }catch(err){}
    return raw;
  }

  function describeVisitCountries(block){
    const unavailable={
      status:"unavailable",
      countries:null,
      unknownVisits:null,
      latest:null,
      rows:null,
      startedAt:null
    };
    if(!block||typeof block!=="object")return unavailable;
    const status=block.status==="zero"||block.status==="partial"||block.status==="complete"||block.status==="unavailable"
      ?block.status
      :"unavailable";
    if(status==="unavailable")return Object.assign({},unavailable,{startedAt:block.started_at||null});
    const countries=(Array.isArray(block.countries)?block.countries:[]).map(row=>{
      const code=row&&row.code!=null?String(row.code).trim().toUpperCase():"";
      const visits=Number(row&&row.visits);
      if(!/^[A-Z]{2}$/.test(code)||code==="XX"||!Number.isFinite(visits))return null;
      return {code,visits,label:countryLabel(code)};
    }).filter(Boolean);
    const unknown=Number(block.unknown_visits);
    const rows=countries.map(row=>({code:row.code,visits:row.visits,label:row.label}));
    if(Number.isFinite(unknown)&&unknown>0)rows.push({code:null,visits:unknown,label:"نامەلۇم"});
    rows.sort((a,b)=>{
      if(b.visits!==a.visits)return b.visits-a.visits;
      if((a.code==null)!==(b.code==null))return a.code==null?1:-1;
      return String(a.code||"").localeCompare(String(b.code||""));
    });
    const latest=(Array.isArray(block.latest)?block.latest:[]).slice(0,20).map(row=>{
      const code=row&&row.country!=null&&String(row.country).trim()!==""?String(row.country).trim().toUpperCase():null;
      return {
        country:code&&/^[A-Z]{2}$/.test(code)&&code!=="XX"?code:null,
        label:countryLabel(code),
        countedAt:row&&row.counted_at||null,
        stamp:formatIstanbulStamp(row&&row.counted_at)
      };
    });
    return {
      status,
      countries,
      unknownVisits:Number.isFinite(unknown)?unknown:null,
      latest,
      rows,
      startedAt:block.started_at||null
    };
  }

  function formatIstanbulStamp(value){
    const d=value instanceof Date?value:new Date(value);
    if(Number.isNaN(d.getTime()))return "";
    const parts=istanbulParts(d);
    const shifted=new Date(d.getTime()+ISTANBUL_OFFSET_MS);
    const hh=String(shifted.getUTCHours()).padStart(2,"0");
    const mm=String(shifted.getUTCMinutes()).padStart(2,"0");
    return parts.date+" "+hh+":"+mm;
  }

  function confirmedResultCount(result){
    if(!result||typeof result!=="object")return null;
    if(result.discovery)return null;
    if(result.source==="static"){
      const total=Number(result.total);
      return Number.isFinite(total)&&total>=0?total:null;
    }
    const header=result.contentRange!=null?String(result.contentRange):"";
    const match=header.match(/\/(\d+|\*)$/);
    if(match&&match[1]!=="*"){
      const exact=Number(match[1]);
      if(Number.isFinite(exact)&&exact>=0)return exact;
    }
    const status=Number(result.status);
    const offset=Number(result.offset);
    const rowCount=Number(result.rowCount);
    if(status===200&&offset===0&&rowCount===0)return 0;
    if(result.source==="supabase"&&!Object.prototype.hasOwnProperty.call(result,"status")&&!Object.prototype.hasOwnProperty.call(result,"contentRange")){
      const ranked=Number(result.total);
      if(Number.isFinite(ranked)&&ranked>=0)return ranked;
    }
    return null;
  }

  function integerAtLeast(value,min){
    const n=Number(value);
    if(!Number.isInteger(n)||n<min)return null;
    return n;
  }

  function normalizeZeroSearchPage(payload){
    if(!payload||typeof payload!=="object"||Array.isArray(payload))return null;
    const totalQueries=integerAtLeast(payload.total_queries,0);
    const totalEvents=integerAtLeast(payload.total_events,0);
    const offset=integerAtLeast(payload.offset,0);
    const limit=integerAtLeast(payload.limit,1);
    if(totalQueries===null||totalEvents===null||offset===null||limit===null)return null;
    const raw=Array.isArray(payload.queries)?payload.queries:[];
    const queries=[];
    const seen=new Set();
    raw.forEach(row=>{
      const query=normalizeSearchQuery(row&&row.query);
      const searches=Number(row&&row.searches);
      if(!query||!Number.isFinite(searches)||searches<0||seen.has(query))return;
      seen.add(query);
      queries.push({query,searches,last_searched_at:row&&row.last_searched_at||null});
    });
    const declaredNext=integerAtLeast(payload.next_offset,0);
    const nextOffset=declaredNext===null?offset+raw.length:declaredNext;
    if(nextOffset<offset)return null;
    const days=integerAtLeast(payload.days,1);
    return {
      queries,
      total_queries:totalQueries,
      total_events:totalEvents,
      offset,
      limit,
      next_offset:nextOffset,
      has_more:nextOffset<totalQueries,
      as_of:payload.as_of==null||payload.as_of===""?"":String(payload.as_of),
      days,
      range_start:payload.range_start?String(payload.range_start):"",
      range_end:payload.range_end?String(payload.range_end):"",
      timezone:"Europe/Istanbul",
      representation:payload.representation==="zero_result_search"?"zero_result_search":"search"
    };
  }

  function sameZeroSearchInstant(left, right){
    const a=left==null?"":String(left);
    const b=right==null?"":String(right);
    if(!a||!b)return false;
    if(a===b)return true;
    const aTime=Date.parse(a);
    const bTime=Date.parse(b);
    return Number.isFinite(aTime)&&aTime===bTime;
  }

  function zeroSearchPageRequest(options){
    const limit=integerAtLeast(options&&options.limit,1);
    if(limit===null)return null;
    if(!(options&&options.append)){
      const selected=integerAtLeast(options&&options.selectedDays,1);
      if(selected===null)return null;
      return {p_days:selected,p_offset:0,p_limit:limit};
    }
    const session=options.session;
    if(!session||session.hasMore!==true)return null;
    const days=integerAtLeast(session.days,1);
    const offset=integerAtLeast(session.nextOffset,0);
    const asOf=session.asOf==null?"":String(session.asOf);
    if(days===null||offset===null||!asOf)return null;
    return {p_days:days,p_offset:offset,p_limit:limit,p_as_of:asOf};
  }

  function zeroSearchAppendMatches(session, page){
    if(!session||!page)return false;
    const days=integerAtLeast(session.days,1);
    const offset=integerAtLeast(session.nextOffset,0);
    const totalQueries=integerAtLeast(session.totalQueries,0);
    const totalEvents=integerAtLeast(session.totalEvents,0);
    if(days===null||offset===null||totalQueries===null||totalEvents===null)return false;
    if(page.days!==days||page.offset!==offset)return false;
    if(page.total_queries!==totalQueries||page.total_events!==totalEvents)return false;
    if(!sameZeroSearchInstant(page.as_of, session.asOf))return false;
    if(String(page.range_start||"")!==String(session.rangeStart||""))return false;
    if(String(page.range_end||"")!==String(session.rangeEnd||""))return false;
    return true;
  }

  function continueZeroSearchSession(previous, page){
    if(!page||!Number.isInteger(page.next_offset)||!Number.isInteger(page.total_queries))return null;
    if(previous&&!zeroSearchAppendMatches(previous, page))return null;
    const priorRows=previous&&Array.isArray(previous.rows)?previous.rows:[];
    const priorOffset=previous&&Number.isInteger(previous.nextOffset)?previous.nextOffset:0;
    if(page.next_offset<priorOffset)return null;
    const rows=appendZeroSearchRows(priorRows, page.queries);
    const asOf=previous&&previous.asOf?String(previous.asOf):(page.as_of||"");
    const advanced=page.next_offset>priorOffset;
    const totalQueries=previous?previous.totalQueries:page.total_queries;
    return {
      rows,
      nextOffset:page.next_offset,
      totalQueries,
      totalEvents:previous?previous.totalEvents:page.total_events,
      hasMore:!!asOf&&advanced&&page.next_offset<totalQueries,
      capped:false,
      asOf,
      days:previous&&previous.days!=null?previous.days:page.days,
      rangeStart:previous&&previous.rangeStart?previous.rangeStart:(page.range_start||""),
      rangeEnd:previous&&previous.rangeEnd?previous.rangeEnd:(page.range_end||"")
    };
  }

  function appendZeroSearchRows(existing,incoming){
    const rows=Array.isArray(existing)?existing.slice():[];
    const seen=new Set(rows.map(row=>row&&row.query).filter(Boolean));
    (Array.isArray(incoming)?incoming:[]).forEach(row=>{
      if(!row||!row.query||seen.has(row.query))return;
      seen.add(row.query);
      rows.push(row);
    });
    return rows;
  }

  function missingZeroSearchRpc(error){
    if(!error||typeof error!=="object")return false;
    const code=String(error.code||"");
    if(code==="PGRST202"||code==="42883")return true;
    const text=[error.message,error.details,error.hint].map(part=>String(part||"")).join(" ");
    return /get_kutadgu_zero_searches/i.test(text)&&/(could not find|does not exist|schema cache|undefined function)/i.test(text);
  }

  function missingSearchTermsRpc(error){
    if(!error||typeof error!=="object")return false;
    const code=String(error.code||"");
    if(code==="PGRST202"||code==="42883")return true;
    const text=[error.message,error.details,error.hint].map(part=>String(part||"")).join(" ");
    return /get_kutadgu_searches/i.test(text)&&/(could not find|does not exist|schema cache|undefined function)/i.test(text);
  }

  function historySnapshotId(value){
    const text=value==null?"":String(value).trim().toLowerCase();
    return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(text)?text:null;
  }

  function visitCountryHistoryRequest(options){
    const limit=integerAtLeast(options&&options.limit,1);
    if(limit===null||limit>50)return null;
    if(options&&options.kind==="page"){
      const session=options.session;
      const days=integerAtLeast(session&&session.days,1);
      const offset=integerAtLeast(options.offset,0);
      const asOf=session&&session.asOf!=null?String(session.asOf):"";
      const snapshotId=historySnapshotId(session&&session.snapshotId);
      if(days===null||offset===null||!asOf||!snapshotId)return null;
      return {p_days:days,p_offset:offset,p_limit:limit,p_as_of:asOf,p_snapshot:snapshotId};
    }
    const selected=integerAtLeast(options&&options.selectedDays,1);
    if(selected===null)return null;
    return {p_days:selected,p_offset:0,p_limit:limit};
  }

  function historyCountryCode(value){
    if(value==null||String(value).trim()==="")return null;
    const code=String(value).trim().toUpperCase();
    return /^[A-Z]{2}$/.test(code)&&code!=="XX"?code:null;
  }

  function normalizeVisitCountryHistory(payload){
    if(!payload||typeof payload!=="object"||Array.isArray(payload))return null;
    if(Object.prototype.hasOwnProperty.call(payload,"db_snapshot")||Object.prototype.hasOwnProperty.call(payload,"xmin")||Object.prototype.hasOwnProperty.call(payload,"event_id")||Object.prototype.hasOwnProperty.call(payload,"visitor_id"))return null;
    const snapshotId=historySnapshotId(payload.snapshot_id);
    if(!snapshotId)return null;
    const status=payload.status==="zero"||payload.status==="partial"||payload.status==="complete"||payload.status==="unavailable"
      ?payload.status
      :null;
    const days=integerAtLeast(payload.days,1);
    const offset=integerAtLeast(payload.offset,0);
    const limit=integerAtLeast(payload.limit,1);
    if(!status||days===null||offset===null||limit===null||limit>50)return null;
    const asOf=payload.as_of==null||payload.as_of===""?"":String(payload.as_of);
    if(!asOf)return null;
    if(status==="unavailable"){
      if(payload.rows!=null||payload.total!=null)return null;
      return {
        status,
        days,
        offset,
        limit,
        asOf,
        snapshotId,
        total:null,
        rows:null,
        hasMore:false,
        nextOffset:offset,
        rangeStart:payload.range_start?String(payload.range_start):"",
        rangeEnd:payload.range_end?String(payload.range_end):"",
        startedAt:payload.started_at||null
      };
    }
    const total=integerAtLeast(payload.total,0);
    if(total===null||!Array.isArray(payload.rows))return null;
    const rows=[];
    for(let i=0;i<payload.rows.length;i+=1){
      const row=payload.rows[i];
      if(!row||typeof row!=="object")return null;
      if(Object.prototype.hasOwnProperty.call(row,"event_id")||Object.prototype.hasOwnProperty.call(row,"visitor_id")||Object.prototype.hasOwnProperty.call(row,"ip"))return null;
      const country=historyCountryCode(row.country);
      rows.push({
        country,
        label:countryLabel(country),
        countedAt:row.counted_at||null,
        stamp:formatIstanbulStamp(row.counted_at)
      });
    }
    if(rows.length>limit||offset+rows.length>total)return null;
    const declaredNext=integerAtLeast(payload.next_offset,0);
    const nextOffset=declaredNext===null?offset+rows.length:declaredNext;
    if(nextOffset<offset)return null;
    return {
      status,
      days,
      offset,
      limit,
      asOf,
      snapshotId,
      total,
      rows,
      hasMore:nextOffset<total,
      nextOffset,
      rangeStart:payload.range_start?String(payload.range_start):"",
      rangeEnd:payload.range_end?String(payload.range_end):"",
      startedAt:payload.started_at||null
    };
  }

  function visitCountryHistoryPageMatches(session, page, offset){
    if(!session||session.mode!=="history"||!page)return false;
    const days=integerAtLeast(session.days,1);
    const wanted=integerAtLeast(offset,0);
    const total=integerAtLeast(session.total,0);
    if(days===null||wanted===null||total===null)return false;
    if(page.days!==days||page.offset!==wanted||page.total!==total)return false;
    if(!sameZeroSearchInstant(page.asOf, session.asOf))return false;
    if(historySnapshotId(page.snapshotId)!==historySnapshotId(session.snapshotId))return false;
    if(String(page.rangeStart||"")!==String(session.rangeStart||""))return false;
    if(String(page.rangeEnd||"")!==String(session.rangeEnd||""))return false;
    return true;
  }

  const ACTIVITY_CATEGORIES=["book_view","add_to_cart","whatsapp_order_click","search","zero_search"];
  const ACTIVITY_SCOPES=["verified","raw"];
  const ACTIVITY_SORTS=["latest","oldest","count_desc","count_asc"];
  const ACTIVITY_PRESETS=["today","yesterday","last_7","last_30","custom"];

  function activityPageRequest(options){
    const src=options&&typeof options==="object"?options:{};
    const category=ACTIVITY_CATEGORIES.indexOf(src.category)>=0?src.category:"book_view";
    const scope=src.scope==="raw"?"raw":"verified";
    const sort=ACTIVITY_SORTS.indexOf(src.sort)>=0?src.sort:"latest";
    const preset=ACTIVITY_PRESETS.indexOf(src.preset)>=0?src.preset:"last_30";
    const offset=integerAtLeast(src.offset,0);
    const limit=integerAtLeast(src.limit,1);
    const query=String(src.query||"").trim().slice(0,80);
    const request={
      p_category:category,
      p_scope:scope,
      p_sort:sort,
      p_preset:preset,
      p_offset:offset===null?0:offset,
      p_limit:limit===null?20:Math.min(limit,50),
      p_query:query
    };
    if(preset==="custom"){
      request.p_start=String(src.start||"");
      request.p_end=String(src.end||"");
    }
    return request;
  }

  function normalizeActivityPage(payload){
    if(!payload||typeof payload!=="object"||Array.isArray(payload))return null;
    const status=String(payload.status||"");
    if(["unavailable","partial","zero","complete","raw"].indexOf(status)<0)return null;
    if(ACTIVITY_CATEGORIES.indexOf(payload.category)<0)return null;
    if(ACTIVITY_SCOPES.indexOf(payload.scope)<0)return null;
    const offset=integerAtLeast(payload.offset,0);
    const limit=integerAtLeast(payload.limit,1);
    if(offset===null||limit===null)return null;
    if(status==="unavailable"){
      if(payload.rows!=null||payload.total!=null)return null;
      return {
        status,
        scope:payload.scope,
        category:payload.category,
        kind:payload.kind==="phrase"?"phrase":"book",
        sort:String(payload.sort||""),
        startedAt:payload.started_at||null,
        rangeStart:payload.range_start?String(payload.range_start):"",
        rangeEnd:payload.range_end?String(payload.range_end):"",
        offset,
        limit,
        total:null,
        totalEvents:null,
        rows:null,
        hasMore:false
      };
    }
    const total=integerAtLeast(payload.total,0);
    const events=integerAtLeast(payload.total_events,0);
    if(total===null||events===null||!Array.isArray(payload.rows))return null;
    const rows=[];
    for(let i=0;i<payload.rows.length;i+=1){
      const row=payload.rows[i];
      if(!row||typeof row!=="object")return null;
      const count=integerAtLeast(row.count,0);
      if(count===null||!row.label)return null;
      rows.push({
        key:String(row.key||""),
        label:String(row.label),
        kind:row.kind==="phrase"?"phrase":"book",
        count,
        lastAt:row.last_at||null,
        stamp:formatIstanbulStamp(row.last_at)
      });
    }
    return {
      status,
      scope:payload.scope,
      category:payload.category,
      kind:payload.kind==="phrase"?"phrase":"book",
      sort:String(payload.sort||""),
      startedAt:payload.started_at||null,
      rangeStart:payload.range_start?String(payload.range_start):"",
      rangeEnd:payload.range_end?String(payload.range_end):"",
      offset,
      limit,
      total,
      totalEvents:events,
      rows,
      hasMore:offset+rows.length<total
    };
  }

  function missingActivityRpc(error){
    if(!error||typeof error!=="object")return false;
    const code=String(error.code||"");
    if(code==="PGRST202"||code==="42883")return true;
    const text=[error.message,error.details,error.hint].map(part=>String(part||"")).join(" ");
    return /get_kutadgu_analytics_activity/i.test(text)&&/(could not find|does not exist|schema cache|undefined function)/i.test(text);
  }

  function missingVisitCountryHistoryRpc(error){
    if(!error||typeof error!=="object")return false;
    const code=String(error.code||"");
    if(code==="PGRST202"||code==="42883")return true;
    const text=[error.message,error.details,error.hint].map(part=>String(part||"")).join(" ");
    return /get_kutadgu_(visit_country_history|verified_visit_history)/i.test(text)&&/(could not find|does not exist|schema cache|undefined function)/i.test(text);
  }

  const api={
    QUERY_MAX,
    ALLOWED_EVENTS,
    PRODUCTION_HOSTS,
    VISITOR_KEY,
    SESSION_KEY,
    isCanonicalBookId,
    clean,
    normalizeSearchQuery,
    looksSensitive,
    shouldTrackSearch,
    searchEvents,
    createSearchLogger,
    finiteOrNull,
    canonicalBookId,
    legacyBookId,
    buildRow,
    conversionPct,
    funnelFromCounts,
    isUuidV4,
    newUuidV4,
    visitorId,
    sessionId,
    shouldRecordRemote,
    OPTIONAL_COLUMN_LIMIT,
    retryDecision,
    workerAnalyticsResult,
    countryLabel,
    describeVisitCountries,
    istanbulDate,
    istanbulRange,
    addCalendarDays,
    countState,
    listState,
    visitorMetric,
    chartDays,
    describeFunnel,
    describeCountedVisits,
    describeAnalytics,
    createAnalyticsLoadGate,
    classifyVisitorDay,
    periodVisitorCount,
    orderedUserActionFunnel,
    recordedArrivalFunnel,
    nextActionSeq,
    acceptClientOccurredAt,
    resolveBookId,
    whatsappTokens,
    formatIstanbulStamp,
    confirmedResultCount,
    normalizeZeroSearchPage,
    appendZeroSearchRows,
    zeroSearchPageRequest,
    zeroSearchAppendMatches,
    continueZeroSearchSession,
    missingZeroSearchRpc,
    missingSearchTermsRpc,
    visitCountryHistoryRequest,
    normalizeVisitCountryHistory,
    visitCountryHistoryPageMatches,
    missingVisitCountryHistoryRpc,
    activityPageRequest,
    normalizeActivityPage,
    missingActivityRpc
  };

  if(typeof module==="object"&&module.exports)module.exports=api;
  root.KutadguAnalyticsCore=api;
})(typeof window!=="undefined"?window:typeof global!=="undefined"?global:this);

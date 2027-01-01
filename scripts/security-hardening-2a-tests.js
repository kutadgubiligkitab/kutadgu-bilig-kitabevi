#!/usr/bin/env node
"use strict";
const assert=require("assert");
const fs=require("fs");
const path=require("path");
const vm=require("vm");
const Safe=require("../kutadgu-safe-url.js");
const P=require("../admin-catalog-productivity.js");

let failed=0;
function test(name,fn){
  try{fn();console.log("PASS",name)}
  catch(err){failed++;console.error("FAIL",name,err.message)}
}

test("escapeHtml renders markup characters as text",()=>{
  const raw=`<img src=x onerror="alert(1)">"'`;
  const out=Safe.escapeHtml(raw);
  assert.ok(!out.includes("<img"));
  assert.match(out,/&lt;img/);
  assert.match(out,/&quot;/);
  assert.match(out,/&#39;/);
});

test("dangerous cover schemes are rejected",()=>{
  ["javascript:alert(1)","JAVASCRIPT:foo","data:text/html,hi","vbscript:msg","file:///etc/passwd","blob:https://example/1","//evil.example/x.png"].forEach(url=>{
    assert.strictEqual(Safe.isSafeCoverUrl(url),false,url);
    assert.strictEqual(Safe.safeCoverUrl(url,{fallback:"",fallbackOnInvalid:false}),"",url);
  });
});

test("valid https and internal covers still work",()=>{
  assert.strictEqual(Safe.isSafeCoverUrl("https://cdn.example/cover.webp"),true);
  assert.strictEqual(Safe.isSafeCoverUrl("/sample-book-cover.png"),true);
  assert.strictEqual(Safe.isSafeCoverUrl("sample-book-cover.png"),true);
  assert.strictEqual(Safe.safeCoverUrl("https://cdn.example/cover.webp"),"https://cdn.example/cover.webp");
  assert.strictEqual(Safe.safeCoverUrl("/covers/a.webp"),"/covers/a.webp");
});

test("javascript href is not kept",()=>{
  assert.strictEqual(Safe.safeHref("javascript:alert(1)"),"#");
  assert.strictEqual(Safe.safeHref("/book/102"),"/book/102");
  assert.strictEqual(Safe.safeHref("book.html?id=102"),"book.html?id=102");
});

// addresses a browser reads as something else than they look: none may pass, by the shared file or by shop.js alone
const DISGUISED=["java\nscript:alert(1)","java\tscript:alert(1)","java\rscript:alert(1)","javascript\n:alert(1)",
  "\u0001javascript:alert(1)","\u0000javascript:alert(1)","data\n:text/html,x","vb\tscript:x","/\\evil.example/x",
  "\\\\evil.example/x","/\t/evil.example/x","\t//evil.example/x","https://shop.example\\@evil.example/","mailto:a@b.example","tel:123",
  "javascript:alert(1)","//evil.example/x"];
const ORDINARY=["/book/102","book.html?id=102","./a.png","../a.png","#top","?q=1","https://cdn.example/a.webp","http://cdn.example/a.webp",
  "sample-book-cover.png","/covers/كىتاب.webp","/search?q=a%0Ab"];
function shopFallbacks(){
  const source=require("node:fs").readFileSync(require("node:path").join(__dirname,"..","shop.js"),"utf8").replace(/\r\n/g,"\n");
  const take=name=>{const found=source.match(new RegExp("\\nfunction "+name+"\\([^]*?\\n}\\n"));assert.ok(found,name);return found[0]};
  return new Function("safeUrlApi",take("hasUnsafeAddress")+take("isSafeCoverUrl")+take("safeHref")+"return {isSafeCoverUrl,safeHref}")(()=>null);
}

test("disguised addresses are refused and ordinary ones kept",()=>{
  const fallback=shopFallbacks();
  for(const bad of DISGUISED){
    const name=JSON.stringify(bad);
    assert.strictEqual(Safe.isSafeHref(bad),false,"href "+name);
    assert.strictEqual(Safe.safeHref(bad),"#","safeHref "+name);
    assert.strictEqual(Safe.isSafeCoverUrl(bad),false,"cover "+name);
    assert.strictEqual(fallback.safeHref(bad),"#","shop.js href "+name);
    assert.strictEqual(fallback.isSafeCoverUrl(bad),false,"shop.js cover "+name);
  }
  for(const good of ORDINARY){
    assert.strictEqual(Safe.safeHref(good),good,"href "+good);
    assert.strictEqual(fallback.safeHref(good),good,"shop.js href "+good);
  }
});

test("whatever passes is a web address to the browser",()=>{
  const pieces=["java","script",":","alert(1)","/","\\","\n","\t","\u0001"," ","data","https","//","x.example","?","#"];
  let seed=7;const pick=()=>pieces[(seed=(seed*48271)%2147483647)%pieces.length];
  for(let i=0;i<20000;i++){
    const raw=pick()+pick()+pick()+pick()+(i%2?pick():"");
    if(!Safe.isSafeHref(raw))continue;
    const url=new URL(raw.trim(),"https://shop.example/page");
    assert.ok(url.protocol==="https:"||url.protocol==="http:",JSON.stringify(raw));
    if(!/^https?:/i.test(raw.trim()))assert.strictEqual(url.host,"shop.example","left the site: "+JSON.stringify(raw));
  }
});

test("quick edit rejects dangerous cover without rewriting other fields",()=>{
  const built=P.buildQuickEditPatch({
    title:"Alpha",
    source:"universal.html",
    image_url:"javascript:alert(1)"
  },{presentBookCols:new Set()});
  assert.strictEqual(built.ok,false);
  assert.match(String(built.error||""),/مۇقاۋا|URL/);
});

test("quick edit keeps the current cover and rejects sample or replacement URLs",()=>{
  const https=P.buildQuickEditPatch({title:"A",source:"universal.html",image_url:"https://cdn.example/a.webp"},{presentBookCols:new Set(),currentImageUrl:"https://cdn.example/a.webp"});
  assert.strictEqual(https.ok,true);
  assert.strictEqual("image_url" in https.patch,false);
  const rel=P.buildQuickEditPatch({title:"A",source:"universal.html",image_url:"sample-book-cover.png"},{presentBookCols:new Set(),currentImageUrl:"https://cdn.example/a.webp"});
  assert.strictEqual(rel.ok,false);
  assert.match(String(rel.error||""),/ئۆرنەك|مۇقاۋا/);
});

const SUPABASE_HTTPS_ORIGIN="https://fxlojnqwyojqjskfggmh.supabase.co";
const CSP_REPORT_ONLY="default-src 'self'; script-src 'self' https://cdnjs.cloudflare.com https://challenges.cloudflare.com; style-src 'self' 'unsafe-inline'; img-src 'self' https://fxlojnqwyojqjskfggmh.supabase.co blob: data:; font-src 'self'; connect-src 'self' https://fxlojnqwyojqjskfggmh.supabase.co https://challenges.cloudflare.com; frame-src https://challenges.cloudflare.com; worker-src 'self'; media-src 'none'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'";

function assertUnchangedBrowserSecurityHeaders(map){
  assert.strictEqual(map["X-Content-Type-Options"],"nosniff");
  assert.strictEqual(map["Referrer-Policy"],"strict-origin-when-cross-origin");
  assert.strictEqual(map["Permissions-Policy"],"camera=(), microphone=(), geolocation=(), payment=(), usb=()");
  assert.strictEqual(map["X-Frame-Options"],"DENY");
}

function assertEnforcedCspUnchanged(value){
  assert.strictEqual(value,"frame-ancestors 'none'");
  assert.doesNotMatch(value||"",/script-src/);
}

function assertCspReportOnlyPolicy(value){
  const csp=String(value||"");
  assert.strictEqual(csp,CSP_REPORT_ONLY);
  assert.match(csp,/default-src\s+'self'/);
  assert.ok(csp.includes(SUPABASE_HTTPS_ORIGIN));
  assert.doesNotMatch(csp,/\*\.supabase\.co/);
  assert.doesNotMatch(csp,/wss:/i);
  assert.doesNotMatch(csp,/unsafe-eval/);
  assert.match(csp,/script-src 'self' https:\/\/cdnjs\.cloudflare\.com/);
  assert.doesNotMatch(csp,/script-src[^;]*unsafe-inline/);
  assert.match(csp,/style-src 'self' 'unsafe-inline'/);
  assert.match(csp,/object-src\s+'none'/);
  assert.match(csp,/frame-ancestors\s+'none'/);
  assert.match(csp,/base-uri\s+'self'/);
  assert.match(csp,/form-action\s+'self'/);
  assert.doesNotMatch(csp,/report-uri|report-to/i);
}

test("vercel.json ships incremental security headers without a full script CSP",()=>{
  const vercel=JSON.parse(fs.readFileSync(path.join(__dirname,"..","vercel.json"),"utf8"));
  const catchAll=(vercel.headers||[]).find(rule=>rule.source==="/(.*)");
  assert.ok(catchAll,"catch-all /(.*) header rule is required");
  const map=Object.fromEntries((catchAll.headers||[]).map(h=>[h.key,h.value]));
  assertUnchangedBrowserSecurityHeaders(map);
  assertEnforcedCspUnchanged(map["Content-Security-Policy"]);
  assert.ok(map["Content-Security-Policy-Report-Only"],"Content-Security-Policy-Report-Only must exist as a separate header");
  assertCspReportOnlyPolicy(map["Content-Security-Policy-Report-Only"]);
  assert.ok(!Object.prototype.hasOwnProperty.call(map,"Strict-Transport-Security"));
  const vercelText=JSON.stringify(vercel);
  assert.doesNotMatch(vercelText,/Strict-Transport-Security/);
  assert.doesNotMatch(vercelText,/unsafe-eval/);
  assert.doesNotMatch(vercelText,/\*\.supabase\.co/);
  assert.doesNotMatch(vercelText,/wss:/i);
});

test("specific no-store script rules win over the general css/js cache",()=>{
  const vercel=JSON.parse(fs.readFileSync(path.join(__dirname,"..","vercel.json"),"utf8"));
  const rules=vercel.headers||[];
  const general=rules.findIndex(rule=>rule.source==="/(.*)\\.(css|js)");
  assert.ok(general>=0,"general css/js cache rule is required");
  ["/admin.js","/catalog-bibliography.js","/supabase-config.js"].forEach(exact=>{
    const index=rules.findIndex(rule=>rule.source===exact);
    assert.ok(index>general,exact+" must be listed after the general css/js rule");
    const cache=(rules[index].headers||[]).find(header=>header.key==="Cache-Control");
    assert.strictEqual(cache&&cache.value,"no-store, must-revalidate");
  });
  function matches(source,pathname){
    if(source==="/(.*)\\.(css|js)")return /\.(?:css|js)$/.test(pathname);
    if(source==="/(.*)\\.(png|jpg|jpeg|webp|gif|svg|ttf|woff|woff2)")return /\.(?:png|jpg|jpeg|webp|gif|svg|ttf|woff|woff2)$/.test(pathname);
    if(source==="/(.*)")return true;
    return source===pathname;
  }
  function cacheControl(urlPath){
    const pathname=String(urlPath||"").split("?")[0];
    let value="";
    rules.forEach(rule=>{
      if(!matches(rule.source,pathname))return;
      const cache=(rule.headers||[]).find(header=>header.key==="Cache-Control");
      if(cache)value=cache.value;
    });
    return value;
  }
  const noStore="no-store, must-revalidate";
  const storefront="public, max-age=300, s-maxage=3600, stale-while-revalidate=86400";
  assert.strictEqual(cacheControl("/admin.js"),noStore);
  assert.strictEqual(cacheControl("/admin.js?v=9"),noStore);
  assert.strictEqual(cacheControl("/catalog-bibliography.js?v=3"),noStore);
  assert.strictEqual(cacheControl("/supabase-config.js?v=23"),noStore);
  ["/shop.js?v=138","/member.js?v=28","/account.js?v=7","/public-header.js?v=2","/public-header.css?v=7"].forEach(url=>{
    assert.strictEqual(cacheControl(url),storefront,url);
  });
  assert.strictEqual(cacheControl("/admin-idle.js"),storefront);
  assert.strictEqual(cacheControl("/UKIJCJK.woff2"),"public, max-age=3600, s-maxage=86400, stale-while-revalidate=604800");
  assert.strictEqual(cacheControl("/UKIJCJK-primary.woff2"),"public, max-age=3600, s-maxage=86400, stale-while-revalidate=604800");
  assert.strictEqual(cacheControl("/UKIJCJK-primary.ttf"),"public, max-age=3600, s-maxage=86400, stale-while-revalidate=604800");
});

test("static-preview-server mirrors catch-all security headers including CSP Report-Only",()=>{
  const src=fs.readFileSync(path.join(__dirname,"..","scripts","static-preview-server.js"),"utf8");
  assert.match(src,/"X-Content-Type-Options":\s*"nosniff"/);
  assert.match(src,/"Referrer-Policy":\s*"strict-origin-when-cross-origin"/);
  assert.match(src,/"Permissions-Policy":\s*"camera=\(\), microphone=\(\), geolocation=\(\), payment=\(\), usb=\(\)"/);
  assert.match(src,/"X-Frame-Options":\s*"DENY"/);
  // The policy itself is not copied here: the server sends the live one with every page blocking.
  assert.match(src,/require\(path\.join\(root, "cloudflare", "security-headers\.js"\)\)/);
  assert.match(src,/cspForStage\(\{\}, name, 3\)\.enforced/);
  assert.doesNotMatch(src,/Strict-Transport-Security/);
  assert.doesNotMatch(src,/unsafe-eval/);
  assert.doesNotMatch(src,/\*\.supabase\.co/);
  assert.doesNotMatch(src,/wss:/i);
});

test("supabase js is self-hosted at a pinned 2.45.4 UMD path",()=>{
  const admin=fs.readFileSync(path.join(__dirname,"..","admin-new.html"),"utf8");
  const reset=fs.readFileSync(path.join(__dirname,"..","reset-password.html"),"utf8");
  const member=fs.readFileSync(path.join(__dirname,"..","member.js"),"utf8");
  assert.match(admin,/vendor\/supabase-js-2\.45\.4\.umd\.js/);
  assert.match(reset,/vendor\/supabase-js-2\.45\.4\.umd\.js/);
  assert.match(member,/vendor\/supabase-js-2\.45\.4\.umd\.js/);
  assert.doesNotMatch(admin,/cdn\.jsdelivr\.net\/npm\/@supabase\/supabase-js@2\//);
  assert.doesNotMatch(member,/cdn\.jsdelivr\.net\/npm\/@supabase\/supabase-js@2\//);
  const umd=fs.readFileSync(path.join(__dirname,"..","vendor","supabase-js-2.45.4.umd.js"),"utf8");
  assert.match(umd,/createClient/);
});

test("shop templates escape mini/home/lightbox interpolation",()=>{
  const shop=fs.readFileSync(path.join(__dirname,"..","shop.js"),"utf8");
  assert.match(shop,/function miniCard\(b\)\{\s*const id=escapeAttr/);
  assert.match(shop,/function homeFeatureCard\(b\)\{\s*const id=escapeAttr/);
  assert.match(shop,/if\(!url\|\|!isSafeCoverUrl\(url\)\|\|isSampleDemoCover\(url\)\)return;/);
  assert.match(shop,/assignCoverImage\(picture,url\);/);
  assert.doesNotMatch(shop,/cdn\.jsdelivr\.net\/npm\/@supabase\/supabase-js@2\//);
});

test("recovery-bounce.js is blocking on homepage and preserves OAuth vs recovery",()=>{
  const index=fs.readFileSync(path.join(__dirname,"..","index.html"),"utf8");
  const bounce=fs.readFileSync(path.join(__dirname,"..","recovery-bounce.js"),"utf8");
  assert.match(index,/<script src="recovery-bounce\.js\?v=1"><\/script>/);
  assert.doesNotMatch(index,/<script src="recovery-bounce\.js\?v=1"\s+(defer|async)/);
  const bounceIdx=index.indexOf('src="recovery-bounce.js?v=1"');
  const deferIdx=index.indexOf('<script defer src="supabase-config.js');
  assert.ok(bounceIdx>=0&&deferIdx>bounceIdx);
  assert.match(bounce,/hp\.get\("provider_token"\)\)return/);
  assert.match(bounce,/hp\.get\("access_token"\)&&type!=="recovery"\)return/);
  assert.match(bounce,/if\(type!=="recovery"\)return/);
  assert.match(bounce,/location\.replace\("reset-password\.html"\+q\+h\)/);
  function runBounce(search,hash){
    const location={search:search||"",hash:hash||"",replaced:"",replace(v){this.replaced=v}};
    vm.runInNewContext(bounce,{location,URLSearchParams});
    return location.replaced;
  }
  assert.strictEqual(runBounce("?type=recovery",""),"reset-password.html?type=recovery");
  assert.strictEqual(runBounce("","#access_token=x&type=recovery"),"reset-password.html#access_token=x&type=recovery");
  assert.strictEqual(runBounce("","#access_token=x&token_type=bearer"),"");
  assert.strictEqual(runBounce("","#access_token=x&provider_token=p"),"");
  assert.strictEqual(runBounce("?type=signup",""),"");
  assert.strictEqual(runBounce("?type=email",""),"");
  assert.strictEqual(runBounce("?code=oauth-test-code",""),"");
});

test("cdnjs remains only for Admin XLSX",()=>{
  const admin=fs.readFileSync(path.join(__dirname,"..","admin.js"),"utf8");
  assert.match(admin,/https:\/\/cdnjs\.cloudflare\.com\/ajax\/libs\/xlsx\/0\.18\.5\/xlsx\.full\.min\.js/);
  assert.match(CSP_REPORT_ONLY,/https:\/\/cdnjs\.cloudflare\.com/);
});

test("app-owned HTML/JS has no executable inline script handlers or javascript: URLs",()=>{
  const root=path.join(__dirname,"..");
  const skip=new Set(["node_modules","vendor","tests","test-results","playwright-report",".git"]);
  function walk(dir,out=[]){
    for(const ent of fs.readdirSync(dir,{withFileTypes:true})){
      if(skip.has(ent.name))continue;
      const abs=path.join(dir,ent.name);
      if(ent.isDirectory())walk(abs,out);
      else if(/\.(html|js)$/.test(ent.name)&&!/-tests\.js$/.test(ent.name))out.push(abs);
    }
    return out;
  }
  const files=walk(root);
  const eventAttr=/\s+on(?:click|error|load|submit|change|keyup|keydown|input|focus|blur)\s*=/i;
  const javascriptUrl=/javascript\s*:/i;
  const stringTimer=/\b(?:setTimeout|setInterval)\s*\(\s*['"`]/;
  const evalLike=/\beval\s*\(|\bnew\s+Function\s*\(/;
  const inlineScripts=[];
  const eventHits=[];
  const jsUrlHits=[];
  const evalHits=[];
  for(const file of files){
    const rel=path.relative(root,file);
    const text=fs.readFileSync(file,"utf8");
    if(file.endsWith(".html")){
      const re=/<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
      let m;
      while((m=re.exec(text))){
        const attrs=m[1]||"";
        const body=(m[2]||"").trim();
        if(/\bsrc\s*=/i.test(attrs)||!body)continue;
        const typeMatch=attrs.match(/\btype\s*=\s*["']([^"']+)["']/i);
        const type=typeMatch?String(typeMatch[1]).trim():"";
        if(/^application\/ld\+json$/i.test(type))continue;
        inlineScripts.push(`${rel}: ${body.slice(0,80)}`);
      }
    }
    if(eventAttr.test(text))eventHits.push(rel);
    if(javascriptUrl.test(text))jsUrlHits.push(rel);
    if(evalLike.test(text)||stringTimer.test(text))evalHits.push(rel);
  }
  assert.deepStrictEqual(inlineScripts,[],"executable inline <script> remains");
  assert.deepStrictEqual(eventHits,[],"HTML event attributes remain");
  assert.deepStrictEqual(jsUrlHits,[],"javascript: URLs remain");
  assert.deepStrictEqual(evalHits,[],"eval/new Function/string timers remain");
});

if(failed)process.exit(1);
console.log("security-hardening-2a-tests ok");

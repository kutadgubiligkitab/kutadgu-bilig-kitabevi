const fs = require("fs");
const os = require("os");
const path = require("path");
const shotDir = path.join(os.tmpdir(), "kutadgu-volume-presentation");
const { test, expect } = require("./playwright-test");
const H = require("./helpers");

const shell = fs.readFileSync(path.join(__dirname, "..", "..", "book-shell.html"), "utf8");
const appConfig = fs.readFileSync(path.join(__dirname, "..", "..", "app-config.js"), "utf8")
  .replace("multiVolumeBooks:false", "multiVolumeBooks:true");

function contrastRatio(foreground, background) {
  const parse = (value) => {
    const match = String(value || "").match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
    return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null;
  };
  const channel = (value) => {
    const scaled = value / 255;
    return scaled <= 0.04045 ? scaled / 12.92 : ((scaled + 0.055) / 1.055) ** 2.4;
  };
  const luminance = (rgb) => (0.2126 * channel(rgb[0])) + (0.7152 * channel(rgb[1])) + (0.0722 * channel(rgb[2]));
  const fg = luminance(parse(foreground));
  const bg = luminance(parse(background));
  const lighter = Math.max(fg, bg);
  const darker = Math.min(fg, bg);
  return (lighter + 0.05) / (darker + 0.05);
}

async function settleTheme(page) {
  await page.evaluate(() => new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      resolve();
    };
    document.body.addEventListener("transitionend", (event) => {
      if (event.target === document.body && (event.propertyName === "background-color" || event.propertyName === "color")) finish();
    });
    setTimeout(finish, 400);
  }));
}

async function expectSetPriceContrast(page, name) {
  fs.mkdirSync(shotDir, { recursive: true });
  const colors = await page.evaluate(() => {
    const text = document.querySelector(".volume-set-price strong");
    const box = document.querySelector(".volume-set-price");
    const panel = document.querySelector(".volume-group-purchase-panel");
    return {
      color: getComputedStyle(text).color,
      background: getComputedStyle(box).backgroundColor,
      overflow: panel.scrollWidth <= panel.clientWidth + 1 && document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1
    };
  });
  const ratio = contrastRatio(colors.color, colors.background);
  expect(ratio, `${name} ${colors.color} on ${colors.background}`).toBeGreaterThanOrEqual(4.5);
  expect(colors.overflow, name).toBe(true);
  await page.locator(".volume-group-purchase-panel").screenshot({ path: path.join(shotDir, `${name}.png`) });
}

async function keepSeriesFieldsVisible(page) {
  await page.addInitScript(() => {
    const reveal = () => {
      document.querySelectorAll("#volumeSeriesForm [data-series-accordion-panel][hidden]").forEach((panel) => {
        panel.hidden = false;
      });
    };
    const start = () => {
      if (document.documentElement.dataset.seriesFieldsVisible === "1") return;
      document.documentElement.dataset.seriesFieldsVisible = "1";
      new MutationObserver(reveal).observe(document.documentElement, { subtree: true, childList: true, attributes: true, attributeFilter: ["hidden"] });
      reveal();
    };
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
    else start();
  });
}

async function openVolumeEditor(page, existing, options) {
  await H.installReadSafeNetwork(page);
  await H.installCategoryDirectoryFixture(page);
  if (!options || options.keepSeriesFieldsVisible !== false) await keepSeriesFieldsVisible(page);
  await page.addInitScript(() => {
    window.__kutadguSkipAdminAuth = true;
    window.__kutadguSkipSuggestFetch = true;
    window.__kutadguSuggestionRows = [{id:156,author:"ئابدۇرېھىم ئۆتكۈر"}];
    window.__kutadguAdminPreviewBooks = [];
  });
  await page.goto("/admin.html", {waitUntil:"domcontentloaded"});
  await expect(page.locator("#dashboardPanel")).toBeVisible();
  await page.evaluate((saved) => {
    window.__volumeEditorCalls = [];
    const rows = [156,157].map((id,index)=>({book_id:id,title:`ئويغانغان زېمىن ${index+1}. قىسىم`,author:"ئابدۇرېھىم ئۆتكۈر",price:index?399:370,stock:20,is_active:true}));
    window.KutadguAdminVolumeGroups.init({db:{rpc:async(name,args)=>{
      window.__volumeEditorCalls.push({name,args});
      if(name==="admin_preview_book_volume_members")return {data:rows.filter(b=>String(b.book_id)===String(args.p_book_id))};
      if(name==="admin_get_book_volume_group")return {data:saved};
      if(name==="admin_save_book_volume_group")return {data:{...args.p_group,id:args.p_group_id||77,revision:5,members:rows.map((b,i)=>({...b,position:i+1,volume_label:`${i+1}-قىسىم`}))}};
      if(name==="admin_create_book_volume_series"){
        if(window.__seriesHold){
          const gate=window.__seriesHold;
          window.__seriesHold=null;
          await Promise.race([gate, new Promise((r) => setTimeout(r, 20000))]);
        }
        const seriesResult=(replayed)=>({id:91,revision:1,slug:"series-new",title:args.p_payload.title,author:args.p_payload.author,category:args.p_payload.category,source:args.p_payload.source,complete_set_price:args.p_payload.complete_set_price,is_public:false,is_active:true,replayed,members:(args.p_payload.parts||[]).map((part,i)=>({book_id:900+i,position:i+1,volume_label:`${i+1}-قىسىم`,title:part.title,price:part.price,image_url:part.image_url,stock:part.stock}))});
        if(window.__seriesLoseOnce){
          window.__seriesLoseOnce=false;
          window.__seriesCommitted=JSON.parse(JSON.stringify(args));
          throw new TypeError("Failed to fetch");
        }
        if(window.__seriesCommitted){
          const same=JSON.stringify(window.__seriesCommitted.p_payload)===JSON.stringify(args.p_payload)
            && String(window.__seriesCommitted.p_request_id)===String(args.p_request_id);
          if(!same)return {data:null,error:{message:"idempotency_payload_mismatch",code:"23505",details:null,hint:null},status:409,statusText:"Conflict"};
          return {data:seriesResult(true)};
        }
        if(window.__seriesSqlstate){
          const code=window.__seriesSqlstate;
          window.__seriesSqlstate="";
          return {data:null,error:{message:'column "href" of relation "books" does not exist',code,details:null,hint:null},status:400,statusText:"Bad Request"};
        }
        if(window.__seriesSqlstate){
          const code=window.__seriesSqlstate;
          window.__seriesSqlstate="";
          return {data:null,error:{message:'column "href" of relation "books" does not exist',code,details:null,hint:null},status:400,statusText:"Bad Request"};
        }
        if(window.__seriesCreateFails){window.__seriesCreateFails-=1;return {data:null,error:{message:"series_create_failed",code:"P0001",details:null,hint:null},status:400,statusText:"Bad Request"};}
        return {data:seriesResult(false)};
      }
      if(name==="set_book_credits"){
        if(window.__creditFails){
          window.__creditFails-=1;
          return {data:null,error:{message:"credit_write_failed",code:"P0001"},status:400,statusText:"Bad Request"};
        }
        return {data:[]};
      }
      if(name==="admin_get_book_volume_series_request"){
        if(!window.__seriesCommitted)return {error:{message:"series_request_not_committed",code:"P0002"}};
        const payload=window.__seriesCommitted.p_payload;
        return {data:{id:91,revision:1,slug:"series-new",title:payload.title,complete_set_price:payload.complete_set_price,is_public:false,replayed:true,members:(payload.parts||[]).map((part,i)=>({book_id:900+i,position:i+1,image_url:part.image_url,price:part.price}))}};
      }
      return {data:[]};
    }}});
  }, existing||null);
  await page.locator('button[data-admin-section="volume-groups"]').click();
  await page.locator("#newVolumeGroupBtn").click();
}

async function addEditorVolume(page,id) {
  await page.locator("#volumeGroupBookLookup").fill(String(id));
  await page.locator("#volumeGroupLookupBtn").click();
  await page.locator(`[data-lookup-add="${id}"]`).click();
}

test.describe("plain-language multi-volume admin editor",()=>{
  test("author and category use existing suggestions; refreshed author data appears",async({page})=>{
    await openVolumeEditor(page);
    await expect(page.locator("#volumeGroupSlug")).toBeHidden();
    await expect(page.locator("#volumeGroupSource")).toBeHidden();
    const author=page.locator("#volumeGroupAuthor");
    await author.fill("ئابدۇر");
    const options=page.locator("#volumeGroupAuthor").locator("..").getByRole("option");
    await expect(options).toHaveText(["ئابدۇرېھىم ئۆتكۈر"]);
    await author.press("Enter");
    await expect(author).toHaveValue("ئابدۇرېھىم ئۆتكۈر");
    await page.evaluate(()=>window.__kutadguSuggestionRows.push({id:9,author:"يېڭى ئاپتور"}));
    await author.fill("يېڭى");
    await expect(options).toHaveText(["يېڭى ئاپتور"]);
    await options.click();
    const category=page.locator("#volumeGroupCategory");
    await category.fill("تارىخىي");
    await category.locator("..").getByRole("option",{name:"تارىخىي رومانلار",exact:true}).click();
    await expect(category).toHaveValue("تارىخىي رومانلار");
    await expect(page.locator("#volumeGroupSource")).toHaveValue("tarikhiy-romanlar.html");
    await expect(page.locator("#volumeGroupsCard")).not.toContainText("slug");
  });

  test("new series saves summed-price intent and an automatic link without publishing",async({page})=>{
    await openVolumeEditor(page);
    await page.locator("#volumeGroupTitle").fill("ئويغانغان زېمىن");
    await page.locator("#volumeGroupCategory").fill("تارىخىي رومانلار");
    await addEditorVolume(page,156);
    await expect(page.locator("#volumeGroupAuthor")).toHaveValue("ئابدۇرېھىم ئۆتكۈر");
    await addEditorVolume(page,157);
    await page.locator('#volumeGroupForm button[type="submit"]').click();
    await expect(page.locator("#volumeGroupStatus")).toContainText("ساقلاندى");
    const calls=await page.evaluate(()=>window.__volumeEditorCalls);
    const saves=calls.filter(c=>c.name==="admin_save_book_volume_group");
    expect(saves).toHaveLength(1);
    expect(saves[0].args).toMatchObject({p_group_id:null,p_expected_revision:null,p_group:{category:"تارىخىي رومانلار",source:"tarikhiy-romanlar.html",complete_set_price:null},p_members:[{book_id:"156",position:1},{book_id:"157",position:2}]});
    expect(saves[0].args.p_group.slug).toMatch(/^series-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    expect(saves[0].args.p_group.slug).not.toBe("series-156");
    expect(calls.some(c=>c.name==="admin_set_book_volume_group_publication")).toBe(false);
  });

  test("editing keeps the saved link, legacy routing, explicit price and revision",async({page})=>{
    await openVolumeEditor(page,{id:88,revision:4,slug:"existing-series",title:"بۇرۇنقى نام",category:"بۇرۇنقى تۈر",source:"existing-category.html",complete_set_price:700,is_active:true,members:[{book_id:156,position:1},{book_id:157,position:2}]});
    await page.evaluate(()=>window.KutadguAdminVolumeGroups.openGroup("88"));
    await page.locator("#volumeGroupTitle").fill("يېڭى نام");
    await page.locator('#volumeGroupForm button[type="submit"]').click();
    await expect(page.locator("#volumeGroupStatus")).toContainText("ساقلاندى");
    const args=await page.evaluate(()=>window.__volumeEditorCalls.find(c=>c.name==="admin_save_book_volume_group").args);
    expect(args).toMatchObject({p_group_id:"88",p_expected_revision:4,p_group:{slug:"existing-series",category:"بۇرۇنقى تۈر",source:"existing-category.html",complete_set_price:700}});
  });

  test("unknown edited category blocks a save and mobile controls fit",async({page})=>{
    await openVolumeEditor(page);
    await page.setViewportSize({width:390,height:844});
    await page.locator("#volumeGroupTitle").fill("ئويغانغان زېمىن");
    await addEditorVolume(page,156);
    await addEditorVolume(page,157);
    await page.locator("#volumeGroupCategory").fill("تىزىمدە يوق");
    await page.locator('#volumeGroupForm button[type="submit"]').click();
    expect(await page.evaluate(()=>document.querySelector("#volumeGroupCategory").validity.valid)).toBe(false);
    expect(await page.evaluate(()=>window.__volumeEditorCalls.filter(c=>c.name==="admin_save_book_volume_group").length)).toBe(0);
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth+1)).toBe(true);
  });

  test("new series entry saves parts and an explicit price without publishing",async({page})=>{
    await openVolumeEditor(page);
    await expect(page.locator("#bookForm")).toHaveCount(1);
    await page.locator("#showVolumeSeriesBtn").click();
    await expect(page.locator("#volumeSeriesForm")).toBeVisible();
    await expect(page.locator("#volumeGroupForm")).toBeHidden();
    await expect(page.locator("#volumeSeriesSource")).toBeHidden();
    const tinyPng=Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==","base64");
    await page.locator("#volumeSeriesTitle").fill("ئويغانغان زېمىن");
    await page.locator("#volumeSeriesCategory").fill("تارىخىي");
    await page.locator("#volumeSeriesCategory").locator("..").getByRole("option",{name:"تارىخىي رومانلار",exact:true}).click();
    await page.locator("#volumeSeriesSetPrice").fill("750");
    const parts=page.locator(".volume-series-part");
    await expect(parts).toHaveCount(2);
    await parts.nth(0).locator("[data-series-price]").fill("370");
    await parts.nth(0).locator("[data-series-stock]").fill("20");
    await parts.nth(0).locator("[data-series-cover]").setInputFiles({name:"part-1.png",mimeType:"image/png",buffer:tinyPng});
    await parts.nth(1).locator("[data-series-price]").fill("399");
    await parts.nth(1).locator("[data-series-stock]").fill("20");
    await parts.nth(1).locator("[data-series-cover]").setInputFiles({name:"part-2.png",mimeType:"image/png",buffer:tinyPng});
    await page.locator("#volumeSeriesAddPart").click();
    await expect(parts).toHaveCount(3);
    await parts.nth(2).locator("[data-series-remove]").click();
    await expect(parts).toHaveCount(2);
    await page.locator('#volumeSeriesForm button[type="submit"]').click();
    await expect(page.locator("#volumeSeriesStatus")).toContainText("ساقلاندى");
    const calls=await page.evaluate(()=>window.__volumeEditorCalls);
    const saves=calls.filter(c=>c.name==="admin_create_book_volume_series");
    expect(saves).toHaveLength(1);
    expect(saves[0].args.p_payload.complete_set_price).toBe(750);
    expect(saves[0].args.p_payload.parts.map(part=>part.price)).toEqual([370,399]);
    expect(saves[0].args.p_payload.parts[0].image_url).toContain("/book-covers/series-new/");
    expect(saves[0].args.p_payload.parts[0].gallery_images).toBeUndefined();
    expect(await page.evaluate(()=>window.__kutadguPersistedGalleries||[])).toEqual([]);
    expect(calls.some(c=>c.name==="admin_set_book_volume_group_publication")).toBe(false);
    await page.setViewportSize({width:390,height:844});
    await page.locator("#showVolumeSeriesBtn").click();
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth+1)).toBe(true);
  });

  test("series metadata stays on its own part through a validation error and a save", async ({ page }) => {
    await openVolumeEditor(page);
    await page.locator("#showVolumeSeriesBtn").click();
    const tinyPng = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
    await page.locator("#volumeSeriesTitle").fill("يېڭى يۈرۈشلۈك");
    await page.locator("#volumeSeriesAuthor").fill("بىرىنچى ئاپتور");
    await page.locator("#volumeSeriesAuthorAdd").click();
    await page.locator("#volumeSeriesAuthorExtras input").fill("ئىككىنچى ئاپتور");
    await page.locator("#volumeSeriesTranslator").fill("تەرجىمان ئالىم");
    await page.locator("#volumeSeriesPublisher").fill("ئورتاق نەشرىيات");
    await page.locator("#volumeSeriesPages").fill("240");
    await page.locator("#volumeSeriesYear").fill("2020");
    await page.locator("#volumeSeriesCoverType").selectOption("paperback");
    await page.locator("#volumeSeriesSize").selectOption("A5");
    await page.locator("#volumeSeriesCategory").fill("تارىخىي");
    await page.locator("#volumeSeriesCategory").locator("..").getByRole("option", { name: "تارىخىي رومانلار", exact: true }).click();
    const parts = page.locator(".volume-series-part");
    await parts.nth(0).locator("[data-series-price]").fill("10");
    await parts.nth(0).locator("[data-series-stock]").fill("4");
    await parts.nth(0).locator("[data-series-cover]").setInputFiles({ name: "part-1.png", mimeType: "image/png", buffer: tinyPng });
    await parts.nth(1).locator("[data-series-price]").fill("12");
    await parts.nth(1).locator("[data-series-stock]").fill("1");
    await parts.nth(1).locator("summary").click();
    await parts.nth(1).locator("[data-series-page-total]").fill("88");
    await parts.nth(1).locator("[data-series-publisher]").fill("باشقا نەشرىيات");
    await parts.nth(1).locator("[data-series-isbn]").fill("123");
    await parts.nth(1).locator("[data-series-cover]").setInputFiles({ name: "part-2.png", mimeType: "image/png", buffer: tinyPng });
    await page.locator("#volumeSeriesForm button[type='submit']").click();
    await expect(page.locator("#volumeSeriesStatus")).toContainText("خەلقئارا نومۇرى");
    await expect(parts.nth(1).locator("[data-series-page-total]")).toHaveValue("88");
    await expect(parts.nth(0).locator("[data-series-page-total]")).toHaveValue("");
    await expect(page.locator("#volumeSeriesPages")).toHaveValue("240");
    await expect(page.locator("#volumeSeriesPublisher")).toHaveValue("ئورتاق نەشرىيات");
    await parts.nth(1).locator("[data-series-isbn]").fill("");
    await parts.nth(0).locator("[data-series-move='1']").click();
    await expect(parts.nth(0).locator("[data-series-page-total]")).toHaveValue("88");
    await parts.nth(0).locator("[data-series-move='1']").click();
    await page.locator("#volumeSeriesForm button[type='submit']").click();
    await expect(page.locator("#volumeSeriesStatus")).toContainText("ساقلاندى");
    const payload = await page.evaluate(() => window.__volumeEditorCalls.find((call) => call.name === "admin_create_book_volume_series").args.p_payload);
    expect(payload.pages).toBe(240);
    expect(payload.publisher).toBe("ئورتاق نەشرىيات");
    expect(payload.authors).toEqual(["بىرىنچى ئاپتور", "ئىككىنچى ئاپتور"]);
    expect(payload.parts[0].pages).toBeUndefined();
    expect(payload.parts[1].pages).toBe(88);
    expect(payload.parts[1].publisher).toBe("باشقا نەشرىيات");
    expect(payload.parts[0].publisher).toBeUndefined();
    const credits = await page.evaluate(() => window.__volumeEditorCalls.filter((call) => call.name === "set_book_credits"));
    expect(credits).toHaveLength(2);
    expect(credits[0].args.p_authors).toEqual(["بىرىنچى ئاپتور", "ئىككىنچى ئاپتور"]);
    expect(credits[1].args.p_publisher).toBe("باشقا نەشرىيات");
    await page.locator("#showVolumeSeriesBtn").click();
    await expect(page.locator("#volumeSeriesPages")).toHaveValue("");
    await expect(page.locator("#volumeSeriesPublisher")).toHaveValue("");
    await expect(page.locator("#volumeSeriesAuthorExtras input")).toHaveCount(0);
    await expect(parts.nth(1).locator("[data-series-page-total]")).toHaveValue("");
  });

  test("invalid metadata and duplicate credits upload nothing", async ({ page }) => {
    await openVolumeEditor(page);
    await page.evaluate(() => {
      window.__seriesUploads = 0;
      const upload = window.kutadguUploadSeriesPartCover;
      window.kutadguUploadSeriesPartCover = async (requestId, position, file) => {
        window.__seriesUploads += 1;
        return upload(requestId, position, file);
      };
    });
    await page.locator("#showVolumeSeriesBtn").click();
    const tinyPng = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
    await page.locator("#volumeSeriesTitle").fill("يېڭى يۈرۈشلۈك");
    await page.locator("#volumeSeriesAuthor").fill("بىرىنچى ئاپتور");
    await page.locator("#volumeSeriesAuthorAdd").click();
    await page.locator("#volumeSeriesAuthorExtras input").fill("بىرىنچى ئاپتور");
    await page.locator("#volumeSeriesCategory").fill("تارىخىي");
    await page.locator("#volumeSeriesCategory").locator("..").getByRole("option", { name: "تارىخىي رومانلار", exact: true }).click();
    const parts = page.locator(".volume-series-part");
    await parts.nth(0).locator("[data-series-price]").fill("10");
    await parts.nth(0).locator("[data-series-stock]").fill("4");
    await parts.nth(0).locator("[data-series-cover]").setInputFiles({ name: "part-1.png", mimeType: "image/png", buffer: tinyPng });
    await parts.nth(1).locator("[data-series-price]").fill("12");
    await parts.nth(1).locator("[data-series-stock]").fill("1");
    await parts.nth(1).locator("[data-series-isbn]").fill("123");
    await parts.nth(1).locator("[data-series-cover]").setInputFiles({ name: "part-2.png", mimeType: "image/png", buffer: tinyPng });
    await page.locator("#volumeSeriesForm button[type='submit']").click();
    await expect(page.locator("#volumeSeriesStatus")).toContainText("قايتا قوشقىلى بولمايدۇ");
    expect(await page.evaluate(() => window.__seriesUploads)).toBe(0);
    expect(await page.evaluate(() => window.__volumeEditorCalls.filter((call) => call.name === "admin_create_book_volume_series").length)).toBe(0);
    await expect(parts.nth(0).locator("[data-series-cover]")).toHaveValue(/part-1\.png/);
    await page.locator("#volumeSeriesAuthorExtras input").fill("ئىككىنچى ئاپتور");
    await page.locator("#volumeSeriesForm button[type='submit']").click();
    await expect(page.locator("#volumeSeriesStatus")).toContainText("خەلقئارا نومۇرى");
    expect(await page.evaluate(() => window.__seriesUploads)).toBe(0);
    expect(await page.evaluate(() => window.__volumeEditorCalls.filter((call) => call.name === "admin_create_book_volume_series").length)).toBe(0);
    await expect(parts.nth(1).locator("[data-series-isbn]")).toHaveValue("123");
  });

  test("a failed credit link stays visible and retries without another series", async ({ page }) => {
    await openVolumeEditor(page);
    await page.evaluate(() => {
      window.__creditFails = 1;
      window.__seriesUploads = 0;
      const upload = window.kutadguUploadSeriesPartCover;
      window.kutadguUploadSeriesPartCover = async (requestId, position, file) => {
        window.__seriesUploads += 1;
        return upload(requestId, position, file);
      };
    });
    await page.locator("#showVolumeSeriesBtn").click();
    const tinyPng = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
    await page.locator("#volumeSeriesTitle").fill("يېڭى يۈرۈشلۈك");
    await page.locator("#volumeSeriesAuthor").fill("بىرىنچى ئاپتور");
    await page.locator("#volumeSeriesPublisher").fill("ئورتاق نەشرىيات");
    await page.locator("#volumeSeriesCategory").fill("تارىخىي");
    await page.locator("#volumeSeriesCategory").locator("..").getByRole("option", { name: "تارىخىي رومانلار", exact: true }).click();
    const parts = page.locator(".volume-series-part");
    await parts.nth(0).locator("[data-series-price]").fill("10");
    await parts.nth(0).locator("[data-series-stock]").fill("4");
    await parts.nth(0).locator("[data-series-cover]").setInputFiles({ name: "part-1.png", mimeType: "image/png", buffer: tinyPng });
    await parts.nth(1).locator("summary").click();
    await parts.nth(1).locator("[data-series-price]").fill("12");
    await parts.nth(1).locator("[data-series-stock]").fill("1");
    await parts.nth(1).locator("[data-series-publisher]").fill("باشقا نەشرىيات");
    await parts.nth(1).locator("[data-series-cover]").setInputFiles({ name: "part-2.png", mimeType: "image/png", buffer: tinyPng });
    await page.locator("#volumeSeriesForm button[type='submit']").click();
    await expect(page.locator("#volumeGroupStatus")).toContainText("ئاپتور ئۇلانمىسى ساقلانمىدى");
    await expect(page.locator("#volumeSeriesForm")).toBeVisible();
    await expect(page.locator("#volumeSeriesRequestId")).not.toHaveValue("");
    const requestId = await page.locator("#volumeSeriesRequestId").inputValue();
    expect(await page.evaluate(() => window.__seriesUploads)).toBe(2);
    await page.locator("#volumeSeriesForm button[type='submit']").click();
    await expect(page.locator("#volumeSeriesStatus")).toContainText("ساقلاندى");
    const calls = await page.evaluate(() => window.__volumeEditorCalls.filter((call) => call.name === "admin_create_book_volume_series"));
    expect(calls).toHaveLength(2);
    expect(calls[0].args.p_request_id).toBe(requestId);
    expect(calls[1].args.p_request_id).toBe(requestId);
    expect(calls[1].args.p_payload).toEqual(calls[0].args.p_payload);
    expect(calls[0].args.p_payload.parts[1].publisher).toBe("باشقا نەشرىيات");
    expect(calls[0].args.p_payload.parts[0].publisher).toBeUndefined();
    const credits = await page.evaluate(() => window.__volumeEditorCalls.filter((call) => call.name === "set_book_credits"));
    expect(credits).toHaveLength(3);
    expect(credits[2].args.p_publisher).toBe("باشقا نەشرىيات");
    expect(await page.evaluate(() => window.__seriesUploads)).toBe(2);
  });

  test("a failed series save retries the same request and discards only the new covers",async({page})=>{
    await openVolumeEditor(page);
    await page.evaluate(()=>{window.__seriesCreateFails=1;window.__kutadguDiscardedSeriesCovers=[];});
    await page.locator("#showVolumeSeriesBtn").click();
    const tinyPng=Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==","base64");
    await page.locator("#volumeSeriesTitle").fill("ئويغانغان زېمىن");
    await page.locator("#volumeSeriesCategory").fill("تارىخىي رومانلار");
    await page.locator("#volumeSeriesSetPrice").fill("750");
    const parts=page.locator(".volume-series-part");
    for(const index of [0,1]){
      await parts.nth(index).locator("[data-series-price]").fill(index?"399":"370");
      await parts.nth(index).locator("[data-series-stock]").fill("8");
      await parts.nth(index).locator("[data-series-cover]").setInputFiles({name:`part-${index+1}.png`,mimeType:"image/png",buffer:tinyPng});
    }
    const requestId=await page.locator("#volumeSeriesRequestId").inputValue();
    await page.locator('#volumeSeriesForm button[type="submit"]').click();
    await expect(page.locator("#volumeSeriesStatus")).toContainText("يۈرۈشلۈك ساقلانمىدى");
    await expect(page.locator("#volumeSeriesStatus")).not.toContainText("series_create_failed");
    expect(await page.locator("#volumeSeriesStatus").getAttribute("data-diagnostic")).toContain("series_create_failed");
    expect(await page.locator("#volumeSeriesRequestId").inputValue()).toBe(requestId);
    const discarded=await page.evaluate(()=>window.__kutadguDiscardedSeriesCovers||[]);
    expect(discarded.length).toBe(2);
    expect(discarded.every(key=>key.startsWith(`book-covers/series-new/${requestId}/`))).toBe(true);
    await page.locator('#volumeSeriesForm button[type="submit"]').click();
    await expect(page.locator("#volumeSeriesStatus")).toContainText("ساقلاندى");
    const saves=await page.evaluate(()=>window.__volumeEditorCalls.filter(c=>c.name==="admin_create_book_volume_series"));
    expect(saves).toHaveLength(2);
    expect(saves[0].args.p_request_id).toBe(requestId);
    expect(saves[1].args.p_request_id).toBe(requestId);
    expect(saves[1].args.p_payload.complete_set_price).toBe(750);
  });

  test("a lost response keeps the committed payload and the same covers",async({page})=>{
    await openVolumeEditor(page);
    await page.evaluate(()=>{
      window.__seriesLoseOnce=true;
      window.__seriesUploads=0;
      window.__kutadguDiscardedSeriesCovers=[];
      const upload=window.kutadguUploadSeriesPartCover;
      window.kutadguUploadSeriesPartCover=async(requestId,position,file)=>{
        window.__seriesUploads+=1;
        return upload(requestId,position,file);
      };
    });
    await page.locator("#showVolumeSeriesBtn").click();
    const tinyPng=Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==","base64");
    await page.locator("#volumeSeriesTitle").fill("ئويغانغان زېمىن");
    await page.locator("#volumeSeriesCategory").fill("تارىخىي رومانلار");
    await page.locator("#volumeSeriesSetPrice").fill("750");
    const parts=page.locator(".volume-series-part");
    for(const index of [0,1]){
      await parts.nth(index).locator("[data-series-price]").fill(index?"399":"370");
      await parts.nth(index).locator("[data-series-stock]").fill("8");
      await parts.nth(index).locator("[data-series-cover]").setInputFiles({name:`part-${index+1}.png`,mimeType:"image/png",buffer:tinyPng});
    }
    const requestId=await page.locator("#volumeSeriesRequestId").inputValue();
    await page.locator('#volumeSeriesForm button[type="submit"]').click();
    await expect(page.locator("#volumeSeriesStatus")).toContainText("جاۋاب يېتىپ كەلمىدى");
    expect(await page.locator("#volumeSeriesRequestId").inputValue()).toBe(requestId);
    expect(await page.evaluate(()=>window.__kutadguDiscardedSeriesCovers||[])).toEqual([]);
    expect(await page.evaluate(()=>window.__seriesUploads)).toBe(2);
    await page.locator("#volumeSeriesTitle").fill("باشقا نام");
    await page.locator('#volumeSeriesForm button[type="submit"]').click();
    await expect(page.locator("#volumeSeriesStatus")).toContainText("ئاللىقاچان ساقلانغان");
    const saves=await page.evaluate(()=>window.__volumeEditorCalls.filter(c=>c.name==="admin_create_book_volume_series"));
    expect(saves).toHaveLength(2);
    expect(saves[0].args.p_request_id).toBe(requestId);
    expect(saves[1].args).toEqual(saves[0].args);
    expect(saves[1].args.p_payload.title).toBe("ئويغانغان زېمىن");
    expect(saves[1].args.p_payload.complete_set_price).toBe(750);
    expect(await page.evaluate(()=>window.__seriesUploads)).toBe(2);
    expect(await page.evaluate(()=>window.__kutadguDiscardedSeriesCovers||[])).toEqual([]);
  });

  test("covers stay while a committed save is still answering",async({page})=>{
    await openVolumeEditor(page);
    await page.evaluate(()=>{
      window.__seriesHold=new Promise(resolve=>{window.__releaseSeriesHold=resolve;});
      window.__seriesUploads=0;
      window.__kutadguDiscardedSeriesCovers=[];
      const upload=window.kutadguUploadSeriesPartCover;
      window.kutadguUploadSeriesPartCover=async(requestId,position,file)=>{
        window.__seriesUploads+=1;
        return upload(requestId,position,file);
      };
    });
    await page.locator("#showVolumeSeriesBtn").click();
    const tinyPng=Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==","base64");
    await page.locator("#volumeSeriesTitle").fill("ئويغانغان زېمىن");
    await page.locator("#volumeSeriesCategory").fill("تارىخىي رومانلار");
    await page.locator("#volumeSeriesSetPrice").fill("750");
    const parts=page.locator(".volume-series-part");
    for(const index of [0,1]){
      await parts.nth(index).locator("[data-series-price]").fill(index?"399":"370");
      await parts.nth(index).locator("[data-series-stock]").fill("8");
      await parts.nth(index).locator("[data-series-cover]").setInputFiles({name:`part-${index+1}.png`,mimeType:"image/png",buffer:tinyPng});
    }
    await page.locator('#volumeSeriesForm button[type="submit"]').click();
    await expect.poll(()=>page.evaluate(()=>window.__volumeEditorCalls.filter(c=>c.name==="admin_create_book_volume_series").length)).toBe(1);
    expect(await page.evaluate(()=>window.__kutadguDiscardedSeriesCovers||[])).toEqual([]);
    expect(await page.evaluate(()=>window.__seriesUploads)).toBe(2);
    await page.evaluate(()=>window.__releaseSeriesHold());
    await expect(page.locator("#volumeSeriesStatus")).toContainText("ساقلاندى");
    expect(await page.evaluate(()=>window.__kutadguDiscardedSeriesCovers||[])).toEqual([]);
    expect(await page.evaluate(()=>window.__seriesUploads)).toBe(2);
  });

  test("series parts start at two, keep files across edits, and stop at 100",async({page})=>{
    await openVolumeEditor(page);
    await page.locator("#showVolumeSeriesBtn").click();
    await expect(page.locator("#volumeSeriesForm .volume-series-accordion-label")).toHaveText("قىسىملىق كىتاب قوشۇش");
    await expect(page.locator(".volume-series-note")).toHaveText("ساقلاش خېرىدارغا چىقارمايدۇ. تور بەتكە چىقىرىش ئايرىم.");
    const parts=page.locator(".volume-series-part");
    await expect(parts).toHaveCount(2);
    await expect(page.locator("#volumeSeriesPartCount")).toHaveText("2 / 100");
    await expect(page.locator("#volumeSeriesAddPart")).toHaveText("＋ قىسىم قوشۇش");
    await expect(page.locator("#volumeSeriesAddPart")).toBeEnabled();
    await expect(parts.nth(0).locator("[data-series-remove]")).toBeDisabled();
    const tinyPng=Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==","base64");
    const first=parts.nth(0);
    await first.locator("[data-series-price]").fill("370");
    await first.locator("[data-series-stock]").fill("20");
    await first.locator("[data-series-cover]").setInputFiles({name:"keep-me.png",mimeType:"image/png",buffer:tinyPng});
    await first.locator("summary").click();
    await first.locator("[data-series-title]").fill("ئالاھىدە نام");
    await first.locator("[data-series-isbn]").fill("9781234567890");
    await first.locator("[data-series-pages-input]").setInputFiles([
      {name:"page-a.png",mimeType:"image/png",buffer:tinyPng},
      {name:"page-b.png",mimeType:"image/png",buffer:tinyPng}
    ]);
    await expect(first.locator(".volume-series-page")).toHaveCount(2);
    await page.locator("#volumeSeriesAddPart").click();
    await expect(parts).toHaveCount(3);
    await first.locator('[data-series-move="1"]').click();
    const moved=parts.nth(1);
    await expect(moved.locator("[data-series-title]")).toHaveValue("ئالاھىدە نام");
    await expect(moved.locator("[data-series-isbn]")).toHaveValue("9781234567890");
    await expect(moved.locator("[data-series-price]")).toHaveValue("370");
    expect(await moved.locator("[data-series-cover]").evaluate(input=>input.files[0]&&input.files[0].name)).toBe("keep-me.png");
    await expect(moved.locator(".volume-series-page-name")).toHaveText(["page-a.png","page-b.png"]);
    await moved.locator(".volume-series-page").nth(0).locator('[data-page-move="1"]').click();
    await expect(moved.locator(".volume-series-page-name")).toHaveText(["page-b.png","page-a.png"]);
    await moved.locator("summary").click();
    await expect(moved.locator("details")).not.toHaveAttribute("open","");
    await expect(moved.locator("[data-series-title]")).toHaveValue("ئالاھىدە نام");
    await expect(moved.locator(".volume-series-page-name")).toHaveText(["page-b.png","page-a.png"]);
    await parts.nth(2).locator("[data-series-main]").check();
    await parts.nth(2).locator("[data-series-remove]").click();
    await expect(parts).toHaveCount(2);
    await expect(parts.nth(0).locator("[data-series-main]")).toBeChecked();
    await expect(moved.locator("[data-series-title]")).toHaveValue("ئالاھىدە نام");
    await page.locator(".volume-series-part").first().locator("[data-series-price]").fill("111");
    await page.evaluate(()=>{
      const btn=document.querySelector("#volumeSeriesAddPart");
      while(document.querySelectorAll(".volume-series-part").length<100)btn.click();
    });
    await expect(page.locator("#volumeSeriesPartCount")).toHaveText("100 / 100");
    await expect(page.locator("#volumeSeriesAddPart")).toBeDisabled();
    await expect(page.locator(".volume-series-part").first().locator("[data-series-price]")).toHaveValue("111");
    await page.evaluate(()=>{
      const btn=document.querySelector("#volumeSeriesAddPart");
      btn.disabled=false;
      btn.click();
    });
    await expect(parts).toHaveCount(100);
    await expect(page.locator("#volumeSeriesStatus")).toContainText("100 قىسىم بولدى");
    await page.locator(".volume-series-part").nth(2).locator("[data-series-remove]").click();
    await expect(parts).toHaveCount(99);
    await expect(page.locator("#volumeSeriesPartCount")).toHaveText("99 / 100");
    await expect(page.locator("#volumeSeriesAddPart")).toBeEnabled();
    await page.locator("#volumeSeriesAddPart").click();
    await expect(parts).toHaveCount(100);
    await expect(page.locator("#volumeSeriesAddPart")).toBeDisabled();
  });

  test("extra part rows show a remove control and keep the surviving rows",async({page})=>{
    await openVolumeEditor(page);
    await page.locator("#showVolumeSeriesBtn").click();
    const parts=page.locator(".volume-series-part");
    const tinyPng=Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==","base64");
    await expect(page.locator("#volumeSeriesRemoveLimit")).toHaveText("ھەر قۇردىكى «× بۇ قىسىمنى ئېلىۋېتىش» ئارتۇق قىسىمنى ئېلىۋېتىدۇ. ئاز دېگەندە ئىككى قىسىم قېلىدۇ.");
    await expect(parts).toHaveCount(2);
    const shotDir=path.join(__dirname,"..","..","artifacts","series-part-remove");
    fs.mkdirSync(shotDir,{recursive:true});
    for(const size of [{width:1280,height:900,name:"desktop"},{width:390,height:844,name:"mobile"}]){
      await page.setViewportSize(size);
      const remove=parts.nth(0).locator("[data-series-remove]");
      await expect(remove).toBeVisible();
      await expect(remove).toBeDisabled();
      await expect(remove).toHaveText("× بۇ قىسىمنى ئېلىۋېتىش");
      await expect(remove).toHaveAttribute("aria-label","1-قىسىمنى ئېلىۋېتىش");
      const box=await remove.boundingBox();
      expect(box.height).toBeGreaterThanOrEqual(44);
      expect(box.width).toBeGreaterThanOrEqual(44);
      expect(await page.evaluate(()=>document.documentElement.dir)).toBe("rtl");
      expect(await page.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth+1)).toBe(true);
      await parts.nth(0).screenshot({path:path.join(shotDir,`${size.name}-remove.png`)});
    }
    await page.setViewportSize({width:1280,height:900});
    await parts.nth(0).locator("[data-series-remove]").click({force:true});
    await expect(parts).toHaveCount(2);
    await parts.nth(0).locator("[data-series-price]").fill("370");
    await parts.nth(0).locator("[data-series-stock]").fill("20");
    await parts.nth(0).locator("[data-series-cover]").setInputFiles({name:"keep-cover.png",mimeType:"image/png",buffer:tinyPng});
    await parts.nth(0).locator("summary").click();
    await parts.nth(0).locator("[data-series-title]").fill("بىرىنچى");
    await parts.nth(0).locator("[data-series-pages-input]").setInputFiles([
      {name:"inside-a.png",mimeType:"image/png",buffer:tinyPng},
      {name:"inside-b.png",mimeType:"image/png",buffer:tinyPng}
    ]);
    await parts.nth(1).locator("[data-series-price]").fill("399");
    await parts.nth(1).locator("[data-series-stock]").fill("8");
    await parts.nth(1).locator("[data-series-cover]").setInputFiles({name:"second-cover.png",mimeType:"image/png",buffer:tinyPng});
    await parts.nth(1).locator("summary").click();
    await parts.nth(1).locator("[data-series-title]").fill("ئىككىنچى");
    await page.locator("#volumeSeriesAddPart").click();
    await expect(parts).toHaveCount(3);
    await expect(parts.nth(2).locator("[data-series-remove]")).toBeEnabled();
    await parts.nth(2).screenshot({path:path.join(shotDir,"desktop-remove-enabled.png")});
    await page.setViewportSize({width:390,height:844});
    await parts.nth(2).screenshot({path:path.join(shotDir,"mobile-remove-enabled.png")});
    await page.setViewportSize({width:1280,height:900});
    await parts.nth(2).locator("[data-series-remove]").focus();
    await expect(parts.nth(2).locator("[data-series-remove]")).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(parts).toHaveCount(2);
    await page.locator("#volumeSeriesAddPart").click();
    await page.locator("#volumeSeriesAddPart").click();
    await expect(parts).toHaveCount(4);
    await parts.nth(2).locator("[data-series-price]").fill("111");
    await parts.nth(2).locator("[data-series-stock]").fill("3");
    await parts.nth(2).locator("[data-series-cover]").setInputFiles({name:"third-cover.png",mimeType:"image/png",buffer:tinyPng});
    await parts.nth(2).locator("[data-series-main]").check();
    await parts.nth(3).locator("[data-series-price]").fill("222");
    await parts.nth(3).locator("[data-series-stock]").fill("4");
    await parts.nth(3).locator("[data-series-cover]").setInputFiles({name:"fourth-cover.png",mimeType:"image/png",buffer:tinyPng});
    await page.getByRole("button",{name:"4-قىسىمنى ئېلىۋېتىش"}).click();
    await expect(parts).toHaveCount(3);
    await expect(page.locator("#volumeSeriesPartCount")).toHaveText("3 / 100");
    await expect(parts.nth(2).locator("[data-series-main]")).toBeChecked();
    await page.getByRole("button",{name:"3-قىسىمنى ئېلىۋېتىش"}).click();
    await expect(parts).toHaveCount(2);
    await expect(page.locator("#volumeSeriesPartCount")).toHaveText("2 / 100");
    await expect(page.locator("#volumeSeriesAddPart")).toBeEnabled();
    await expect(parts.nth(0).locator("[data-series-remove]")).toBeDisabled();
    await expect(parts.nth(0).locator("[data-series-main]")).toBeChecked();
    await expect(parts.nth(0).locator("[data-series-title]")).toHaveValue("بىرىنچى");
    await expect(parts.nth(0).locator("[data-series-price]")).toHaveValue("370");
    await expect(parts.nth(1).locator("[data-series-title]")).toHaveValue("ئىككىنچى");
    await expect(parts.nth(1).locator("[data-series-price]")).toHaveValue("399");
    expect(await parts.nth(0).locator("[data-series-cover]").evaluate(input=>input.files[0]&&input.files[0].name)).toBe("keep-cover.png");
    expect(await parts.nth(1).locator("[data-series-cover]").evaluate(input=>input.files[0]&&input.files[0].name)).toBe("second-cover.png");
    await expect(parts.nth(0).locator(".volume-series-page-name")).toHaveText(["inside-a.png","inside-b.png"]);
    await page.locator("#volumeSeriesTitle").fill("ئويغانغان زېمىن");
    await page.locator("#volumeSeriesCategory").fill("تارىخىي");
    await page.locator("#volumeSeriesCategory").locator("..").getByRole("option",{name:"تارىخىي رومانلار",exact:true}).click();
    await page.locator("#volumeSeriesSetPrice").fill("750");
    await page.locator('#volumeSeriesForm button[type="submit"]').click();
    await expect(page.locator("#volumeSeriesStatus")).toContainText("ساقلاندى");
    const saved=await page.evaluate(()=>window.__volumeEditorCalls.filter(call=>call.name==="admin_create_book_volume_series"));
    expect(saved).toHaveLength(1);
    expect(saved[0].args.p_payload.parts.map(part=>part.price)).toEqual([370,399]);
    expect(saved[0].args.p_payload.parts.map(part=>part.title)).toEqual(["بىرىنچى","ئىككىنچى"]);
    expect(saved[0].args.p_payload.representative_position).toBe(1);
    expect(await page.evaluate(()=>window.__volumeEditorCalls.some(call=>call.name==="admin_set_book_volume_group_publication"))).toBe(false);
  });

  test("cover picker stays accessible and interior images stay with their part",async({page})=>{
    await openVolumeEditor(page);
    await page.locator("#showVolumeSeriesBtn").click();
    const tinyPng=Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==","base64");
    const parts=page.locator(".volume-series-part");
    const coverInput=parts.nth(0).locator("[data-series-cover]");
    const pageInput=parts.nth(0).locator("[data-series-pages-input]");
    for(const input of [coverInput, pageInput]){
      await expect(input).toHaveCSS("opacity", "0");
      await expect(input).toHaveCSS("pointer-events", "none");
      const box=await input.evaluate((el)=>({width:el.getBoundingClientRect().width,height:el.getBoundingClientRect().height}));
      expect(box.width).toBeLessThanOrEqual(1);
      expect(box.height).toBeLessThanOrEqual(1);
    }
    await parts.nth(0).locator("summary").click();
    const isbn=parts.nth(0).getByLabel("كىتابنىڭ خەلقئارا نومۇرى");
    await expect(isbn).toBeVisible();
    await expect(isbn).toHaveAttribute("data-series-isbn", "");
    await expect(parts.nth(0)).not.toContainText("ISBN");
    const coverBtn=parts.nth(0).locator("[data-series-cover-btn]");
    await coverBtn.focus();
    await expect(coverBtn).toBeFocused();
    await page.evaluate(()=>{
      const input=document.querySelector("[data-series-cover]");
      window.__coverActivations=0;
      input.click=()=>{window.__coverActivations+=1;};
    });
    await page.keyboard.press("Enter");
    expect(await page.evaluate(()=>window.__coverActivations)).toBe(1);
    await parts.nth(0).locator("[data-series-cover]").setInputFiles({name:"<bad>.png",mimeType:"image/png",buffer:tinyPng});
    const selected=parts.nth(0).locator("[data-series-cover-status]");
    await expect(selected).toContainText("تاللاندى");
    await expect(selected).toContainText("bad.png");
    await expect(selected).not.toContainText("<");
    const kept=await page.evaluate(()=>{
      const row=document.querySelector(".volume-series-part");
      const input=row.querySelector("[data-series-cover]");
      const before=row._coverFile&&row._coverFile.name;
      input.files=new DataTransfer().files;
      input.dispatchEvent(new Event("change",{bubbles:true}));
      return {before,after:row._coverFile&&row._coverFile.name,status:row.querySelector("[data-series-cover-status]").textContent};
    });
    expect(kept.before).toBe("<bad>.png");
    expect(kept.after).toBe("<bad>.png");
    expect(kept.status).toContain("bad.png");
    await parts.nth(0).locator("[data-series-cover]").setInputFiles({name:"replaced.png",mimeType:"image/png",buffer:tinyPng});
    await expect(selected).toContainText("replaced.png");
    await expect(selected).not.toContainText("bad.png");
    await page.locator("#volumeSeriesTitle").fill("ئويغانغان زېمىن");
    await page.locator("#volumeSeriesCategory").fill("تارىخىي رومانلار");
    await page.locator("#volumeSeriesSetPrice").fill("750");
    for(const index of [0,1]){
      await parts.nth(index).locator("[data-series-price]").fill(index?"399":"370");
      await parts.nth(index).locator("[data-series-stock]").fill("8");
      if(index)await parts.nth(index).locator("[data-series-cover]").setInputFiles({name:"part-2.png",mimeType:"image/png",buffer:tinyPng});
    }
    await parts.nth(0).locator("[data-series-pages-input]").setInputFiles([0,1,2,3].map(index=>({name:`p${index+1}.png`,mimeType:"image/png",buffer:tinyPng})));
    await expect(parts.nth(0).locator(".volume-series-page")).toHaveCount(4);
    await expect(parts.nth(0).locator("[data-series-pages-btn]")).toBeDisabled();
    await parts.nth(0).locator("[data-series-pages-input]").setInputFiles({name:"p5.png",mimeType:"image/png",buffer:tinyPng});
    await expect(parts.nth(0).locator(".volume-series-page")).toHaveCount(4);
    await expect(page.locator("#volumeSeriesStatus")).toContainText("4 پارچىدىن ئاشمايدۇ");
    await parts.nth(0).locator(".volume-series-page").nth(0).locator('[data-page-move="1"]').click();
    await parts.nth(1).locator("summary").click();
    await parts.nth(1).locator("[data-series-pages-input]").setInputFiles({name:"other.png",mimeType:"image/png",buffer:tinyPng});
    await parts.nth(0).locator("summary").click();
    await page.locator('#volumeSeriesForm button[type="submit"]').click();
    await expect(page.locator("#volumeSeriesStatus")).toContainText("ساقلاندى");
    const saved=await page.evaluate(()=>({
      payload:window.__volumeEditorCalls.filter(call=>call.name==="admin_create_book_volume_series").map(call=>call.args.p_payload),
      uploads:window.__kutadguGalleryUploads||[],
      galleries:window.__kutadguPersistedGalleries||[]
    }));
    expect(saved.payload).toHaveLength(1);
    expect(saved.payload[0].parts[0].gallery_images).toBeUndefined();
    expect(saved.uploads.map(item=>item.name)).toEqual(["p2.png","p1.png","p3.png","p4.png","other.png"]);
    expect(saved.uploads.filter(item=>item.bookId==="900").map(item=>item.name)).toEqual(["p2.png","p1.png","p3.png","p4.png"]);
    expect(saved.uploads.filter(item=>item.bookId==="901").map(item=>item.name)).toEqual(["other.png"]);
    expect(saved.galleries.map(item=>({bookId:item.bookId,count:item.gallery_images.length}))).toEqual([{bookId:"900",count:4},{bookId:"901",count:1}]);
  });

  test("a lost response retries interiors once and a confirmed failure uploads none",async({page})=>{
    await openVolumeEditor(page);
    await page.evaluate(()=>{
      window.__seriesLoseOnce=true;
      window.__seriesUploads=0;
      window.__kutadguDiscardedSeriesCovers=[];
      window.__kutadguGalleryUploads=[];
      window.__kutadguPersistedGalleries=[];
      const upload=window.kutadguUploadSeriesPartCover;
      window.kutadguUploadSeriesPartCover=async(requestId,position,file)=>{
        window.__seriesUploads+=1;
        return upload(requestId,position,file);
      };
    });
    await page.locator("#showVolumeSeriesBtn").click();
    const tinyPng=Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==","base64");
    await page.locator("#volumeSeriesTitle").fill("ئويغانغان زېمىن");
    await page.locator("#volumeSeriesCategory").fill("تارىخىي رومانلار");
    const parts=page.locator(".volume-series-part");
    for(const index of [0,1]){
      await parts.nth(index).locator("[data-series-price]").fill(index?"399":"370");
      await parts.nth(index).locator("[data-series-stock]").fill("8");
      await parts.nth(index).locator("[data-series-cover]").setInputFiles({name:`part-${index+1}.png`,mimeType:"image/png",buffer:tinyPng});
    }
    await parts.nth(0).locator("summary").click();
    await parts.nth(0).locator("[data-series-pages-input]").setInputFiles([0,1,2,3].map(index=>({name:`inside-${index+1}.png`,mimeType:"image/png",buffer:tinyPng})));
    const requestId=await page.locator("#volumeSeriesRequestId").inputValue();
    await page.locator('#volumeSeriesForm button[type="submit"]').click();
    await expect(page.locator("#volumeSeriesStatus")).toContainText("جاۋاب يېتىپ كەلمىدى");
    expect(await page.evaluate(()=>window.__kutadguGalleryUploads.length)).toBe(0);
    expect(await page.evaluate(()=>window.__seriesUploads)).toBe(2);
    expect(await page.evaluate(()=>window.__kutadguDiscardedSeriesCovers||[])).toEqual([]);
    await page.locator("#volumeSeriesTitle").fill("باشقا نام");
    await page.locator('#volumeSeriesForm button[type="submit"]').click();
    await expect(page.locator("#volumeSeriesStatus")).toContainText("ئاللىقاچان ساقلانغان");
    const retry=await page.evaluate(()=>({
      saves:window.__volumeEditorCalls.filter(call=>call.name==="admin_create_book_volume_series").map(call=>call.args),
      uploads:window.__kutadguGalleryUploads||[],
      galleries:window.__kutadguPersistedGalleries||[],
      covers:window.__seriesUploads,
      discarded:window.__kutadguDiscardedSeriesCovers||[]
    }));
    expect(retry.saves).toHaveLength(2);
    expect(retry.saves[1]).toEqual(retry.saves[0]);
    expect(retry.saves[0].p_request_id).toBe(requestId);
    expect(retry.saves[0].p_payload.title).toBe("ئويغانغان زېمىن");
    expect(retry.saves[0].p_payload.parts[0].gallery_images).toBeUndefined();
    expect(retry.covers).toBe(2);
    expect(retry.discarded).toEqual([]);
    expect(retry.uploads.map(item=>item.name)).toEqual(["inside-1.png","inside-2.png","inside-3.png","inside-4.png"]);
    expect(retry.galleries).toEqual([{bookId:"900",gallery_images:retry.galleries[0].gallery_images}]);
    expect(retry.galleries[0].gallery_images).toHaveLength(4);

    await page.evaluate(()=>{window.__seriesCreateFails=1;window.__seriesLoseOnce=false;window.__seriesCommitted=null;});
    await page.locator("#showVolumeSeriesBtn").click();
    await page.locator("#volumeSeriesTitle").fill("ئويغانغان زېمىن");
    await page.locator("#volumeSeriesCategory").fill("تارىخىي رومانلار");
    const again=page.locator(".volume-series-part");
    for(const index of [0,1]){
      await again.nth(index).locator("[data-series-price]").fill("10");
      await again.nth(index).locator("[data-series-stock]").fill("1");
      await again.nth(index).locator("[data-series-cover]").setInputFiles({name:`again-${index+1}.png`,mimeType:"image/png",buffer:tinyPng});
    }
    await again.nth(0).locator("summary").click();
    await again.nth(0).locator("[data-series-pages-input]").setInputFiles({name:"lost.png",mimeType:"image/png",buffer:tinyPng});
    const before=await page.evaluate(()=>(window.__kutadguGalleryUploads||[]).length);
    await page.locator('#volumeSeriesForm button[type="submit"]').click();
    await expect(page.locator("#volumeSeriesStatus")).toContainText("يۈرۈشلۈك ساقلانمىدى");
    await expect(page.locator("#volumeSeriesStatus")).not.toContainText("series_create_failed");
    expect(await page.evaluate(()=>(window.__kutadguGalleryUploads||[]).length)).toBe(before);

    await page.evaluate(()=>{
      document.querySelector("#volumeSeriesRequestId").value="";
      window.__seriesCreateFails=0;
      window.__galleryPersistFails=1;
      window.__seriesUploads=0;
      window.__kutadguGalleryUploads=[];
      window.__kutadguPersistedGalleries=[];
      window.__kutadguDiscardedSeriesCovers=[];
    });
    await page.locator("#showVolumeSeriesBtn").click();
    await page.locator("#volumeSeriesTitle").fill("ئويغانغان زېمىن");
    await page.locator("#volumeSeriesCategory").fill("تارىخىي رومانلار");
    const retryParts=page.locator(".volume-series-part");
    for(const index of [0,1]){
      await retryParts.nth(index).locator("[data-series-price]").fill("12");
      await retryParts.nth(index).locator("[data-series-stock]").fill("2");
      await retryParts.nth(index).locator("[data-series-cover]").setInputFiles({name:`retry-${index+1}.png`,mimeType:"image/png",buffer:tinyPng});
    }
    await retryParts.nth(0).locator("summary").click();
    await retryParts.nth(0).locator("[data-series-pages-input]").setInputFiles([0,1,2,3].map(index=>({name:`keep-${index+1}.png`,mimeType:"image/png",buffer:tinyPng})));
    const sameRequest=await page.locator("#volumeSeriesRequestId").inputValue();
    await page.locator('#volumeSeriesForm button[type="submit"]').click();
    await expect(page.locator("#volumeSeriesStatus")).toContainText("ئىچ بەت رەسىمى ساقلانمىدى");
    expect(await page.locator("#volumeSeriesRequestId").inputValue()).toBe(sameRequest);
    expect(await page.evaluate(()=>window.__seriesUploads)).toBe(2);
    expect(await page.evaluate(()=>(window.__kutadguGalleryUploads||[]).map(item=>item.name))).toEqual(["keep-1.png","keep-2.png","keep-3.png","keep-4.png"]);
    expect(await page.evaluate(()=>window.__kutadguDiscardedSeriesCovers||[])).toEqual([]);
    await page.locator('#volumeSeriesForm button[type="submit"]').click();
    await expect(page.locator("#volumeSeriesStatus")).toContainText("ساقلاندى");
    const second=await page.evaluate((requestId)=>({
      covers:window.__seriesUploads,
      names:(window.__kutadguGalleryUploads||[]).map(item=>item.name),
      galleries:window.__kutadguPersistedGalleries||[],
      saves:window.__volumeEditorCalls.filter(call=>call.name==="admin_create_book_volume_series"&&call.args.p_request_id===requestId)
    }), sameRequest);
    expect(second.covers).toBe(2);
    expect(second.names).toEqual(["keep-1.png","keep-2.png","keep-3.png","keep-4.png"]);
    expect(second.galleries).toHaveLength(1);
    expect(second.galleries[0].gallery_images).toHaveLength(4);
    expect(second.saves).toHaveLength(2);
    expect(second.saves[1].p_payload).toEqual(second.saves[0].p_payload);
  });

  test("SQLSTATE 42703 keeps the typed draft and selected files",async({page})=>{
    await openVolumeEditor(page);
    await page.evaluate(()=>{
      window.__seriesSqlstate="42703";
      window.__seriesUploads=0;
      window.__kutadguDiscardedSeriesCovers=[];
      window.__kutadguGalleryUploads=[];
      window.__kutadguPersistedGalleries=[];
      const upload=window.kutadguUploadSeriesPartCover;
      window.kutadguUploadSeriesPartCover=async(requestId,position,file)=>{
        window.__seriesUploads+=1;
        return upload(requestId,position,file);
      };
    });
    await page.locator("#showVolumeSeriesBtn").click();
    const tinyPng=Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==","base64");
    await page.locator("#volumeSeriesTitle").fill("ئويغانغان زېمىن");
    await page.locator("#volumeSeriesCategory").fill("تارىخىي رومانلار");
    await page.locator("#volumeSeriesSetPrice").fill("750.75");
    const parts=page.locator(".volume-series-part");
    await parts.nth(0).locator("summary").click();
    await parts.nth(1).locator("summary").click();
    await parts.nth(0).locator("[data-series-isbn]").fill("");
    await parts.nth(1).locator("[data-series-isbn]").fill("9781234567890");
    for(const index of [0,1]){
      await parts.nth(index).locator("[data-series-price]").fill(index?"0.25":"370.50");
      await parts.nth(index).locator("[data-series-stock]").fill(index?"0":"8");
      await parts.nth(index).locator("[data-series-cover]").setInputFiles({name:`kept-${index+1}.png`,mimeType:"image/png",buffer:tinyPng});
    }
    await parts.nth(0).locator("[data-series-pages-input]").setInputFiles({name:"inside-kept.png",mimeType:"image/png",buffer:tinyPng});
    const requestId=await page.locator("#volumeSeriesRequestId").inputValue();
    await page.locator('#volumeSeriesForm button[type="submit"]').click();
    await expect(page.locator("#volumeSeriesStatus")).toContainText("يۈرۈشلۈك ساقلانمىدى");
    await expect(page.locator("#volumeSeriesStatus")).not.toContainText("href");
    expect(await page.locator("#volumeSeriesTitle").inputValue()).toBe("ئويغانغان زېمىن");
    expect(await page.locator("#volumeSeriesSetPrice").inputValue()).toBe("750.75");
    expect(await parts.nth(0).locator("[data-series-price]").inputValue()).toBe("370.50");
    expect(await parts.nth(1).locator("[data-series-price]").inputValue()).toBe("0.25");
    expect(await parts.nth(0).locator("[data-series-stock]").inputValue()).toBe("8");
    expect(await parts.nth(1).locator("[data-series-stock]").inputValue()).toBe("0");
    expect(await parts.nth(1).locator("[data-series-isbn]").inputValue()).toBe("9781234567890");
    await expect(parts.nth(0).locator("[data-series-cover-status]")).toContainText("kept-1.png");
    await expect(parts.nth(1).locator("[data-series-cover-status]")).toContainText("kept-2.png");
    await expect(parts.nth(0).locator(".volume-series-page")).toHaveCount(1);
    const kept=await page.evaluate(()=>({
      files:Array.from(document.querySelectorAll(".volume-series-part")).map(row=>row._coverFile&&row._coverFile.name),
      pages:document.querySelectorAll(".volume-series-page").length,
      discarded:(window.__kutadguDiscardedSeriesCovers||[]).length,
      interiors:(window.__kutadguGalleryUploads||[]).length
    }));
    expect(kept.files).toEqual(["kept-1.png","kept-2.png"]);
    expect(kept.pages).toBe(1);
    expect(kept.discarded).toBe(2);
    expect(kept.interiors).toBe(0);
    expect(await page.locator("#volumeSeriesRequestId").inputValue()).toBe(requestId);
    await page.locator('#volumeSeriesForm button[type="submit"]').click();
    await expect(page.locator("#volumeSeriesStatus")).toContainText("ساقلاندى");
    const retry=await page.evaluate(()=>({
      covers:window.__seriesUploads,
      uploads:(window.__kutadguGalleryUploads||[]).map(item=>({bookId:item.bookId,name:item.name})),
      galleries:window.__kutadguPersistedGalleries||[],
      calls:window.__volumeEditorCalls.filter(call=>call.name==="admin_create_book_volume_series").map(call=>call.args.p_payload)
    }));
    expect(retry.covers).toBe(4);
    expect(retry.calls).toHaveLength(2);
    expect(retry.calls[1].title).toBe("ئويغانغان زېمىن");
    expect(retry.calls[1].complete_set_price).toBe(750.75);
    expect(retry.calls[1].parts.map(part=>part.price)).toEqual([370.5,0.25]);
    expect(retry.calls[1].parts.map(part=>part.stock)).toEqual([8,0]);
    expect(retry.calls[1].parts.map(part=>part.isbn)).toEqual(["","9781234567890"]);
    expect(retry.uploads).toEqual([{bookId:"900",name:"inside-kept.png"}]);
    expect(retry.galleries.map(item=>item.bookId)).toEqual(["900"]);
  });

  test("a lost response keeps original interiors after the form is edited",async({page})=>{
    await openVolumeEditor(page);
    await page.evaluate(()=>{
      window.__seriesLoseOnce=true;
      window.__seriesUploads=0;
      window.__kutadguGalleryUploads=[];
      window.__kutadguPersistedGalleries=[];
      const upload=window.kutadguUploadSeriesPartCover;
      window.kutadguUploadSeriesPartCover=async(requestId,position,file)=>{
        window.__seriesUploads+=1;
        return upload(requestId,position,file);
      };
    });
    await page.locator("#showVolumeSeriesBtn").click();
    const tinyPng=Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==","base64");
    await page.locator("#volumeSeriesTitle").fill("ئويغانغان زېمىن");
    await page.locator("#volumeSeriesCategory").fill("تارىخىي رومانلار");
    const initial=page.locator(".volume-series-part");
    for(const index of [0,1]){
      await initial.nth(index).locator("[data-series-price]").fill(index?"399":"370");
      await initial.nth(index).locator("[data-series-stock]").fill("8");
      await initial.nth(index).locator("[data-series-cover]").setInputFiles({name:`part-${index+1}.png`,mimeType:"image/png",buffer:tinyPng});
      await initial.nth(index).locator("summary").click();
    }
    await initial.nth(0).locator("[data-series-pages-input]").setInputFiles([
      {name:"inside-1.png",mimeType:"image/png",buffer:tinyPng},
      {name:"inside-2.png",mimeType:"image/png",buffer:tinyPng}
    ]);
    await initial.nth(1).locator("[data-series-pages-input]").setInputFiles({name:"inside-b.png",mimeType:"image/png",buffer:tinyPng});
    const requestId=await page.locator("#volumeSeriesRequestId").inputValue();
    await page.locator('#volumeSeriesForm button[type="submit"]').click();
    await expect(page.locator("#volumeSeriesStatus")).toContainText("جاۋاب يېتىپ كەلمىدى");
    expect(await page.evaluate(()=>(window.__kutadguGalleryUploads||[]).length)).toBe(0);
    await page.locator("#volumeSeriesAddPart").click();
    await page.locator(".volume-series-part").nth(2).locator("summary").click();
    await page.locator(".volume-series-part").nth(2).locator("[data-series-pages-input]").setInputFiles({name:"stray.png",mimeType:"image/png",buffer:tinyPng});
    await page.locator(".volume-series-part").nth(2).locator('[data-series-move="-1"]').click();
    await page.locator(".volume-series-part").nth(1).locator('[data-series-move="-1"]').click();
    await page.locator(".volume-series-part").nth(1).locator(".volume-series-page").first().locator('[data-page-move="1"]').click();
    await page.locator(".volume-series-part").nth(2).locator("[data-series-remove]").click();
    await expect(page.locator(".volume-series-part")).toHaveCount(2);
    await page.locator("#volumeSeriesTitle").fill("ئۆزگەرتىلگەن نام");
    await page.locator('#volumeSeriesForm button[type="submit"]').click();
    await expect(page.locator("#volumeSeriesStatus")).toContainText("ئاللىقاچان ساقلانغان");
    const retry=await page.evaluate(()=>({
      saves:window.__volumeEditorCalls.filter(call=>call.name==="admin_create_book_volume_series").map(call=>call.args),
      uploads:window.__kutadguGalleryUploads||[],
      galleries:window.__kutadguPersistedGalleries||[],
      covers:window.__seriesUploads
    }));
    expect(retry.saves).toHaveLength(2);
    expect(retry.saves[1]).toEqual(retry.saves[0]);
    expect(retry.saves[0].p_request_id).toBe(requestId);
    expect(retry.saves[0].p_payload.title).toBe("ئويغانغان زېمىن");
    expect(retry.saves[0].p_payload.parts.map(part=>part.image_url)).toEqual(retry.saves[1].p_payload.parts.map(part=>part.image_url));
    expect(retry.covers).toBe(2);
    expect(retry.uploads.map(item=>`${item.bookId}:${item.name}`)).toEqual([
      "900:inside-1.png",
      "900:inside-2.png",
      "901:inside-b.png"
    ]);
    expect(retry.uploads.some(item=>item.name==="stray.png")).toBe(false);
    expect(retry.galleries.map(item=>({bookId:item.bookId,count:item.gallery_images.length}))).toEqual([
      {bookId:"900",count:2},
      {bookId:"901",count:1}
    ]);
  });

  test("series entry accordion keeps one section open and the same part nodes",async({page})=>{
    await openVolumeEditor(page,null,{keepSeriesFieldsVisible:false});
    await page.locator("#showVolumeSeriesBtn").click();
    const tinyPng=Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==","base64");
    const shared=page.locator("[data-series-accordion-section='shared']");
    const parts=page.locator(".volume-series-part");
    await expect(page.locator("#volumeSeriesForm button[type='submit']")).toHaveCount(1);
    await expect(page.locator("#volumeSeriesForm button[type='submit']")).toHaveText("يۈرۈشلۈكنى ساقلاش");
    await expect(shared.locator("[data-series-accordion]")).toHaveAttribute("aria-expanded","true");
    await expect(page.locator("#volumeSeriesTitle")).toBeVisible();
    await expect(parts).toHaveCount(2);
    await expect(parts.nth(0).locator("[data-series-accordion]")).toHaveAttribute("aria-expanded","false");
    await expect(parts.nth(0).locator("[data-series-price]")).toBeHidden();
    await parts.nth(0).locator("[data-series-accordion]").click();
    await expect(shared.locator("[data-series-accordion]")).toHaveAttribute("aria-expanded","false");
    await expect(parts.nth(0).locator("[data-series-accordion]")).toHaveAttribute("aria-expanded","true");
    await expect(page.locator("#volumeSeriesTitle")).toBeHidden();
    await parts.nth(1).locator("[data-series-accordion]").click();
    await expect(parts.nth(0).locator("[data-series-accordion]")).toHaveAttribute("aria-expanded","false");
    await expect(parts.nth(1).locator("[data-series-accordion]")).toHaveAttribute("aria-expanded","true");
    await parts.nth(1).locator("[data-series-accordion]").click();
    await expect(parts.nth(1).locator("[data-series-accordion]")).toHaveAttribute("aria-expanded","false");
    await parts.nth(0).locator("[data-series-accordion]").click();
    await parts.nth(0).locator("[data-series-title]").fill("ئالاھىدە نام");
    await parts.nth(0).locator("[data-series-price]").fill("370");
    await parts.nth(0).locator("[data-series-stock]").fill("20");
    await parts.nth(0).locator("[data-series-cover]").setInputFiles({name:"keep-me.png",mimeType:"image/png",buffer:tinyPng});
    await parts.nth(0).locator("[data-series-pages-input]").setInputFiles([
      {name:"page-a.png",mimeType:"image/png",buffer:tinyPng},
      {name:"page-b.png",mimeType:"image/png",buffer:tinyPng}
    ]);
    const coverId=await parts.nth(0).locator("[data-series-cover]").getAttribute("id");
    await expect(parts.nth(0).locator("[data-series-part-summary]")).toHaveText("ئالاھىدە نام");
    await expect(parts.nth(0).locator("[data-series-part-badge]")).toHaveText("تولدۇرۇلدى");
    await parts.nth(0).locator("[data-series-accordion]").click();
    await expect(parts.nth(0).locator("[data-series-part-number]")).toHaveText("1-قىسىم");
    await expect(parts.nth(0).locator("[data-series-part-summary]")).toHaveText("ئالاھىدە نام");
    await expect(parts.nth(0).locator("[data-series-part-badge]")).toHaveText("تولدۇرۇلدى");
    await parts.nth(0).locator("[data-series-accordion]").click();
    await expect(parts.nth(0).locator("[data-series-title]")).toHaveValue("ئالاھىدە نام");
    await expect(parts.nth(0).locator("[data-series-price]")).toHaveValue("370");
    await expect(parts.nth(0).locator("[data-series-stock]")).toHaveValue("20");
    await expect(parts.nth(0).locator("[data-series-cover]")).toHaveAttribute("id",coverId);
    expect(await parts.nth(0).locator("[data-series-cover]").evaluate(input=>input.files[0]&&input.files[0].name)).toBe("keep-me.png");
    expect(await parts.nth(0).evaluate(row=>row._coverFile&&row._coverFile.name)).toBe("keep-me.png");
    await expect(parts.nth(0).locator(".volume-series-page-name")).toHaveText(["page-a.png","page-b.png"]);
    expect(await parts.nth(0).locator(".volume-series-page img").first().getAttribute("src")).toMatch(/^blob:/);
    await parts.nth(0).locator('[data-series-move="1"]').click();
    const moved=page.locator(".volume-series-part").filter({has:page.locator(`#${coverId}`)});
    await expect(moved.locator("[data-series-accordion]")).toHaveAttribute("aria-expanded","true");
    await expect(moved.locator("[data-series-part-number]")).toHaveText("2-قىسىم");
    await expect(moved.locator("[data-series-title]")).toHaveValue("ئالاھىدە نام");
    await expect(parts.nth(0).locator("[data-series-part-number]")).toHaveText("1-قىسىم");
    await expect(parts.nth(0).locator("[data-series-accordion]")).toHaveAttribute("aria-expanded","false");
    await page.locator("#volumeSeriesAddPart").click();
    await expect(parts).toHaveCount(3);
    await expect(parts.nth(2).locator("[data-series-accordion]")).toHaveAttribute("aria-expanded","true");
    await expect(moved.locator("[data-series-accordion]")).toHaveAttribute("aria-expanded","false");
    await expect(moved.locator("[data-series-title]")).toHaveValue("ئالاھىدە نام");
    await shared.locator("[data-series-accordion]").click();
    await page.locator("#volumeSeriesTitle").fill("ئويغانغان زېمىن");
    await expect(shared.locator("[data-series-shared-title]")).toHaveText("ئويغانغان زېمىن");
    await page.locator("#volumeSeriesCategory").fill("تارىخىي");
    await page.locator("#volumeSeriesCategory").locator("..").getByRole("option",{name:"تارىخىي رومانلار",exact:true}).click();
    await expect(shared.locator("[data-series-shared-badge]")).toHaveText("تولدۇرۇلدى");
    for(const width of [390,768,1280]){
      await page.setViewportSize({width,height:900});
      const fit=await page.evaluate(()=>({
        overflow:document.documentElement.scrollWidth-document.documentElement.clientWidth,
        header:document.querySelector(".volume-series-part [data-series-accordion]").scrollWidth<=document.querySelector(".volume-series-part [data-series-accordion]").clientWidth+1
      }));
      expect(fit.overflow,`width ${width}`).toBeLessThanOrEqual(1);
      expect(fit.header,`width ${width}`).toBe(true);
    }
  });

  test("saved series list collapses without rebuilding the entry form",async({page})=>{
    await openVolumeEditor(page,null,{keepSeriesFieldsVisible:false});
    const tinyPng=Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==","base64");
    const toggle=page.locator("#volumeGroupListToggle");
    const panel=page.locator("#volumeGroupListPanel");
    await expect(toggle).toHaveText("يۈرۈشلۈكلەر تىزىملىكى");
    await expect(toggle).toHaveAttribute("aria-expanded","false");
    await expect(toggle).toHaveAttribute("aria-controls","volumeGroupListPanel");
    await expect(panel).toBeHidden();
    await page.locator("#showVolumeSeriesBtn").click();
    await page.locator("#volumeSeriesTitle").fill("ساقلىنىدىغان نام");
    const requestId=await page.locator("#volumeSeriesRequestId").inputValue();
    const part=page.locator(".volume-series-part").nth(0);
    await part.locator("[data-series-accordion]").click();
    await part.locator("[data-series-price]").fill("12.50");
    await part.locator("[data-series-stock]").fill("4");
    await part.locator("[data-series-cover]").setInputFiles({name:"keep-me.png",mimeType:"image/png",buffer:tinyPng});
    await part.locator("[data-series-pages-input]").setInputFiles({name:"page-a.png",mimeType:"image/png",buffer:tinyPng});
    const coverId=await part.locator("[data-series-cover]").getAttribute("id");
    const pageSrc=await part.locator(".volume-series-page img").getAttribute("src");
    expect(pageSrc).toMatch(/^blob:/);
    await expect(page.locator("[data-series-accordion-section='shared'] [data-series-accordion]")).toHaveAttribute("aria-expanded","false");
    for(let pass=0;pass<2;pass++){
      await toggle.click();
      await expect(toggle).toHaveAttribute("aria-expanded","true");
      await expect(panel.locator("[data-volume-list-empty]")).toHaveText("تېخى قىسىملىق كىتاب يوق.");
      await toggle.click();
      await expect(toggle).toHaveAttribute("aria-expanded","false");
      await expect(panel).toBeHidden();
    }
    await expect(page.locator("#volumeSeriesTitle")).toHaveValue("ساقلىنىدىغان نام");
    await expect(page.locator("#volumeSeriesRequestId")).toHaveValue(requestId);
    await expect(part.locator("[data-series-price]")).toHaveValue("12.50");
    await expect(part.locator("[data-series-stock]")).toHaveValue("4");
    await expect(part.locator("[data-series-cover]")).toHaveAttribute("id",coverId);
    expect(await part.evaluate(row=>row._coverFile&&row._coverFile.name)).toBe("keep-me.png");
    await expect(part.locator(".volume-series-page img")).toHaveAttribute("src",pageSrc);
    await expect(part.locator("[data-series-accordion]")).toHaveAttribute("aria-expanded","true");
    await toggle.focus();
    await toggle.press("Enter");
    await expect(toggle).toHaveAttribute("aria-expanded","true");
    await toggle.press("Space");
    await expect(toggle).toHaveAttribute("aria-expanded","false");
    await expect(toggle).toBeFocused();
    for(const theme of ["light","dark"]){
      await page.evaluate((dark)=>document.body.classList.toggle("dark-mode",dark==="dark"),theme);
      for(const width of [390,1280]){
        await page.setViewportSize({width,height:900});
        await toggle.click();
        const fit=await toggle.evaluate(el=>{
          const style=getComputedStyle(el);
          return {
            height:el.getBoundingClientRect().height,
            overflow:el.scrollWidth<=el.clientWidth+1&&document.documentElement.scrollWidth<=document.documentElement.clientWidth+1,
            color:style.color,
            background:style.backgroundColor
          };
        });
        expect(fit.height,`${theme} ${width}`).toBeGreaterThanOrEqual(44);
        expect(fit.overflow,`${theme} ${width}`).toBe(true);
        expect(contrastRatio(fit.color,fit.background),`${theme} ${width} ${fit.color} on ${fit.background}`).toBeGreaterThanOrEqual(4.5);
        await toggle.click();
      }
    }
  });

  test("saved series list shows loading, error, and the selected series",async({page})=>{
    await H.installReadSafeNetwork(page);
    await H.installCategoryDirectoryFixture(page);
    await page.addInitScript(()=>{
      window.__kutadguSkipAdminAuth=true;
      window.__kutadguSkipSuggestFetch=true;
    });
    await page.goto("/admin.html",{waitUntil:"domcontentloaded"});
    await expect(page.locator("#dashboardPanel")).toBeVisible();
    await page.evaluate(()=>{
      let listMode="hold";
      let release=null;
      window.__seriesListMode=mode=>{listMode=mode};
      window.__releaseSeriesList=()=>{if(release)release()};
      const group={id:77,title:"ئويغانغان زېمىن",slug:"oyghangan",member_count:2,is_public:false,category:"رومان",source:"romanlar.html",author:"ئابدۇرېھىم ئۆتكۈر",description:"",complete_set_price:null,is_active:true,revision:1,members:[]};
      window.KutadguAdminVolumeGroups.init({db:{rpc:async(name)=>{
        if(name==="admin_list_book_volume_groups"){
          if(listMode==="hold")await new Promise(resolve=>{release=resolve});
          if(listMode==="error")throw new Error("يۈرۈشلۈك تىزىملىكى ئېچىلمىدى");
          if(listMode==="empty")return {data:[]};
          return {data:[group]};
        }
        if(name==="admin_get_book_volume_group")return {data:group};
        return {data:[]};
      }}});
    });
    await page.locator('button[data-admin-section="volume-groups"]').click();
    const toggle=page.locator("#volumeGroupListToggle");
    const panel=page.locator("#volumeGroupListPanel");
    await toggle.click();
    await expect(panel.locator("[data-volume-list-loading]")).toHaveText("يۈرۈشلۈكلەر يۈكلىنىۋاتىدۇ…");
    await page.evaluate(()=>window.__seriesListMode("error"));
    await page.evaluate(()=>window.__releaseSeriesList());
    await expect(panel.locator("[data-volume-list-error]")).toHaveText("يۈرۈشلۈك تىزىملىكى ئېچىلمىدى");
    await page.evaluate(()=>window.__seriesListMode("empty"));
    await page.locator("#reloadVolumeGroupsBtn").click();
    await expect(panel.locator("[data-volume-list-empty]")).toBeVisible();
    await page.evaluate(()=>window.__seriesListMode("rows"));
    await page.locator("#reloadVolumeGroupsBtn").click();
    const row=page.locator("[data-volume-group-edit='77']");
    await row.click();
    await expect(row).toHaveAttribute("aria-current","true");
    await expect(page.locator("#volumeGroupTitle")).toHaveValue("ئويغانغان زېمىن");
    await expect(page.locator("#volumeGroupId")).toHaveValue("77");
    await expect(page.locator("#volumeGroupPublishBtn")).toHaveText("تور بەتكە تەييارلاش");
    await row.focus();
    await page.keyboard.press("Escape");
    await expect(toggle).toBeFocused();
    await expect(panel).toBeHidden();
    await expect(page.locator("#volumeGroupTitle")).toHaveValue("ئويغانغان زېمىن");
    await expect(page.locator("#volumeGroupPublishBtn")).toHaveText("تور بەتكە تەييارلاش");
    await expect(page.locator("#volumeSeriesForm")).toBeHidden();
  });

  test("series save opens the first invalid accordion section",async({page})=>{
    await openVolumeEditor(page,null,{keepSeriesFieldsVisible:false});
    await page.locator("#showVolumeSeriesBtn").click();
    const tinyPng=Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==","base64");
    const parts=page.locator(".volume-series-part");
    await parts.nth(0).locator("[data-series-accordion]").click();
    await parts.nth(0).locator("[data-series-price]").fill("10");
    await parts.nth(0).locator("[data-series-stock]").fill("2");
    await parts.nth(0).locator("[data-series-title]").fill("ساقلانسۇن");
    await page.locator("#volumeSeriesForm button[type='submit']").click();
    await expect(page.locator("#volumeSeriesStatus")).toContainText("كىتاب نامىنى كىرگۈزۈڭ.");
    await expect(page.locator("[data-series-accordion-section='shared'] [data-series-accordion]")).toHaveAttribute("aria-expanded","true");
    await expect(page.locator("#volumeSeriesTitle")).toBeFocused();
    await expect(parts.nth(0).locator("[data-series-title]")).toHaveValue("ساقلانسۇن");
    await page.locator("#volumeSeriesTitle").fill("يېڭى يۈرۈشلۈك");
    await page.locator("#volumeSeriesCategory").fill("تارىخىي");
    await page.locator("#volumeSeriesCategory").locator("..").getByRole("option",{name:"تارىخىي رومانلار",exact:true}).click();
    await page.locator("#volumeSeriesYear").fill("20");
    await page.locator("#volumeSeriesForm button[type='submit']").click();
    await expect(page.locator("#volumeSeriesStatus")).toContainText("نەشر يىلى");
    await expect(page.locator("#volumeSeriesYear")).toBeFocused();
    await page.locator("#volumeSeriesYear").fill("");
    await page.locator("#volumeSeriesCategory").fill("يوق تۈر");
    await page.locator("#volumeSeriesForm button[type='submit']").click();
    await expect(page.locator("#volumeSeriesStatus")).toContainText("كىتاب تۈرىنى تىزىمدىن تاللاڭ.");
    await expect(page.locator("#volumeSeriesCategory")).toBeFocused();
    await page.locator("#volumeSeriesCategory").fill("تارىخىي");
    await page.locator("#volumeSeriesCategory").locator("..").getByRole("option",{name:"تارىخىي رومانلار",exact:true}).click();
    await parts.nth(0).locator("[data-series-accordion]").click();
    await parts.nth(0).locator("[data-series-cover]").setInputFiles({name:"part-1.png",mimeType:"image/png",buffer:tinyPng});
    await parts.nth(1).locator("[data-series-accordion]").click();
    await parts.nth(1).locator("[data-series-cover]").setInputFiles({name:"part-2.png",mimeType:"image/png",buffer:tinyPng});
    await parts.nth(1).locator("[data-series-stock]").fill("3");
    await parts.nth(1).locator("[data-series-isbn]").fill("123");
    await page.locator("#volumeSeriesForm button[type='submit']").click();
    await expect(page.locator("#volumeSeriesStatus")).toContainText("2-قىسىمنىڭ باھاسى");
    await expect(parts.nth(1).locator("[data-series-accordion]")).toHaveAttribute("aria-expanded","true");
    await expect(parts.nth(1).locator("[data-series-price]")).toBeFocused();
    await parts.nth(1).locator("[data-series-price]").fill("12");
    await page.locator("#volumeSeriesForm button[type='submit']").click();
    await expect(page.locator("#volumeSeriesStatus")).toContainText("2-قىسىمنىڭ خەلقئارا نومۇرى");
    await expect(parts.nth(1).locator("[data-series-isbn]")).toBeFocused();
    await parts.nth(1).locator("[data-series-isbn]").fill("");
    await page.locator("#volumeSeriesAddPart").click();
    await parts.nth(2).locator("[data-series-price]").fill("8");
    await parts.nth(2).locator("[data-series-stock]").fill("1");
    await page.locator("#volumeSeriesForm button[type='submit']").click();
    await expect(page.locator("#volumeSeriesStatus")).toContainText("ھەر بىر قىسىمغا ئۆزىنىڭ مۇقاۋىسىنى تاللاڭ.");
    await expect(parts.nth(2).locator("[data-series-accordion]")).toHaveAttribute("aria-expanded","true");
    await expect(parts.nth(2).locator("[data-series-cover-btn]")).toBeFocused();
    await expect(parts.nth(0).locator("[data-series-title]")).toHaveValue("ساقلانسۇن");
  });

  test("series accordion save still sends the existing series payload",async({page})=>{
    await openVolumeEditor(page,null,{keepSeriesFieldsVisible:false});
    await page.locator("#showVolumeSeriesBtn").click();
    const tinyPng=Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==","base64");
    await page.locator("#volumeSeriesTitle").fill("ئويغانغان زېمىن");
    await page.locator("#volumeSeriesCategory").fill("تارىخىي");
    await page.locator("#volumeSeriesCategory").locator("..").getByRole("option",{name:"تارىخىي رومانلار",exact:true}).click();
    await page.locator("#volumeSeriesSetPrice").fill("750");
    const parts=page.locator(".volume-series-part");
    for(const index of [0,1]){
      await parts.nth(index).locator("[data-series-accordion]").click();
      await parts.nth(index).locator("[data-series-price]").fill(index?"399":"370");
      await parts.nth(index).locator("[data-series-stock]").fill("20");
      await parts.nth(index).locator("[data-series-cover]").setInputFiles({name:`part-${index+1}.png`,mimeType:"image/png",buffer:tinyPng});
    }
    await page.locator("#volumeSeriesForm button[type='submit']").click();
    await expect(page.locator("#volumeSeriesStatus")).toContainText("ساقلاندى");
    const saves=await page.evaluate(()=>window.__volumeEditorCalls.filter(call=>call.name==="admin_create_book_volume_series"));
    expect(saves).toHaveLength(1);
    expect(saves[0].args.p_payload.complete_set_price).toBe(750);
    expect(saves[0].args.p_payload.category).toBe("تارىخىي رومانلار");
    expect(saves[0].args.p_payload.source).toBe("tarikhiy-romanlar.html");
    expect(saves[0].args.p_payload.parts.map(part=>part.price)).toEqual([370,399]);
    expect(saves[0].args.p_payload.parts.map(part=>part.stock)).toEqual([20,20]);
    expect(saves[0].args.p_payload.parts[0].image_url).toContain("/book-covers/series-new/");
    expect(saves[0].args.p_payload.parts[0].gallery_images).toBeUndefined();
  });

  test("series editor uses the width and stays inside a narrow screen",async({page})=>{
    await openVolumeEditor(page);
    await page.locator("#showVolumeSeriesBtn").click();
    const first=page.locator(".volume-series-part").first();
    await first.locator("summary").click();
    for(const size of [{width:1280,height:900},{width:390,height:844}]){
      await page.setViewportSize(size);
      const fit=await page.evaluate(()=>{
        const form=document.querySelector("#volumeSeriesForm").getBoundingClientRect();
        const parts=document.querySelector("#volumeSeriesParts").getBoundingClientRect();
        const isbn=document.querySelector("[data-series-isbn]");
        const price=document.querySelector("[data-series-price]");
        return {
          overflow:document.documentElement.scrollWidth-document.documentElement.clientWidth,
          form:form.width,
          parts:parts.width,
          isbn:getComputedStyle(isbn).direction,
          price:getComputedStyle(price).direction
        };
      });
      expect(fit.overflow).toBeLessThanOrEqual(1);
      expect(fit.parts).toBeGreaterThan(fit.form-8);
      expect(fit.isbn).toBe("ltr");
      expect(fit.price).toBe("ltr");
    }
  });
});

async function openSupabaseSeries(page){
  await H.installReadSafeNetwork(page);
  await H.installCategoryDirectoryFixture(page);
  await keepSeriesFieldsVisible(page);
  await page.addInitScript(()=>{
    window.__kutadguSkipAdminAuth=true;
    window.__kutadguSkipSuggestFetch=true;
    window.__kutadguSuggestionRows=[{id:156,author:"ئابدۇرېھىم ئۆتكۈر"}];
    window.__kutadguAdminPreviewBooks=[];
  });
  await page.goto("/admin.html",{waitUntil:"domcontentloaded"});
  await expect(page.locator("#dashboardPanel")).toBeVisible();
  await page.evaluate(()=>{
    window.__seriesCalls=[];
    window.__seriesUploads=0;
    window.__kutadguDiscardedSeriesCovers=[];
    window.__seriesNextStatus=0;
    const upload=window.kutadguUploadSeriesPartCover;
    window.kutadguUploadSeriesPartCover=async(requestId,position,file)=>{
      window.__seriesUploads+=1;
      return upload(requestId,position,file);
    };
    const client=window.supabase.createClient("https://example.supabase.co","anon-key",{
      auth:{persistSession:false,autoRefreshToken:false,detectSessionInUrl:false},
      global:{
        fetch:async(url,options)=>{
          const href=String(url);
          const name=(href.split("/rpc/")[1]||"").split("?")[0];
          let args={};
          try{args=JSON.parse(options&&options.body||"{}")}catch(error){args={}}
          if(name==="admin_create_book_volume_series"){
            const status=window.__seriesNextStatus||200;
            window.__seriesNextStatus=0;
            window.__seriesCalls.push({status,args});
            if(status>=500){
              const message=status===502?"Bad Gateway":"Internal Server Error";
              window.__seriesCommitted=JSON.parse(JSON.stringify(args));
              return new Response(JSON.stringify({message}),{status,statusText:message,headers:{"content-type":"application/json"}});
            }
            const committed=window.__seriesCommitted;
            const same=committed
              && JSON.stringify(committed.p_payload)===JSON.stringify(args.p_payload)
              && String(committed.p_request_id)===String(args.p_request_id);
            if(committed&&!same){
              return new Response(JSON.stringify({code:"23505",details:null,hint:null,message:"idempotency_payload_mismatch"}),{status:409,statusText:"Conflict",headers:{"content-type":"application/json"}});
            }
            const payload=args.p_payload||{};
            return new Response(JSON.stringify({
              id:91,revision:1,slug:"series-new",title:payload.title,complete_set_price:payload.complete_set_price,
              is_public:false,replayed:!!committed,
              members:(payload.parts||[]).map((part,index)=>({book_id:900+index,position:index+1,image_url:part.image_url,price:part.price}))
            }),{status:200,headers:{"content-type":"application/json"}});
          }
          return new Response("[]",{status:200,headers:{"content-type":"application/json"}});
        }
      }
    });
    window.KutadguAdminVolumeGroups.init({db:client});
  });
  await page.locator('button[data-admin-section="volume-groups"]').click();
  await page.locator("#newVolumeGroupBtn").click();
}

async function fillSeriesParts(page){
  const tinyPng=Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==","base64");
  await page.locator("#showVolumeSeriesBtn").click();
  await page.locator("#volumeSeriesTitle").fill("ئويغانغان زېمىن");
  await page.locator("#volumeSeriesCategory").fill("تارىخىي رومانلار");
  await page.locator("#volumeSeriesSetPrice").fill("750");
  const parts=page.locator(".volume-series-part");
  for(const index of [0,1]){
    await parts.nth(index).locator("[data-series-price]").fill(index?"399":"370");
    await parts.nth(index).locator("[data-series-stock]").fill("8");
    await parts.nth(index).locator("[data-series-cover]").setInputFiles({name:`part-${index+1}.png`,mimeType:"image/png",buffer:tinyPng});
  }
}

test.describe("series save gateway responses",()=>{
  for(const status of [502,500]){
    test(`HTTP ${status} keeps the request, payload, and covers`,async({page})=>{
      await openSupabaseSeries(page);
      const message=status===502?"Bad Gateway":"Internal Server Error";
      const shape=await page.evaluate(async(sample)=>{
        const client=window.supabase.createClient("https://example.supabase.co","anon-key",{
          auth:{persistSession:false,autoRefreshToken:false,detectSessionInUrl:false},
          global:{fetch:async()=>new Response(JSON.stringify({message:sample.message}),{status:sample.status,statusText:sample.message,headers:{"content-type":"application/json"}})}
        });
        const result=await client.rpc("admin_create_book_volume_series",{p_request_id:"00000000-0000-4000-8000-000000000000",p_payload:{}});
        return {status:result.status,message:result.error&&result.error.message,errorStatus:result.error?Object.prototype.hasOwnProperty.call(result.error,"status"):false,code:result.error&&result.error.code||null};
      },{status,message});
      expect(shape).toEqual({status,message,errorStatus:false,code:null});
      await fillSeriesParts(page);
      const requestId=await page.locator("#volumeSeriesRequestId").inputValue();
      await page.evaluate((next)=>window.__seriesNextStatus=next,status);
      await page.locator('#volumeSeriesForm button[type="submit"]').click();
      await expect(page.locator("#volumeSeriesStatus")).toContainText("جاۋاب يېتىپ كەلمىدى");
      expect(await page.locator("#volumeSeriesRequestId").inputValue()).toBe(requestId);
      expect(await page.evaluate(()=>window.__seriesUploads)).toBe(2);
      expect(await page.evaluate(()=>window.__kutadguDiscardedSeriesCovers||[])).toEqual([]);
      await page.locator("#volumeSeriesTitle").fill("باشقا نام");
      await page.locator('#volumeSeriesForm button[type="submit"]').click();
      await expect(page.locator("#volumeSeriesStatus")).toContainText("ئاللىقاچان ساقلانغان");
      const calls=await page.evaluate(()=>window.__seriesCalls);
      expect(calls.map(call=>call.status)).toEqual([status,200]);
      expect(calls[0].args.p_request_id).toBe(requestId);
      expect(calls[1].args).toEqual(calls[0].args);
      expect(calls[1].args.p_payload.title).toBe("ئويغانغان زېمىن");
      expect(calls[1].args.p_payload.complete_set_price).toBe(750);
      expect(calls[1].args.p_payload.parts.map(part=>part.image_url)).toEqual(calls[0].args.p_payload.parts.map(part=>part.image_url));
      expect(await page.evaluate(()=>window.__seriesUploads)).toBe(2);
      expect(await page.evaluate(()=>window.__kutadguDiscardedSeriesCovers||[])).toEqual([]);
    });
  }
});

const members = [
  {
    book_id: "1001", position: 1, volume_label: "1-جىلد", title: "بىرىنچى جىلد",
    author: "سىناق ئاپتور", price: 35, image_url: "/volume-cover-1.svg",
    stock: 4, stock_status: "in_stock", is_active: true, pages: 120
  },
  {
    book_id: "1002", position: 2, volume_label: "2-جىلد", title: "ئىككىنچى جىلد",
    author: "سىناق ئاپتور", price: 55, image_url: "/volume-cover-2.svg",
    stock: 2, stock_status: "in_stock", is_active: true, pages: 80
  },
  {
    book_id: "1003", position: 3, volume_label: "3-جىلد", title: "ئۈچىنچى جىلد",
    author: "سىناق ئاپتور", price: 65, image_url: "/volume-cover-3.svg",
    stock: 0, stock_status: "out_of_stock", is_active: true
  }
];

const group = {
  id: "77",
  slug: "sample-series",
  title: "سىناق توپلام",
  author: "سىناق ئاپتور",
  category: "رومانلار",
  source: "romanlar.html",
  description: "ئۈچ جىلدلىق سىناق توپلام",
  complete_set_price: 125,
  effective_set_price: 125,
  representative_book_id: "1001",
  revision: 4,
  quote_revision: "quote-r4",
  members
};

function book(member) {
  return {
    id: Number(member.book_id),
    title: member.title,
    author: member.author,
    category: "رومانلار",
    source: "romanlar.html",
    description: member.title,
    price: member.price,
    image_url: member.image_url,
    stock: member.stock,
    stock_status: member.stock_status,
    is_active: true,
    submission_status: "approved",
    pages: member.pages == null ? null : member.pages,
    created_at: "2026-10-20T00:00:00Z"
  };
}

async function installFixture(page) {
  await H.installReadSafeNetwork(page);
  await page.addInitScript(() => {
    try {
      localStorage.clear();
      sessionStorage.removeItem("kutadgu-catalog-active-count-v1");
    } catch (error) {}
  });
  await page.route("**/series/sample-series**", (route) => route.fulfill({
    status: 200,
    contentType: "text/html; charset=utf-8",
    body: shell
  }));
  await page.route("**/book/1002**", (route) => route.fulfill({
    status: 200,
    contentType: "text/html; charset=utf-8",
    body: shell
  }));
  await page.route("**/app-config.js*", (route) => route.fulfill({
    status: 200,
    contentType: "text/javascript; charset=utf-8",
    body: appConfig
  }));
  await page.route("**/volume-cover-*.svg", (route) => route.fulfill({
    status: 200,
    contentType: "image/svg+xml",
    body: '<svg xmlns="http://www.w3.org/2000/svg" width="240" height="360"><rect width="240" height="360" fill="#70503d"/></svg>'
  }));
  await page.route("**/auth/v1/**", (route) => route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify({ user: null })
  }));
  await page.route("**/rest/v1/**", async (route) => {
    const request = route.request();
    const url = request.url();
    if (url.includes("/rest/v1/books")) {
      if (request.method() === "HEAD") {
        return route.fulfill({
          status: 200,
          headers: { "content-range": "0-0/3" },
          body: ""
        });
      }
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        headers: { "content-range": "0-2/3" },
        body: JSON.stringify(members.map(book))
      });
    }
    if (url.includes("/rpc/list_public_book_series_routes"))return route.fulfill({status:200,contentType:"application/json",body:JSON.stringify([{group_id:group.id,legacy_slug:group.slug,public_slug:group.slug}])});
    if (url.includes("/rpc/get_public_book_volume_group_storefront")) {
      return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(group) });
    }
    if (url.includes("/rpc/resolve_public_book_volume_context")) {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          book: book(members[1]),
          group,
          selected_book_id: "1002",
          canonical_path: "/book/1002"
        })
      });
    }
    return route.fulfill({ status: 200, contentType: "application/json", body: "[]" });
  });
}

test.describe("multi-volume storefront", () => {
  test.beforeEach(async ({ page }) => {
    await installFixture(page);
  });

  test("server HTML lists each member page count before hydration removes the static list", async ({ page, browser, baseURL }) => {
    const publicGroup = require("../../kutadgu-public-volume-group.js");
    const html = publicGroup.applyGroupDocument(publicGroup.readShell(), group, {
      id: "1001",
      title: members[0].title,
      author: members[0].author,
      pages: 120,
      price: members[0].price,
      category: group.category,
      source: group.source,
      description: group.description
    });
    expect(html).toContain("data-volume-static-members");
    for (const member of members) expect(html).toContain(`href="/book/${member.book_id}"`);
    expect(html).toContain("120 بەت");
    expect(html).toContain("80 بەت");
    expect(html).not.toContain('<div class="book-meta"></div>');
    const disabled = await browser.newContext({ javaScriptEnabled: false, baseURL });
    const staticPage = await disabled.newPage();
    await staticPage.route("**/*", (route) => {
      if (route.request().resourceType() === "document") {
        return route.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body: html });
      }
      return route.fulfill({ status: 200, body: "", contentType: "text/plain" });
    });
    await staticPage.goto("/series/sample-series");
    await expect(staticPage.locator("[data-volume-static-members]")).toContainText("120 بەت");
    await expect(staticPage.locator("[data-volume-static-members]")).toContainText("80 بەت");
    await expect(staticPage.locator("[data-volume-static-members] a[href^='/book/']")).toHaveCount(members.length);
    await expect(staticPage.locator(".volume-member-option")).toHaveCount(0);
    await disabled.close();
    await page.route("**/series/sample-series**", (route) => route.fulfill({
      status: 200, contentType: "text/html; charset=utf-8", body: html
    }));
    await page.goto("/series/sample-series", { waitUntil: "domcontentloaded" });
    await expect(page.locator("[data-volume-static-members]")).toHaveCount(0);
    await expect(page.locator(".volume-member-pages")).toHaveText(["120 بەت", "80 بەت"]);
    for (const member of members) await expect(page.locator(`.volume-member-copy[href="/book/${member.book_id}"]`)).toHaveCount(1);
  });

  for (const width of [320, 390, 1280]) {
    test(`volume links navigate without selecting or adding at ${width}px`, async ({ page, context }) => {
      await page.setViewportSize({ width, height: 900 });
      await page.goto("/series/sample-series", { waitUntil: "domcontentloaded" });
      await expect(page.locator(".volume-group-purchase-panel")).toBeVisible();
      const links = page.locator(".volume-member-copy");
      await expect(links).toHaveCount(members.length);
      for (const member of members) await expect(page.locator(`.volume-member-copy[href="/book/${member.book_id}"]`)).toBeVisible();
      const checkbox = page.locator("[data-volume-book-id='1002']");
      await expect(checkbox).not.toBeChecked();
      const cart = await page.evaluate(() => localStorage.getItem("kutadgu-cart-v1"));
      const link = page.locator('.volume-member-copy[href="/book/1002"]');
      // Open a real navigation while retaining the picker to inspect its state.
      await link.evaluate(node => { node.target = "_blank"; });
      await context.route("**/book/1002", route => route.fulfill({ status: 200, contentType: "text/html", body: "<title>Volume</title>" }));
      const popupPromise = page.waitForEvent("popup");
      await link.click();
      const popup = await popupPromise;
      await expect(popup).toHaveURL(/\/book\/1002$/);
      await expect(checkbox).not.toBeChecked();
      expect(await page.evaluate(() => localStorage.getItem("kutadgu-cart-v1"))).toBe(cart);
      await popup.close();
      // The row label and checkbox still select, update totals and preview.
      await page.locator(".volume-member-option").nth(1).locator(".volume-member-price").click();
      await expect(checkbox).toBeChecked();
      await expect(page.locator("[data-volume-selection-total]")).toContainText("90");
      await expect(page.locator(".book-cover-box img")).toHaveAttribute("src", /volume-cover-2\.svg/);
      expect(await page.locator(".volume-group-purchase-panel").evaluate(node => getComputedStyle(node).direction)).toBe("rtl");
      expect(await page.locator(".volume-member-option").nth(1).evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
    });
  }

  test("each volume shows its own page count and a missing count stays blank", async ({ page }) => {
    await page.goto("/series/sample-series", { waitUntil: "domcontentloaded" });
    await expect(page.locator(".volume-member-option").nth(0)).toContainText("120 بەت");
    await expect(page.locator(".volume-member-option").nth(1)).toContainText("80 بەت");
    await expect(page.locator(".volume-member-option").nth(2)).not.toContainText("بەت");
    await expect(page.locator(".book-detail-info .book-meta")).toContainText("120");
    await page.locator("[data-volume-book-id='1002']").check();
    await expect(page.locator(".book-detail-info .book-meta")).toContainText("80");
    await expect(page.locator(".book-detail-info .book-meta")).not.toContainText("120");
    await page.goto("/book/1002", { waitUntil: "domcontentloaded" });
    await expect(page.locator(".book-detail-info .book-meta")).toContainText("80");
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/series/sample-series", { waitUntil: "domcontentloaded" });
    const overflow = await page.locator(".volume-member-option").nth(1).evaluate((node) => node.scrollWidth - node.clientWidth);
    expect(overflow).toBeLessThanOrEqual(1);
  });

  test("group page selects available volumes and blocks an incomplete set", async ({ page }) => {
    await page.goto("/series/sample-series", { waitUntil: "domcontentloaded" });
    await expect(page.locator(".volume-group-purchase-panel")).toBeVisible();
    await expect(page.locator("[data-volume-book-id]")).toHaveCount(3);
    await expect(page.locator(".volume-set-price")).toContainText("125");
    await expect(page.locator(".volume-add-set")).toBeDisabled();
    await expect(page.locator(".cart-stock-block-note")).toBeVisible();
    await expect(page.locator("[data-volume-book-id='1003']")).toBeDisabled();

    await page.locator("[data-volume-book-id='1002']").check();
    await expect(page.locator("[data-volume-selection-count]")).toHaveText("تاللانغان: 2 قىسىم");
    await expect(page.locator("[data-volume-selection-total]")).toContainText("90");
    await expect(page.locator(".volume-set-price")).toContainText("125");
    await expect(page.locator(".book-cover-box img")).toHaveAttribute("src", /volume-cover-2\.svg/);
    await page.locator(".volume-add-selected").click();
    await expect.poll(async () => page.evaluate(() => JSON.parse(localStorage.getItem("kutadgu-cart-v1") || "[]")))
      .toEqual([{ id: "1001", qty: 1 }, { id: "1002", qty: 1 }]);
  });

  test("member anchors preserve the complete-set cart action", async ({ page }) => {
    const availableGroup = { ...group, members: members.map(member => ({ ...member, stock: 4, stock_status: "in_stock" })) };
    await page.route("**/rpc/get_public_book_volume_group_storefront", route => route.fulfill({
      status: 200, contentType: "application/json", body: JSON.stringify(availableGroup)
    }));
    await page.goto("/series/sample-series", { waitUntil: "domcontentloaded" });
    await expect(page.locator(".volume-member-copy")).toHaveCount(members.length);
    await expect(page.locator(".volume-add-set")).toBeEnabled();
    await page.locator(".volume-add-set").click();
    await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem("kutadgu-set-cart-v1") || "[]")))
      .toEqual([{ kind: "set", group_id: "77", qty: 1, quote_revision: "quote-r4" }]);
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem("kutadgu-cart-v1") || "[]"))).toEqual([]);
  });

  test("owner series shows the explicit 750 beside part prices 370 and 399", async ({ page }) => {
    const ownerMembers = [
      { book_id: "156", position: 1, volume_label: "1-قىسىم", title: "ئويغانغان زېمىن 1. قىسىم", author: "ئابدۇرېھىم ئۆتكۈر", price: 370, image_url: "/volume-cover-1.svg", stock: 20, stock_status: "in_stock", is_active: true },
      { book_id: "157", position: 2, volume_label: "2-قىسىم", title: "ئويغانغان زېمىن 2. قىسىم", author: "ئابدۇرېھىم ئۆتكۈر", price: 399, image_url: "/volume-cover-2.svg", stock: 20, stock_status: "in_stock", is_active: true }
    ];
    const ownerGroup = {
      id: "1", slug: "series-156", title: "ئويغانغان زېمىن", author: "ئابدۇرېھىم ئۆتكۈر",
      category: "تارىخىي رومانلار", source: "tarikhiy-romanlar.html", description: "",
      complete_set_price: 750, effective_set_price: 750, representative_book_id: "156",
      revision: 2, quote_revision: "quote-owner", members: ownerMembers
    };
    await page.route("**/rpc/get_public_book_volume_group_storefront", (route) => route.fulfill({
      status: 200, contentType: "application/json", body: JSON.stringify(ownerGroup)
    }));
    await page.route("**/rest/v1/books**", (route) => {
      const ownerBooks = ownerMembers.map(book);
      if (route.request().method() === "HEAD") {
        return route.fulfill({ status: 200, headers: { "content-range": "0-1/2" }, body: "" });
      }
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        headers: { "content-range": "0-1/2" },
        body: JSON.stringify(ownerBooks)
      });
    });
    await page.route("**/series/series-156**", (route) => route.fulfill({
      status: 200, contentType: "text/html; charset=utf-8", body: shell
    }));
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto("/series/series-156", { waitUntil: "domcontentloaded" });
    await expect(page.locator(".volume-set-price")).toContainText("750");
    await expect(page.locator(".volume-set-price")).toContainText("بېكىتىلگەن يۈرۈشلۈك باھاسى");
    await expect(page.locator(".volume-group-price-range")).toHaveCount(0);
    await expect(page.locator(".detail-price-label", { hasText: "قىسىم باھاسى" })).toHaveCount(0);
    await expect(page.locator(".volume-member-price").nth(0)).toContainText("370");
    await expect(page.locator(".volume-member-price").nth(1)).toContainText("399");
    await expect(page.locator("[data-volume-selection-count]")).toHaveText("تاللانغان: 1 قىسىم");
    await expect(page.locator("[data-volume-selection-total]")).toContainText("370");
    await expect(page.locator("[data-volume-selection-summary]")).not.toContainText("769");
    await expect(page.locator(".volume-set-price")).not.toContainText("769");
    await expectSetPriceContrast(page, "small-1280-light");
    await page.evaluate(() => {
      document.body.classList.add("dark-mode");
      document.documentElement.classList.add("dark-mode");
    });
    await settleTheme(page);
    await expectSetPriceContrast(page, "small-1280-dark");
    const card = await page.evaluate(() => window.kutadguShop.bookCardMarkup({
      id: "156", catalogKind: "group", groupId: "1", title: "ئويغانغان زېمىن", author: "ئابدۇرېھىم ئۆتكۈر",
      memberCount: 2, memberPrices: [370, 399], completeSetPrice: 750, effectiveSetPrice: 750,
      price: 370, href: "/series/series-156"
    }));
    expect(card.match(/<article/g)).toHaveLength(1);
    expect(card).toContain("750");
    expect(card).toContain("ئويغانغان زېمىن 2 قىسىم");
    expect(card).toContain("تەپسىلاتى");
    expect(card).not.toContain("370");
    expect(card).not.toContain("399");
    expect(card).not.toContain("769");
    expect(card).not.toContain("بېكىتىلگەن يۈرۈشلۈك باھاسى");
    expect(card).not.toContain("volume-group-card-badge");
    const summed = await page.evaluate(() => window.kutadguShop.bookCardMarkup({
      id: "200", catalogKind: "group", groupId: "2", title: "يىغىندا", memberCount: 2,
      memberPrices: [370, 399], completeSetPrice: null, effectiveSetPrice: 769, price: 370,
      href: "/series/summed"
    }));
    expect(summed).toContain("769");
    expect(summed).toContain("يىغىندا 2 قىسىم");
    expect(summed).not.toContain("تولۇق يۈرۈشلۈك");
    expect(summed).not.toContain("370");
    expect(summed).not.toContain("بېكىتىلگەن يۈرۈشلۈك باھاسى");
    await page.setViewportSize({ width: 390, height: 844 });
    await page.evaluate(() => {
      document.body.classList.remove("dark-mode");
      document.documentElement.classList.remove("dark-mode");
    });
    await settleTheme(page);
    await expectSetPriceContrast(page, "small-390-light");
    await page.evaluate(() => {
      document.body.classList.add("dark-mode");
      document.documentElement.classList.add("dark-mode");
    });
    await settleTheme(page);
    await expectSetPriceContrast(page, "small-390-dark");
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1)).toBe(true);
  });

  test("a many-part group keeps the set price readable without a top part-price summary", async ({ page }) => {
    const manyMembers = Array.from({ length: 8 }, (_, index) => ({
      book_id: String(800 + index),
      position: index + 1,
      volume_label: `${index + 1}-قىسىم`,
      title: `ئۇزۇن قىسىم نامى ${index + 1}`,
      author: "ئابدۇرېھىم ئۆتكۈر",
      price: 40 + index,
      image_url: "/volume-cover-1.svg",
      stock: 4,
      stock_status: "in_stock",
      is_active: true
    }));
    const many = {
      id: "8",
      slug: "series-many",
      title: "كۆپ قىسىملىق",
      author: "ئابدۇرېھىم ئۆتكۈر",
      category: "رومانلار",
      source: "romanlar.html",
      description: "",
      complete_set_price: 750,
      effective_set_price: 750,
      representative_book_id: "800",
      revision: 1,
      quote_revision: "quote-many",
      members: manyMembers
    };
    await page.route("**/rpc/get_public_book_volume_group_storefront", (route) => route.fulfill({
      status: 200, contentType: "application/json", body: JSON.stringify(many)
    }));
    await page.route("**/rest/v1/books**", (route) => {
      if (route.request().method() === "HEAD") {
        return route.fulfill({ status: 200, headers: { "content-range": "0-7/8" }, body: "" });
      }
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(manyMembers.map(book))
      });
    });
    await page.route("**/series/series-many**", (route) => route.fulfill({
      status: 200, contentType: "text/html; charset=utf-8", body: shell
    }));
    const sizes = [
      ["many-1280-light", 1280, 800, false],
      ["many-1280-dark", 1280, 800, true],
      ["many-390-light", 390, 844, false],
      ["many-390-dark", 390, 844, true]
    ];
    for (const [name, width, height, dark] of sizes) {
      await page.setViewportSize({ width, height });
      if (name === "many-1280-light") {
        await page.goto("/series/series-many", { waitUntil: "domcontentloaded" });
      }
      await page.evaluate((isDark) => {
        document.body.classList.toggle("dark-mode", isDark);
        document.documentElement.classList.toggle("dark-mode", isDark);
      }, dark);
      await settleTheme(page);
      await expect(page.locator(".volume-member-option")).toHaveCount(8);
      await expect(page.locator(".volume-set-price")).toContainText("750");
      await expect(page.locator(".volume-group-price-range")).toHaveCount(0);
      await expect(page.locator(".volume-member-price").nth(7)).toContainText("47");
      await expectSetPriceContrast(page, name);
    }
  });

  test("selected part summary counts checked prices and leaves the set price alone", async ({ page }) => {
    const rows = [
      { book_id: "501", position: 1, volume_label: "1-قىسىم", title: "بىرىنچى", author: "ئاپتور", price: 374.25, image_url: "/volume-cover-1.svg", stock: 4, stock_status: "in_stock", is_active: true },
      { book_id: "502", position: 2, volume_label: "2-قىسىم", title: "ئىككىنچى", author: "ئاپتور", price: 374.25, image_url: "/volume-cover-2.svg", stock: 4, stock_status: "in_stock", is_active: true },
      { book_id: "503", position: 3, volume_label: "3-قىسىم", title: "ئۈچىنچى", author: "ئاپتور", price: 374.25, image_url: "/volume-cover-3.svg", stock: 4, stock_status: "in_stock", is_active: true },
      { book_id: "504", position: 4, volume_label: "4-قىسىم", title: "نۆل", author: "ئاپتور", price: 0, image_url: "/volume-cover-1.svg", stock: 4, stock_status: "in_stock", is_active: true },
      { book_id: "505", position: 5, volume_label: "5-قىسىم", title: "نامەلۇم", author: "ئاپتور", price: null, image_url: "/volume-cover-2.svg", stock: 4, stock_status: "in_stock", is_active: true }
    ];
    const priced = {
      id: "9", slug: "series-selection", title: "تاللاش", author: "ئاپتور",
      category: "رومانلار", source: "romanlar.html", description: "",
      complete_set_price: 750, effective_set_price: 750, representative_book_id: "501",
      revision: 1, quote_revision: "quote-selection", members: rows
    };
    await page.route("**/rpc/get_public_book_volume_group_storefront", (route) => route.fulfill({
      status: 200, contentType: "application/json", body: JSON.stringify(priced)
    }));
    await page.route("**/rest/v1/books**", (route) => {
      if (route.request().method() === "HEAD") {
        return route.fulfill({ status: 200, headers: { "content-range": "0-4/5" }, body: "" });
      }
      return route.fulfill({
        status: 200, contentType: "application/json", body: JSON.stringify(rows.map(book))
      });
    });
    await page.route("**/series/series-selection**", (route) => route.fulfill({
      status: 200, contentType: "text/html; charset=utf-8", body: shell
    }));
    await page.goto("/series/series-selection", { waitUntil: "domcontentloaded" });
    const count = page.locator("[data-volume-selection-count]");
    const total = page.locator("[data-volume-selection-total]");
    const setPrice = page.locator(".volume-set-price");
    const cover = page.locator(".book-cover-box img");
    await expect(count).toHaveText("تاللانغان: 1 قىسىم");
    await expect(total).toContainText("374,25");
    await expect(setPrice).toContainText("750");
    await expect(setPrice).not.toContainText("1.122,75");
    for (const id of ["501", "502", "503", "504", "505"]) {
      await page.locator(`[data-volume-book-id='${id}']`).uncheck();
    }
    await expect(count).toHaveText("تاللانغان: 0 قىسىم");
    await expect(total).toHaveText("تاللانغان قىسىملار جەمئىي: 0 ₺");
    await page.locator("[data-volume-book-id='501']").check();
    await expect(cover).toHaveAttribute("src", /volume-cover-1\.svg/);
    await page.locator("[data-volume-book-id='502']").check();
    await page.locator("[data-volume-book-id='503']").check();
    await expect(count).toHaveText("تاللانغان: 3 قىسىم");
    await expect(total).toHaveText("تاللانغان قىسىملار جەمئىي: 1.122,75 ₺");
    await expect(setPrice).toContainText("بېكىتىلگەن يۈرۈشلۈك باھاسى");
    await expect(setPrice).toContainText("750");
    await expect(cover).toHaveAttribute("src", /volume-cover-3\.svg/);
    await page.locator("[data-volume-book-id='503']").uncheck();
    await expect(cover).toHaveAttribute("src", /volume-cover-3\.svg/);
    await expect(count).toHaveText("تاللانغان: 2 قىسىم");
    await page.locator("[data-volume-book-id='504']").check();
    await page.locator("[data-volume-book-id='503']").check();
    await expect(count).toHaveText("تاللانغان: 4 قىسىم");
    await expect(total).toHaveText("تاللانغان قىسىملار جەمئىي: 1.122,75 ₺");
    await expect(page.locator("[data-volume-book-id='505']")).toBeDisabled();
    for (const id of ["501", "502", "503", "504"]) {
      await page.locator(`[data-volume-book-id='${id}']`).uncheck();
    }
    await page.locator("[data-volume-book-id='504']").check();
    await expect(count).toHaveText("تاللانغان: 1 قىسىم");
    await expect(total).toHaveText("تاللانغان قىسىملار جەمئىي: 0 ₺");
    await expect(total).not.toContainText("باھا تېخى بېكىتىلمىگەن");
    await page.goto("/series/series-selection?volume=505", { waitUntil: "domcontentloaded" });
    await expect(page.locator("[data-volume-book-id='505']")).toBeChecked();
    await expect(page.locator("[data-volume-book-id='505']")).toBeDisabled();
    await expect(count).toHaveText("تاللانغان: 1 قىسىم");
    await expect(total).toHaveText("تاللانغان قىسىملار جەمئىي: باھا تېخى بېكىتىلمىگەن");
    await expect(total).not.toContainText("₺");
    await page.locator("[data-volume-book-id='501']").check();
    await expect(count).toHaveText("تاللانغان: 2 قىسىم");
    await expect(total).toHaveText("تاللانغان قىسىملار جەمئىي: باھا تېخى بېكىتىلمىگەن");
    await expect(total).not.toContainText("374,25");
    await expect(total).not.toContainText("₺");
    await expect(setPrice).toContainText("750");
  });

  test("grouped catalog shows one series card per page and keeps the explicit price", async ({ page }) => {
    const units = Array.from({ length: 25 }, (_, index) => {
      const number = index + 1;
      const owner = number === 1;
      const summed = number === 2;
      return {
        kind: "group",
        id: owner ? "156" : String(200 + number),
        group_id: String(number),
        group_slug: owner ? "series-156" : `series-page-${number}`,
        unit_key: `group:${number}`,
        representative_book_id: owner ? "156" : String(200 + number),
        member_book_ids: owner ? ["156", "157"] : [String(200 + number), String(500 + number)],
        member_count: 2,
        member_prices: owner || summed ? [370, 399] : [10, 11],
        title: owner ? "ئويغانغان زېمىن" : `يۈرۈشلۈك ${number}`,
        author: "ئابدۇرېھىم ئۆتكۈر",
        category: "تارىخىي رومانلار",
        source: "tarikhiy-romanlar.html",
        image_url: "/volume-cover-1.svg",
        price: owner || summed ? 370 : 10,
        complete_set_price: owner ? 750 : null,
        effective_set_price: owner ? 750 : 769,
        is_active: true,
        stock: 8,
        stock_status: "in_stock"
      };
    });
    await page.route("**/rpc/list_public_book_series_routes",r=>r.fulfill({status:200,contentType:"application/json",body:JSON.stringify(units.map(u=>({group_id:u.group_id,legacy_slug:u.group_slug,public_slug:u.group_slug})))}));
    const queries = [];
    await page.route("**/rpc/query_public_book_catalog", async (route) => {
      const body = route.request().postDataJSON() || {};
      const query = body.p_query || {};
      queries.push(query);
      const offset = Number(query.offset) || 0;
      const limit = Math.max(1, Number(query.limit) || 24);
      let rows = units;
      if (Array.isArray(query.ids) && query.ids.length) {
        const wanted = new Set(query.ids.map(String));
        rows = units.filter((unit) => wanted.has(unit.unit_key));
      } else {
        rows = units.slice(offset, offset + limit);
      }
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ items: rows, total: units.length, has_more: offset + rows.length < units.length })
      });
    });
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto("/tarikhiy-romanlar.html", { waitUntil: "domcontentloaded" });
    const grid = page.locator(".books-grid[data-catalog-source]");
    await expect(grid).toHaveAttribute("data-catalog-client", "1");
    await expect(grid.locator(".book-card")).toHaveCount(24);
    await expect(grid.locator('a.detail-button[href="/series/series-156"]')).toHaveCount(1);
    await expect(grid.locator('a[href="/book/156"], a[href="/book/157"]')).toHaveCount(0);
    const ownerCard = grid.locator(".book-card", { has: page.locator('a.detail-button[href="/series/series-156"]') });
    await expect(ownerCard).toContainText("750");
    await expect(ownerCard).toContainText("ئويغانغان زېمىن 2 قىسىم");
    await expect(ownerCard).toContainText("تەپسىلاتى");
    await expect(ownerCard).not.toContainText("370");
    await expect(ownerCard).not.toContainText("399");
    await expect(ownerCard).not.toContainText("بېكىتىلگەن يۈرۈشلۈك باھاسى");
    await expect(ownerCard).not.toContainText("769");
    const summedCard = grid.locator(".book-card", { has: page.locator('a.detail-button[href="/series/series-page-2"]') });
    await expect(summedCard).not.toContainText("تولۇق يۈرۈشلۈك");
    await expect(summedCard).toContainText("769");
    await expect(summedCard).not.toContainText("بېكىتىلگەن يۈرۈشلۈك باھاسى");
    expect(queries[0]).toMatchObject({ offset: 0, limit: 24, source: "tarikhiy-romanlar.html" });
    expect(queries.some((query) => Array.isArray(query.ids) && query.ids.some((id) => String(id) === "156" || String(id) === "157"))).toBe(false);
    await page.locator(".catalog-load-more").click();
    await expect(grid.locator(".book-card")).toHaveCount(25);
    expect(queries.some((query) => query.offset === 24 && query.limit === 24)).toBe(true);
    await expect(grid.locator('a[href="/book/156"], a[href="/book/157"]')).toHaveCount(0);

    await page.setViewportSize({ width: 390, height: 844 });
    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(grid).toHaveAttribute("data-catalog-client", "1");
    await expect(grid.locator(".book-card")).toHaveCount(12);
    const mobileOwner = grid.locator(".book-card", { has: page.locator('a.detail-button[href="/series/series-156"]') });
    const box = await mobileOwner.boundingBox();
    expect(box.x).toBeGreaterThanOrEqual(-1);
    expect(box.x + box.width).toBeLessThanOrEqual(391);
    expect(queries.some((query) => query.offset === 0 && query.limit === 12)).toBe(true);
  });

  test("direct child link keeps that volume selected in group context", async ({ page }) => {
    await page.goto("/book/1002", { waitUntil: "domcontentloaded" });
    await expect(page.locator(".volume-group-purchase-panel")).toBeVisible();
    await expect(page.locator("[data-volume-book-id='1002']")).toBeChecked();
    await expect(page.locator("[data-volume-selection-count]")).toHaveText("تاللانغان: 1 قىسىم");
    await expect(page.locator("[data-volume-selection-total]")).toContainText("55");
    await expect(page.locator(".book-cover-box img")).toHaveAttribute("src", /volume-cover-2\.svg/);
    await expect(page.locator(".volume-group-stable-link")).toHaveAttribute("href", "/series/sample-series");
  });
});

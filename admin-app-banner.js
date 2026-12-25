/* The admin's settings for the «ئەپنى چۈشۈرۈڭ» bar of the phone website: on/off and the two store addresses
   (table store_app_banner, one row). «بىكار قىلىش» puts the form back to what is saved. */
(function (root) {
  "use strict";

  var TXT = {
    saved: "ساقلاندى.",
    loadFailed: "تەڭشەكنى ئوقۇغىلى بولمىدى.",
    saveFailed: "ساقلاش مەغلۇپ بولدى.",
    badIos: "App Store ئۇلانمىسى https://apps.apple.com/ بىلەن باشلانسۇن.",
    badAndroid: "Google Play ئۇلانمىسى https://play.google.com/ بىلەن باشلانسۇن."
  };
  var IOS = /^https:\/\/apps\.apple\.com\/[A-Za-z0-9._~\/?=&%-]+$/;
  var ANDROID = /^https:\/\/play\.google\.com\/[A-Za-z0-9._~\/?=&%-]+$/;

  var getDb = function () { return null; };
  var saved = { enabled: false, ios_url: "", android_url: "" };
  var el = function (id) { return root.document.getElementById(id); };

  function say(text, kind) {
    var box = el("appBannerStatus");
    if (!box) return;
    box.textContent = text || "";
    box.hidden = !text;
    if (kind) box.setAttribute("data-kind", kind);
    else box.removeAttribute("data-kind");
  }
  function fill(row) {
    el("appBannerOn").checked = !!row.enabled;
    el("appBannerIos").value = row.ios_url || "";
    el("appBannerAndroid").value = row.android_url || "";
  }
  function read() {
    return { enabled: el("appBannerOn").checked, ios_url: el("appBannerIos").value.trim(), android_url: el("appBannerAndroid").value.trim() };
  }
  function check(row) {
    if (row.ios_url && !IOS.test(row.ios_url)) return TXT.badIos;
    if (row.android_url && !ANDROID.test(row.android_url)) return TXT.badAndroid;
    return "";
  }

  async function load() {
    var db = getDb();
    if (!db || !el("appBannerForm")) return;
    var res = await db.from("store_app_banner").select("enabled,ios_url,android_url").eq("id", 1).maybeSingle();
    if (!res || res.error || !res.data) { say(TXT.loadFailed, "error"); return; }
    saved = res.data;
    fill(saved);
    say("");
  }

  async function save() {
    var db = getDb();
    var row = read();
    var wrong = check(row);
    if (wrong) { say(wrong, "error"); return; }
    if (!db) { say(TXT.saveFailed, "error"); return; }
    var button = el("appBannerSave");
    button.disabled = true;
    try {
      var res = await db.from("store_app_banner").update(Object.assign({ updated_at: new Date().toISOString() }, row))
        .eq("id", 1).select("enabled,ios_url,android_url").maybeSingle();
      // no returned row means nothing was written (for example the second sign-in step is missing)
      if (!res || res.error || !res.data) { say(TXT.saveFailed, "error"); return; }
      saved = res.data;
      fill(saved);
      say(TXT.saved, "ok");
    } finally {
      button.disabled = false;
    }
  }

  function bind(ctx) {
    getDb = (ctx && ctx.getDb) || getDb;
    var form = el("appBannerForm");
    if (!form || form.dataset.bound === "1") return;
    form.dataset.bound = "1";
    form.addEventListener("submit", function (event) { event.preventDefault(); save(); });
    el("appBannerCancel").addEventListener("click", function () { fill(saved); say(""); });
  }

  var api = { bind: bind, load: load, check: check, TXT: TXT };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root && root.document) root.KutadguAdminAppBanner = api;
})(typeof window !== "undefined" ? window : null);

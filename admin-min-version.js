/* The smallest app build the store still runs (table app_min_version, one row; 0 = off). An app below it shows
   «ئەپنى يېڭىلاڭ» and a button to its store. «بىكار قىلىش» puts the fields back to what is saved. */
(function (root) {
  "use strict";

  var TXT = {
    saved: "ساقلاندى.",
    loadFailed: "تەڭشەكنى ئوقۇغىلى بولمىدى.",
    saveFailed: "ساقلاش مەغلۇپ بولدى."
  };

  var getDb = function () { return null; };
  var getUser = function () { return null; };
  var saved = null;
  var el = function (id) { return root.document.getElementById(id); };

  function say(text, kind) {
    var box = el("minVersionStatus");
    if (!box) return;
    box.textContent = text || "";
    box.hidden = !text;
    if (kind) box.setAttribute("data-kind", kind);
    else box.removeAttribute("data-kind");
  }
  function fill(row) {
    el("minVersionIos").value = row ? row.ios_build : "";
    el("minVersionAndroid").value = row ? row.android_build : "";
  }
  /* A whole number from 0 to 1000000, or null: nothing else is ever written. */
  function build(text) {
    var t = String(text == null ? "" : text).trim();
    return /^\d{1,7}$/.test(t) && Number(t) <= 1000000 ? Number(t) : null;
  }
  function ready(on) { el("minVersionSave").disabled = !on; }

  async function load() {
    var db = getDb();
    if (!db || !el("minVersionForm")) return;
    var res = await db.from("app_min_version").select("ios_build,android_build").eq("id", 1).maybeSingle();
    if (!res || res.error || !res.data) { say(TXT.loadFailed, "error"); ready(false); return; }
    saved = res.data;
    fill(saved);
    ready(true);
    say("");
  }

  async function save() {
    var db = getDb();
    var ios = build(el("minVersionIos").value);
    var android = build(el("minVersionAndroid").value);
    // the browser points at the wrong field; no message of our own
    if (ios === null || android === null) { el("minVersionForm").reportValidity(); return; }
    if (!db) { say(TXT.saveFailed, "error"); return; }
    ready(false);
    try {
      var user = getUser();
      var res = await db.from("app_min_version")
        .update({ ios_build: ios, android_build: android, updated_at: new Date().toISOString(), updated_by: user ? user.id : null })
        .eq("id", 1).select("ios_build,android_build").maybeSingle();
      // no returned row means nothing was written (for example the second sign-in step is missing)
      if (!res || res.error || !res.data) { say(TXT.saveFailed, "error"); return; }
      saved = res.data;
      fill(saved);
      say(TXT.saved, "ok");
    } finally {
      ready(true);
    }
  }

  function bind(ctx) {
    getDb = (ctx && ctx.getDb) || getDb;
    getUser = (ctx && ctx.getUser) || getUser;
    var form = el("minVersionForm");
    if (!form || form.dataset.bound === "1") return;
    form.dataset.bound = "1";
    form.addEventListener("submit", function (event) { event.preventDefault(); save(); });
    el("minVersionCancel").addEventListener("click", function () { fill(saved); say(""); });
  }

  var api = { bind: bind, load: load, build: build, TXT: TXT };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root && root.document) root.KutadguAdminMinVersion = api;
})(typeof window !== "undefined" ? window : null);

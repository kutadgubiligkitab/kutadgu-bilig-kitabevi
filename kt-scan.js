/* /scan page: live camera barcode, then the book page (one book), a list (several) or the ask-the-bookshop message. */
(function () {
  "use strict";
  var $ = function (s) { return document.querySelector(s); };
  var Core = window.KutadguBarcodeCore;
  var note = $("#scanNote"), result = $("#scanResult");

  function esc(v) { return String(v == null ? "" : v).replace(/[&<>"]/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]; }); }
  function isPreviewHost() {
    var h = location.hostname;
    return h === "localhost" || h === "127.0.0.1" || /\.pages\.dev$/.test(h);
  }
  function bookHref(id) {
    var s = String(id == null ? "" : id).trim();
    if (/^\d+$/.test(s)) return isPreviewHost() ? "/book-shell.html?id=" + s : "/book/" + s;
    return "/book.html?id=" + encodeURIComponent(s);
  }
  function hrefOf(item) {
    if (item.kind === "group") return item.href || bookHref(item.representative_book_id || item.id);
    return bookHref(item.id);
  }
  function setNote(t) { note.textContent = t || ""; }

  async function find(isbn13) {
    result.innerHTML = "";
    setNote("ISBN " + isbn13 + " ئىزدىنىۋاتىدۇ…");
    var sf = window.KutadguVolumeStorefront;
    if (!sf || !sf.queryCatalog) { setNote("ئىزدەش ۋاقىتلىق ئىشلىمىدى. بىر ئازدىن كېيىن قايتا سىناڭ."); return; }
    try {
      try { if (sf.loadRoutes) await sf.loadRoutes(); } catch (e) { /* links fall back to the book id */ }
      var items = await window.KutadguScanLookup.lookup(isbn13, function (q) { return sf.queryCatalog(q); });
      if (items.length === 1) { setNote("كىتاب تېپىلدى…"); location.href = hrefOf(items[0]); return; }
      if (!items.length) {
        setNote("");
        var rank = window.KutadguSearchRank;
        result.innerHTML = rank && rank.askBookHtml ? rank.askBookHtml("") : '<p class="kt-ask-msg">بۇ كىتاب تور بېتىمىزدە يوق. كىتابخانىمىزدىن سوراڭ.</p>';
        return;
      }
      setNote("");
      result.innerHTML = "<h2>" + items.length + " كىتاب تېپىلدى</h2><ul class=\"kt-scan-list\">" + items.map(function (it) {
        var sub = [it.author, it.kind === "group" && it.member_count ? it.member_count + " توم" : ""].filter(Boolean).join(" · ");
        return "<li><a href=\"" + esc(hrefOf(it)) + "\"><img alt=\"\" loading=\"lazy\" src=\"" + esc(it.image_url || "") + "\"><span><strong>" + esc(it.title) + "</strong><small>" + esc(sub) + "</small></span></a></li>";
      }).join("") + "</ul>";
    } catch (e) {
      setNote("ئىزدەش ۋاقىتلىق ئىشلىمىدى. بىر ئازدىن كېيىن قايتا سىناڭ.");
    }
  }

  function start() {
    result.innerHTML = ""; setNote("");
    window.KutadguBarcodeScan.open({
      title: "بارکود بىلەن ئىزدەش",
      onAccept: find,
      onClose: function (reason) {
        if (reason === "timeout") setNote("ۋاقىت توشتى، كامېرا ئۆچۈرۈلدى. قايتا ئېچىڭ.");
        else if (reason === "hidden") setNote("كامېرا ئۆچۈرۈلدى.");
      },
      onError: function (reason) {
        setNote(reason === "denied"
          ? "كامېرا ئىجازىتى يوق. توركۆرگۈ تەڭشىكىدە كامېرىغا يول قويۇڭ، ياكى ISBN نومۇرىنى قولدا يېزىڭ."
          : "بۇ ئۈسكۈنىدە كامېرا ئاچقىلى بولمىدى. ISBN نومۇرىنى قولدا يېزىڭ.");
      }
    });
  }

  $("#scanGo").addEventListener("click", start);
  $("#scanManual").addEventListener("submit", function (e) {
    e.preventDefault();
    var d = Core.digitsOf($("#scanIsbn").value);
    var c = d.length === 10 && Core.isbn10Ok(d) ? Core.isbn10to13(d) : d;
    var k = Core.classify(c);
    if (k.kind !== "isbn") { setNote("بۇ ISBN نومۇرى توغرا ئەمەس. 978 ياكى 979 بىلەن باشلانغان 13 خانىلىق نومۇرنى تەكشۈرۈپ يېزىڭ."); return; }
    find(k.isbn13);
  });
})();

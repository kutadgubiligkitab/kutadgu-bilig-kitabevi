/*
  Barcode rules shared by the /scan page and the admin book editor. No camera code here, so it can be tested.
   - only a valid EAN-13 that starts with 978 or 979 is an ISBN
   - a number is accepted only after the SAME value is read on several frames in a row
   - decoding happens inside the scan box only
*/
(function (root) {
  "use strict";

  var NEED = 3;          // identical reads in a row
  var STREAK_GAP_MS = 1200; // a longer silence starts the count again

  function digitsOf(v) {
    return String(v == null ? "" : v)
      .replace(/[\u0660-\u0669]/g, function (d) { return String(d.charCodeAt(0) - 0x660); })
      .replace(/[\u06f0-\u06f9]/g, function (d) { return String(d.charCodeAt(0) - 0x6f0); })
      .replace(/[^0-9Xx]/g, "").toUpperCase();
  }
  function ean13Ok(d) {
    if (!/^\d{13}$/.test(d)) return false;
    var s = 0;
    for (var i = 0; i < 12; i++) s += (+d[i]) * (i % 2 ? 3 : 1);
    return (10 - s % 10) % 10 === +d[12];
  }
  function isbn10Ok(d) {
    if (!/^\d{9}[\dX]$/.test(d)) return false;
    var s = 0;
    for (var i = 0; i < 10; i++) s += (d[i] === "X" ? 10 : +d[i]) * (10 - i);
    return s % 11 === 0;
  }
  function isbn10to13(d) {
    var core = "978" + d.slice(0, 9), s = 0;
    for (var i = 0; i < 12; i++) s += (+core[i]) * (i % 2 ? 3 : 1);
    return core + ((10 - s % 10) % 10);
  }
  function isbn13to10(d) {
    if (!/^978\d{10}$/.test(d)) return "";
    var core = d.slice(3, 12), s = 0;
    for (var i = 0; i < 9; i++) s += (+core[i]) * (10 - i);
    var c = (11 - s % 11) % 11;
    return core + (c === 10 ? "X" : String(c));
  }

  // what a decoded barcode is: { kind: "isbn" | "bad" | "issn" | "addon" | "other", isbn13 }
  function classify(text) {
    var raw = String(text == null ? "" : text).replace(/\s+/g, "");
    var d = digitsOf(raw);
    if (/^\d{13}$/.test(d)) {
      if (!ean13Ok(d)) return { kind: "bad", isbn13: "" };
      if (/^97[89]/.test(d)) return { kind: "isbn", isbn13: d };
      if (/^977/.test(d)) return { kind: "issn", isbn13: "" };
      return { kind: "other", isbn13: "" };
    }
    if (/^\d{2}$|^\d{5}$/.test(d)) return { kind: "addon", isbn13: "" };
    return { kind: "other", isbn13: "" };
  }

  // both forms used to look a book up: the 13-digit number and, for 978, the 10-digit one
  function lookupForms(isbn13) {
    var out = [isbn13];
    var ten = isbn13to10(isbn13);
    if (ten) out.push(ten);
    return out;
  }

  function createConsensus(options) {
    var opts = options || {};
    var need = opts.need > 0 ? opts.need : NEED;
    var gap = opts.gap > 0 ? opts.gap : STREAK_GAP_MS;
    var value = "", count = 0, last = 0;
    return {
      need: need,
      // push the number read on one frame; returns it once it has been read `need` times in a row
      push: function (v, at) {
        var t = typeof at === "number" ? at : Date.now();
        if (!v) return "";
        if (v !== value || t - last > gap) { value = v; count = 0; }
        count += 1; last = t;
        return count >= need ? v : "";
      },
      streak: function () { return count; },
      reset: function () { value = ""; count = 0; last = 0; }
    };
  }

  /*
    The scan box is shown over a video that fills the screen (object-fit: cover). Returns the part of the
    video frame (in video pixels) that lies under the box. box = { l, t, r, b } as fractions of the screen.
  */
  function cropForBox(vw, vh, sw, sh, box) {
    var scale = Math.max(sw / vw, sh / vh);
    var shownW = vw * scale, shownH = vh * scale;
    var offX = (shownW - sw) / 2, offY = (shownH - sh) / 2;
    var x0 = (box.l * sw + offX) / scale, x1 = (box.r * sw + offX) / scale;
    var y0 = (box.t * sh + offY) / scale, y1 = (box.b * sh + offY) / scale;
    x0 = Math.max(0, Math.floor(x0)); y0 = Math.max(0, Math.floor(y0));
    x1 = Math.min(vw, Math.ceil(x1)); y1 = Math.min(vh, Math.ceil(y1));
    return { x: x0, y: y0, w: Math.max(1, x1 - x0), h: Math.max(1, y1 - y0) };
  }

  var api = {
    NEED: NEED, digitsOf: digitsOf, ean13Ok: ean13Ok, isbn10Ok: isbn10Ok,
    isbn10to13: isbn10to13, isbn13to10: isbn13to10, classify: classify,
    lookupForms: lookupForms, createConsensus: createConsensus, cropForBox: cropForBox
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) root.KutadguBarcodeCore = api;
})(typeof window !== "undefined" ? window : typeof global !== "undefined" ? global : this);

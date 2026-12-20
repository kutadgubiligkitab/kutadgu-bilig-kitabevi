/*
  Finds the books for a scanned ISBN. Books may store the 13-digit or the old 10-digit number, so both
  forms are searched with the normal public catalog search (read only) and the answers are merged.
*/
(function (root) {
  "use strict";
  var Core = root.KutadguBarcodeCore || (typeof require === "function" ? require("./kutadgu-barcode-core.js") : null);

  function keyOf(item) {
    if (!item) return "";
    return item.kind === "group" ? "g" + item.group_id : "b" + item.id;
  }

  // queryCatalog(input) -> { items: [...] }; returns the merged list without repeats
  async function lookup(isbn13, queryCatalog) {
    var forms = Core.lookupForms(isbn13);
    var seen = new Set(), items = [];
    for (var i = 0; i < forms.length; i++) {
      var res = await queryCatalog({ search: forms[i], offset: 0, pageSize: 24 });
      ((res && res.items) || []).forEach(function (it) {
        var k = keyOf(it);
        if (k && !seen.has(k)) { seen.add(k); items.push(it); }
      });
    }
    return items;
  }

  var api = { lookup: lookup, keyOf: keyOf };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) root.KutadguScanLookup = api;
})(typeof window !== "undefined" ? window : typeof global !== "undefined" ? global : this);

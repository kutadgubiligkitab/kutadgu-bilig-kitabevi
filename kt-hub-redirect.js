/* Old numbered category pages lead to the catalog. The tag that loads this file names the two addresses. */
(function () {
  var tag = document.currentScript;
  var h = location.hostname;
  var preview = /\.pages\.dev$/i.test(h) || h === "localhost" || h === "127.0.0.1";
  location.replace(tag.getAttribute(preview ? "data-preview" : "data-live"));
})();

/*
  Live barcode scanner (camera on the phone, nothing is uploaded).
   KutadguBarcodeScan.open({ onAccept(isbn13), onClose(reason), onError(reason), onPhoto(), title })
  Rules (kutadgu-barcode-core.js): only a valid 978/979 EAN-13, read on 3 identical frames in a row,
  decoded only inside the scan box. The camera stops on close, when the page is hidden and after 60 seconds.
  The decoder (zbar, about 250 KB) is downloaded only when the scanner opens.
*/
(function (root) {
  "use strict";

  var Core = root.KutadguBarcodeCore;
  var LIB_URL = "/kutadgu-zbar.js?v=1";
  var WASM_URL = "/zbar.wasm?v=1";
  var TIMEOUT_MS = 60000;
  var FRAME_MS = 110;
  var BOX = { l: 0.08, t: 0.34, r: 0.92, b: 0.66 };

  var libPromise = null;
  function loadLib() {
    if (root.zbarWasm) return Promise.resolve(root.zbarWasm);
    if (libPromise) return libPromise;
    libPromise = new Promise(function (resolve, reject) {
      var s = document.createElement("script");
      s.src = LIB_URL;
      s.onload = function () {
        try { root.zbarWasm.setModuleArgs({ locateFile: function () { return WASM_URL; } }); } catch (e) { /* default */ }
        resolve(root.zbarWasm);
      };
      s.onerror = function () { libPromise = null; reject(new Error("decoder")); };
      document.head.appendChild(s);
    });
    return libPromise;
  }

  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text) e.textContent = text;
    return e;
  }

  function injectCss() {
    if (document.getElementById("kbsCss")) return;
    var st = document.createElement("style");
    st.id = "kbsCss";
    st.textContent =
      ".kbs{position:fixed;inset:0;z-index:2147483000;background:#000;color:#fff;display:flex;flex-direction:column;direction:rtl;font-family:inherit}" +
      ".kbs-video{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;background:#000}" +
      ".kbs-shade{position:absolute;inset:0;pointer-events:none}" +
      ".kbs-box{position:absolute;left:8%;right:8%;top:34%;height:32%;border:3px solid #fff;border-radius:14px;box-shadow:0 0 0 100vmax rgba(0,0,0,.55);pointer-events:none}" +
      ".kbs-box.ok{border-color:#6fe3b0}" +
      ".kbs-top{position:absolute;top:0;left:0;right:0;display:flex;justify-content:space-between;gap:10px;padding:max(12px,env(safe-area-inset-top)) 12px 12px}" +
      ".kbs-btn{min-width:48px;min-height:48px;padding:0 18px;border-radius:999px;border:0;background:rgba(255,255,255,.2);color:#fff;font-size:16px;font-weight:700;cursor:pointer}" +
      ".kbs-btn[aria-pressed=true]{background:#fff;color:#000}" +
      ".kbs-bottom{position:absolute;left:0;right:0;bottom:0;padding:16px 16px max(18px,env(safe-area-inset-bottom));text-align:center;background:linear-gradient(transparent,rgba(0,0,0,.75))}" +
      ".kbs-photo{margin:0 0 12px;min-height:48px}" +
      ".kbs-msg{margin:0 0 10px;font-size:16px;line-height:1.7}" +
      ".kbs-dots{display:flex;justify-content:center;gap:8px}.kbs-dots i{width:12px;height:12px;border-radius:50%;background:rgba(255,255,255,.35)}.kbs-dots i.on{background:#6fe3b0}" +
      ".kbs-flash{position:absolute;inset:0;background:#fff;opacity:0;pointer-events:none;transition:opacity .25s}.kbs-flash.on{opacity:.85;transition:none}" +
      "@media(min-width:900px){.kbs-box{left:25%;right:25%}}";
    document.head.appendChild(st);
  }

  function open(options) {
    var opts = options || {};
    injectCss();
    var wrap = el("div", "kbs");
    wrap.setAttribute("role", "dialog");
    wrap.setAttribute("aria-modal", "true");
    wrap.setAttribute("aria-label", opts.title || "بارکود سايىلەش");
    var video = el("video", "kbs-video");
    video.setAttribute("playsinline", "");
    video.setAttribute("muted", "");
    video.muted = true;
    var box = el("div", "kbs-box");
    var top = el("div", "kbs-top");
    var closeBtn = el("button", "kbs-btn", "تاقاش");
    closeBtn.type = "button";
    var torchBtn = el("button", "kbs-btn", "چىراغ");
    torchBtn.type = "button"; torchBtn.hidden = true; torchBtn.setAttribute("aria-pressed", "false");
    top.appendChild(closeBtn); top.appendChild(torchBtn);
    var bottom = el("div", "kbs-bottom");
    var msg = el("p", "kbs-msg", "ISBN بارکودىنى چاسا ئىچىگە ئېلىپ كېلىڭ");
    msg.setAttribute("role", "status"); msg.setAttribute("aria-live", "polite");
    var dots = el("div", "kbs-dots");
    var dotEls = [];
    for (var i = 0; i < Core.NEED; i++) { var d = el("i"); dots.appendChild(d); dotEls.push(d); }
    if (typeof opts.onPhoto === "function") {
      var photoBtn = el("button", "kbs-btn kbs-photo", opts.photoLabel || "سۈرەتكە ئېلىپ ئوقۇش");
      photoBtn.type = "button";
      photoBtn.addEventListener("click", function () { stop("photo"); try { opts.onPhoto(); } catch (e) { /* caller error */ } });
      bottom.appendChild(photoBtn);
    }
    bottom.appendChild(msg); bottom.appendChild(dots);
    var flash = el("div", "kbs-flash");
    wrap.appendChild(video); wrap.appendChild(box); wrap.appendChild(top); wrap.appendChild(bottom); wrap.appendChild(flash);
    document.body.appendChild(wrap);

    var stream = null, track = null, timer = 0, killTimer = 0, closed = false, busy = false, zbar = null;
    var consensus = Core.createConsensus();
    var canvas = document.createElement("canvas");
    var ctx = canvas.getContext("2d", { willReadFrequently: true });
    var lastHint = "", hintAt = 0;

    function say(text, important) {
      var now = Date.now();
      if (text === lastHint && now - hintAt < 2500) return;
      if (!important && now - hintAt < 1200) return;
      lastHint = text; hintAt = now; msg.textContent = text;
    }
    function setDots(n) { dotEls.forEach(function (x, k) { x.classList.toggle("on", k < n); }); }

    function stop(reason) {
      if (closed) return;
      closed = true;
      clearTimeout(timer); clearTimeout(killTimer);
      document.removeEventListener("visibilitychange", onHide);
      document.removeEventListener("keydown", onKey);
      root.removeEventListener("pagehide", onPageHide);
      try { if (stream) stream.getTracks().forEach(function (t) { t.stop(); }); } catch (e) { /* stopped */ }
      try { video.pause(); video.srcObject = null; } catch (e) { /* gone */ }
      if (wrap.parentNode) wrap.parentNode.removeChild(wrap);
      if (typeof opts.onClose === "function") { try { opts.onClose(reason || "closed"); } catch (e) { /* caller error */ } }
    }
    function onHide() { if (document.visibilityState === "hidden") stop("hidden"); }
    function onPageHide() { stop("hidden"); }
    function onKey(e) { if (e.key === "Escape") stop("closed"); }
    closeBtn.addEventListener("click", function () { stop("closed"); });
    document.addEventListener("visibilitychange", onHide);
    root.addEventListener("pagehide", onPageHide);
    document.addEventListener("keydown", onKey);
    killTimer = setTimeout(function () { stop("timeout"); }, opts.timeoutMs > 0 ? opts.timeoutMs : TIMEOUT_MS);

    function accept(isbn13) {
      box.classList.add("ok");
      flash.classList.add("on");
      setTimeout(function () { flash.classList.remove("on"); }, 60);
      try { if (navigator.vibrate) navigator.vibrate(70); } catch (e) { /* no buzz on this phone */ }
      var cb = opts.onAccept;
      setTimeout(function () {
        stop("accepted");
        if (typeof cb === "function") cb(isbn13);
      }, 220);
    }

    async function frame() {
      if (closed) return;
      if (busy || video.readyState < 2 || !video.videoWidth) { timer = setTimeout(frame, FRAME_MS); return; }
      busy = true;
      try {
        var vw = video.videoWidth, vh = video.videoHeight;
        var rect = wrap.getBoundingClientRect();
        var r = Core.cropForBox(vw, vh, rect.width || 390, rect.height || 800, BOX);
        var scale = Math.min(1, 900 / r.w);
        canvas.width = Math.max(1, Math.round(r.w * scale));
        canvas.height = Math.max(1, Math.round(r.h * scale));
        ctx.drawImage(video, r.x, r.y, r.w, r.h, 0, 0, canvas.width, canvas.height);
        var img = ctx.getImageData(0, 0, canvas.width, canvas.height);
        var syms = await zbar.scanImageData(img);
        var read = "", kind = "";
        for (var i = 0; i < (syms || []).length; i++) {
          var text = "";
          try { text = syms[i].decode(); } catch (e) { continue; }
          var c = Core.classify(text);
          if (c.kind === "isbn") { read = c.isbn13; kind = "isbn"; break; }
          kind = kind || c.kind;
        }
        if (read) {
          var done = consensus.push(read, Date.now());
          setDots(Math.min(consensus.streak(), Core.NEED));
          if (done) { accept(done); return; }
          say("تەكشۈرۈلىۋاتىدۇ… قوزغىماڭ", false);
        } else if (kind === "bad") {
          consensus.reset(); setDots(0);
          say("بارکود ئېنىق ئوقۇلمىدى. سەل يىراقراق تۇتۇپ قايتا سىناڭ.", false);
        } else if (kind === "issn" || kind === "addon" || kind === "other") {
          consensus.reset(); setDots(0);
          say("بۇ ISBN بارکودى ئەمەس (باھا، ISSN ياكى دۇكان بارکودى). 978 ياكى 979 بىلەن باشلانغان بارکودنى كۆرسىتىڭ.", true);
        } else {
          setDots(Math.min(consensus.streak(), Core.NEED));
        }
      } catch (e) { if (root.console && console.debug) console.debug("barcode frame skipped", e && e.message); }
      busy = false;
      if (!closed) timer = setTimeout(frame, FRAME_MS);
    }

    (async function start() {
      try {
        if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) throw Object.assign(new Error("unsupported"), { kbs: "unsupported" });
        zbar = await loadLib();
        stream = await navigator.mediaDevices.getUserMedia({
          audio: false,
          video: { facingMode: { ideal: "environment" }, width: { ideal: 1280 }, height: { ideal: 720 } }
        });
        if (closed) { stream.getTracks().forEach(function (t) { t.stop(); }); return; }
        track = stream.getVideoTracks()[0];
        try { await track.applyConstraints({ advanced: [{ focusMode: "continuous" }] }); } catch (e) { /* not supported */ }
        var caps = track.getCapabilities ? track.getCapabilities() : {};
        if (caps && caps.torch) {
          torchBtn.hidden = false;
          torchBtn.addEventListener("click", async function () {
            var on = torchBtn.getAttribute("aria-pressed") !== "true";
            try { await track.applyConstraints({ advanced: [{ torch: on }] }); torchBtn.setAttribute("aria-pressed", on ? "true" : "false"); } catch (e) { torchBtn.hidden = true; }
          });
        }
        video.srcObject = stream;
        await video.play();
        closeBtn.focus();
        timer = setTimeout(frame, FRAME_MS);
      } catch (e) {
        var denied = e && (e.name === "NotAllowedError" || e.name === "SecurityError");
        var missing = e && (e.kbs === "unsupported" || e.name === "NotFoundError" || e.name === "OverconstrainedError");
        var reason = denied ? "denied" : missing ? "unsupported" : "error";
        stop(reason);
        if (typeof opts.onError === "function") opts.onError(reason);
      }
    })();

    return { close: function () { stop("closed"); } };
  }

  root.KutadguBarcodeScan = { open: open, BOX: BOX, TIMEOUT_MS: TIMEOUT_MS };
})(typeof window !== "undefined" ? window : this);

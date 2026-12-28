/*
  Cover shape and edge colors (Stage 192).

  A cover is shown in a fixed frame. When the picture's shape differs from the frame's by COVER_STRETCH_TOLERANCE or
  less it is stretched to fill the frame; otherwise the whole picture is shown ("contain") and the two empty bands take
  the average color of the picture's edge strip on that side. A cover is never cut.

  Used by the admin and staff pages (measure the picture that is actually uploaded), by kt-cover-fit.js (draw) and by
  scripts/backfill-cover-meta.js (existing covers).
*/
(function(root, factory){
  const api = factory(root);
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  root.KutadguCoverMeta = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function(root){
  "use strict";

  /* Largest difference in shape that is closed by stretching. The app keeps the same value in lib/coverFit.ts. */
  const COVER_STRETCH_TOLERANCE = 0.03;
  const SAMPLE_EDGE = 200;   /* the picture is reduced to this longest edge before sampling */
  const STRIP_SHARE = 0.02;  /* edge strip: 2% of the side, at least one pixel */
  const SAVE_BUDGET_MS = 6000;

  const HEX = /^#[0-9a-f]{6}$/;

  function validMeta(meta){
    return !!meta && Number(meta.w) > 0 && Number(meta.h) > 0 && HEX.test(meta.l) && HEX.test(meta.r) && HEX.test(meta.t) && HEX.test(meta.b);
  }

  function hex(n){ return Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, "0"); }

  function averageColor(data, width, x0, x1, y0, y1){
    let r = 0, g = 0, b = 0, n = 0;
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        const i = (y * width + x) * 4;
        if (data[i + 3] < 128) continue;
        r += data[i]; g += data[i + 1]; b += data[i + 2]; n++;
      }
    }
    return n ? "#" + hex(r / n) + hex(g / n) + hex(b / n) : "#ffffff";
  }

  /* RGBA pixels of a (reduced) picture, plus the picture's natural size. */
  function metaFromPixels(data, width, height, naturalWidth, naturalHeight){
    const sx = Math.max(1, Math.round(width * STRIP_SHARE));
    const sy = Math.max(1, Math.round(height * STRIP_SHARE));
    return {
      w: Math.round(naturalWidth),
      h: Math.round(naturalHeight),
      l: averageColor(data, width, 0, sx, 0, height),
      r: averageColor(data, width, width - sx, width, 0, height),
      t: averageColor(data, width, 0, width, 0, sy),
      b: averageColor(data, width, 0, width, height - sy, height)
    };
  }

  function sampleSize(width, height){
    const scale = Math.min(1, SAMPLE_EDGE / Math.max(width, height));
    return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
  }

  /* Browser: measures the bytes that were uploaded. */
  async function metaFromBytes(bytes, contentType){
    const bitmap = await createImageBitmap(new Blob([bytes], { type: String(contentType || "") }));
    try {
      const size = sampleSize(bitmap.width, bitmap.height);
      const canvas = document.createElement("canvas");
      canvas.width = size.width;
      canvas.height = size.height;
      const ctx = canvas.getContext("2d", { alpha: true, willReadFrequently: true });
      ctx.drawImage(bitmap, 0, 0, size.width, size.height);
      return metaFromPixels(ctx.getImageData(0, 0, size.width, size.height).data, size.width, size.height, bitmap.width, bitmap.height);
    } finally {
      if (bitmap.close) bitmap.close();
    }
  }

  /* How a picture is drawn in a frame of frameWidth x frameHeight. null: not known, leave the picture as it is. */
  function fitFor(meta, frameWidth, frameHeight){
    if (!validMeta(meta) || !(frameWidth > 0) || !(frameHeight > 0)) return null;
    const picture = meta.w / meta.h;
    const frame = frameWidth / frameHeight;
    if (Math.abs(picture / frame - 1) <= COVER_STRETCH_TOLERANCE) return { fit: "fill", background: "" };
    /* narrower than the frame: bands left and right; wider: bands above and below. Physical sides, also on RTL pages. */
    const background = picture < frame
      ? "linear-gradient(to right, " + meta.l + " 50%, " + meta.r + " 50%)"
      : "linear-gradient(to bottom, " + meta.t + " 50%, " + meta.b + " 50%)";
    return { fit: "contain", background: background };
  }

  /*
    Admin and staff pages: record the entry for a picture that was just uploaded. It never stops a book from being saved:
    any problem (or an older database) simply leaves the picture without an entry.
  */
  async function saveForUpload(db, url, bytes, contentType){
    if (!db || typeof db.rpc !== "function" || !url || !bytes) return false;
    try {
      const work = (async function(){
        const meta = await metaFromBytes(bytes, contentType);
        const result = await db.rpc("save_cover_meta", { p_url: url, p_meta: meta });
        if (result && result.error) throw result.error;
        return true;
      })();
      let timer = 0;
      const limit = new Promise(function(resolve){ timer = setTimeout(function(){ resolve(false); }, SAVE_BUDGET_MS); });
      try { return await Promise.race([work, limit]); }
      finally { clearTimeout(timer); }
    } catch (error) {
      if (root.console) root.console.warn("cover meta not saved", error && error.message || error);
      return false;
    }
  }

  return {
    COVER_STRETCH_TOLERANCE: COVER_STRETCH_TOLERANCE,
    SAMPLE_EDGE: SAMPLE_EDGE,
    validMeta: validMeta,
    sampleSize: sampleSize,
    metaFromPixels: metaFromPixels,
    metaFromBytes: metaFromBytes,
    fitFor: fitFor,
    saveForUpload: saveForUpload
  };
});

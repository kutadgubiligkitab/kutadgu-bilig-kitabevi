// One-off build tool (not run by the runner). Renders the diagonal page stamp with a browser, so the Uyghur text is shaped
// (right-to-left, joined letters) exactly like the corner mark in assets/watermark.png. Output: assets/stamp.png, a transparent PNG of
// the rotated text in solid RGB 90,90,90 at full alpha. prepare.py scales it per page and applies the 8% opacity.
//
//   NODE_PATH=<dir with playwright> node build_stamp.js
const fs = require("fs");
const path = require("path");
const { chromium } = require("playwright");

const HERE = __dirname;
// UKIJ Tuz Qara Bold, copied from C:\Windows\Fonts into assets/ so the build does not depend on the machine's installed fonts.
const FONT = path.join(HERE, "assets", "UKIJTuzQB.ttf");
const FONT_B64 = fs.readFileSync(FONT).toString("base64");   // embedded, so Chrome cannot miss the file or fall back silently
const OUT = path.join(HERE, "assets", "stamp.png");
const TEXT = "قۇتادغۇبىلىك كىتابخانىسى";
const FONT_PX = 200;          // the asset's font size; prepare.py scales it to 5% of the page width
const ROTATE_DEG = -35;       // counter-clockwise, rising to the right

(async () => {
  const html = `<!doctype html><html><head><meta charset="utf-8"><style>
    @font-face { font-family: "StampFont"; src: url("data:font/ttf;base64,${FONT_B64}") format("truetype"); }
    html, body { margin: 0; background: transparent; }
    #t { position: absolute; left: 200px; top: 1300px; font-family: "StampFont"; font-size: ${FONT_PX}px; line-height: 1.4;
         direction: rtl; white-space: nowrap; color: rgb(90,90,90); transform: rotate(${ROTATE_DEG}deg); transform-origin: left top; }
  </style></head><body><span id="t">${TEXT}</span></body></html>`;
  // STAMP_CHROME: path to a local Chrome/Edge (the bundled browser build may not be installed)
  const browser = await chromium.launch(process.env.STAMP_CHROME ? { executablePath: process.env.STAMP_CHROME } : {});
  try {
    const page = await browser.newPage({ deviceScaleFactor: 1, viewport: { width: 2400, height: 2000 } });
    await page.setContent(html, { waitUntil: "load" });
    await page.evaluate(() => document.fonts.ready);
    // Fail loudly if the Uyghur font did not load: a silent fallback to a system font must be impossible.
    const font = await page.evaluate(async () => {
      await document.fonts.load('200px "StampFont"');
      const faces = [...document.fonts].filter((f) => f.family.replace(/"/g, "") === "StampFont");
      return { check: document.fonts.check('200px "StampFont"'), status: faces.map((f) => f.status) };
    });
    if (!font.check || !font.status.includes("loaded")) {
      throw new Error("UKIJ Tuz font did not load (check=" + font.check + ", faces=" + JSON.stringify(font.status) + "); refusing to render a fallback");
    }
    // Clip to the ROTATED text's bounding box (plus a margin). Clipping to the unrotated element clipped the glyphs.
    const r = await page.evaluate(() => { const b = document.getElementById("t").getBoundingClientRect();
      return { x: b.x, y: b.y, width: b.width, height: b.height }; });
    if (r.x < 0 || r.y < 0 || r.x + r.width > 2400 || r.y + r.height > 2000) throw new Error("rotated text leaves the viewport: " + JSON.stringify(r));
    const M = 40;
    const clip = { x: Math.floor(r.x) - M, y: Math.floor(r.y) - M,
                   width: Math.ceil(r.width) + 2 * M, height: Math.ceil(r.height) + 2 * M };
    await page.screenshot({ path: OUT, omitBackground: true, clip });
    console.log(JSON.stringify({ out: OUT, width: clip.width, height: clip.height, fontPx: FONT_PX, rotateDeg: ROTATE_DEG }));
  } finally {
    await browser.close();
  }
})().catch((e) => { console.error(e); process.exit(1); });

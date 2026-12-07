// One-off build tool (not run by the runner). Renders the diagonal page stamp with a browser, so the Uyghur text is shaped
// (right-to-left, joined letters) exactly like the corner mark in assets/watermark.png. Output: assets/stamp.png, a transparent PNG of
// the rotated text in solid RGB 90,90,90 at full alpha. prepare.py scales it per page and applies the 8% opacity.
//
//   NODE_PATH=<dir with playwright> node build_stamp.js
const fs = require("fs");
const path = require("path");
const { chromium } = require("playwright");

const HERE = __dirname;
const FONT = path.resolve(HERE, "..", "..", "UKIJCJK.ttf");
const OUT = path.join(HERE, "assets", "stamp.png");
const TEXT = "قۇتادغۇبىلىك كىتابخانىسى";
const FONT_PX = 200;          // the asset's font size; prepare.py scales it to 5% of the page width
const ROTATE_DEG = -35;       // counter-clockwise, rising to the right

(async () => {
  const fontUrl = "file:///" + FONT.replace(/\\/g, "/");
  const html = `<!doctype html><html><head><meta charset="utf-8"><style>
    @font-face { font-family: "UKIJ"; src: url("${fontUrl}") format("truetype"); }
    html, body { margin: 0; background: transparent; }
    #wrap { display: inline-block; padding: 60px; background: transparent; }
    #t { display: inline-block; font-family: "UKIJ", sans-serif; font-size: ${FONT_PX}px; line-height: 1.4;
         direction: rtl; white-space: nowrap; color: rgb(90,90,90); transform: rotate(${ROTATE_DEG}deg); transform-origin: center; }
  </style></head><body><div id="wrap"><span id="t">${TEXT}</span></div></body></html>`;
  // STAMP_CHROME: path to a local Chrome/Edge (the bundled browser build may not be installed)
  const browser = await chromium.launch(process.env.STAMP_CHROME ? { executablePath: process.env.STAMP_CHROME } : {});
  try {
    const page = await browser.newPage({ deviceScaleFactor: 1, viewport: { width: 2400, height: 800 } });
    await page.setContent(html, { waitUntil: "load" });
    await page.evaluate(() => document.fonts.ready);
    const el = await page.$("#wrap");
    const box = await el.boundingBox();
    await el.screenshot({ path: OUT, omitBackground: true });
    console.log(JSON.stringify({ out: OUT, width: Math.ceil(box.width), height: Math.ceil(box.height), fontPx: FONT_PX, rotateDeg: ROTATE_DEG }));
  } finally {
    await browser.close();
  }
})().catch((e) => { console.error(e); process.exit(1); });

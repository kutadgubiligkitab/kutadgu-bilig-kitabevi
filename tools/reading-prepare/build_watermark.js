// One-off build tool (not run by the runner). Renders the small bottom-right corner mark with the same embedded UKIJ Tuz font as the
// diagonal stamp, at the same size, colour and ink position as the previous assets/watermark.png (1170 x 216, ink x 36..1129, y 64..179,
// RGB 74). prepare.py still applies WATERMARK_WIDTH and WATERMARK_OPACITY. Output: assets/watermark.png.
//
//   STAMP_CHROME=<path to chrome.exe> node build_watermark.js
const fs = require("fs");
const path = require("path");
const { chromium } = require("playwright");

const HERE = __dirname;
const FONT = path.join(HERE, "assets", "UKIJTuzQB.ttf");
const FONT_B64 = fs.readFileSync(FONT).toString("base64");
const OUT = path.join(HERE, "assets", "watermark.png");
const TEXT = "قۇتادغۇبىلىك كىتابخانىسى";
const W = 1170, H = 216;
const INK_LEFT = 36, INK_RIGHT = 1129, INK_TOP = 64, INK_BOTTOM = 179; // measured on the previous asset
const GREY = 74;

(async () => {
  const html = `<!doctype html><html><head><meta charset="utf-8"><style>
    @font-face { font-family: "WmFont"; src: url("data:font/ttf;base64,${FONT_B64}") format("truetype"); }
    html, body { margin: 0; background: transparent; }
  </style></head><body><canvas id="c" width="${W}" height="${H}"></canvas></body></html>`;
  const browser = await chromium.launch(process.env.STAMP_CHROME ? { executablePath: process.env.STAMP_CHROME } : {});
  try {
    const page = await browser.newPage({ deviceScaleFactor: 1, viewport: { width: W, height: H } });
    await page.setContent(html, { waitUntil: "load" });
    await page.evaluate(() => document.fonts.ready);
    const result = await page.evaluate(async (args) => {
      const { TEXT, W, H, INK_LEFT, INK_RIGHT, INK_TOP, INK_BOTTOM, GREY } = args;
      await document.fonts.load('100px "WmFont"');
      const loaded = [...document.fonts].some((f) => f.family.replace(/"/g, "") === "WmFont" && f.status === "loaded");
      const check = document.fonts.check('100px "WmFont"');
      if (!loaded || !check) return { error: "UKIJ Tuz font did not load (loaded=" + loaded + ", check=" + check + ")" };
      const ctx = document.getElementById("c").getContext("2d");
      ctx.textAlign = "left"; ctx.textBaseline = "alphabetic";
      // Size: the ink width must equal the previous mark's ink width.
      const targetW = INK_RIGHT - INK_LEFT;
      ctx.font = '100px "WmFont"';
      let m = ctx.measureText(TEXT);
      const size = 100 * targetW / (m.actualBoundingBoxLeft + m.actualBoundingBoxRight);
      ctx.font = size.toFixed(2) + 'px "WmFont"';
      m = ctx.measureText(TEXT);
      // Position: ink left at INK_LEFT; ink vertically centred on the previous ink centre.
      const x = INK_LEFT + m.actualBoundingBoxLeft;
      const centre = (INK_TOP + INK_BOTTOM) / 2;
      const baseline = centre + (m.actualBoundingBoxAscent - m.actualBoundingBoxDescent) / 2;
      ctx.clearRect(0, 0, W, H);
      ctx.fillStyle = "rgb(" + GREY + "," + GREY + "," + GREY + ")";
      ctx.fillText(TEXT, x, baseline);
      const data = ctx.getImageData(0, 0, W, H).data;
      let minX = W, maxX = -1, minY = H, maxY = -1;
      for (let y = 0; y < H; y++) for (let xx = 0; xx < W; xx++) {
        if (data[(y * W + xx) * 4 + 3] > 0) { if (xx < minX) minX = xx; if (xx > maxX) maxX = xx; if (y < minY) minY = y; if (y > maxY) maxY = y; }
      }
      return { size: size.toFixed(2), ink: [minX, maxX, minY, maxY], dataUrl: document.getElementById("c").toDataURL("image/png") };
    }, { TEXT, W, H, INK_LEFT, INK_RIGHT, INK_TOP, INK_BOTTOM, GREY });
    if (result.error) throw new Error(result.error + "; refusing to render a fallback");
    fs.writeFileSync(OUT, Buffer.from(result.dataUrl.split(",")[1], "base64"));
    console.log(JSON.stringify({ out: OUT, fontPx: result.size, ink: result.ink }));
  } finally {
    await browser.close();
  }
})().catch((e) => { console.error(e); process.exit(1); });

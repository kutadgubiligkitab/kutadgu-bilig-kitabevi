// A tiny PDF built from each page's size and drawing.
function assemble(sheets) {
  const objects = ["<< /Type /Catalog /Pages 2 0 R >>"];
  const kids = [];
  const bodies = [];
  sheets.forEach(({ width, height, draw }, i) => {
    const page = 3 + i * 2;
    kids.push(`${page} 0 R`);
    bodies.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${width} ${height}] /Contents ${page + 1} 0 R >>`);
    bodies.push(`<< /Length ${draw.length} >>\nstream\n${draw}endstream`);
  });
  objects.push(`<< /Type /Pages /Kids [${kids.join(" ")}] /Count ${sheets.length} >>`, ...bodies);
  let out = "%PDF-1.4\n";
  const offsets = objects.map((body, i) => { const at = out.length; out += `${i + 1} 0 obj\n${body}\nendobj\n`; return at; });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n` + offsets.map((o) => String(o).padStart(10, "0") + " 00000 n \n").join("");
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, "latin1");
}

// For upload tests: page 1 blank, then pages with a different number of black bars.
function makePdf(pages) {
  return assemble(Array.from({ length: pages }, (_, i) => {
    let draw = "";
    if (i > 0) for (let b = 0; b < i + 2; b++) draw += `0 0 0 rg 60 ${700 - b * 50} ${200 + 20 * i} 22 re f\n`;
    return { width: 500, height: 750, draw };
  }));
}

// A print layout: landscape sheets holding two pages side by side. Each entry of `sheets` is [left, right]: the numbers of
// the two pages drawn on it (the same number twice is a doubled page), or [number] for an ordinary portrait page. A page is
// lines of little "words".
function makeSheets(sheets) {
  const page = (number, x) => {
    let seed = number * 7919, draw = "0 0 0 rg ";
    const next = () => (seed = (seed * 48271) % 2147483647);
    for (let y = 520; y > 90; y -= 26) {
      for (let at = x + 340; at > x + 90; ) {
        const width = 18 + (next() % 40);
        draw += `${at - width} ${y} ${width} ${6 + (next() % 6)} re f\n`;
        at -= width + 9;
      }
    }
    return draw;
  };
  return assemble(sheets.map(([left, right]) => right === undefined
    ? { width: 421, height: 595, draw: page(left, 0) }
    : { width: 842, height: 595, draw: page(left, 0) + page(right, 421) }));
}

// A scanned cover: a grey strip (spine) on the left, white edges, and the cover itself from x 70 to 470 and y 30 to 720
// of a 500x750 page; then ordinary pages.
function makeScan(pages) {
  const cover = "0.8 0.8 0.8 rg 0 0 40 750 re f\n0.45 0.1 0.1 rg 70 30 400 690 re f\n1 1 1 rg 150 600 240 40 re f\n";
  return assemble(Array.from({ length: pages || 3 }, (_, i) => ({ width: 500, height: 750,
    draw: i ? `0 0 0 rg 60 ${700 - i * 50} 300 22 re f\n` : cover })));
}

// A square children's book: a frame drawn close to every edge, so that anything cut off shows.
function makeSquare(pages, width = 600, height = 600) {
  const frame = `0.45 0.1 0.1 rg 0 0 ${width} 24 re f 0 ${height - 24} ${width} 24 re f 0 0 24 ${height} re f ${width - 24} 0 24 ${height} re f\n`;
  return assemble(Array.from({ length: pages || 3 }, (_, i) => ({ width, height,
    draw: frame + `0 0 0 rg 90 ${height - 120 - i * 40} ${width - 180} 22 re f\n` })));
}

module.exports = { makePdf, makeSheets, makeScan, makeSquare };

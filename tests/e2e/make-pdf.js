// A tiny PDF for upload tests: page 1 blank, then pages with a different number of black bars.
function makePdf(pages) {
  const objects = ["<< /Type /Catalog /Pages 2 0 R >>"];
  const kids = [];
  const bodies = [];
  for (let i = 0; i < pages; i++) {
    let draw = "";
    if (i > 0) for (let b = 0; b < i + 2; b++) draw += `0 0 0 rg 60 ${700 - b * 50} ${200 + 20 * i} 22 re f\n`;
    const page = 3 + i * 2;
    kids.push(`${page} 0 R`);
    bodies.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 500 750] /Contents ${page + 1} 0 R >>`);
    bodies.push(`<< /Length ${draw.length} >>\nstream\n${draw}endstream`);
  }
  objects.push(`<< /Type /Pages /Kids [${kids.join(" ")}] /Count ${pages} >>`, ...bodies);
  let out = "%PDF-1.4\n";
  const offsets = objects.map((body, i) => { const at = out.length; out += `${i + 1} 0 obj\n${body}\nendobj\n`; return at; });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n` + offsets.map((o) => String(o).padStart(10, "0") + " 00000 n \n").join("");
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, "latin1");
}

module.exports = { makePdf };

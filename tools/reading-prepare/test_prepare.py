"""Tests for prepare.py with synthetic PDFs (needs reportlab + pypdf, test-only). Run: python3 -m unittest -v test_prepare"""
import json, os, shutil, tempfile, unittest, io
from PIL import Image
import numpy as np
from reportlab.pdfgen import canvas
from pypdf import PdfReader, PdfWriter
import prepare as P

W, H = 600, 800
FAST = {"workers": 3}


def make_pdf(path, specs, mediabox=(W, H), cropbox=None, rotate=0):
    """specs: list of 'blank' | 'tiny' | ('bars', k) | ('color', k). Draws only rectangles (no font dependency)."""
    c = canvas.Canvas(path, pagesize=mediabox)
    for s in specs:
        if s == "blank":
            pass
        elif s == "tiny":
            c.setFillGray(0); c.rect(100, 400, 300, 1.2, fill=1, stroke=0)
        elif s[0] == "bars":
            c.setFillGray(0)
            for i in range(s[1]):
                c.rect(60 + i * 40, 100, 14 + (i % 3) * 6, 300 + (s[1] * 17) % 250, fill=1, stroke=0)
            c.rect(60, 600 + (s[1] % 5) * 20, 20 + s[1] * 9, 18, fill=1, stroke=0)
        elif s[0] == "color":
            c.setFillColorRGB(0.9, 0.1 * (s[1] % 9), 0.2); c.rect(80, 120, 380, 500, fill=1, stroke=0)
        c.showPage()
    c.save()
    if cropbox or rotate:
        r = PdfReader(path); w = PdfWriter()
        for pg in r.pages:
            if cropbox:
                from pypdf.generic import RectangleObject
                pg.cropbox = RectangleObject(cropbox)
            if rotate:
                pg.rotate(rotate)
            w.add_page(pg)
        with open(path, "wb") as f:
            w.write(f)


class Base(unittest.TestCase):
    def setUp(self):
        self.d = tempfile.mkdtemp()

    def tearDown(self):
        shutil.rmtree(self.d, ignore_errors=True)

    def prep(self, name, specs, out=None, **kw):
        pdf = os.path.join(self.d, name + ".pdf")
        mk = {k: kw.pop(k) for k in ("mediabox", "cropbox", "rotate") if k in kw}
        make_pdf(pdf, specs, **mk)
        out = os.path.join(self.d, out or name)
        return P.prepare(pdf, out, params=dict(FAST, **kw.pop("params", {})), **kw), out

    def raw(self, out, key):
        return Image.open(os.path.join(out, key)).convert("L")

    def img(self, out, key):
        """The page as a reader sees it, with the watermark's own box whitened: these tests are about the page content."""
        im = self.raw(out, key)
        x, y, w, h = P.watermark_box(im.size[0], im.size[1], *Image.open(P.WATERMARK_PATH).size)
        arr = np.asarray(im).copy(); arr[y:y + h, x:x + w] = 255
        return Image.fromarray(arr)


class CropBox(Base):
    def test_render_uses_cropbox_not_mediabox(self):
        # A page whose MediaBox is solid black and whose CropBox region is white: only the CropBox may appear.
        pdf = os.path.join(self.d, "cb.pdf")
        c = canvas.Canvas(pdf, pagesize=(W, H))
        c.setFillGray(0); c.rect(0, 0, W, H, fill=1, stroke=0)
        c.setFillGray(1); c.rect(100, 150, 400, 500, fill=1, stroke=0); c.showPage(); c.save()
        r = PdfReader(pdf); w = PdfWriter(); pg = r.pages[0]
        from pypdf.generic import RectangleObject
        pg.cropbox = RectangleObject([100, 150, 500, 650]); w.add_page(pg)
        with open(pdf, "wb") as f:
            w.write(f)
        res = P.prepare(pdf, os.path.join(self.d, "o"), params=FAST)
        p = res["pages"][0]
        self.assertAlmostEqual(p["fit"]["h"] / p["fit"]["w"], 500 / 400, delta=0.01)   # CropBox aspect, not MediaBox 800/600
        im = np.asarray(self.img(os.path.join(self.d, "o"), p["fit"]["key"]))
        self.assertGreater(int(im.min()), 240, "MediaBox content leaked into the output")
        self.assertTrue(p["blank"])

    def test_real_size_follows_cropbox(self):
        res, out = self.prep("cb2", [("bars", 3)], cropbox=[50, 50, 450, 750])
        p = res["pages"][0]
        self.assertAlmostEqual(p["fit"]["h"] / p["fit"]["w"], 700 / 400, delta=0.01)

    def test_rotation_is_honoured(self):
        res, out = self.prep("rot", [("bars", 3)], rotate=90)
        p = res["pages"][0]
        self.assertGreater(p["fit"]["w"], 0)
        self.assertAlmostEqual(p["fit"]["h"] / p["fit"]["w"], W / H, delta=0.01)     # landscape after rotation


class OrderAndBlank(Base):
    SPECS = [("bars", 2), "blank", ("bars", 5), "tiny", ("color", 3), ("bars", 7), "blank", ("bars", 9)]

    def test_order_ids_and_blank(self):
        res, out = self.prep("o", self.SPECS)
        self.assertEqual([p["ord"] for p in res["pages"]], list(range(1, 9)))
        self.assertEqual(len({p["id"] for p in res["pages"]}), 8)
        self.assertEqual([p["blank"] for p in res["pages"]], [False, True, False, False, False, False, True, False])
        self.assertTrue(res["report"]["verified"])
        self.assertEqual(res["report"]["blankPages"], 2)
        self.assertEqual(res["sourcePages"], 8)
        # the 1.2pt line page is NOT blank
        self.assertFalse(res["pages"][3]["blank"])

    def test_order_is_source_order_under_parallelism(self):
        # distinct content per page: the k-th output must be the k-th page (its bar count shows in the dark-column count)
        res, out = self.prep("seq", [("bars", k) for k in (2, 3, 4, 5, 6, 7, 8, 9)], params={"workers": 4})
        cols = []
        for p in res["pages"]:
            a = np.asarray(self.img(out, p["fit"]["key"])) < 128
            band = a[int(a.shape[0] * 0.55):int(a.shape[0] * 0.62), :]
            c = band.any(axis=0).astype(int)
            cols.append(int(((c[1:] - c[:-1]) == 1).sum()))
        self.assertEqual(cols, sorted(cols), "pages are out of source order")
        self.assertEqual(cols, [2, 3, 4, 5, 6, 7, 8, 9])


class StableIdentity(Base):
    BASE = [("bars", k) for k in (2, 3, 4, 5, 6, 7)]

    def test_recompression_keeps_every_id(self):
        v1, out1 = self.prep("v1", self.BASE)
        prev = [{"id": p["id"], "ord": p["ord"], "fp": p["fp"], "blank": p["blank"]} for p in v1["pages"]]
        # same content, different resolution and compression
        v2, _ = self.prep("v2", self.BASE, previous=prev, used_ids=[p["id"] for p in prev],
                          params={"fitWidth": 700, "zoomWidth": 900, "colorQuality": 50, "grayQuality": 40})
        self.assertEqual([p["id"] for p in v2["pages"]], [p["id"] for p in v1["pages"]])
        self.assertEqual(v2["report"]["matchedPreviousIds"], 6)
        self.assertNotEqual(v1["pages"][0]["fit"]["w"], v2["pages"][0]["fit"]["w"])

    def test_inserted_and_removed_pages(self):
        v1, _ = self.prep("a", self.BASE)
        prev = [{"id": p["id"], "ord": p["ord"], "fp": p["fp"], "blank": p["blank"]} for p in v1["pages"]]
        used = [p["id"] for p in prev]
        ids1 = [p["id"] for p in v1["pages"]]
        # insert a new page at position 3
        specs = self.BASE[:2] + [("bars", 11)] + self.BASE[2:]
        v2, _ = self.prep("b", specs, previous=prev, used_ids=used)
        ids2 = [p["id"] for p in v2["pages"]]
        self.assertEqual(ids2[:2], ids1[:2]); self.assertEqual(ids2[3:], ids1[2:])
        self.assertNotIn(ids2[2], ids1); self.assertEqual(len(set(ids2)), 7)
        # remove page 2
        specs = self.BASE[:1] + self.BASE[2:]
        v3, _ = self.prep("c", specs, previous=prev, used_ids=used)
        ids3 = [p["id"] for p in v3["pages"]]
        self.assertEqual(ids3, [ids1[0]] + ids1[2:])

    def test_reordered_pages_are_not_blindly_matched(self):
        v1, _ = self.prep("a", self.BASE)
        prev = [{"id": p["id"], "ord": p["ord"], "fp": p["fp"], "blank": p["blank"]} for p in v1["pages"]]
        swapped = [self.BASE[1], self.BASE[0]] + self.BASE[2:]
        v2, _ = self.prep("b", swapped, previous=prev, used_ids=[p["id"] for p in prev])
        ids = [p["id"] for p in v2["pages"]]
        self.assertEqual(len(set(ids)), 6)                       # never duplicates
        self.assertEqual(ids[2:], [p["id"] for p in v1["pages"]][2:])


class Readability(Base):
    def test_low_quality_falls_back_to_lossless(self):
        # very aggressive lossy settings must not be shipped when they destroy the text: the floor forces lossless.
        res, out = self.prep("q", [("bars", 9)] * 2, params={"grayMode": "lossy", "grayQuality": 1, "minPsnr": 60.0})
        modes = res["report"]["encodeModes"]
        self.assertIn("lossless-fallback", modes)
        self.assertEqual(res["report"]["maxInkLoss"], 0.0)

    def test_reports_readability_metrics(self):
        res, _ = self.prep("m", [("bars", 4), ("color", 2)])
        self.assertGreaterEqual(res["report"]["minLossyPsnr"] or 99, P.DEFAULTS["minPsnr"])
        self.assertLessEqual(res["report"]["maxInkLoss"], P.DEFAULTS["maxInkLoss"])


class Watermark(Base):
    def test_every_page_variant_carries_the_watermark_in_the_bottom_right_margin_and_nothing_else_changes(self):
        res, out = self.prep("wm", [("bars", 5), "blank", ("color", 2)])
        wm = Image.open(P.WATERMARK_PATH)
        for page in res["pages"]:
            for variant in ("fit", "zoom"):
                if variant not in page:
                    continue
                im = self.raw(out, page[variant]["key"])
                x, y, w, h = P.watermark_box(im.size[0], im.size[1], *wm.size)
                self.assertLessEqual(x + w, im.size[0]); self.assertLessEqual(y + h, im.size[1])
                self.assertGreater(x, im.size[0] * 0.5, "bottom-right corner")
                self.assertGreater(y, im.size[1] * 0.85)
                region = np.asarray(im)[y:y + h, x:x + w]
                self.assertLess(region.min(), 250, "%s %s: ink in the watermark box" % (page["id"], variant))
                self.assertGreater(region.min(), 90, "low opacity: never solid black")
                self.assertLess(w, im.size[0] * 0.25, "small")

    def test_watermark_is_corner_mark_plus_three_faint_diagonal_stamps_and_input_is_not_modified(self):
        base = Image.new("RGB", (1000, 1400), (255, 255, 255))
        marked = P.add_watermark(base)
        self.assertEqual(base.getextrema(), ((255, 255), (255, 255), (255, 255)), "the input image is left alone")
        self.assertEqual(marked.size, base.size, "page size unchanged")
        self.assertEqual(marked.mode, "RGB", "format unchanged")
        arr = np.asarray(marked.convert("L")).astype(int)
        x, y, w, h = P.watermark_box(1000, 1400, *Image.open(P.WATERMARK_PATH).size)
        corner = np.zeros(arr.shape, bool); corner[y:y + h, x:x + w] = True
        for row in P.DIAGONAL_ROWS:                       # three stamps down the text area, 25%, 55%, 85% of the height
            cy = int(1400 * row)
            band = arr[cy - 60:cy + 60, 200:800]
            self.assertLess(band.min(), 255, "a diagonal stamp at %.0f%% of the height" % (row * 100))
            self.assertGreater(band.min(), 225, "faint: 8%% opacity, never solid (row %.2f)" % row)
        text_area = np.zeros(arr.shape, bool); text_area[:1200, :] = True
        self.assertTrue(((arr < 255) & ~corner & text_area).any())
        self.assertTrue((arr[corner] < 255).any(), "the corner mark is still there")

    def test_cover_gets_the_corner_mark_only_never_the_diagonal_stamps(self):
        pdf = os.path.join(self.d, "cov.pdf"); make_pdf(pdf, ["blank"])
        params = dict(FAST, fitWidth=400, zoomWidth=800)
        info = {"sizes": {1: (W, H)}, "native": {}}
        png = P.cover_source_bytes(pdf, 1, info, params, self.d)
        im = Image.open(io.BytesIO(png)).convert("L"); arr = np.asarray(im).astype(int)
        x, y, w, h = P.watermark_box(im.size[0], im.size[1], *Image.open(P.WATERMARK_PATH).size)
        corner = np.zeros(arr.shape, bool); corner[y:y + h, x:x + w] = True
        self.assertTrue((arr[corner] < 255).any(), "corner mark on the cover")
        self.assertTrue((arr[~corner] == 255).all(), "a blank cover carries no diagonal stamp")

    def test_watermark_does_not_change_page_identity_or_blank_detection(self):
        a, _ = self.prep("idA", [("bars", 7)])
        self.assertFalse(a["pages"][0]["blank"]); self.assertTrue(self.prep("idC", ["blank"])[0]["pages"][0]["blank"], "a blank page is still blank with the watermark on it")
        b, _ = self.prep("idB", [("bars", 7)], previous=a["pages"], used_ids=[p["id"] for p in a["pages"]])
        self.assertEqual(b["pages"][0]["id"], a["pages"][0]["id"], "identity is computed on the clean render")


class Failures(Base):
    def test_bilevel_scan_fit_is_rendered_directly_and_stays_small(self):
        """Size regression guard. A 1-bit scan must not be resampled to the fit width from the zoom image: a Lanczos downscale makes
        256 grey levels with ringing and a lossless file ~3x larger (the earlier 77.7 MB vs 49.1 MB full-book result)."""
        rng = np.random.default_rng(7)
        scan = np.full((2200, 1600), 255, dtype=np.uint8)
        for r in range(100, 2100, 70):                     # text-like lines of short strokes and small dots
            for c in range(120, 1480, 23):
                if rng.random() < 0.8:
                    scan[r:r + rng.integers(3, 30), c:c + rng.integers(2, 12)] = 0
                if rng.random() < 0.5:
                    scan[r - 10:r - 7, c + 3:c + 6] = 0   # a dot above the letter
        pdf = os.path.join(self.d, "scan.pdf")
        c = canvas.Canvas(pdf, pagesize=(W, H))
        c.drawImage(__import__("reportlab.lib.utils", fromlist=["ImageReader"]).ImageReader(Image.fromarray(scan).convert("1")), 0, 0, W, H)
        c.showPage(); c.save()
        res = P.prepare(pdf, os.path.join(self.d, "scan_out"), params=FAST)
        page = res["pages"][0]
        fit_path = os.path.join(self.d, "scan_out", page["fit"]["key"])
        fit = Image.open(fit_path).convert("L")
        wx, wy, ww, wh = P.watermark_box(fit.size[0], fit.size[1], *Image.open(P.WATERMARK_PATH).size)
        body = np.asarray(fit).copy(); body[wy:wy + wh, wx:wx + ww] = 255   # the watermark's own anti-aliasing is not the scan's tones
        tones = P.tone_count(body)
        self.assertLessEqual(tones, P.TONE_LIMIT, "fit image of a bilevel scan has %d tones: it was resampled instead of rendered" % tones)
        self.assertEqual(res["report"]["encodeModes"].get("lossy", 0), 0, "a bilevel scan page must be encoded losslessly")
        zoom = Image.open(os.path.join(self.d, "scan_out", page["zoom"]["key"])).convert("L")
        resampled = zoom.resize(fit.size, Image.LANCZOS)
        self.assertLess(page["fit"]["bytes"] * 1.5, len(P.lossless(resampled)), "direct fit render must be much smaller than a resampled one")
        self.assertLess(page["fit"]["bytes"], page["zoom"]["bytes"] * 2.5, "fit must stay in the same size class as zoom (it was 4x larger before the fix)")

    def test_many_tone_pages_may_use_lossy_but_never_below_the_floor(self):
        rng = np.random.default_rng(3)
        photo = Image.fromarray((rng.normal(128, 40, (800, 600)).clip(0, 255)).astype(np.uint8)).convert("RGB")
        data, mode, psnr, loss = P.encode(photo, True, dict(P.DEFAULTS))
        self.assertIn(mode, ("lossy", "lossless-fallback", "lossless"))
        if mode == "lossy":
            self.assertGreaterEqual(psnr, P.DEFAULTS["minPsnr"])
            self.assertLessEqual(loss, P.DEFAULTS["maxInkLoss"])

    def test_attempt_namespace_separates_object_keys(self):
        res, out = self.prep("ns", [("bars", 2)], version_id="VER", key_namespace="a2")
        self.assertTrue(all(p["fit"]["key"].startswith("reading-pages/VER/a2/") for p in res["pages"]))

    def test_not_a_pdf(self):
        p = os.path.join(self.d, "x.pdf")
        with open(p, "wb") as f:
            f.write(b"GIF89a....")
        with self.assertRaisesRegex(P.PrepareError, "not a PDF"):
            P.prepare(p, os.path.join(self.d, "o"))

    def test_corrupt_pdf(self):
        pdf = os.path.join(self.d, "c.pdf"); make_pdf(pdf, [("bars", 3)] * 3)
        with open(pdf, "rb") as f:
            data = f.read()
        with open(pdf, "wb") as f:
            f.write(data[: len(data) // 3])
        with self.assertRaises(P.PrepareError):
            P.prepare(pdf, os.path.join(self.d, "o"))

    def test_truncated_pdf_is_refused_not_partially_prepared(self):
        pdf = os.path.join(self.d, "t.pdf"); make_pdf(pdf, [("bars", k) for k in range(2, 14)])
        with open(pdf, "rb") as f:
            data = f.read()
        with open(pdf, "wb") as f:
            f.write(data[: int(len(data) * 0.6)])
        with self.assertRaisesRegex(P.PrepareError, "damaged|failed"):
            P.prepare(pdf, os.path.join(self.d, "o"))
        self.assertFalse(os.path.exists(os.path.join(self.d, "o", "reading-pages")))

    def test_verification_detects_a_damaged_output(self):
        res, out = self.prep("v", [("bars", 3), ("bars", 4)])
        key = res["pages"][1]["fit"]["key"]
        with open(os.path.join(out, key), "wb") as f:
            f.write(b"junk")
        self.assertTrue(P.verify(out, res["pages"]))


class Cover(Base):
    """The generated cover: a small WebP made from page 1 (or the first non-blank page), verified like the page images."""

    def test_cover_is_made_from_page_one_and_verified(self):
        res, out = self.prep("c1", [("bars", 3), ("bars", 5), ("bars", 7)])
        cover = res["cover"]
        self.assertIsNotNone(cover)
        self.assertTrue(cover["key"].startswith("reading-pages/") and cover["key"].endswith("/cover.webp"), cover["key"])
        self.assertLessEqual(cover["w"], P.COVER_WIDTH)
        self.assertEqual(res["report"]["coverBytes"], cover["bytes"])
        self.assertTrue(res["report"]["verified"], res["report"]["problems"])
        with Image.open(os.path.join(out, cover["key"])) as img:
            self.assertEqual(img.format, "WEBP")
            self.assertEqual(img.size, (cover["w"], cover["h"]))
        # same proportions as page 1 (W x H = 600 x 800)
        self.assertAlmostEqual(cover["h"] / cover["w"], H / W, delta=0.01)

    def test_blank_first_page_uses_the_first_readable_page(self):
        res, out = self.prep("c2", ["blank", ("bars", 6)])
        self.assertIsNotNone(res["cover"])
        self.assertTrue(res["pages"][0]["blank"])
        self.assertTrue(res["report"]["verified"], res["report"]["problems"])

    def test_all_blank_document_has_no_generated_cover(self):
        res, _ = self.prep("c3", ["blank", "blank"])
        self.assertIsNone(res["cover"])
        self.assertEqual(res["report"]["coverBytes"], 0)
        self.assertTrue(res["report"]["verified"], res["report"]["problems"])

    def test_a_damaged_cover_is_detected(self):
        res, out = self.prep("c4", [("bars", 4)])
        with open(os.path.join(out, res["cover"]["key"]), "r+b") as f:
            f.truncate(max(1, res["cover"]["bytes"] // 2))
        self.assertTrue(P.verify(out, res["pages"], res["cover"]))


if __name__ == "__main__":
    unittest.main()

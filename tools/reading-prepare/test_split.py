"""Tests for the double-page split (split.py and its wiring in prepare.py). Needs only the preparer's own packages and
poppler. Run: python3 -m unittest -v test_split"""
import os
import shutil
import tempfile
import unittest

import numpy as np
from PIL import Image, ImageDraw

import prepare as P
import split as S

# one A5 page at 100 dpi; a sheet is two of them side by side (A4 landscape)
PW, PH = 583, 827
FAST = {"workers": 2}


def page(seed, header=True, number_at="left", margin=60, full_bleed=False):
    """A text-like A5 page: lines of small blocks (words) that differ from seed to seed."""
    rng = np.random.RandomState(seed)
    im = Image.new("L", (PW, PH), 205 if full_bleed else 255)
    d = ImageDraw.Draw(im)
    if header:
        d.rectangle((margin, 40, PW - margin, 62), fill=120)
    for y in range(110, PH - 110, 28):
        x = PW - margin
        while x > margin + 40:
            w = int(rng.randint(18, 60))
            d.rectangle((x - w, y, x, y + int(rng.randint(7, 13))), fill=0)
            x -= w + 9
    if number_at:
        x = margin if number_at == "left" else PW - margin - 30
        d.rectangle((x, PH - 60, x + 30, PH - 44), fill=0)
        for k in range(seed % 5 + 1):
            d.rectangle((x + 40 + k * 9, PH - 60, x + 44 + k * 9, PH - 44), fill=0)
    if full_bleed:
        d.rectangle((0, PH - 90, PW - 1, PH - 1), fill=90)
    return im


def sheet(left, right, seam=0):
    im = Image.new("L", (PW * 2 + seam, PH), 255)
    im.paste(left, (0, 0))
    im.paste(right, (PW + seam, 0))
    return im


def gray(im, width=S.ANALYSIS_WIDTH):
    return np.asarray(im.resize((width, round(im.height * width / im.width)), Image.LANCZOS))


class Analyze(unittest.TestCase):
    def test_the_same_page_twice_is_cut_in_the_middle(self):
        r = S.analyze(gray(sheet(page(1), page(1))))
        self.assertTrue(r["cut"])
        self.assertAlmostEqual(r["at"], 0.5, delta=0.004)
        self.assertIsNotNone(r["box"])

    def test_a_copy_that_sits_a_few_pixels_off_still_matches(self):
        shifted = Image.new("L", (PW, PH), 255)
        shifted.paste(page(2), (4, 3))
        self.assertTrue(S.analyze(gray(sheet(page(2), shifted)))["cut"])

    def test_scan_noise_still_matches(self):
        rng = np.random.RandomState(5)
        g = gray(sheet(page(3), page(3))).astype(np.int16)
        noisy = np.clip(g + rng.randint(-12, 13, g.shape), 0, 255).astype(np.uint8)
        self.assertTrue(S.analyze(noisy)["cut"])

    def test_different_pages_are_never_cut(self):
        self.assertEqual(S.analyze(gray(sheet(page(4), page(5)))), {"cut": False, "why": "different"})

    def test_one_different_line_is_enough(self):
        other = page(6)
        d = ImageDraw.Draw(other)
        d.rectangle((60, 390, 520, 405), fill=255)
        d.rectangle((150, 390, 330, 402), fill=0)
        self.assertEqual(S.analyze(gray(sheet(page(6), other)))["why"], "different")

    def test_a_blank_half_beside_text_is_different(self):
        self.assertEqual(S.analyze(gray(sheet(page(7), Image.new("L", (PW, PH), 255))))["why"], "different")

    def test_content_across_the_middle_is_never_cut_through(self):
        im = sheet(page(8), page(8))
        ImageDraw.Draw(im).rectangle((300, 400, PW * 2 - 300, 420), fill=0)   # a line of text across the whole spread
        self.assertEqual(S.analyze(gray(im)), {"cut": False, "why": "no_gutter"})

    def test_full_bleed_art_with_a_white_seam_is_cut_and_not_trimmed(self):
        p = page(9, full_bleed=True, number_at=None)
        r = S.analyze(gray(sheet(p, p, seam=2)))
        self.assertTrue(r["cut"])
        self.assertIsNone(r["box"])

    def test_one_crop_size_for_the_book_around_each_pages_content(self):
        boxes = [(0.07, 0.10, 0.99, 0.90), (0.01, 0.12, 0.93, 0.92), (0.40, 0.45, 0.60, 0.55)]
        width, y0, y1 = S.book_window(boxes, 0.7)
        for box in boxes:
            x0, top, x1, bottom = S.region({"at": 0.5, "box": box}, (width, y0, y1))
            left, right = (x0 - 0.5) / 0.5, (x1 - 0.5) / 0.5
            self.assertLessEqual(left, box[0] + 1e-9)        # nothing is cut off
            self.assertGreaterEqual(right, box[2] - 1e-9)
            self.assertAlmostEqual(right - left, width)      # one size, so the text keeps one size
            self.assertEqual((top, bottom), (y0, y1))
        self.assertLessEqual(y0, 0.10)
        self.assertGreaterEqual(y1, 0.92)

    def test_full_bleed_keeps_the_whole_half(self):
        self.assertEqual(S.region({"at": 0.5, "box": None}, (0.8, 0.1, 0.9)), (0.5, 0.0, 1.0, 1.0))


class Prepare(unittest.TestCase):
    def setUp(self):
        self.d = tempfile.mkdtemp()

    def tearDown(self):
        shutil.rmtree(self.d, ignore_errors=True)

    def pdf(self, images, name="book"):
        path = os.path.join(self.d, name + ".pdf")
        images[0].save(path, "PDF", resolution=100.0, save_all=True, append_images=images[1:])
        return path

    def prep(self, images, out="out", **params):
        out = os.path.join(self.d, out)
        return P.prepare(self.pdf(images), out, params=dict(FAST, **params)), out

    def image(self, out, p, variant="fit"):
        return Image.open(os.path.join(out, p[variant]["key"])).convert("L")

    def test_double_pages_become_single_pages_and_the_first_page_too(self):
        images = [sheet(page(n), page(n)) for n in (1, 2, 3)]
        result, out = self.prep(images, splitPages=True)
        self.assertTrue(result["report"]["verified"], result["report"]["problems"])
        self.assertEqual(result["report"]["split"], {"cut": 3, "uncut": 0, "review": []})
        self.assertEqual(result["sourcePages"], 3)
        for p in result["pages"]:                                      # the first page is cut like every other
            self.assertLess(p["fit"]["w"] / p["fit"]["h"], 0.8)
        self.assertLess(result["cover"]["w"] / result["cover"]["h"], 0.8)
        self.assertEqual(len({(p["fit"]["w"], p["fit"]["h"]) for p in result["pages"]}), 1)
        sizes = self.image(out, result["pages"][0])
        self.assertEqual(sizes.size, (result["pages"][0]["fit"]["w"], result["pages"][0]["fit"]["h"]))

    def test_the_margins_are_trimmed_and_nothing_is_cut_off(self):
        images = [sheet(page(n, margin=90), page(n, margin=90)) for n in (1, 2)]
        result, out = self.prep(images, splitPages=True)
        g = np.asarray(self.image(out, result["pages"][0]))
        cols = np.flatnonzero((g < 128).sum(axis=0))
        rows = np.flatnonzero((g < 160).sum(axis=1))
        self.assertLess(cols[0] / g.shape[1], 0.06)                    # the wide white margin is gone ...
        self.assertGreater(cols[0], 0)                                 # ... and the content does not touch the edge
        self.assertLess(cols[-1], g.shape[1] - 1)
        self.assertLess(rows[0] / g.shape[0], 0.06)
        self.assertLess(rows[-1], g.shape[0] - 1)

    def test_pages_that_cannot_be_cut_stay_whole_and_are_listed_by_book_page(self):
        portrait = page(30)
        images = [sheet(page(1), page(1)), sheet(page(2), page(3)), portrait, sheet(page(4), page(4)), sheet(page(5), page(6))]
        result, out = self.prep(images, splitPages=True, excludePages=[1])
        self.assertEqual(result["report"]["split"], {"cut": 1, "uncut": 2, "review": [1, 4]})
        shapes = [p["fit"]["w"] > p["fit"]["h"] for p in result["pages"]]
        self.assertEqual(shapes, [True, False, False, True])
        self.assertAlmostEqual(result["pages"][1]["fit"]["w"] / result["pages"][1]["fit"]["h"], PW / PH, delta=0.01)

    def test_a_sheet_stored_sideways_with_a_rotation_is_cut_the_same_way(self):
        from pypdf import PdfReader, PdfWriter          # test-only, as in test_prepare
        path = self.pdf([sheet(page(1), page(1)).rotate(90, expand=True)], name="rotated")
        writer = PdfWriter()
        for p in PdfReader(path).pages:
            p.rotate(90)
            writer.add_page(p)
        with open(path, "wb") as f:
            writer.write(f)
        out = os.path.join(self.d, "rot")
        result = P.prepare(path, out, params=dict(FAST, splitPages=True))
        self.assertEqual(result["report"]["split"]["cut"], 1)
        upright, _ = self.prep([sheet(page(1), page(1))], out="upright", splitPages=True)
        want = upright["pages"][0]["fit"]["w"] / upright["pages"][0]["fit"]["h"]
        self.assertAlmostEqual(result["pages"][0]["fit"]["w"] / result["pages"][0]["fit"]["h"], want, delta=0.02)
        ink = np.asarray(self.image(out, result["pages"][0])) < 128
        self.assertGreater(ink[: ink.shape[0] // 8].sum(), 0)          # the header is at the top, the right way up

    def test_without_the_option_nothing_changes(self):
        result, _ = self.prep([sheet(page(1), page(1))])
        self.assertNotIn("split", result["report"])
        self.assertGreater(result["pages"][0]["fit"]["w"], result["pages"][0]["fit"]["h"])

    def test_portrait_books_are_untouched_by_the_option(self):
        a, out_a = self.prep([page(1), page(2)], out="a", splitPages=True)
        b, out_b = self.prep([page(1), page(2)], out="b")
        self.assertEqual(a["report"]["split"], {"cut": 0, "uncut": 0, "review": []})
        for pa, pb in zip(a["pages"], b["pages"]):
            self.assertTrue(np.array_equal(np.asarray(self.image(out_a, pa)), np.asarray(self.image(out_b, pb))))


class ScanResolution(unittest.TestCase):
    """A page is rendered no sharper than its scan; a page of text with small pictures is not a scan."""
    HEAD = "page   num  type   width height color comp bpc  enc interp  object ID x-ppi y-ppi size ratio\n" + "-" * 90 + "\n"

    def widths(self, *rows):
        listing = self.HEAD + "".join("%4d %5d image %7d %6d rgb 3 8 jpeg no %6d 0 %5d %5d 10K 1%%\n" % (n, i, w, h, i + 1, ppi, ppi)
                                      for i, (n, w, h, ppi) in enumerate(rows))
        return P.native_widths(listing, {1: (841.89, 595.28), 2: (595.28, 841.89)})

    def test_full_page_scan(self):
        self.assertEqual(self.widths((2, 1240, 1754, 150)), {2: 1240})

    def test_two_scans_side_by_side_count_across_the_whole_page(self):
        self.assertEqual(self.widths((1, 1079, 1518, 185), (1, 1079, 1518, 185)), {1: 2163})

    def test_small_ornaments_do_not_cap_a_text_page(self):
        self.assertEqual(self.widths((1, 578, 63, 185), (1, 144, 76, 184)), {})


if __name__ == "__main__":
    unittest.main()

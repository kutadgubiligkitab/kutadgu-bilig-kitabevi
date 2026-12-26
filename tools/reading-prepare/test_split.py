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


class Rule(unittest.TestCase):
    def test_landscape_means_wider_than_tall(self):
        self.assertTrue(S.is_landscape(842, 595))
        self.assertTrue(S.is_landscape(500, 400))
        self.assertFalse(S.is_landscape(501, 500))      # a square book scanned a little wide is one page
        self.assertFalse(S.is_landscape(1000, 990))
        self.assertFalse(S.is_landscape(500, 500))
        self.assertFalse(S.is_landscape(595, 842))

    def test_the_left_half_is_kept(self):
        self.assertEqual(S.LEFT_HALF, (0.0, 0.0, 0.5, 1.0))

    def test_an_a4_half_is_left_as_it_is_and_other_shapes_are_padded_never_cut(self):
        self.assertEqual(S.a5_page(420.945, 595.276), (420.945, 595.276))
        for w, h in ((435.12, 595.2), (396, 612), (500, 400), (200, 600)):
            pw, ph = S.a5_page(w, h)
            self.assertAlmostEqual(pw / ph, S.A5, places=6)
            self.assertGreaterEqual(pw, w - 1e-9)      # nothing is cropped
            self.assertGreaterEqual(ph, h - 1e-9)
            self.assertTrue(abs(pw - w) < 1e-9 or abs(ph - h) < 1e-9)   # white on one pair of sides only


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
        return P.prepare(self.pdf(images, os.path.basename(out)), out, params=dict(FAST, **params)), out

    def image(self, out, p, variant="fit"):
        return Image.open(os.path.join(out, p[variant]["key"])).convert("L")

    def assertSamePicture(self, got, want):
        """`got` shows `want` (both greyscale), to within what rendering and resizing change."""
        a = np.asarray(got.resize((200, 284), Image.LANCZOS), dtype=np.int16)
        b = np.asarray(want.resize((200, 284), Image.LANCZOS), dtype=np.int16)
        self.assertLess(float(np.abs(a - b).mean()), 12.0)

    def assertA5(self, p):
        self.assertAlmostEqual(p["fit"]["w"] / p["fit"]["h"], PW / PH, delta=0.006)

    def test_every_landscape_page_becomes_its_left_half(self):
        # doubled, two different pages, and an empty right side: all cut the same way, the first page too
        blank = Image.new("L", (PW, PH), 255)
        images = [sheet(page(1), page(1)), sheet(page(2), page(3)), sheet(page(4), blank)]
        result, out = self.prep(images, splitPages=True)
        self.assertTrue(result["report"]["verified"], result["report"]["problems"])
        self.assertEqual(result["report"]["split"], {"cut": 3})
        self.assertEqual(result["sourcePages"], 3)
        for p, left in zip(result["pages"], (page(1), page(2), page(4))):
            self.assertA5(p)
            self.assertSamePicture(self.image(out, p), left)          # as it was: no trim, no shift, no scaling
        self.assertLess(result["cover"]["w"] / result["cover"]["h"], 0.8)

    def test_the_cut_is_exactly_in_the_middle(self):
        im = Image.new("L", (PW * 2, PH), 255)
        ImageDraw.Draw(im).rectangle((0, 0, PW - 1, PH - 1), fill=0)     # the left half black, the right half white
        result, out = self.prep([im], splitPages=True)
        g = np.asarray(self.image(out, result["pages"][0]))
        self.assertLess(int(g.max()), 40)                              # nothing of the white half, no white edge

    def test_a_half_that_is_not_a5_gets_white_strips_and_nothing_is_cut(self):
        for name, size in (("wide", (1000, 700)), ("narrow", (900, 800))):
            im = Image.new("L", size, 0)
            result, out = self.prep([im], out=name, splitPages=True)
            p = result["pages"][0]
            self.assertA5(p)
            g = np.asarray(self.image(out, p)) < 128
            rows, cols = np.flatnonzero(g.mean(axis=1) > 0.5), np.flatnonzero(g.mean(axis=0) > 0.5)
            half = (size[0] / 2) / size[1]
            self.assertAlmostEqual(len(cols) / len(rows), half, delta=0.01)      # the whole half, not stretched
            top, bottom = rows[0], g.shape[0] - 1 - rows[-1]
            left, right = cols[0], g.shape[1] - 1 - cols[-1]
            self.assertLessEqual(abs(int(top) - int(bottom)), 2)                 # centred
            self.assertLessEqual(abs(int(left) - int(right)), 2)
            self.assertGreater(top if half > S.A5 else left, 2)

    def test_portrait_pages_among_landscape_ones_are_not_changed(self):
        portrait = page(30)
        images = [sheet(page(1), page(1)), portrait]
        a, out_a = self.prep(images, out="a", splitPages=True)
        b, out_b = self.prep(images, out="b")
        self.assertEqual(a["report"]["split"], {"cut": 1})
        self.assertTrue(np.array_equal(np.asarray(self.image(out_a, a["pages"][1])), np.asarray(self.image(out_b, b["pages"][1]))))

    def test_left_out_pages_and_the_chosen_cover_still_count_by_pdf_page(self):
        images = [sheet(page(1), page(1)), sheet(page(2), page(9)), sheet(page(3), page(9))]
        result, out = self.prep(images, splitPages=True, excludePages=[1], coverPage=3)
        self.assertEqual(result["report"]["split"], {"cut": 2})
        self.assertSamePicture(self.image(out, result["pages"][0]), page(2))
        with Image.open(os.path.join(out, result["cover"]["key"])) as cover:
            self.assertSamePicture(cover.convert("L"), page(3))

    def test_a_cover_only_sheet_is_cut_for_the_cover_and_left_out_of_the_pages(self):
        images = [sheet(page(3), page(9)), sheet(page(2), page(9))]
        result, out = self.prep(images, splitPages=True, coverPage=1, coverOnly=True)
        self.assertEqual((result["sourcePages"], result["report"]["split"]), (1, {"cut": 1}))
        self.assertSamePicture(self.image(out, result["pages"][0]), page(2))
        with Image.open(os.path.join(out, result["cover"]["key"])) as cover:
            self.assertSamePicture(cover.convert("L"), page(3))

    def test_a_sheet_stored_sideways_with_a_rotation_is_cut_the_same_way(self):
        from pypdf import PdfReader, PdfWriter          # test-only, as in test_prepare
        path = self.pdf([sheet(page(1), page(2)).rotate(90, expand=True)], name="rotated")
        writer = PdfWriter()
        for p in PdfReader(path).pages:
            p.rotate(90)
            writer.add_page(p)
        with open(path, "wb") as f:
            writer.write(f)
        out = os.path.join(self.d, "rot")
        result = P.prepare(path, out, params=dict(FAST, splitPages=True))
        self.assertEqual(result["report"]["split"]["cut"], 1)
        self.assertA5(result["pages"][0])
        self.assertSamePicture(self.image(out, result["pages"][0]), page(1))   # the left half as a reader sees it, upright

    def test_without_the_option_nothing_changes(self):
        result, _ = self.prep([sheet(page(1), page(1))])
        self.assertNotIn("split", result["report"])
        self.assertGreater(result["pages"][0]["fit"]["w"], result["pages"][0]["fit"]["h"])

    def test_square_and_nearly_square_pages_are_one_page_and_keep_their_shape(self):
        square = Image.new("L", (600, 600), 255)
        ImageDraw.Draw(square).rectangle((20, 20, 579, 579), outline=0, width=12)     # ink right to the edges
        nearly = square.resize((606, 600))                                            # scanned a little wide
        result, out = self.prep([square, nearly], splitPages=True)
        self.assertTrue(result["report"]["verified"], result["report"]["problems"])
        self.assertEqual(result["report"]["split"], {"cut": 0})
        for p, want in zip(result["pages"], (1.0, 1.01)):
            self.assertAlmostEqual(p["fit"]["w"] / p["fit"]["h"], want, delta=0.006)
        self.assertAlmostEqual(result["cover"]["w"] / result["cover"]["h"], 1.0, delta=0.006)
        got = np.asarray(self.image(out, result["pages"][0]))
        self.assertLess(got[:, -int(got.shape[1] * 0.04):].min(), 80)                 # the right-hand frame line is there
        self.assertLess(got[:, :int(got.shape[1] * 0.04)].min(), 80)

    def test_portrait_books_are_untouched_by_the_option(self):
        a, out_a = self.prep([page(1), page(2)], out="a", splitPages=True)
        b, out_b = self.prep([page(1), page(2)], out="b")
        self.assertEqual(a["report"]["split"], {"cut": 0})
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

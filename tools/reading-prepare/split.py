"""Double pages: a landscape PDF page made for printing that holds two A5 pages side by side.

Pure image maths on a greyscale render of the whole page; no files, no network. The admin page runs the same rules in the
browser for its preview (admin-reading-split.js): change both together.

A page is cut only when BOTH hold:
  * there is a clean blank vertical line near the middle (so the cut never goes through text), and
  * the two halves show the same page.
Otherwise it stays whole and is listed for the owner to check.
"""
import numpy as np

LANDSCAPE_RATIO = 1.2       # displayed width / height from which a page is looked at
ANALYSIS_WIDTH = 1200       # the whole landscape page is judged at this width
GUTTER_BAND = 0.08          # the blank line is searched this far (of the page width) on each side of the middle
INK_DIFF = 40               # a pixel this far from the paper's grey level is content
BLANK_COLUMN = 0.002        # a blank column has at most this fraction of pixels unlike the rest of it
EDGE = 0.02                 # scanner edges and shadows ignored
RING = 0.02                 # a page with content in this outer ring is full-bleed art: never trimmed
RING_INK = 0.01
CELLS = (12, 8)             # rows, columns in which the halves are compared one by one
MAX_UNMATCHED = 0.08        # content of one half missing from the other, over the whole half
MAX_CELL_UNMATCHED = 0.012  # ... and in any one cell (catches a different page number or word)
MAX_GRAY = 12.0             # mean grey difference of the two halves (pictures with the same outline)
MAX_CELL_GRAY = 40.0
MAX_SHIFT = 4               # the two copies may sit this many pixels apart after their content boxes are aligned
PAD = 0.02                  # white kept around the trimmed content, of the half's width


def background(gray):
    return float(np.median(gray))


def find_gutter(gray):
    """The column to cut at, or None when no clean blank line runs through the middle band."""
    h, w = gray.shape
    bg = background(gray)
    rows = gray[int(h * EDGE):h - int(h * EDGE), :]
    lo, hi = int(w * (0.5 - GUTTER_BAND)), int(np.ceil(w * (0.5 + GUTTER_BAND)))
    band = rows[:, lo:hi].astype(np.int16)
    med = np.median(band, axis=0)
    uniform = (np.abs(band - med) > INK_DIFF).mean(axis=0) <= BLANK_COLUMN
    paper = (med >= 225) | (np.abs(med - bg) <= INK_DIFF)
    blank = uniform & paper
    runs, start = [], None
    for i, b in enumerate(list(blank) + [False]):
        if b and start is None:
            start = i
        elif not b and start is not None:
            runs.append((lo + start, lo + i))
            start = None
    if not runs:
        return None
    mid = w / 2.0
    for s, e in runs:
        if s <= mid <= e:
            return int(round(mid))
    s, e = min(runs, key=lambda r: abs((r[0] + r[1]) / 2.0 - mid))
    return (s + e) // 2


def _inner(gray):
    h, w = gray.shape
    return gray[int(h * EDGE):h - int(h * EDGE), int(w * EDGE):w - int(w * EDGE)]


def _bbox(mask):
    rows = np.flatnonzero(mask.sum(axis=1) >= 2)
    cols = np.flatnonzero(mask.sum(axis=0) >= 2)
    if not len(rows) or not len(cols):
        return None
    return int(cols[0]), int(rows[0]), int(cols[-1]) + 1, int(rows[-1]) + 1


def _dilate(mask, r=2):
    out = mask.copy()
    for axis in (0, 1):
        grown = out.copy()
        for d in range(1, r + 1):
            a, b = [slice(None)] * 2, [slice(None)] * 2
            a[axis], b[axis] = slice(d, None), slice(None, -d)
            grown[tuple(a)] |= out[tuple(b)]
            grown[tuple(b)] |= out[tuple(a)]
        out = grown
    return out


def _blur(gray):
    g = gray.astype(np.float32)
    p = np.pad(g, 1, mode="edge")
    return sum(p[1 + dy:p.shape[0] - 1 + dy, 1 + dx:p.shape[1] - 1 + dx] for dy in (-1, 0, 1) for dx in (-1, 0, 1)) / 9.0


def _window(a, y, x, h, w, fill):
    """The h x w window of `a` starting at (y, x); what lies outside `a` is `fill`."""
    out = np.full((h, w), fill, dtype=a.dtype)
    ys, xs = max(0, y), max(0, x)
    ye, xe = min(a.shape[0], y + h), min(a.shape[1], x + w)
    if ye > ys and xe > xs:
        out[ys - y:ye - y, xs - x:xe - x] = a[ys:ye, xs:xe]
    return out


def same_halves(left, right, bg):
    """Do the two halves show the same page? Both greyscale, from one render of the whole page."""
    left, right = _inner(left), _inner(right)
    lm = np.abs(left.astype(np.int16) - int(bg)) > INK_DIFF
    rm = np.abs(right.astype(np.int16) - int(bg)) > INK_DIFF
    lb, rb = _bbox(lm), _bbox(rm)
    if lb is None or rb is None:
        return lb is None and rb is None
    half_w, half_h = max(left.shape[1], right.shape[1]), max(left.shape[0], right.shape[0])
    if abs((lb[2] - lb[0]) - (rb[2] - rb[0])) > 0.03 * half_w or abs((lb[3] - lb[1]) - (rb[3] - rb[1])) > 0.03 * half_h:
        return False
    # The comparison window is the two content boxes' common size, less a rim of MAX_SHIFT pixels: where one copy was cut a
    # few pixels wider than the other, what lies beyond the narrower one is not a difference.
    r = MAX_SHIFT
    h, w = min(lb[3] - lb[1], rb[3] - rb[1]) - 2 * r, min(lb[2] - lb[0], rb[2] - rb[0]) - 2 * r
    if h < 1 or w < 1:
        r, h, w = 0, min(lb[3] - lb[1], rb[3] - rb[1]), min(lb[2] - lb[0], rb[2] - rb[0])
    top, side = rb[1] + r, rb[0] + r
    b = _window(rm, top, side, h, w, False)
    bd = _window(_dilate(rm), top, side, h, w, False)
    ld = _dilate(lm)
    best = None
    for dy in range(-MAX_SHIFT, MAX_SHIFT + 1):
        for dx in range(-MAX_SHIFT, MAX_SHIFT + 1):
            y, x = lb[1] + r + dy, lb[0] + r + dx
            a = _window(lm, y, x, h, w, False)
            unmatched = (a & ~bd) | (b & ~_window(ld, y, x, h, w, False))
            # many shifts can match within the dilation: the exact pixels decide between them
            key = (int(unmatched.sum()), int((a ^ b).sum()))
            if best is None or key < best[0]:
                best = (key, y, x, unmatched, a)
    (n, _), y, x, unmatched, a = best
    ink = max(1, int((a | b).sum()))
    if n / ink > MAX_UNMATCHED:
        return False
    paper = np.uint8(min(255, max(0, round(bg))))
    diff = np.abs(_blur(_window(left, y, x, h, w, paper)) - _blur(_window(right, top, side, h, w, paper)))
    if float(diff.mean()) > MAX_GRAY:
        return False
    half_area = left.shape[0] * left.shape[1]
    cell_area = half_area / float(CELLS[0] * CELLS[1])
    for yy in np.array_split(np.arange(h), max(1, round(CELLS[0] * h / left.shape[0]))):
        for xx in np.array_split(np.arange(w), max(1, round(CELLS[1] * w / left.shape[1]))):
            sel = np.ix_(yy, xx)
            if unmatched[sel].sum() / cell_area > MAX_CELL_UNMATCHED or float(diff[sel].mean()) > MAX_CELL_GRAY:
                return False
    return True


def content_box(half, bg):
    """(x0, y0, x1, y1) of the content as fractions of the half; None when the art runs to the edges (not to be trimmed)."""
    h, w = half.shape
    mask = np.abs(half.astype(np.int16) - int(bg)) > INK_DIFF
    ry, rx = max(1, int(h * RING)), max(1, int(w * RING))
    ring = np.concatenate([mask[:ry].ravel(), mask[h - ry:].ravel(), mask[ry:h - ry, :rx].ravel(), mask[ry:h - ry, w - rx:].ravel()])
    if ring.mean() > RING_INK:
        return None
    box = _bbox(mask)
    if box is None:
        return (0.5, 0.5, 0.5, 0.5)     # a blank half: it does not widen the book's crop
    return (box[0] / w, box[1] / h, box[2] / w, box[3] / h)


def analyze(gray):
    """What to do with one landscape page. {"cut": True, "at": fraction, "box": box or None} or {"cut": False, "why": ...}."""
    at = find_gutter(gray)
    if at is None:
        return {"cut": False, "why": "no_gutter"}
    left, right = gray[:, :at], gray[:, at:]
    bg = background(gray)
    if not same_halves(left, right, bg):
        return {"cut": False, "why": "different"}
    return {"cut": True, "at": at / float(gray.shape[1]), "box": content_box(right, bg)}


def book_window(boxes, aspect=1.0):
    """(width, y0, y1) of the part kept of every half: one size for the whole book, so the text keeps one size. The width
    is that of the widest page's content (odd and even pages often mirror their margins, so each page places it around its
    own content); top and bottom are the same on every page, so headers and page numbers do not jump. `aspect` is half
    width / half height, so the white is as wide above and below as it is at the sides."""
    real = [b for b in boxes if b is not None and b[2] > b[0] and b[3] > b[1]]
    if not real:
        return (1.0, 0.0, 1.0)
    width = min(1.0, max(b[2] - b[0] for b in real) + 2 * PAD)
    y0 = max(0.0, min(b[1] for b in real) - PAD * aspect)
    y1 = min(1.0, max(b[3] for b in real) + PAD * aspect)
    if width > 0.97 and y1 - y0 > 0.97:
        return (1.0, 0.0, 1.0)
    return (width, y0, y1)


def region(result, window):
    """The part of the landscape page that becomes the book page: (x0, y0, x1, y1) as fractions of the whole page. The
    right half is kept (the two are the same). Full-bleed art keeps its whole half."""
    at, box = result["at"], result["box"]
    if box is None:
        return (at, 0.0, 1.0, 1.0)
    width, y0, y1 = window
    x0 = min(max(0.0, (box[0] + box[2]) / 2.0 - width / 2.0), 1.0 - width)
    return (at + x0 * (1 - at), y0, at + (x0 + width) * (1 - at), y1)

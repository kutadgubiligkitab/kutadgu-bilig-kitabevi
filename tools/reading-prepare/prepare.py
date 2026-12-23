"""PDF -> reading page images. Pure local processing: no network, no credentials.

    python3 prepare.py SOURCE.pdf OUT_DIR [--previous previous.json] [--used-ids ids.json] [--version-id UUID]

Guarantees
  * Pages are rendered from the CropBox (what a reader sees), never the MediaBox, honouring /Rotate (poppler does).
  * Output order is source order. Page n of the PDF is always `ord` n, whatever order the worker threads finish in.
  * Page identity is a property of CONTENT, not of resolution or compression: every page gets a 64-bit difference hash, and a new
    version is aligned against the previous version's hashes. Matching pages keep their previous id. Re-encoding the same pages
    (other quality, other size) therefore keeps every id; inserting or removing a page changes only that page.
  * With the splitPages option, a landscape page holding the same page twice becomes one page (split.py). One PDF page stays
    one book page, so page numbers, left-out pages and the cover choice mean the same with and without it.
  * Text clarity is checked, not assumed: each encoded image is decoded again and compared with the pixels it came from; a page
    that falls below the readability floor is re-encoded losslessly instead of being shipped blurry.
  * Nothing is reported as verified unless every output file was read back and matched its recorded size.
"""
import argparse
import concurrent.futures
import hashlib
import io
import json
import os
import re
import shutil
import subprocess
import sys

import numpy as np
from PIL import Image

import split as S

FIT_WIDTH = 1170
ZOOM_WIDTH = 1945
COVER_WIDTH = 480            # the generated cover (page 1, or the first non-blank page) is a small lossy WebP
COVER_QUALITY = 82
MAX_PAGES = 5000
MAX_WORKERS = 16
PAGE_ATTEMPTS = 3            # a transient render/encode failure is retried this many times before the preparation fails
MAX_SOURCE_BYTES = 1024 * 1024 * 1024
MAX_PAGE_PT = 14400.0          # 200 inches: anything larger is not a book page
MAX_ASPECT = 8.0
PDFTOPPM_TIMEOUT = 180

DEFAULTS = {
    "fitWidth": FIT_WIDTH,
    "zoomWidth": ZOOM_WIDTH,
    "colorQuality": 82,        # lossy WebP quality for colour pages
    "grayMode": "auto",        # "auto" (smaller of lossy-if-readable and lossless) | "lossy" | "lossless" for greyscale / bilevel pages
    "grayQuality": 75,
    "workers": 0,              # 0 = one process per CPU core (capped at MAX_WORKERS)
    # readability floor (decoded image vs the pixels it was made from)
    "minPsnr": 34.0,
    "maxInkLoss": 0.06,        # fraction of dark pixels allowed to disappear
    "blankInk": 0.0004,        # a page with a smaller fraction of dark pixels than this is blank
    "matchDistance": 6,        # max Hamming distance for "same page"
    "excludePages": None,      # PDF page numbers the owner left out of the book (before upload)
    "coverPage": None,         # PDF page number the owner chose for the cover; default: the first non-blank kept page
    "splitPages": False,       # cut landscape pages that hold the same page twice
}
SCAN_COVERAGE = 0.7          # pictures covering this much of a page make it a scan: no sharper than its own pixels


class PrepareError(Exception):
    def __init__(self, message, retryable=False):
        super().__init__(message)
        self.retryable = retryable


def run(cmd, timeout=PDFTOPPM_TIMEOUT):
    try:
        return subprocess.run(cmd, check=True, capture_output=True, timeout=timeout)
    except subprocess.TimeoutExpired:
        raise PrepareError("%s timed out after %ds" % (cmd[0], timeout), retryable=True)
    except subprocess.CalledProcessError as e:
        raise PrepareError("%s failed: %s" % (cmd[0], e.stderr.decode("utf-8", "replace")[-300:].strip()))
    except FileNotFoundError:
        raise PrepareError("%s is not installed" % cmd[0])


# ---------------------------------------------------------------------------------------------------------------------------
# Inspection
# ---------------------------------------------------------------------------------------------------------------------------
def inspect(pdf):
    size = os.path.getsize(pdf)
    if size <= 0 or size > MAX_SOURCE_BYTES:
        raise PrepareError("PDF size %d is outside the allowed range" % size)
    with open(pdf, "rb") as f:
        if f.read(5) != b"%PDF-":
            raise PrepareError("The file is not a PDF")
    proc = run(["pdfinfo", pdf])
    # A PDF whose cross-reference table had to be rebuilt can silently lose pages (truncated or damaged upload): refuse it.
    if re.search(r"xref|trailer dictionary|reconstruct", proc.stderr.decode("utf-8", "replace"), re.I):
        raise PrepareError("The PDF is damaged (its page index could not be read). Export it again and upload a fresh copy.")
    info = proc.stdout.decode("utf-8", "replace")
    if re.search(r"^Encrypted:\s+yes", info, re.M) and not re.search(r"copy:yes", info):
        raise PrepareError("The PDF is encrypted")
    m = re.search(r"^Pages:\s+(\d+)", info, re.M)
    if not m:
        raise PrepareError("Could not read the page count")
    pages = int(m.group(1))
    if pages < 1 or pages > MAX_PAGES:
        raise PrepareError("Page count %d is outside 1..%d" % (pages, MAX_PAGES))
    boxes = run(["pdfinfo", "-f", "1", "-l", str(pages), "-box", pdf]).stdout.decode("utf-8", "replace")
    sizes = {}
    for pm in re.finditer(r"^Page\s+(\d+)\s+size:\s+([\d.]+) x ([\d.]+) pts(?:.*?rotated by (\d+) degrees)?", boxes, re.M):
        sizes[int(pm.group(1))] = (float(pm.group(2)), float(pm.group(3)))
    if len(sizes) != pages:
        raise PrepareError("Could not read the size of every page (%d of %d)" % (len(sizes), pages))
    for n, (w, h) in sizes.items():
        if w < 10 or h < 10 or w > MAX_PAGE_PT or h > MAX_PAGE_PT or max(w / h, h / w) > MAX_ASPECT:
            raise PrepareError("Page %d has an unusable size %.1f x %.1f pt" % (n, w, h))
    sideways = set()
    for rm in re.finditer(r"^Page\s+(\d+)\s+rot:\s+(\d+)", boxes, re.M):
        n = int(rm.group(1))
        if int(rm.group(2)) % 180 == 90 and n in sizes:
            sizes[n] = (sizes[n][1], sizes[n][0])   # the size a reader sees
            sideways.add(n)
    listing = run(["pdfimages", "-list", pdf]).stdout.decode("utf-8", "replace")
    native = native_widths(listing, sizes)
    return {"pages": pages, "sizes": sizes, "native": native, "bytes": size, "sideways": sideways}


def native_widths(listing, sizes):
    """Per scanned page: how many pixels across the page its sharpest picture amounts to; no point rendering a zoom image
    sharper than the scan itself. A page whose pictures cover only a part of it (text with ornaments) is not listed: its
    text is drawn as sharp as asked."""
    shown = {}
    for line in listing.splitlines()[2:]:
        c = line.split()
        if len(c) < 14 or c[2] != "image":
            continue
        try:
            n, w, h, xppi, yppi = int(c[0]), int(c[3]), int(c[4]), float(c[-4]), float(c[-3])
        except ValueError:
            continue
        if n not in sizes or xppi <= 0 or yppi <= 0:
            continue
        pw, ph = sizes[n]
        area, width = shown.get(n, (0.0, 0))
        shown[n] = (area + (w / xppi * 72) * (h / yppi * 72) / (pw * ph), max(width, w, int(round(xppi * pw / 72))) if (w / xppi * 72) >= 0.25 * pw else width)
    return {n: width for n, (area, width) in shown.items() if width and area >= SCAN_COVERAGE}


# ---------------------------------------------------------------------------------------------------------------------------
# Rendering
# ---------------------------------------------------------------------------------------------------------------------------
def render(pdf, n, width_px, tmp, size_pt=None, region=None, sideways=False):
    """Renders page n from its CropBox at the requested pixel width. `region` (x0, y0, x1, y1, fractions of the page as a
    reader sees it) renders that part alone, `width_px` wide. poppler scales a page stored sideways before turning it, so
    for one (`sideways`) the width is asked for as the height, and a part of it is cut from a render of the whole."""
    base = os.path.join(tmp, "r%d" % n)
    cmd = ["pdftoppm", "-f", str(n), "-l", str(n), "-cropbox", "-png", "-singlefile"]
    cut = None
    total_w = max(width_px, int(round(width_px / (region[2] - region[0])))) if region else width_px
    if sideways:
        cmd += ["-scale-to-x", "-1", "-scale-to-y", str(total_w)]
    elif region:
        total_h = max(1, int(round(total_w * size_pt[1] / size_pt[0])))
        cmd += ["-scale-to-x", str(total_w), "-scale-to-y", str(total_h)]
    else:
        cmd += ["-scale-to-x", str(total_w), "-scale-to-y", "-1"]
    if region:
        total_h = max(1, int(round(total_w * size_pt[1] / size_pt[0])))
        x0, y0, x1, y1 = region
        left, top = int(round(x0 * total_w)), int(round(y0 * total_h))
        w = min(width_px, total_w - left)
        h = max(1, min(int(round((y1 - y0) * total_h)), total_h - top))
        if sideways:
            cut = (left, top, left + w, top + h)
        else:
            cmd += ["-x", str(left), "-y", str(top), "-W", str(w), "-H", str(h)]
    run(cmd + [pdf, base])
    with Image.open(base + ".png") as im:
        out = im.convert("RGB")
    os.remove(base + ".png")
    if cut:
        out = out.crop(cut)
    if size_pt and not region:
        # poppler rounds the height up, which leaves a 1px partly-covered row from outside the CropBox. Trim it.
        expected = max(1, round(out.size[0] * size_pt[1] / size_pt[0]))
        if 0 < out.size[1] - expected <= 2:
            out = out.crop((0, 0, out.size[0], expected))
    return out


def widths(n, info, params, region=None):
    """(fit width, zoom width) of page n, or of the part of it that `region` names."""
    native = info["native"].get(n, 0)
    if native and region:
        native = max(1, int(round(native * (region[2] - region[0]))))
    zoom_w = min(params["zoomWidth"], native) if native else params["zoomWidth"]
    return min(params["fitWidth"], zoom_w), zoom_w


def is_gray(arr, tol=10):
    return int((arr.max(axis=2).astype(np.int16) - arr.min(axis=2)).max()) <= tol or float(
        ((arr.max(axis=2).astype(np.int16) - arr.min(axis=2)) > tol).mean()) < 0.002


def ink_ratio(gray):
    return float((gray < 128).mean())


def dhash(gray_img):
    """64-bit difference hash of the page content, ignoring a 4% border (scanner edges, shadows)."""
    w, h = gray_img.size
    box = (int(w * 0.04), int(h * 0.04), int(w * 0.96), int(h * 0.96))
    small = np.asarray(gray_img.crop(box).resize((9, 8), Image.LANCZOS), dtype=np.int16)
    bits = (small[:, 1:] > small[:, :-1]).flatten()
    value = 0
    for b in bits:
        value = (value << 1) | int(b)
    return "%016x" % value


def hamming(a, b):
    return bin(int(a, 16) ^ int(b, 16)).count("1")


# ---------------------------------------------------------------------------------------------------------------------------
# Encoding with a readability check
# ---------------------------------------------------------------------------------------------------------------------------
def psnr(a, b):
    mse = float(np.mean((a.astype(np.float32) - b.astype(np.float32)) ** 2))
    return 99.0 if mse == 0 else 10.0 * np.log10(255.0 * 255.0 / mse)


def lossless(img):
    buf = io.BytesIO(); img.save(buf, "WEBP", lossless=True, quality=100, method=4)
    return buf.getvalue()


TONE_LIMIT = 32     # a page with at most this many distinct grey levels came from a bilevel / few-tone scan


def tone_count(arr):
    return int(np.count_nonzero(np.bincount(arr.ravel(), minlength=256)))


def encode(img, gray, params, tone_ref=None):
    """Returns (bytes, mode, psnr, ink_loss). Falls back to lossless when the lossy result is not readable enough.

    Measured on the 330-page reference scan (1-bit CCITT source): poppler's render at the target width has 5-7 grey levels and lossless
    WebP is both exact and 2-3x SMALLER than any lossy quality (q60 .. q92), so few-tone greyscale pages are encoded losslessly without
    even trying lossy. Lossy is only attempted for pages with many tones (photographs, halftones, JPEG covers)."""
    work = img.convert("L") if gray else img
    ref = np.asarray(work)
    if gray and (params["grayMode"] == "lossless" or (params["grayMode"] == "auto" and tone_count(ref if tone_ref is None else np.asarray(tone_ref.convert("L"))) <= TONE_LIMIT)):
        return lossless(work), "lossless", 99.0, 0.0
    ref_gray = ref if gray else np.asarray(work.convert("L"))
    q = params["grayQuality"] if gray else params["colorQuality"]
    buf = io.BytesIO(); work.save(buf, "WEBP", quality=q, method=4)
    data = buf.getvalue()
    back = Image.open(io.BytesIO(data)); back.load()
    dec = np.asarray(back.convert("L") if gray else back.convert("RGB"))
    dec_gray = dec if gray else np.asarray(back.convert("L"))
    p = psnr(ref, dec)
    ink_before, ink_after = ink_ratio(ref_gray), ink_ratio(dec_gray)
    loss = 0.0 if ink_before == 0 else max(0.0, (ink_before - ink_after) / ink_before)
    readable = p >= params["minPsnr"] and loss <= params["maxInkLoss"]
    if gray and params["grayMode"] == "auto":
        exact = lossless(work)
        if not readable or len(exact) <= len(data):
            return exact, "lossless" if readable else "lossless-fallback", 99.0, 0.0
    elif not readable:
        return lossless(work), "lossless-fallback", 99.0, 0.0
    return data, "lossy", p, loss


def cover_source_bytes(pdf, n, info, params, tmp):
    """The page image the cover is made from: the clean fit render, no watermark. Lossless PNG bytes."""
    pw, ph = info["sizes"][n]
    region = info.get("regions", {}).get(n)
    fit = render(pdf, n, widths(n, info, params, region)[0], tmp, (pw, ph), region, sideways(n, info, region))
    buf = io.BytesIO()
    fit.save(buf, "PNG")
    return buf.getvalue()


def make_cover(fit_bytes):
    """A small cover image from the fit image of a page (clean, no watermark). Returns (bytes, width, height)."""
    with Image.open(io.BytesIO(fit_bytes)) as im:
        im.load()
        src = im.convert("RGB")
    w = min(COVER_WIDTH, src.size[0])
    h = max(1, round(src.size[1] * w / src.size[0]))
    out = src.resize((w, h), Image.LANCZOS)
    buf = io.BytesIO(); out.save(buf, "WEBP", quality=COVER_QUALITY, method=4)
    return buf.getvalue(), w, h


def worker_count(params):
    """How many page processes to run: the configured number, or one per CPU core (capped)."""
    configured = int(params.get("workers") or 0)
    return max(1, min(MAX_WORKERS, configured or (os.cpu_count() or 1)))


def kept_pages(pages, exclude):
    """The PDF page numbers that make up the book, in order. Numbers outside the PDF are ignored."""
    skip = set()
    for n in exclude or []:
        if not isinstance(n, int) or isinstance(n, bool):
            raise PrepareError("The list of left-out pages is not valid")
        skip.add(n)
    keep = [n for n in range(1, pages + 1) if n not in skip]
    if not keep:
        raise PrepareError("Every page was left out of the book")
    return keep


def process_page_with_retry(pdf, n, info, params, tmp, out_dir, prefix):
    last = None
    for _ in range(PAGE_ATTEMPTS):
        try:
            return process_page(pdf, n, info, params, tmp, out_dir, prefix)
        except PrepareError:
            raise                          # a document problem is not transient: do not retry it
        except Exception as e:  # noqa: BLE001 - a transient render or encode failure, retried
            last = e
    raise last


def sideways(n, info, region):
    """Only a cut page is rendered differently for being stored sideways: other pages are prepared as they always were."""
    return bool(region) and n in info["sideways"]


def analyze_page(pdf, n, info, tmp):
    """What split.py says about landscape page n."""
    sub = os.path.join(tmp, "split%d" % n)
    os.makedirs(sub, exist_ok=True)
    img = render(pdf, n, S.ANALYSIS_WIDTH, sub, info["sizes"][n], sideways=n in info["sideways"])
    return S.analyze(np.asarray(img.convert("L")))


def plan_split(pdf, keep, info, pool, tmp, tick=None):
    """For every kept landscape page: the region of it that becomes the book page, or why it stays whole."""
    wide = [n for n in keep if info["sizes"][n][0] / info["sizes"][n][1] >= S.LANDSCAPE_RATIO]
    results = {}
    futs = {pool.submit(analyze_page, pdf, n, info, tmp): n for n in wide}
    for i, fut in enumerate(concurrent.futures.as_completed(futs), 1):
        results[futs[fut]] = fut.result()
        if tick and i % 25 == 0:
            tick()
    cut = {n: r for n, r in results.items() if r["cut"]}
    aspects = sorted((1 - r["at"]) * info["sizes"][n][0] / info["sizes"][n][1] for n, r in cut.items())
    window = S.book_window([r["box"] for r in cut.values()], aspects[len(aspects) // 2] if aspects else 1.0)
    return {n: S.region(r, window) for n, r in cut.items()}, sorted(n for n, r in results.items() if not r["cut"])


def process_page(pdf, n, info, params, tmp, out_dir, prefix):
    pw, ph = info["sizes"][n]
    region = info.get("regions", {}).get(n)
    fit_w, zoom_w = widths(n, info, params, region)
    big = render(pdf, n, max(zoom_w, fit_w), tmp, (pw, ph), region, sideways(n, info, region))
    arr = np.asarray(big)
    gray = is_gray(arr)
    gimg = big.convert("L")
    ink = ink_ratio(np.asarray(gimg))
    blank = bool(ink < params["blankInk"] and gray)
    fp = dhash(gimg)
    # The fit image is rendered by poppler at the fit width, NOT resampled from the zoom image: a Lanczos downscale of a 1-bit scan
    # produces 256 grey levels with ringing that compresses ~3.8x worse (measured) than poppler's own 5-7 level reduction.
    fit = big if big.size[0] == fit_w else render(pdf, n, fit_w, tmp, (pw, ph), region, sideways(n, info, region))
    entry = {"ord": n, "blank": blank, "fp": fp, "ink": round(ink, 6), "gray": gray, "_files": {}}
    for variant, im in (("fit", fit),) + ((("zoom", big),) if (zoom_w > fit_w * 1.15 and not blank) else ()):
        # Page images carry no watermark or overlay: what is encoded is exactly the render of the page.
        data, mode, p, loss = encode(im, gray, params, tone_ref=im)
        entry[variant] = {"w": im.size[0], "h": im.size[1], "bytes": len(data), "mode": mode, "psnr": round(p, 2), "inkLoss": round(loss, 4)}
        entry["_files"][variant] = data
    return entry


# ---------------------------------------------------------------------------------------------------------------------------
# Stable page identity
# ---------------------------------------------------------------------------------------------------------------------------
def align(previous, current_fps, max_dist):
    """Order-preserving alignment (LCS) of previous pages to current pages by fingerprint distance.
    Returns {current_index: previous_id}. Pages that merely look similar but are out of order are never matched."""
    n, m = len(previous), len(current_fps)
    if n == 0 or m == 0:
        return {}
    INF = 10 ** 9
    best = [[0] * (m + 1) for _ in range(n + 1)]
    for i in range(1, n + 1):
        for j in range(1, m + 1):
            d = hamming(previous[i - 1]["fp"], current_fps[j - 1])
            score = best[i - 1][j - 1] + (1 if d <= max_dist else -INF)
            best[i][j] = max(best[i - 1][j], best[i][j - 1], score)
    out, i, j = {}, n, m
    while i > 0 and j > 0:
        d = hamming(previous[i - 1]["fp"], current_fps[j - 1])
        if d <= max_dist and best[i][j] == best[i - 1][j - 1] + 1:
            out[j - 1] = previous[i - 1]["id"]
            i -= 1; j -= 1
        elif best[i - 1][j] >= best[i][j - 1]:
            i -= 1
        else:
            j -= 1
    return out


def assign_ids(entries, previous, used_ids, max_dist):
    matched = align(previous, [e["fp"] for e in entries], max_dist)
    taken = set(matched.values())
    used = set(used_ids) | taken
    ids = []
    for idx, e in enumerate(entries):
        if idx in matched:
            ids.append(matched[idx]); continue
        base = "p%04d" % e["ord"]; cand, k = base, 0
        while cand in used:
            k += 1; cand = "%s-%s" % (base, chr(ord("a") + k - 1) if k <= 26 else str(k))
        used.add(cand); ids.append(cand)
    return ids, len(matched)


# ---------------------------------------------------------------------------------------------------------------------------
PROGRESS_EVERY = 5   # pages between two reports to the owner's screen


def prepare(pdf, out_dir, previous=None, used_ids=None, version_id="local", params=None, progress=None, key_namespace=""):
    params = dict(DEFAULTS, **(params or {}))
    info = inspect(pdf)
    os.makedirs(out_dir, exist_ok=True)
    tmp = os.path.join(out_dir, ".tmp"); os.makedirs(tmp, exist_ok=True)
    keep = kept_pages(info["pages"], params.get("excludePages"))
    total = len(keep)
    entries = [None] * total
    done = 0
    try:
        with concurrent.futures.ProcessPoolExecutor(max_workers=worker_count(params)) as pool:
            review = []
            if params.get("splitPages"):
                # progress(0, total) keeps the owner able to cancel while the double pages are looked at
                info["regions"], review = plan_split(pdf, keep, info, pool, tmp, (lambda: progress(0, total)) if progress else None)
            futs = {pool.submit(process_page_with_retry, pdf, n, info, params, tmp, out_dir, ""): i for i, n in enumerate(keep)}
            try:
                for fut in concurrent.futures.as_completed(futs):
                    i = futs[fut]
                    entries[i] = fut.result()      # a page that still fails after its retries fails the whole preparation: no silent holes
                    entries[i]["ord"] = i + 1      # the book numbers its own pages 1..n; "src" keeps the PDF page number
                    entries[i]["src"] = keep[i]
                    done += 1
                    if progress and (done % PROGRESS_EVERY == 0 or done == total):
                        progress(done, total)      # may raise to stop a cancelled book
            except BaseException:
                pool.shutdown(wait=True, cancel_futures=True)   # the pages not started yet are not rendered for nothing
                raise
        # The cover (the chosen page, else the first non-blank kept page, else the first kept page) is made from the clean fit render
        # (no watermark). Every prepared book has one: a book without a cover cannot be published, and its PDF is already deleted by then.
        source = next((e for e in entries if e["src"] == params.get("coverPage")), None) or next((e for e in entries if not e["blank"]), entries[0])
        cover_png = cover_source_bytes(pdf, source["src"], info, params, tmp)
    finally:
        shutil.rmtree(tmp, ignore_errors=True)
    ids, matched = assign_ids(entries, previous or [], used_ids or [], params["matchDistance"])
    # Each job attempt writes under its own namespace (reading-pages/<version>/a<attempt>/): a runner that outlived its lease can then only
    # ever delete or overwrite its OWN objects, never those of the attempt that replaced it.
    prefix = "reading-pages/%s/%s" % (version_id, (key_namespace.strip("/") + "/") if key_namespace else "")
    pages = []
    for e, pid in zip(entries, ids):
        page = {"id": pid, "ord": e["ord"], "blank": e["blank"], "fp": e["fp"], "gray": e["gray"], "ink": e["ink"]}
        for variant in ("fit", "zoom"):
            if variant in e:
                key = "%s%s.%s.webp" % (prefix, pid, variant)
                local = os.path.join(out_dir, key)
                os.makedirs(os.path.dirname(local), exist_ok=True)
                with open(local, "wb") as f:
                    f.write(e["_files"][variant])
                page[variant] = {"key": key, "w": e[variant]["w"], "h": e[variant]["h"], "bytes": e[variant]["bytes"], "mode": e[variant]["mode"],
                                 "psnr": e[variant]["psnr"], "inkLoss": e[variant]["inkLoss"]}
        pages.append(page)
    data, cw, ch = make_cover(cover_png)
    cover_key = prefix + "cover.webp"
    local = os.path.join(out_dir, cover_key)
    os.makedirs(os.path.dirname(local), exist_ok=True)
    with open(local, "wb") as f:
        f.write(data)
    cover = {"key": cover_key, "w": cw, "h": ch, "bytes": len(data)}
    problems = verify(out_dir, pages, cover)
    modes = {}
    for p in pages:
        for v in ("fit", "zoom"):
            if v in p:
                modes[p[v]["mode"]] = modes.get(p[v]["mode"], 0) + 1
    fit_total = sum(p["fit"]["bytes"] for p in pages)
    zoom_total = sum(p["zoom"]["bytes"] for p in pages if "zoom" in p)
    psnrs = [p[v]["psnr"] for p in pages for v in ("fit", "zoom") if v in p and p[v]["mode"] == "lossy"]
    report = {
        "verified": not problems, "problems": problems[:20], "sourceBytes": info["bytes"], "pages": total,
        "pdfPages": info["pages"], "excludedPages": info["pages"] - total,
        "blankPages": sum(1 for p in pages if p["blank"]), "matchedPreviousIds": matched,
        "fitBytes": fit_total, "zoomBytes": zoom_total, "totalBytes": fit_total + zoom_total,
        "coverBytes": cover["bytes"] if cover else 0,
        "encodeModes": modes, "minLossyPsnr": min(psnrs) if psnrs else None,
        "maxInkLoss": max([p[v]["inkLoss"] for p in pages for v in ("fit", "zoom") if v in p] or [0]),
        "params": {k: params[k] for k in ("fitWidth", "zoomWidth", "colorQuality", "grayMode", "grayQuality", "minPsnr", "maxInkLoss", "blankInk", "splitPages")},
    }
    if params.get("splitPages"):
        book_page = {n: i + 1 for i, n in enumerate(keep)}
        report["split"] = {"cut": len(info["regions"]), "uncut": len(review), "review": [book_page[n] for n in review][:200]}
    result = {"sourcePages": total, "sourceSha256": sha256_file(pdf), "report": report, "cover": cover, "pages": [
        {k: v for k, v in p.items() if k in ("id", "ord", "blank", "fp", "fit", "zoom")} for p in pages]}
    for p in result["pages"]:
        for v in ("fit", "zoom"):
            if v in p:
                p[v] = {k: p[v][k] for k in ("key", "w", "h", "bytes")}
    return result


def verify(out_dir, pages, cover=None):
    """Reads every output file back: it must exist, match its recorded size and decode to its recorded dimensions."""
    problems = []
    descs = [p[v] for p in pages for v in ("fit", "zoom") if v in p]
    if cover is not None:
        descs.append(cover)
    for d in descs:
        path = os.path.join(out_dir, d["key"])
        try:
            if os.path.getsize(path) != d["bytes"]:
                problems.append("%s: size differs" % d["key"]); continue
            with Image.open(path) as im:
                im.load()
                if im.size != (d["w"], d["h"]):
                    problems.append("%s: dimensions differ" % d["key"])
        except Exception as e:  # noqa: BLE001 - any read failure means unverified
            problems.append("%s: %s" % (d["key"], e))
    return problems


def sha256_file(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument("pdf"); ap.add_argument("out")
    ap.add_argument("--previous"); ap.add_argument("--used-ids"); ap.add_argument("--version-id", default="local")
    ap.add_argument("--params", help="JSON overrides")
    a = ap.parse_args(argv)
    prev = json.load(open(a.previous)) if a.previous else []
    used = json.load(open(a.used_ids)) if a.used_ids else []
    try:
        res = prepare(a.pdf, a.out, prev, used, a.version_id, json.loads(a.params) if a.params else None,
                      progress=lambda d, t: print("prepared %d/%d" % (d, t), file=sys.stderr))
    except PrepareError as e:
        print("ERROR: %s" % e, file=sys.stderr); return 2
    with open(os.path.join(a.out, "result.json"), "w") as f:
        json.dump(res, f)
    print(json.dumps(res["report"], indent=1))
    return 0 if res["report"]["verified"] else 3


if __name__ == "__main__":
    sys.exit(main())

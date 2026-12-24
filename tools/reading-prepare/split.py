"""Double pages: a landscape PDF page made for printing that holds two A5 pages side by side.

One fixed rule, chosen by the owner: every landscape page (as a reader sees it, after its rotation) is cut exactly in the
middle and its LEFT half becomes the book page. Nothing is compared, trimmed, shifted or stretched. The half is shown as an
A5 page; a half of another shape gets white strips, never a crop. The admin page does the same in the browser for its
preview (admin-reading-split.js): change both together.
"""
LEFT_HALF = (0.0, 0.0, 0.5, 1.0)    # x0, y0, x1, y1 as fractions of the page
A5 = 148.0 / 210.0                  # width / height
TOLERANCE = 0.01                    # a half this close to A5 (an A4 sheet: 0.3% off) is left exactly as it is
# A sheet with two book pages side by side is clearly wider than it is tall (two A5 pages: 1.41). A square page of a
# children's book, also one scanned a little wider than tall, is one page and is never cut.
DOUBLE_RATIO = 1.1


def is_landscape(width, height):
    return width > height * DOUBLE_RATIO


def a5_page(width, height):
    """(width, height) of the page a kept half of this size is placed on: the half itself when it is A5 already, else the
    half with white added above and below (too wide) or at the sides (too narrow)."""
    ratio = width / float(height)
    if abs(ratio / A5 - 1) <= TOLERANCE:
        return width, height
    return (width, width / A5) if ratio > A5 else (height * A5, height)

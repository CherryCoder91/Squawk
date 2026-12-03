"""Builds Squawk's mascot, favicon and PWA icons from branding/source/cockatoo-mascot.jpg.

The white background is removed with a flood fill from the image border (so white areas inside
the outline, like the speech bubble, stay opaque) and edge pixels are de-matted for clean
anti-aliasing on dark backgrounds. Usage: python branding/tools/make-mascot-assets.py
"""
from collections import deque
from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parents[2]
SRC = ROOT / "branding" / "source" / "cockatoo-mascot.jpg"
PUBLIC = ROOT / "public"

BG_MIN = 232  # min(r, g, b) at or above this counts as background white
EDGE_LO = 170  # edge pixels fade from opaque (<= this) to transparent (>= BG_MIN)


def remove_background(im: Image.Image) -> Image.Image:
    im = im.convert("RGBA")
    w, h = im.size
    px = im.load()
    bg = bytearray(w * h)
    q = deque()
    for x in range(w):
        q.extend([(x, 0), (x, h - 1)])
    for y in range(h):
        q.extend([(0, y), (w - 1, y)])
    while q:
        x, y = q.popleft()
        i = y * w + x
        if bg[i] or min(px[x, y][:3]) < BG_MIN:
            continue
        bg[i] = 1
        for nx, ny in ((x + 1, y), (x - 1, y), (x, y + 1), (x, y - 1)):
            if 0 <= nx < w and 0 <= ny < h and not bg[ny * w + nx]:
                q.append((nx, ny))

    out = Image.new("RGBA", (w, h))
    opx = out.load()
    for y in range(h):
        for x in range(w):
            r, g, b, _ = px[x, y]
            if bg[y * w + x]:
                opx[x, y] = (255, 255, 255, 0)
                continue
            near_bg = any(
                0 <= x + dx < w and 0 <= y + dy < h and bg[(y + dy) * w + x + dx]
                for dx in (-2, -1, 0, 1, 2)
                for dy in (-2, -1, 0, 1, 2)
            )
            m = min(r, g, b)
            if near_bg and m > EDGE_LO:
                a = max(0.0, min(1.0, (BG_MIN + 10 - m) / (BG_MIN + 10 - EDGE_LO)))
                if a <= 0.02:
                    opx[x, y] = (255, 255, 255, 0)
                    continue
                # Un-blend from white so edges don't leave a light halo.
                de = lambda c: max(0, min(255, round((c - 255 * (1 - a)) / a)))
                opx[x, y] = (de(r), de(g), de(b), round(a * 255))
            else:
                opx[x, y] = (r, g, b, 255)
    return out


def square(im: Image.Image, pad: float) -> Image.Image:
    box = im.getbbox()
    crop = im.crop(box)
    side = round(max(crop.size) * (1 + pad))
    canvas = Image.new("RGBA", (side, side), (255, 255, 255, 0))
    canvas.paste(crop, ((side - crop.width) // 2, (side - crop.height) // 2), crop)
    return canvas


def main() -> None:
    art = remove_background(Image.open(SRC))
    full = square(art, 0.04)
    full.resize((512, 512), Image.LANCZOS).save(PUBLIC / "squawk-mascot.png", optimize=True)
    for size in (192, 512):
        full.resize((size, size), Image.LANCZOS).save(PUBLIC / f"icon-{size}.png", optimize=True)

    # Head and crest read better than the full bird at favicon sizes.
    head = square(art.crop((190, 40, 580, 420)), 0.02)
    head.resize((256, 256), Image.LANCZOS).save(PUBLIC / "squawk-head.png", optimize=True)
    for size in (32, 64, 180):
        head.resize((size, size), Image.LANCZOS).save(PUBLIC / f"favicon-{size}.png", optimize=True)
    print("assets written to", PUBLIC)


if __name__ == "__main__":
    main()

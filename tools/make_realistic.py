"""
Generate the "realistic" test set: phone-style images that reproduce the
conditions found in real-phone testing, which the first synthetic set missed.

  - Small print: a best-before date is about 3 mm tall. Its size in pixels is
    set from the camera distance (close / mid / far), not drawn large.
  - Real capture sizes: live camera frames (1080x1920 portrait) and phone
    photos (3024x4032, 12 MP).
  - Clutter: other packs with text around the item, some cut off by the frame
    edges (these produce stray OCR "words" at the edges).
  - Uneven light and a soft shadow, slight defocus, sensor noise, a small tilt.

Usage:  python3 tools/make_realistic.py      (writes harness/testset-real/)
"""
import json
import math
import os
import random
import sys

import cv2
import numpy as np
from PIL import Image, ImageDraw

sys.path.insert(0, os.path.dirname(__file__))
from make_testset import DATE_LABELS, SIGNS, draw_label, draw_sign, font  # noqa: E402

OUT = os.path.join(os.path.dirname(__file__), '..', 'harness', 'testset-real')
WORDS = ('ORGANIC FRESH BRITISH VALUE PACK SERVES PER 100g ENERGY FAT SUGARS SALT PROTEIN '
         'INGREDIENTS WHEAT FLOUR WATER YEAST STORE COOL DRY PLACE RECYCLE LID TRAY CARTON '
         'SUITABLE FOR VEGETARIANS MICROWAVE OVEN GAS MARK NET WEIGHT ALLERGY ADVICE MILK '
         'SOYA FAMILY SIZE NEW RECIPE GLUTEN FREE HIGH FIBRE LOW FAT').split()
INKS = [(20, 20, 20), (180, 20, 30), (20, 60, 140), (240, 240, 240), (30, 110, 50)]
PACKS = [(230, 225, 210), (180, 40, 40), (40, 80, 150), (245, 200, 60), (70, 140, 80), (240, 240, 235)]

# Camera distance -> height of the date's capital letters, in pixels.
CAMERA = {'w': 1080, 'h': 1920, 'cap': {'close': 26, 'mid': 17, 'far': 11}}
PHOTO = {'w': 3024, 'h': 4032, 'cap': {'mid': 40}}


def counter(w, h, rng, sign=False):
    colours = [(160, 90, 70), (200, 195, 185), (150, 150, 150), (110, 120, 105)] if sign else \
        [(175, 165, 150), (120, 100, 85), (205, 205, 200), (95, 95, 100)]
    base = np.array(rng.choice(colours), np.float32)
    g = np.random.default_rng(rng.randint(0, 9999))
    speck = cv2.GaussianBlur(g.normal(0, 1, (h // 4, w // 4)).astype(np.float32), (0, 0), 2)
    speck = cv2.resize(speck, (w, h)) * 10
    return np.clip(base[None, None, :] + speck[..., None], 0, 255)


def clutter_pack(rng, scale):
    """A piece of other packaging covered in text and a barcode."""
    w, h = int(rng.randint(500, 900) * scale), int(rng.randint(400, 800) * scale)
    bg = rng.choice(PACKS)
    ink = rng.choice([c for c in INKS if sum(c) < 600 or sum(bg) < 400])
    img = Image.new('RGBA', (w, h), bg + (255,))
    d = ImageDraw.Draw(img)
    y = int(20 * scale)
    while y < h - 40 * scale:
        size = int(rng.choice([18, 22, 28, 40, 60]) * scale)
        line = ' '.join(rng.choice(WORDS) for _ in range(rng.randint(1, 5)))
        d.text((int(20 * scale), y), line, font=font(rng.choice(['sans', 'fira', 'inter', 'free']), max(8, size)), fill=ink)
        y += int(size * 1.4)
    if rng.random() < 0.6:  # barcode
        bx, by = int(w * 0.55), int(h * 0.7)
        x = bx
        while x < min(w - 10, bx + 220 * scale):
            bw = rng.choice([1, 2, 3]) * max(1, int(scale))
            d.rectangle([x, by, x + bw, by + int(90 * scale)], fill=(0, 0, 0))
            x += bw + rng.choice([1, 2, 3]) * max(1, int(scale))
    return img


def paste(canvas, item, cx, cy, angle, rng):
    """Paste an RGBA item rotated by `angle` degrees with its centre at (cx, cy)."""
    it = np.array(item).astype(np.float32)
    h, w = it.shape[:2]
    M = cv2.getRotationMatrix2D((w / 2, h / 2), angle, 1.0)
    cos, sin = abs(M[0, 0]), abs(M[0, 1])
    nw, nh = int(h * sin + w * cos), int(h * cos + w * sin)
    M[0, 2] += nw / 2 - w / 2
    M[1, 2] += nh / 2 - h / 2
    rot = cv2.warpAffine(it, M, (nw, nh), flags=cv2.INTER_AREA, borderValue=(0, 0, 0, 0))
    x0, y0 = int(cx - nw / 2), int(cy - nh / 2)
    H, W = canvas.shape[:2]
    sx0, sy0 = max(0, -x0), max(0, -y0)
    dx0, dy0 = max(0, x0), max(0, y0)
    dx1, dy1 = min(W, x0 + nw), min(H, y0 + nh)
    if dx1 <= dx0 or dy1 <= dy0:
        return M, (x0, y0)
    region = rot[sy0:sy0 + dy1 - dy0, sx0:sx0 + dx1 - dx0]
    a = region[..., 3:4] / 255
    sh = cv2.GaussianBlur(a[..., 0], (0, 0), 6)[..., None]
    canvas[dy0:dy1, dx0:dx1] *= (1 - 0.25 * sh)
    canvas[dy0:dy1, dx0:dx1] = canvas[dy0:dy1, dx0:dx1] * (1 - a) + region[..., :3] * a
    return M, (x0, y0)


def finish(canvas, rng, w, h):
    """Uneven light, a soft shadow, slight defocus and sensor noise."""
    g = np.random.default_rng(rng.randint(0, 9999))
    yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
    ang = rng.uniform(0, 2 * math.pi)
    grad = (xx / w - 0.5) * math.cos(ang) + (yy / h - 0.5) * math.sin(ang)
    light = 0.88 + 0.25 * grad
    sx, sy = rng.uniform(0.2, 0.8) * w, rng.uniform(0.2, 0.8) * h
    shadow = 1 - 0.28 * np.exp(-(((xx - sx) / (0.3 * w)) ** 2 + ((yy - sy) / (0.22 * h)) ** 2))
    out = canvas * (light * shadow)[..., None]
    out = cv2.GaussianBlur(out, (0, 0), 0.55 * w / 1080)
    out = out + g.normal(0, 4, out.shape)
    return np.clip(out, 0, 255).astype(np.uint8)


def scene(item, key_box, cap_now, cap_target, cfg, rng, sign=False):
    w, h = cfg['w'], cfg['h']
    scale = cap_target / cap_now
    item = item.resize((max(1, int(item.width * scale)), max(1, int(item.height * scale))), Image.LANCZOS)
    canvas = counter(w, h, rng, sign)
    unit = w / 1080
    # Clutter: other packs (or, for signs, posters on a wall) around the
    # edges, often cut off by the frame.
    for _ in range(rng.randint(1, 2) if sign else rng.randint(3, 5)):
        pack = clutter_pack(rng, unit * rng.uniform(0.7, 1.2) * (0.7 if sign else 1))
        edge = rng.choice(['l', 'r', 't', 'b'])
        cx = {'l': 0.02, 'r': 0.98}.get(edge, rng.uniform(0.1, 0.9)) * w
        cy = {'t': 0.02, 'b': 0.98}.get(edge, rng.uniform(0.1, 0.9)) * h
        paste(canvas, pack, cx, cy, rng.uniform(-5, 5) if sign else rng.uniform(-25, 25), rng)
    # The item the user is pointing at: roughly centred, slightly off and tilted.
    cx = w / 2 + rng.uniform(-0.1, 0.1) * w
    cy = h / 2 + rng.uniform(-0.08, 0.08) * h
    paste(canvas, item, cx, cy, rng.uniform(-6, 6), rng)
    return finish(canvas, rng, w, h)


def main():
    os.makedirs(OUT, exist_ok=True)
    manifest = []
    for i, (product, lines, date_line, iso, style) in enumerate(DATE_LABELS):
        item, box = draw_label(product, lines, date_line, style)
        cap_now = (box[3] - box[1]) - 12
        for kind, cfg in (('camera', CAMERA), ('photo', PHOTO)):
            for dist, cap in cfg['cap'].items():
                rng = random.Random(f'{i}{kind}{dist}')
                img = scene(item, box, cap_now, cap, cfg, rng)
                name = f'real-date-{i:02d}-{kind}-{dist}.jpg'
                Image.fromarray(img).save(os.path.join(OUT, name), quality=82 if kind == 'camera' else 78)
                manifest.append(dict(file=name, task='date', question='What is the best-before date?',
                                     condition=f'{kind} {dist}', level=0, setting=cap,
                                     capture=kind, expected={'iso': iso, 'printed': date_line}))
    for i, (text, sub, style) in enumerate(SIGNS[:4]):
        item, box = draw_sign(text, sub, style)
        cap_now = (box[3] - box[1]) - 12
        for dist, cap in (('mid', 60), ('far', 30)):
            rng = random.Random(f's{i}{dist}')
            img = scene(item, box, cap_now, cap, CAMERA, rng, sign=True)
            name = f'real-sign-{i:02d}-camera-{dist}.jpg'
            Image.fromarray(img).save(os.path.join(OUT, name), quality=82)
            manifest.append(dict(file=name, task='sign', question='What does this sign say?',
                                 condition=f'camera {dist}', level=0, setting=cap, capture='camera',
                                 expected={'text': text}))
    with open(os.path.join(OUT, 'manifest.json'), 'w') as fh:
        json.dump({'generated_by': 'tools/make_realistic.py', 'items': manifest}, fh, indent=1)
    print(f'{len(manifest)} images written to {os.path.abspath(OUT)}')


if __name__ == '__main__':
    main()

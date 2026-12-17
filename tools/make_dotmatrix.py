"""
Generate the dot-matrix test set: dates printed by the small inkjet coders
used on food packs, where each character is a grid of separate dots
(5 x 7 dots). Phone testing showed these are the dates the app missed most.

Each image is a phone-style scene (same clutter, light, blur and noise as the
realistic set) with a pack whose date is printed in dots. Some packs print the
label ("BEST BEFORE") in normal type and only the date in dots; some print
both in dots. Some also carry a sell-by or production date, which must not be
given as the answer.

Usage:  python3 tools/make_dotmatrix.py      (writes harness/testset-dot/)
"""
import json
import os
import random
import sys

import numpy as np
from PIL import Image, ImageDraw, ImageFilter

sys.path.insert(0, os.path.dirname(__file__))
from make_realistic import CAMERA, PHOTO, scene  # noqa: E402
from make_testset import font  # noqa: E402

OUT = os.path.join(os.path.dirname(__file__), '..', 'harness', 'testset-dot')

# Classic 5 x 7 dot-matrix character shapes.
GLYPHS = {
    '0': '01110 10001 10011 10101 11001 10001 01110', '1': '00100 01100 00100 00100 00100 00100 01110',
    '2': '01110 10001 00001 00010 00100 01000 11111', '3': '11111 00010 00100 00010 00001 10001 01110',
    '4': '00010 00110 01010 10010 11111 00010 00010', '5': '11111 10000 11110 00001 00001 10001 01110',
    '6': '00110 01000 10000 11110 10001 10001 01110', '7': '11111 00001 00010 00100 01000 01000 01000',
    '8': '01110 10001 10001 01110 10001 10001 01110', '9': '01110 10001 10001 01111 00001 00010 01100',
    'A': '01110 10001 10001 10001 11111 10001 10001', 'B': '11110 10001 10001 11110 10001 10001 11110',
    'C': '01110 10001 10000 10000 10000 10001 01110', 'D': '11100 10010 10001 10001 10001 10010 11100',
    'E': '11111 10000 10000 11110 10000 10000 11111', 'F': '11111 10000 10000 11110 10000 10000 10000',
    'G': '01110 10001 10000 10111 10001 10001 01111', 'H': '10001 10001 10001 11111 10001 10001 10001',
    'I': '01110 00100 00100 00100 00100 00100 01110', 'J': '00111 00010 00010 00010 00010 10010 01100',
    'K': '10001 10010 10100 11000 10100 10010 10001', 'L': '10000 10000 10000 10000 10000 10000 11111',
    'M': '10001 11011 10101 10101 10001 10001 10001', 'N': '10001 10001 11001 10101 10011 10001 10001',
    'O': '01110 10001 10001 10001 10001 10001 01110', 'P': '11110 10001 10001 11110 10000 10000 10000',
    'R': '11110 10001 10001 11110 10100 10010 10001', 'S': '01111 10000 10000 01110 00001 00001 11110',
    'T': '11111 00100 00100 00100 00100 00100 00100', 'U': '10001 10001 10001 10001 10001 10001 01110',
    'V': '10001 10001 10001 10001 10001 01010 00100', 'W': '10001 10001 10001 10101 10101 10101 01010',
    'X': '10001 10001 01010 00100 01010 10001 10001', 'Y': '10001 10001 10001 01010 00100 00100 00100',
    '/': '00000 00001 00010 00100 01000 10000 00000', '.': '00000 00000 00000 00000 00000 01100 01100',
    '-': '00000 00000 00000 11111 00000 00000 00000', ':': '00000 01100 01100 00000 01100 01100 00000',
    ' ': '00000 00000 00000 00000 00000 00000 00000',
}

PITCH = 9  # pixels between dot centres when drawn; the scene rescales it

# product, printed lines, printed label (normal type, or None), dot-printed lines,
# expected ISO date (None: no use-by or best-before date is on the pack), pack style
ITEMS = [
    ('YOGURT', ['500g'], 'BEST BEFORE', ['12/06/27  L2'], '2027-06-12', dict(panel=(250, 250, 248), ink=(25, 25, 30))),
    ('ORANGE JUICE', ['1 LITRE'], None, ['BB 18SEP27'], '2027-09-18', dict(panel=(255, 248, 225), ink=(30, 30, 35))),
    ('CHICKEN', ['300g'], None, ['USE BY', '03 JAN 2027'], '2027-01-03', dict(panel=(245, 245, 245), ink=(20, 30, 70))),
    ('PORRIDGE', ['1kg'], None, ['BEST BEFORE END', 'JUN 2027'], '2027-06', dict(panel=(240, 228, 200), ink=(30, 25, 20))),
    ('TOMATOES', ['400g'], None, ['EXP 2027.08.30'], '2027-08-30', dict(panel=(250, 250, 250), ink=(20, 20, 20))),
    ('CEREAL', ['375g'], 'BEST BEFORE', ['27.11.26  14:05'], '2026-11-27', dict(panel=(255, 255, 255), ink=(35, 35, 40))),
    ('CHEDDAR', ['400g'], None, ['SELL BY 10 JAN', 'USE BY 12 JAN 2027'], '2027-01-12', dict(panel=(250, 250, 240), ink=(20, 20, 20))),
    ('RICE', ['1kg'], None, ['PROD 01/12/26', 'EXP 01/12/27'], '2027-12-01', dict(panel=(245, 245, 240), ink=(25, 25, 25))),
    ('MILK', ['2 PINTS'], None, ['BEST BEFORE', '09-10-2027'], '2027-10-09', dict(panel=(250, 252, 255), ink=(20, 40, 90))),
    ('BREAD', ['800g'], None, ['DISPLAY UNTIL 05 FEB 2027'], None, dict(panel=(250, 245, 235), ink=(25, 25, 25))),
]


def dot_text(lines, ink, rng):
    """Draw lines of dot-matrix print. Returns an RGBA image and the dot cap height."""
    cols = max(len(s) for s in lines) * 6
    rows = len(lines) * 10
    w, h = cols * PITCH + PITCH * 2, rows * PITCH + PITCH
    img = Image.new('RGBA', (w, h), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    r = PITCH * rng.uniform(0.34, 0.42)
    for li, s in enumerate(lines):
        for ci, ch in enumerate(s):
            for ry, bits in enumerate(GLYPHS[ch].split()):
                for rx, b in enumerate(bits):
                    if b != '1' or rng.random() < 0.03:  # inkjets miss the odd dot
                        continue
                    cx = PITCH + (ci * 6 + rx) * PITCH + rng.gauss(0, 0.07 * PITCH)
                    cy = PITCH + (li * 10 + ry) * PITCH + rng.gauss(0, 0.07 * PITCH)
                    rr = r * rng.uniform(0.85, 1.1)
                    a = int(255 * rng.uniform(0.75, 1))
                    d.ellipse([cx - rr, cy - rr, cx + rr, cy + rr], fill=ink + (a,))
    return img.filter(ImageFilter.GaussianBlur(0.6)), 6 * PITCH + 2 * r


def pack(product, printed, label, dots, style, rng):
    dimg, cap = dot_text(dots, style['ink'], rng)
    w = max(640, dimg.width + 120)
    h = 260 + dimg.height + (70 if label else 0)
    img = Image.new('RGBA', (w, h), style['panel'] + (255,))
    d = ImageDraw.Draw(img)
    d.text((50, 40), product, font=font('sans', 56), fill=(150, 30, 40))
    y = 120
    for line in printed:
        d.text((50, y), line, font=font('sans', 30), fill=(60, 60, 60))
        y += 44
    y += 20
    if label:  # pre-printed label in normal type, date added by the coder
        d.text((60, y), label, font=font('sans', 40), fill=(40, 40, 40))
        y += 64
    img.alpha_composite(dimg, (60, y))
    return img, cap


def main():
    os.makedirs(OUT, exist_ok=True)
    manifest = []
    for i, (product, printed, label, dots, iso, style) in enumerate(ITEMS):
        for kind, cfg, dist in (('camera', CAMERA, 'close'), ('camera', CAMERA, 'mid'), ('photo', PHOTO, 'mid')):
            rng = random.Random(f'dot{i}{kind}{dist}')
            item, cap_now = pack(product, printed, label, dots, style, rng)
            cap = cfg['cap'][dist] * 1.15  # coder dates are a little larger than small print
            img = scene(item, None, cap_now, cap, cfg, rng)
            name = f'dot-date-{i:02d}-{kind}-{dist}.jpg'
            Image.fromarray(img).save(os.path.join(OUT, name), quality=82 if kind == 'camera' else 78)
            manifest.append(dict(file=name, task='date', question='What is the best-before date?',
                                 condition=f'{kind} {dist}', level=0, setting=round(cap), capture=kind,
                                 expected={'iso': iso, 'printed': ' / '.join(([label] if label else []) + dots)}))
    with open(os.path.join(OUT, 'manifest.json'), 'w') as fh:
        json.dump({'generated_by': 'tools/make_dotmatrix.py', 'items': manifest}, fh, indent=1)
    print(f'{len(manifest)} images written to {os.path.abspath(OUT)}')


if __name__ == '__main__':
    main()

"""
Generate the synthetic feasibility test set for the Visual Assistant harness.

Each test item (a food label, a sign, or a coloured T-shirt) is drawn once in
clear conditions, then degraded one condition at a time at increasing strength:

  blur     - camera shake / out of focus
  dark     - poor lighting (with sensor noise)
  glare    - reflection on shiny packaging
  angle    - item tilted away from the camera
  cropped  - part of the text outside the frame

This mirrors the "planned feasibility tests" on slide 5 of the 001 pitch, and
changes one variable at a time so failures can be attributed to a cause.
Synthetic images are not real packaging: see README "Limitations".

Usage:  python3 tools/make_testset.py            (writes harness/testset/)
Needs:  pip install pillow opencv-python numpy
"""
import json
import os
import random
import zlib

import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageFont

OUT = os.path.join(os.path.dirname(__file__), '..', 'harness', 'testset')
W, H = 1280, 960
RNG = random.Random(42)  # fixed seed: the test set is reproducible

FONTS = {
    'sans': '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf',
    'mono': '/usr/share/fonts/truetype/dejavu/DejaVuSansMono-Bold.ttf',
    'fira': '/usr/share/fonts/truetype/google-fonts/ofl/firasans/FiraSans-Bold.ttf',
    'inter': '/usr/share/fonts/opentype/inter/Inter-Bold.otf',
    'anton': '/usr/share/fonts/truetype/google-fonts/ofl/anton/Anton-Regular.ttf',
    'free': '/usr/share/fonts/truetype/freefont/FreeSansBold.ttf',
}
LEVELS = {
    'blur': [2.5, 5, 9],          # Gaussian sigma in pixels
    'dark': [0.4, 0.2, 0.08],     # brightness multiplier
    'glare': [0.55, 0.8, 1.0],    # strength of the reflection
    'angle': [25, 45, 65],        # tilt in degrees
    'cropped': [0.15, 0.35, 0.6], # share of the key text line outside the frame
    'warm': [1, 2, 3],            # warm indoor light (colour items only)
}

# ---------------------------------------------------------------- items

DATE_LABELS = [
    # product, other lines, date line, expected ISO, style
    ('BEEF MINCE', ['500g  5% FAT', 'KEEP REFRIGERATED'], 'USE BY 18 SEP 2026', '2026-09-18',
     dict(bg=(170, 30, 45), panel=(250, 250, 245), ink=(20, 20, 20), font='sans')),
    ('SEMI SKIMMED MILK', ['2 PINTS', 'BRITISH'], 'BEST BEFORE 21/12/26', '2026-12-21',
     dict(bg=(235, 240, 245), panel=(255, 255, 255), ink=(25, 60, 140), font='fira')),
    ('GREEK STYLE YOGURT', ['450g', 'LIVE CULTURES'], 'BB 03.01.2027', '2027-01-03',
     dict(bg=(30, 90, 160), panel=(245, 245, 240), ink=(15, 15, 15), font='inter')),
    ('PORRIDGE OATS', ['1kg', 'WHOLEGRAIN'], 'BEST BEFORE END JUN 2027', '2027-06',
     dict(bg=(190, 150, 95), panel=(240, 225, 190), ink=(40, 25, 10), font='free')),
    ('CHICKEN BREAST', ['FILLETS 300g', 'COOK THOROUGHLY'], 'USE BY: 22 DEC 2026', '2026-12-22',
     dict(bg=(240, 200, 60), panel=(255, 255, 255), ink=(10, 10, 10), font='sans')),
    ('ORANGE JUICE', ['1 LITRE', 'NOT FROM CONCENTRATE'], '18SEP27', '2027-09-18',
     dict(bg=(245, 140, 30), panel=(255, 250, 240), ink=(20, 20, 20), font='mono', dots=True)),
    ('CHEDDAR CHEESE', ['MATURE 400g', 'PACKED IN UK'], 'DISPLAY UNTIL 08 JAN  USE BY 10 JAN 2027', '2027-01-10',
     dict(bg=(60, 130, 70), panel=(250, 250, 240), ink=(15, 15, 15), font='fira')),
    ('TINNED TOMATOES', ['400g', 'CHOPPED'], 'EXP 2028-03-01', '2028-03-01',
     dict(bg=(200, 40, 30), panel=(245, 240, 230), ink=(30, 30, 30), font='inter')),
]

SIGNS = [
    ('HIGH STREET', None, dict(bg=(255, 255, 255), ink=(15, 15, 15), accent=(200, 20, 30), font='sans', border=True)),
    ('PLATFORM 2', None, dict(bg=(10, 40, 100), ink=(255, 255, 255), font='inter')),
    ('EXIT', None, dict(bg=(0, 130, 70), ink=(255, 255, 255), font='anton')),
    ('TOILETS', None, dict(bg=(30, 30, 30), ink=(255, 255, 255), font='fira')),
    ('BUS STOP', None, dict(bg=(200, 20, 30), ink=(255, 255, 255), font='sans')),
    ('PHARMACY', None, dict(bg=(0, 120, 90), ink=(255, 255, 255), font='free')),
]

# name, RGB, acceptable answers (first = ideal)
COLOURS = [
    ('red', (200, 30, 40), ['red']),
    ('navy', (28, 38, 88), ['navy blue', 'blue']),
    ('white', (245, 245, 242), ['white', 'light grey']),
    ('black', (22, 22, 24), ['black', 'dark grey']),
    ('green', (40, 145, 65), ['green']),
    ('yellow', (245, 210, 45), ['yellow']),
    ('grey', (128, 128, 130), ['grey']),
    ('pink', (240, 140, 175), ['pink']),
    ('light blue', (135, 180, 230), ['light blue']),
    ('brown', (115, 72, 40), ['brown']),
]


def font(name, size):
    return ImageFont.truetype(FONTS[name], size)


def text_size(draw, text, f):
    b = draw.textbbox((0, 0), text, font=f)
    return b[2] - b[0], b[3] - b[1], b


def dotify(img, box, ink, pitch=5):
    """Turn printed text into dot-matrix print, as used on many food packs."""
    x0, y0, x1, y1 = box
    region = np.array(img.crop(box).convert('L'))
    mask = region < 128
    out = Image.new('RGBA', (x1 - x0, y1 - y0), (0, 0, 0, 0))
    d = ImageDraw.Draw(out)
    for y in range(0, mask.shape[0], pitch):
        for x in range(0, mask.shape[1], pitch):
            if mask[y, x]:
                d.ellipse([x - 2, y - 2, x + 2, y + 2], fill=ink + (255,))
    return out


def draw_label(product, lines, date_line, style):
    """A pack face (RGBA) and the box of the date line inside it."""
    w, h = 760, 520
    img = Image.new('RGBA', (w, h), style['bg'] + (255,))
    d = ImageDraw.Draw(img)
    d.rounded_rectangle([30, 30, w - 30, h - 30], 24, fill=style['panel'] + (255,))
    f1 = font(style['font'], 62)
    tw, th, _ = text_size(d, product, f1)
    scale = min(1, (w - 100) / tw)
    if scale < 1:
        f1 = font(style['font'], int(62 * scale))
    d.text((60, 60), product, font=f1, fill=style['ink'])
    f2 = font(style['font'], 34)
    y = 165
    for line in lines:
        d.text((60, y), line, font=f2, fill=style['ink'])
        y += 50
    f3 = font('mono' if style.get('dots') else style['font'], 44)
    tw, th, b = text_size(d, date_line, f3)
    if tw > w - 110:
        f3 = font('mono' if style.get('dots') else style['font'], int(44 * (w - 110) / tw))
        tw, th, b = text_size(d, date_line, f3)
    dx, dy = 60, h - 135
    box = (dx + b[0] - 6, dy + b[1] - 6, dx + b[2] + 6, dy + b[3] + 6)
    if style.get('dots'):
        tmp = Image.new('RGBA', (w, h), (255, 255, 255, 255))
        ImageDraw.Draw(tmp).text((dx, dy), date_line, font=f3, fill=(0, 0, 0))
        img.alpha_composite(dotify(tmp, box, style['ink']), (box[0], box[1]))
    else:
        d.text((dx, dy), date_line, font=f3, fill=style['ink'])
    return img, box


def draw_sign(text, sub, style):
    f = font(style['font'], 120)
    probe = ImageDraw.Draw(Image.new('RGB', (10, 10)))
    tw, th, b = text_size(probe, text, f)
    pad = 60
    w = tw + 2 * pad + (130 if sub else 0)
    h = th + 2 * pad
    img = Image.new('RGBA', (w, h), style['bg'] + (255,))
    d = ImageDraw.Draw(img)
    if style.get('border'):
        d.rounded_rectangle([10, 10, w - 10, h - 10], 18, outline=style['ink'], width=10)
    d.text((pad - b[0], pad - b[1]), text, font=f, fill=style['ink'])
    box = (pad - 6, pad - 6, pad + tw + 6, pad + th + 6)
    if sub:
        fs = font(style['font'], 80)
        d.text((pad + tw + 40, pad), sub, font=fs, fill=style.get('accent', style['ink']))
        box = (box[0], box[1], w - 20, box[3])
    max_w = 980
    if w > max_w:
        s = max_w / w
        img = img.resize((int(w * s), int(h * s)), Image.LANCZOS)
        box = tuple(int(v * s) for v in box)
    return img, box


def draw_tshirt(rgb, rng):
    w, h = 700, 640
    img = Image.new('RGBA', (w, h), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    pts = [(210, 40), (290, 20), (350, 70), (410, 20), (490, 40), (680, 170), (600, 290),
           (530, 240), (530, 620), (170, 620), (170, 240), (100, 290), (20, 170)]
    d.polygon(pts, fill=rgb + (255,))
    arr = np.array(img).astype(np.float32)
    # Fabric texture and soft folds so the colour is not perfectly flat.
    noise = np.array([[rng.gauss(0, 1) for _ in range(w // 4)] for _ in range(h // 4)], np.float32)
    noise = cv2.resize(noise, (w, h)) * 6 + np.random.default_rng(1).normal(0, 4, (h, w))
    folds = (np.sin(np.linspace(0, 9, w))[None, :] * 10)
    shade = noise + folds
    for c in range(3):
        arr[..., c] = np.clip(arr[..., c] + shade, 0, 255)
    return Image.fromarray(arr.astype(np.uint8)), None


# ---------------------------------------------------------------- scenes

def table_background(rng):
    base = np.array(rng.choice([(150, 115, 80), (200, 195, 185), (90, 95, 100), (175, 160, 140)]), np.float32)
    grain = np.cumsum(np.random.default_rng(rng.randint(0, 1000)).normal(0, 1, (H, W)), axis=1)
    grain = (grain - grain.mean()) / (grain.std() + 1e-6) * 8
    yy = np.linspace(-1, 1, H)[:, None]
    light = 1 - 0.12 * yy ** 2
    img = (base[None, None, :] + grain[..., None]) * light[..., None]
    return np.clip(img, 0, 255).astype(np.uint8)


def place(item, box, tilt=0.0, crop=0.0, rng=None):
    """Composite the item onto a table, optionally tilted or shifted off-frame.
    Returns the scene (RGB) and the key text box in scene coordinates."""
    scene = table_background(rng)
    it = np.array(item)
    ih, iw = it.shape[:2]
    scale = min(0.78 * W / iw, 0.7 * H / ih)
    iw2, ih2 = int(iw * scale), int(ih * scale)
    x0 = (W - iw2) // 2 + rng.randint(-30, 30)
    y0 = (H - ih2) // 2 + rng.randint(-25, 25)
    bx0, by0, bx1, by1 = [v * scale for v in box] if box else (0, 0, iw2, ih2)
    if crop:
        # Shift right so that `crop` of the key line falls outside the frame.
        x0 = int(W - (bx0 + (bx1 - bx0) * (1 - crop)))
    src = np.float32([[0, 0], [iw, 0], [iw, ih], [0, ih]])
    dst = np.float32([[x0, y0], [x0 + iw2, y0], [x0 + iw2, y0 + ih2], [x0, y0 + ih2]])
    if tilt:
        # Rotate about the vertical axis: the far edge shrinks and moves inwards.
        t = np.radians(tilt)
        shrink = iw2 * (1 - np.cos(t)) / 2
        squeeze = ih2 * 0.5 * np.sin(t) * 0.35
        dst = np.float32([[x0 + shrink, y0], [x0 + iw2 - shrink, y0 + squeeze],
                          [x0 + iw2 - shrink, y0 + ih2 - squeeze], [x0 + shrink, y0 + ih2]])
    M = cv2.getPerspectiveTransform(src, dst)
    warped = cv2.warpPerspective(it, M, (W, H), flags=cv2.INTER_LINEAR, borderValue=(0, 0, 0, 0))
    alpha = warped[..., 3:4].astype(np.float32) / 255
    # Soft drop shadow
    shadow = cv2.GaussianBlur(alpha[..., 0], (0, 0), 12)[..., None]
    shadow = np.roll(np.roll(shadow, 10, 0), 8, 1)
    out = scene.astype(np.float32) * (1 - 0.35 * shadow)
    out = out * (1 - alpha) + warped[..., :3].astype(np.float32) * alpha
    pts = np.float32([[[box[0], box[1]], [box[2], box[1]], [box[2], box[3]], [box[0], box[3]]]]) if box \
        else np.float32([[[0, 0], [iw, 0], [iw, ih], [0, ih]]])
    tb = cv2.perspectiveTransform(pts, M)[0]
    key = (tb[:, 0].min(), tb[:, 1].min(), tb[:, 0].max(), tb[:, 1].max())
    # Camera auto-exposure keeps white paper below clipping (about 235/255).
    out = out * 0.92
    return np.clip(out, 0, 255).astype(np.uint8), key


def degrade(img, condition, level, key, rng):
    out = img.astype(np.float32)
    if condition == 'blur':
        out = cv2.GaussianBlur(out, (0, 0), level)
    elif condition == 'dark':
        out = out * level
        noise = np.random.default_rng(rng.randint(0, 1000)).normal(0, 3 + 10 * (1 - level), out.shape)
        out = out + noise
    elif condition == 'glare':
        cx = (key[0] + key[2]) / 2 + rng.uniform(-40, 40)
        cy = (key[1] + key[3]) / 2
        rx, ry = (key[2] - key[0]) * 0.32, (key[3] - key[1]) * 1.4
        yy, xx = np.mgrid[0:H, 0:W]
        g = np.exp(-(((xx - cx) / rx) ** 2 + ((yy - cy) / ry) ** 2))
        g = np.clip(g * 1.6 * level, 0, 1)[..., None]
        out = out * (1 - g) + 255 * g
    elif condition == 'warm':
        out = out * np.array([1.0, 0.95 - 0.03 * level, 0.88 - 0.06 * level])[None, None, :]
    return np.clip(out, 0, 255).astype(np.uint8)


def save(img, name):
    path = os.path.join(OUT, name)
    Image.fromarray(img).save(path, quality=72)
    return name


def main():
    os.makedirs(OUT, exist_ok=True)
    manifest = []

    def variants(kind, idx, item, box, question, expected, conditions):
        for cond in ['clear'] + conditions:
            levels = [0] if cond == 'clear' else (LEVELS.get(cond) or [1, 2, 3])
            for li, level in enumerate(levels):
                rng = random.Random(zlib.crc32(f'{kind}{idx}{cond}{li}'.encode()))
                scene, key = place(item, box,
                                   tilt=level if cond == 'angle' else 0,
                                   crop=level if cond == 'cropped' else 0, rng=rng)
                if cond in ('blur', 'dark', 'glare', 'warm'):
                    scene = degrade(scene, cond, level, key, rng)
                name = f'{kind}-{idx:02d}-{cond}-{li if cond != "clear" else 0}.jpg'
                save(scene, name)
                manifest.append(dict(file=name, task=kind, question=question, condition=cond,
                                     level=0 if cond == 'clear' else li + 1, setting=level,
                                     expected=expected))

    for i, (product, lines, date_line, iso, style) in enumerate(DATE_LABELS):
        item, box = draw_label(product, lines, date_line, style)
        variants('date', i, item, box, 'What is the best-before date?', {'iso': iso, 'printed': date_line},
                 ['blur', 'dark', 'glare', 'angle', 'cropped'])

    for i, (text, sub, style) in enumerate(SIGNS):
        item, box = draw_sign(text, sub, style)
        expected_text = text + (' ' + sub if sub else '')
        variants('sign', i, item, box, 'What does this sign say?', {'text': expected_text},
                 ['blur', 'dark', 'glare', 'angle', 'cropped'])

    for i, (name, rgb, accept) in enumerate(COLOURS):
        item, _ = draw_tshirt(rgb, random.Random(i))
        variants('colour', i, item, None, 'What colour is this?', {'colours': accept, 'name': name},
                 ['dark', 'warm', 'blur'])

    with open(os.path.join(OUT, 'manifest.json'), 'w') as fh:
        json.dump({'generated_by': 'tools/make_testset.py', 'seed': 42, 'levels': LEVELS,
                   'items': manifest}, fh, indent=1)
    print(f'{len(manifest)} images written to {os.path.abspath(OUT)}')


if __name__ == '__main__':
    main()

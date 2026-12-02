#!/usr/bin/env python3
"""Dessine l'icône de l'app (trois cartes en éventail + étincelle) aux tailles iOS / PWA."""
import os, sys
from PIL import Image, ImageDraw, ImageFilter

OUT = sys.argv[1] if len(sys.argv) > 1 else 'app/icons'
os.makedirs(OUT, exist_ok=True)
N = 2048  # dessin sur-échantillonné puis réduit
BG_TOP, BG_BOT = (248, 243, 234), (236, 227, 211)
CORAL, GOLD, TEAL, CREAM = (217, 81, 47), (232, 176, 75), (14, 107, 91), (244, 239, 230)


def gradient():
    im = Image.new('RGB', (N, N))
    d = ImageDraw.Draw(im)
    for y in range(N):
        t = y / (N - 1)
        d.line([(0, y), (N, y)], fill=tuple(round(a + (b - a) * t) for a, b in zip(BG_TOP, BG_BOT)))
    return im.convert('RGBA')


def emblem(scale):
    """Couche RGBA de l'emblème ; coordonnées du viewBox 64×64 centrées sur (32, 32)."""
    s = N / 64 * scale
    P = lambda x, y: ((x - 32) * s + N / 2, (y - 32) * s + N / 2)
    layer = Image.new('RGBA', (N, N), (0, 0, 0, 0))

    def card(x, y, w, h, r, color, rot=0.0, pivot=None):
        lay = Image.new('RGBA', (N, N), (0, 0, 0, 0))
        dr = ImageDraw.Draw(lay)
        (x0, y0), (x1, y1) = P(x, y), P(x + w, y + h)
        dr.rounded_rectangle([x0, y0, x1, y1], radius=r * s, fill=color)
        if rot:
            cx, cy = P(*pivot)
            lay = lay.rotate(-rot, center=(cx, cy), resample=Image.BICUBIC)
        return lay

    def shadowed(lay, dx=0.0, dy=1.2, blur=1.6, alpha=70):
        a = lay.split()[3].point(lambda v: v * alpha // 255)
        sh = Image.new('RGBA', (N, N), (60, 40, 10, 0))
        sh.putalpha(a)
        sh = sh.filter(ImageFilter.GaussianBlur(blur * s))
        out = Image.new('RGBA', (N, N), (0, 0, 0, 0))
        out.alpha_composite(sh, (round(dx * s), round(dy * s)))
        out.alpha_composite(lay)
        return out

    back_l = card(13, 9, 30, 40, 6, CORAL, rot=-13, pivot=(28, 29))
    back_r = card(19, 10, 30, 40, 6, GOLD, rot=8, pivot=(34, 30))
    front = card(15, 15, 33, 42, 7, TEAL)
    layer.alpha_composite(shadowed(back_l, alpha=40))
    layer.alpha_composite(shadowed(back_r, alpha=40))
    layer.alpha_composite(shadowed(front, alpha=80, dy=1.6, blur=2.2))
    d = ImageDraw.Draw(layer)
    rr = lambda x, y, w, h, r, c: d.rounded_rectangle([*P(x, y), *P(x + w, y + h)], radius=r * s, fill=c)
    rr(20, 21, 23, 13, 3, CREAM)
    rr(20, 38, 19, 3.2, 1.6, CREAM + (205,))
    rr(20, 44.5, 12, 3.2, 1.6, CREAM + (140,))
    star = [(56.5, 2.2), (58, 5.7), (61.5, 7), (58, 8.5), (56.5, 12), (55, 8.5), (51.5, 7), (55, 5.7)]
    d.polygon([P(x, y) for x, y in star], fill=GOLD)
    return layer


def make(scale, name, sizes):
    im = gradient()
    im.alpha_composite(emblem(scale))
    im = im.convert('RGB')
    for size in sizes:
        im.resize((size, size), Image.LANCZOS).save(os.path.join(OUT, name.format(size)), optimize=True)


make(0.80, 'icon-{}.png', [180, 192, 512, 1024])
make(0.60, 'icon-maskable-{}.png', [512])
print('icônes :', sorted(os.listdir(OUT)))

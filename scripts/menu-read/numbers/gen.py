"""Draws made-up prices the way phones photograph them. Run alone it writes gen.png to look at."""

import glob, random, numpy as np, cv2, os, sys
from PIL import Image, ImageDraw, ImageFont
from fontTools.ttLib import TTFont

H, W = 32, 192
IND = "٠١٢٣٤٥٦٧٨٩"
HOLD = {"cairo", "tajawal", "noto-naskh-arabic", "lemonada", "aref-ruqaa", "lato", "oswald", "playfair-display", "dancing-script"}
AR, EN = [], []
for p in sorted(glob.glob("ttf/*.ttf")) + [
    "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
    "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
    "/usr/share/fonts/truetype/freefont/FreeSerif.ttf",
]:
    n = os.path.basename(p).rsplit("-", 1)[0]
    if n in HOLD:
        continue
    c = TTFont(p).getBestCmap()
    if all(ord(x) in c for x in IND):
        AR.append((p, all(x in c for x in range(0x621, 0x64B) if x not in range(0x63B, 0x641))))
    if all(ord(x) in c for x in "0123456789"):
        EN.append(p)
# classes: 0 blank, 1-10 western 0-9, 11-20 arabic 0-9, 21 decimal mark, 22 anything else
C = {}


def fnt(p, s):
    if (p, s) not in C:
        C[p, s] = ImageFont.truetype(p, s, layout_engine=ImageFont.Layout.RAQM)
    return C[p, s]


WAR = "شاي كفتة كبدة سلطة عصير وسط كبير نصف ربع رز فراخ سمك لحمة".split()
WEN = "Tea Soup Cola Rice Fries S M L Large Half with Beef Salad Water".split()


def price():
    r = random.random()
    if r < 0.55:
        v = random.choice(
            [random.randrange(5, 100, 5), random.randrange(100, 1000, 5), random.randrange(10, 1000, 10), random.randrange(1000, 3000, 50)]
        )
    elif r < 0.95:
        v = random.randrange(1, 10 ** random.choice([1, 2, 3, 3, 4]))
    else:
        v = random.randrange(1, 20000)
    return str(v)


def text():
    ar = random.random() < 0.65
    d = price()
    base = 11 if ar else 1
    lab = [base + int(c) for c in d]
    s = "".join(IND[int(c)] for c in d) if ar else d
    r = random.random()
    if r < 0.07:  # decimals
        z = random.choice(["00", "0", "50", "5", "25"])
        s += random.choice(["٫", ","]) if ar else "."
        s += "".join(IND[int(c)] for c in z) if ar else z
        lab += [21] + [base + int(c) for c in z]
    r = random.random()
    if r < 0.2:
        cur = random.choice(["ج", "ج.م", "جنيه", "ج.م."]) if ar else random.choice(["EGP", "LE", "L.E", "egp", "L.E.", "£"])
        sp = random.choice(["", " ", " "])
        if ar:
            s = s + sp + cur
            lab = [22] + lab  # rtl: currency drawn on the left
        elif random.random() < 0.6:
            s = s + sp + cur
            lab = lab + [22]
        else:
            s = cur + sp + s
            lab = [22] + lab
    elif r < 0.36:
        k = random.randint(1, 4) if random.random() < 0.5 else random.randint(4, 14)
        dots = random.choice([".", ".", "·"]).join([""] * (k + 1)) if random.random() < 0.5 else " ".join(["."] * k)
        if random.random() < 0.5:
            s = dots + " " * random.randint(1, 3) + s
            lab = (lab + [22]) if ar else ([22] + lab)
        else:
            s = s + " " * random.randint(1, 3) + dots
            lab = ([22] + lab) if ar else (lab + [22])
    elif r < 0.43:
        s = random.choice(WAR if ar else WEN)
        lab = [22]
    return ar, s, lab


def sample():
    while True:
        ar, s, lab = text()
        if ar:
            p, full = random.choice(AR)
            if 22 in lab and not full and any("\u0621" <= c <= "\u064a" for c in s):
                continue
        else:
            p = random.choice(EN)
        f = fnt(p, random.choice([40, 48, 56]))
        rtl = ar and any("\u0621" <= c <= "\u064a" for c in s) or (ar and "." in s or ar and "·" in s)
        try:
            x0, y0, x1, y1 = f.getbbox(s, direction="rtl" if rtl else "ltr")
        except Exception:
            continue
        if x1 - x0 < 3 or y1 - y0 < 3:
            continue
        break
    # tight box, as the line finder gives, with jitter
    h = y1 - y0
    asc = f.getbbox("٨٥" if ar else "85")
    h = max(h, asc[3] - asc[1])
    y0 = min(y0, asc[1])
    pad = int(h * 0.9)
    im = Image.new("L", (x1 - x0 + 2 * pad, h + 2 * pad), 0)
    ImageDraw.Draw(im).text((pad - x0, pad - y0), s, font=f, fill=255, direction="rtl" if rtl else "ltr")
    a = np.asarray(im, np.float32) / 255
    hh, ww = a.shape
    if random.random() < 0.15:
        a = cv2.dilate(a, np.ones((2, 2)))
    # crop quad with jitter
    l, r = pad - h * (random.uniform(-0.02, 0.45) if random.random() < 0.8 else random.uniform(0.4, 0.88)), ww - pad + h * (
        random.uniform(-0.02, 0.45) if random.random() < 0.8 else random.uniform(0.4, 0.88)
    )
    t, b = pad - h * random.uniform(-0.04, 0.5), pad + h + h * random.uniform(-0.04, 0.5)
    q = np.float32([[l, t], [r, t], [r, b], [l, b]])
    j = h * 0.07
    q += np.random.uniform(-j, j, (4, 2)).astype("f4")
    if random.random() < 0.4:
        k = random.uniform(-0.06, 0.06) * (r - l)
        q[1, 1] += k
        q[2, 1] += k
    sh = random.uniform(-0.12, 0.12) * (b - t)
    q[0, 0] += sh
    q[1, 0] += sh
    # low resolution first
    lo = random.choice([10, 12, 14, 16, 20, 26, 34]) if random.random() < 0.7 else 40
    lw = max(4, int(lo * (r - l) / (b - t)))
    g = cv2.warpPerspective(
        cv2.GaussianBlur(a, (0, 0), max(0.3, (b - t) / lo * 0.45)),
        cv2.getPerspectiveTransform(q, np.float32([[0, 0], [lw, 0], [lw, lo], [0, lo]])),
        (lw, lo),
        flags=cv2.INTER_LINEAR,
    )
    if random.random() < 0.5:
        g = cv2.GaussianBlur(g, (0, 0), random.uniform(0.3, max(0.35, lo / 22)))
    if random.random() < 0.2:
        k = random.choice([2, 3])
        g = cv2.blur(g, (k, 1) if random.random() < 0.5 else (1, k))
    bg = random.uniform(0.15, 1)
    fg = random.uniform(0, 1)
    while abs(fg - bg) < 0.22:
        bg, fg = random.uniform(0, 1), random.uniform(0, 1)
    X, Y = np.meshgrid(np.linspace(-1, 1, lw), np.linspace(-1, 1, lo))
    base = bg + random.uniform(-0.12, 0.12) * X + random.uniform(-0.1, 0.1) * Y
    if random.random() < 0.15:
        base += random.uniform(-0.25, 0.25) / (
            1 + np.exp(-(X * random.uniform(-1, 1) + Y * random.uniform(-1, 1) - random.uniform(-0.5, 0.5)) * 8)
        )
    o = base * (1 - g) + fg * g + np.random.normal(0, random.uniform(0, 0.05), g.shape)
    if random.random() < 0.08:
        yy = random.uniform(-1.1, 1.1)
        o += random.uniform(-0.3, 0.3) * np.exp(-(((Y - yy) / 0.12) ** 2))
    o = np.clip(o * 255, 0, 255).astype(np.uint8)
    if random.random() < 0.5:
        o = cv2.imdecode(cv2.imencode(".jpg", o, [1, random.randint(35, 90)])[1], 0)
    w = min(W, max(8, int(round(H * (r - l) / (b - t)))))
    o = cv2.resize(o, (w, H), interpolation=cv2.INTER_AREA if lo > H else cv2.INTER_LINEAR)
    return norm(o), lab


def norm(o):
    o = o.astype(np.float32)
    m = np.median(o)
    lo, hi = np.percentile(o, 2), np.percentile(o, 98)
    s = max(hi - m, m - lo, 8)
    o = (o - m) / s
    if hi - m > m - lo:
        o = -o  # ink is always negative
    out = np.zeros((H, W), np.float32)
    out[:, : o.shape[1]] = np.clip(o, -1.5, 1.5)
    return (out * 80).astype(np.int8)


def many(a):
    seed, n = a
    random.seed(seed)
    np.random.seed(seed)
    cv2.setNumThreads(1)
    X = np.zeros((n, H, W), np.int8)
    L = []
    for i in range(n):
        X[i], l = sample()
        L.append(l)
    return X, L


if __name__ == "__main__":
    print(len(AR), len(EN))
    X, L = many((1, 120))
    import time

    t = time.time()
    many((2, 1000))
    print(time.time() - t)
    cv2.imwrite(
        "gen.png",
        np.vstack([np.hstack([(x.astype(int) + 127).clip(0, 255).astype(np.uint8) for x in X[i : i + 6]]) for i in range(0, 120, 6)]),
    )
    print(L[:12])

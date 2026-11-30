"""Measured checks on one frame: python3 checks.py <image> [options as JSON].

Prints one JSON object: size, brightness, blank and black, the main colours, colour pairs that
red-green colour blindness merges, and with OCR the text found, words cut at the frame edge, labels
cut short with an ellipsis, low-contrast lines and expected text that is missing. `problems` lists
each failed check in words. OCR text is returned raw; the caller masks it.
"""
import json
import os
import subprocess
import sys
import tempfile

import numpy as np
from PIL import Image, ImageOps

# Machado, Oliveira and Fernandes (2009), severity 1.0, applied to linear RGB.
CVD = {
    "deuteranopia": np.array([[0.367322, 0.860646, -0.227968], [0.280085, 0.672501, 0.047413], [-0.011820, 0.042940, 0.968881]]),
    "protanopia": np.array([[0.152286, 1.052583, -0.204868], [0.114503, 0.786281, 0.099216], [-0.003882, -0.048116, 1.051998]]),
}


def to_linear(c):
    c = np.asarray(c, dtype=float) / 255.0
    return np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)


def to_srgb(lin):
    lin = np.clip(lin, 0, 1)
    return np.where(lin <= 0.0031308, lin * 12.92, 1.055 * lin ** (1 / 2.4) - 0.055) * 255.0


def lab(rgb):
    lin = to_linear(rgb)
    m = np.array([[0.4124, 0.3576, 0.1805], [0.2126, 0.7152, 0.0722], [0.0193, 0.1192, 0.9505]])
    xyz = lin @ m.T / np.array([0.95047, 1.0, 1.08883])
    f = np.where(xyz > 0.008856, np.cbrt(xyz), 7.787 * xyz + 16 / 116)
    return np.stack([116 * f[..., 1] - 16, 500 * (f[..., 0] - f[..., 1]), 200 * (f[..., 1] - f[..., 2])], axis=-1)


def luminance(rgb):
    lin = to_linear(rgb)
    return lin[..., 0] * 0.2126 + lin[..., 1] * 0.7152 + lin[..., 2] * 0.0722


def contrast(a, b):
    la, lb = sorted([float(luminance(a)), float(luminance(b))], reverse=True)
    return (la + 0.05) / (lb + 0.05)


def hexc(c):
    return "#%02x%02x%02x" % tuple(int(round(x)) for x in c)


def palette(img, n=8):
    small = img.copy()
    small.thumbnail((400, 400))
    q = small.quantize(colors=n, method=Image.Quantize.MEDIANCUT)
    pal = q.getpalette()[: n * 3]
    counts = sorted(q.getcolors() or [], reverse=True)
    total = sum(c for c, _ in counts) or 1
    out = []
    for count, idx in counts:
        rgb = pal[idx * 3: idx * 3 + 3]
        out.append({"hex": hexc(rgb), "share": round(count / total, 3), "rgb": rgb})
    return out


def colour_blind(colours):
    """Pairs of main colours that differ for normal sight but merge for deuteranopia or protanopia."""
    found = []
    main = [c for c in colours if c["share"] >= 0.02]
    for name, m in CVD.items():
        for i in range(len(main)):
            for j in range(i + 1, len(main)):
                a, b = np.array(main[i]["rgb"]), np.array(main[j]["rgb"])
                normal = float(np.linalg.norm(lab(a) - lab(b)))
                sa, sb = to_srgb(to_linear(a) @ m.T), to_srgb(to_linear(b) @ m.T)
                seen = float(np.linalg.norm(lab(sa) - lab(sb)))
                if normal > 20 and seen < 8:
                    found.append({"kind": name, "colours": [main[i]["hex"], main[j]["hex"]], "deltaE": round(normal, 1), "deltaESimulated": round(seen, 1)})
    return found


def ocr(img, psm):
    """Tesseract on a copy at twice the size with its histogram equalized, so small and dim UI text
    is read too (dim text is what the contrast check is for); boxes come back in frame pixels."""
    pre = ImageOps.equalize(img.convert("L")).resize((img.width * 2, img.height * 2), Image.Resampling.LANCZOS)
    fd, tmp = tempfile.mkstemp(suffix=".png")
    os.close(fd)
    try:
        pre.save(tmp)
        r = subprocess.run(["tesseract", tmp, "-", "--psm", str(psm), "tsv"], capture_output=True, text=True, timeout=90)
    finally:
        os.unlink(tmp)
    if r.returncode != 0:
        raise RuntimeError("tesseract failed: " + r.stderr.strip()[:300])
    words = []
    for row in r.stdout.splitlines()[1:]:
        f = row.split("\t")
        if len(f) < 12 or not f[11].strip():
            continue
        conf = float(f[10])
        if conf < 40:
            continue
        x, y, w, h = (int(v) for v in f[6:10])
        words.append({"text": f[11], "x": x // 2, "y": y // 2, "w": (w + 1) // 2, "h": (h + 1) // 2, "conf": round(conf), "line": (int(f[2]), int(f[3]), int(f[4]))})
    return words


def lines_of(words):
    groups = {}
    for w in words:
        groups.setdefault(w["line"], []).append(w)
    out = []
    for ws in groups.values():
        x0 = min(w["x"] for w in ws); y0 = min(w["y"] for w in ws)
        x1 = max(w["x"] + w["w"] for w in ws); y1 = max(w["y"] + w["h"] for w in ws)
        out.append({"text": " ".join(w["text"] for w in ws), "box": [x0, y0, x1 - x0, y1 - y0], "words": ws})
    return sorted(out, key=lambda l: (l["box"][1], l["box"][0]))


def line_contrast(arr, box):
    x, y, w, h = box
    H, W = arr.shape[:2]
    x0, y0, x1, y1 = max(0, x - 3), max(0, y - 3), min(W, x + w + 3), min(H, y + h + 3)
    patch = arr[y0:y1, x0:x1].reshape(-1, 3).astype(float)
    if len(patch) < 9:
        return None
    border = np.concatenate([arr[y0, x0:x1], arr[y1 - 1, x0:x1], arr[y0:y1, x0], arr[y0:y1, x1 - 1]]).astype(float)
    bg = np.median(border, axis=0)
    dist = np.linalg.norm(patch - bg, axis=1)
    fg = patch[dist >= np.percentile(dist, 95)].mean(axis=0)
    return round(contrast(fg, bg), 2), hexc(fg), hexc(bg)


def main():
    path = sys.argv[1]
    o = json.loads(sys.argv[2]) if len(sys.argv) > 2 else {}
    img = Image.open(path)
    img.load()
    rgb = img.convert("RGB")
    arr = np.asarray(rgb)
    lum = luminance(arr) * 255
    res = {"file": path, "width": img.width, "height": img.height, "problems": []}
    p = res["problems"]
    want = o.get("size")
    if want:
        ww, wh = [int(v) for v in str(want).lower().split("x")]
        res["sizeOk"] = (img.width, img.height) == (ww, wh)
        if not res["sizeOk"]:
            p.append(f"size is {img.width}x{img.height}, not {ww}x{wh}")
    res["brightness"] = {"mean": round(float(lum.mean()), 1), "spread": round(float(lum.std()), 1)}
    colours = palette(rgb)
    top = colours[0]["share"] if colours else 1
    res["black"] = bool(lum.mean() < 10 and np.percentile(lum, 99) < 40)
    res["blank"] = bool(res["black"] or lum.std() < 2.5 or top > 0.985)
    if res["black"]:
        p.append("the frame is black")
    elif res["blank"]:
        p.append(f"the frame is blank: one colour ({colours[0]['hex']}) covers {round(top * 100)}% of it")
    res["colours"] = [{"hex": c["hex"], "share": c["share"]} for c in colours]
    res["colourBlind"] = colour_blind(colours)
    for c in res["colourBlind"]:
        p.append(f"{c['colours'][0]} and {c['colours'][1]} look alike with {c['kind']}")
    if o.get("ocr") and not res["blank"]:
        words = ocr(rgb, o.get("psm", 11 if o.get("sparse") else 3))
        lines = lines_of(words)
        edge = 2
        clipped = [w for w in words if w["x"] <= edge or w["y"] <= edge or w["x"] + w["w"] >= img.width - edge or w["y"] + w["h"] >= img.height - edge]
        ellipsis = [l for l in lines if l["text"].rstrip().endswith(("…", "...")) or any(t["text"].endswith("…") for t in l["words"])]
        low = []
        for l in lines:
            c = line_contrast(arr, l["box"])
            if not c:
                continue
            need = 3.0 if l["box"][3] >= 24 else 4.5
            if c[0] < need:
                low.append({"text": l["text"], "box": l["box"], "ratio": c[0], "needs": need, "text_colour": c[1], "background": c[2]})
        res["text"] = [{"text": l["text"], "box": l["box"]} for l in lines][: o.get("maxLines", 80)]
        res["clippedAtEdge"] = [{"text": w["text"], "box": [w["x"], w["y"], w["w"], w["h"]]} for w in clipped]
        res["cutShort"] = [{"text": l["text"], "box": l["box"]} for l in ellipsis]
        res["lowContrast"] = low
        if clipped:
            p.append(("1 word touches" if len(clipped) == 1 else f"{len(clipped)} words touch") + " the frame edge and may be cut off: " + ", ".join(w["text"] for w in clipped[:6]))
        if ellipsis:
            p.append(("1 line ends" if len(ellipsis) == 1 else f"{len(ellipsis)} lines end") + " in an ellipsis (a label cut short): " + " | ".join(l["text"] for l in ellipsis[:4]))
        if low:
            p.append(("1 line has" if len(low) == 1 else f"{len(low)} lines have") + " low contrast: " + " | ".join(f"{l['text'][:40]} ({l['ratio']}:1)" for l in low[:4]))
        full = " ".join(" ".join(l["text"].split()) for l in lines).lower()
        missing = [t for t in o.get("expect", []) if " ".join(str(t).split()).lower() not in full]
        res["missing"] = missing
        for t in missing:
            p.append(f'expected text not found: "{t}"')
    print(json.dumps(res))


if __name__ == "__main__":
    main()

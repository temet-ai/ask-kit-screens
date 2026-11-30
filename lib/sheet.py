"""A contact sheet: python3 sheet.py <out.png> <cols> <label=file>...

Tiles the frames left to right, each scaled to the same width, with its label (a time) under it.
"""
import sys

from PIL import Image, ImageDraw


def main():
    out, cols = sys.argv[1], int(sys.argv[2])
    items = [a.split("=", 1) for a in sys.argv[3:]]
    imgs = [(label, Image.open(f).convert("RGB")) for label, f in items]
    if not imgs:
        raise SystemExit("no frames")
    tw = 480
    th = round(imgs[0][1].height * tw / imgs[0][1].width)
    pad, bar = 6, 22
    rows = (len(imgs) + cols - 1) // cols
    sheet = Image.new("RGB", (cols * (tw + pad) + pad, rows * (th + bar + pad) + pad), (16, 16, 16))
    d = ImageDraw.Draw(sheet)
    for i, (label, im) in enumerate(imgs):
        x = pad + (i % cols) * (tw + pad)
        y = pad + (i // cols) * (th + bar + pad)
        sheet.paste(im.resize((tw, th)), (x, y))
        d.text((x + 4, y + th + 4), label, fill=(230, 230, 230))
    sheet.save(out)
    print(out)


if __name__ == "__main__":
    main()

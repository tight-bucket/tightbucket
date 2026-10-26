"""Generates the TightBucket logo SVGs (wordmark text converted to paths, so files are font-independent).
Run: python3 brand/tools/make_logos.py   (needs: pip install fonttools)"""
import json, os
from fontTools.ttLib import TTFont
from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.pens.transformPen import TransformPen

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
B = json.load(open(os.path.join(ROOT, "brand.json")))
C = B["colors"]
font = TTFont(os.path.join(ROOT, "fonts", "ArchivoBlack-Regular.ttf"))
gs, cmap, hmtx = font.getGlyphSet(), font.getBestCmap(), font["hmtx"]
upm = font["head"].unitsPerEm
ASC = font["hhea"].ascent

def text_path(text, size, x0, baseline, tracking=0.0):
    """Return (svg path d, advance width) for text at font-size `size`, starting at x0 with given baseline."""
    s = size / upm
    pen = SVGPathPen(gs)
    x = 0.0
    for ch in text:
        g = cmap[ord(ch)]
        tp = TransformPen(pen, (s, 0, 0, -s, x0 + x * s, baseline))
        gs[g].draw(tp)
        x += hmtx[g][0] + tracking * upm
    return pen.getCommands(), x * s

M = B["mark"]
_seq = [0]
def mark(x, y, size, palette="light", detail=None):
    """Bucket mark from the single template in brand.json, scaled into (x, y, size)."""
    c = M["palettes"][palette] if isinstance(palette, str) else palette
    _seq[0] += 1
    inner = (M["template"].replace("{detail}", M["detail"] if (size >= 48 if detail is None else detail) else "")
             .replace("{gid}", f"g{_seq[0]}").replace("{ink}", c["ink"]).replace("{body2}", c["body2"])
             .replace("{body}", c["body"]).replace("{check}", c["check"]))
    return f'<g transform="translate({x} {y}) scale({size / 64})">{inner}</g>'

def write(name, svg):
    open(os.path.join(ROOT, name), "w").write(svg)
    print("wrote", name)

# 1) Mark only (favicon / app icon source)
write("mark.svg", f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" role="img" aria-label="{B["name"]}">{mark(0,0,64,"light")}</svg>\n')
write("mark-small.svg", f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" role="img" aria-label="{B["name"]}">{mark(0,0,64,"light",detail=False)}</svg>\n')
# 2) App icon: mark on rounded brand tile (Chrome/Shopify/WP/PWA)
write("icon.svg", f'''<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" role="img" aria-label="{B["name"]}">
<defs><linearGradient id="tile" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="{M["tile"]["from"]}"/><stop offset="1" stop-color="{M["tile"]["to"]}"/></linearGradient></defs>
<rect width="512" height="512" rx="112" fill="url(#tile)"/>{mark(77,64,358,"tile",detail=False)}</svg>\n''')

# 3) Horizontal logo: mark + "Tight" (ink) + "Bucket" (brand)
def horizontal(ink, brand_col, palette, fname, bg=None):
    size, h = 56, 72
    d1, w1 = text_path("Tight", size, 82, 55)
    d2, w2 = text_path("Bucket", size, 82 + w1 - 3, 55)   # optical kerning: "t|B" read as one word
    W = int(82 + w1 - 3 + w2 + 6)
    bgrect = f'<rect width="{W}" height="{h}" fill="{bg}"/>' if bg else ""
    write(fname, f'''<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {W} {h}" width="{W}" height="{h}" role="img" aria-label="{B["name"]}">{bgrect}
{mark(1,1,70,palette)}
<path d="{d1}" fill="{ink}"/><path d="{d2}" fill="{brand_col}"/></svg>\n''')
    return W

W = horizontal(C["ink"], C["brand"], "light", "logo.svg")
horizontal("#FFFFFF", "#5EEAD4", "dark", "logo-on-dark.svg")

# 4) Wordmark path data for the share-card/OG templates (JS reads this)
d1, w1 = text_path("Tight", 100, 0, 0)
d2, w2 = text_path("Bucket", 100, w1 - 5, 0)
json.dump({"tight": d1, "bucket": d2, "width": w1 - 5 + w2, "size": 100, "ascent": ASC / upm * 100},
          open(os.path.join(ROOT, "wordmark.json"), "w"))
print("wrote wordmark.json; logo width", W)

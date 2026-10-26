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

def mark(x, y, size, ink, body, check="#FFFFFF"):
    """Bucket mark drawn in a 64x64 box, scaled into (x, y, size)."""
    k = size / 64
    return f'''<g transform="translate({x} {y}) scale({k})">
  <path d="M17 23 C17 5 47 5 47 23" fill="none" stroke="{ink}" stroke-width="4.5" stroke-linecap="round"/>
  <path d="M10.5 26 H53.5 L48.2 54.5 Q47.4 58.5 43.4 58.5 H20.6 Q16.6 58.5 15.8 54.5 Z" fill="{body}"/>
  <rect x="7" y="20" width="50" height="8" rx="4" fill="{ink}"/>
  <path d="M23.5 41.5 L29.8 47.8 L41.5 35" fill="none" stroke="{check}" stroke-width="5.2" stroke-linecap="round" stroke-linejoin="round"/>
</g>'''

def write(name, svg):
    open(os.path.join(ROOT, name), "w").write(svg)
    print("wrote", name)

# 1) Mark only (favicon / app icon source)
write("mark.svg", f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" role="img" aria-label="{B["name"]}">{mark(0,0,64,C["ink"],C["brand"])}</svg>\n')
# 2) App icon: mark on rounded brand tile (Chrome/Shopify/WP/PWA)
write("icon.svg", f'''<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" role="img" aria-label="{B["name"]}">
<rect width="512" height="512" rx="112" fill="{C["brand"]}"/>{mark(76,70,360,"#FFFFFF","#FFFFFF",C["brand"])}</svg>\n''')

# 3) Horizontal logo: mark + "Tight" (ink) + "Bucket" (brand)
def horizontal(ink, brand_col, mark_ink, mark_body, fname, bg=None):
    size, h = 56, 72
    d1, w1 = text_path("Tight", size, 84, 54)
    d2, w2 = text_path("Bucket", size, 84 + w1 + 2, 54)
    W = int(84 + w1 + 2 + w2 + 6)
    bgrect = f'<rect width="{W}" height="{h}" fill="{bg}"/>' if bg else ""
    write(fname, f'''<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {W} {h}" width="{W}" height="{h}" role="img" aria-label="{B["name"]}">{bgrect}
{mark(2,2,68,mark_ink,mark_body)}
<path d="{d1}" fill="{ink}"/><path d="{d2}" fill="{brand_col}"/></svg>\n''')
    return W

W = horizontal(C["ink"], C["brand"], C["ink"], C["brand"], "logo.svg")
horizontal("#FFFFFF", "#5EEAD4", "#FFFFFF", "#14B8A6", "logo-on-dark.svg")

# 4) Wordmark path data for the share-card/OG templates (JS reads this)
d1, w1 = text_path("Tight", 100, 0, 0)
d2, w2 = text_path("Bucket", 100, w1 + 4, 0)
json.dump({"tight": d1, "bucket": d2, "width": w1 + 4 + w2, "size": 100, "ascent": ASC / upm * 100},
          open(os.path.join(ROOT, "wordmark.json"), "w"))
print("wrote wordmark.json; logo width", W)

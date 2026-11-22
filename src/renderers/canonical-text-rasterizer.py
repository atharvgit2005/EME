"""Plain canonical text overlay. Reuses the existing Pillow typography dependency."""
import json, math, sys
from PIL import Image, ImageDraw, ImageFont
c = json.load(sys.stdin)

def draw_text(scale=1):
    width, height = c['width'] * scale, c['height'] * scale
    im = Image.new('RGBA', (width, height), (0, 0, 0, 0))
    f = ImageFont.truetype(c['font'], c['size'] * scale)
    d = ImageDraw.Draw(im)
    b = d.multiline_textbbox((0, 0), c['text'], font=f, align=c['align'], spacing=4 * scale)
    x = {'left': 0, 'center': (width-(b[2]-b[0]))/2, 'right': width-(b[2]-b[0])}[c['align']]
    y = (height-(b[3]-b[1]))/2-b[1]
    if c.get('backing'):
        padding = c['backing']['padding'] * scale
        panel = (x+b[0]-padding, y+b[1]-padding, x+b[2]+padding, y+b[3]+padding)
        if panel[0] < 0 or panel[1] < 0 or panel[2] >= width or panel[3] >= height:
            raise ValueError('Title and backing exceed the canvas. Use smaller or multiline text.')
        d.rectangle(panel, fill=c['backing']['color'])
    d.multiline_text((x, y), c['text'], font=f, fill=c['color'], align=c['align'], spacing=4 * scale)
    return im if scale == 1 else im.resize((c['width'], c['height']), Image.Resampling.LANCZOS)

raster_scale = 1
try:
    im = draw_text()
except OSError:
    # Some FreeType fonts (including macOS Helvetica) fail at tiny sizes.
    # Preserve valid fractional sizes by rasterizing larger, then downsampling.
    if not math.isfinite(c['size']) or c['size'] < 1 or c['size'] >= 10:
        raise
    raster_scale = max(2, math.ceil(12 / c['size']))
    if c['width'] * c['height'] * raster_scale * raster_scale > 16777216:
        raise ValueError('This font cannot render at this tiny size within the working-surface limit. Use a font size of at least 10 pixels.') from None
    im = draw_text(raster_scale)
im.save(c['output'])
print(json.dumps({'alpha_bounds': im.getchannel('A').getbbox(), 'raster_scale': raster_scale}))

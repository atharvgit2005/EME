#!/usr/bin/env python3
"""
Curated Reels/Shorts Caption & Title Template Renderer (Phase 12)
Replaces plain Arial/Helvetica draw.text with modern typography, word wrapping,
thick strokes, drop shadows, and high-contrast pill highlights inspired by DgeVH22NG8p.
"""

import json
import os
import sys
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont

FONT_PRESETS = {
    "display-bold": [
        ("/System/Library/Fonts/Avenir Next.ttc", 8),   # Heavy (upright)
        ("/System/Library/Fonts/Avenir Next.ttc", 0),   # Bold (upright)
        ("/System/Library/Fonts/HelveticaNeue.ttc", 1), # Bold (upright)
        ("/System/Library/Fonts/Avenir.ttc", 8),
        ("/System/Library/Fonts/Helvetica.ttc", 1),
    ],
    "editorial-sans": [
        ("/System/Library/Fonts/Avenir Next.ttc", 2),   # Demi Bold (upright)
        ("/System/Library/Fonts/HelveticaNeue.ttc", 1),
        ("/System/Library/Fonts/Avenir Next.ttc", 0),
        ("/System/Library/Fonts/Helvetica.ttc", 0),
    ],
    "tech-mono": [
        ("/System/Library/Fonts/Menlo.ttc", 1),
        ("/System/Library/Fonts/Menlo.ttc", 0),
        ("/System/Library/Fonts/Courier.ttc", 0),
    ],
}


def load_font(preset: str, size: int) -> ImageFont.FreeTypeFont:
    candidates = FONT_PRESETS.get(preset, FONT_PRESETS["display-bold"])
    for fp, idx in candidates:
        if os.path.exists(fp):
            try:
                return ImageFont.truetype(fp, size, index=idx)
            except Exception:
                try:
                    return ImageFont.truetype(fp, size)
                except Exception:
                    pass
    return ImageFont.load_default()


def wrap_lines(draw: ImageDraw.ImageDraw, text: str, font: ImageFont.FreeTypeFont, max_w: int) -> list[str]:
    words = text.split()
    if not words:
        return [""]
    lines, cur = [], []
    for w in words:
        trial = " ".join(cur + [w])
        bbox = draw.textbbox((0, 0), trial, font=font)
        if (bbox[2] - bbox[0]) <= max_w or not cur:
            cur.append(w)
        else:
            lines.append(" ".join(cur))
            cur = [w]
    if cur:
        lines.append(" ".join(cur))
    return lines


def render_caption_png(spec: dict, output_path: str) -> None:
    w = int(spec.get("width", 1080))
    h = int(spec.get("height", 1920))
    text = str(spec.get("text", "")).strip()
    template = spec.get("template", "neon-pill-highlight")
    font_preset = spec.get("fontPreset", "display-bold")
    font_size = max(24, min(180, int(spec.get("fontSize", 58))))
    dx = int(spec.get("dx", 0))
    dy = int(spec.get("dy", 0))
    highlight_word = spec.get("highlightWord")
    badge_text = spec.get("badgeText")

    img = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    draw = ImageDraw.Draw(img)
    font = load_font(font_preset, font_size)
    max_w = int(w * 0.80)
    lines = wrap_lines(draw, text, font, max_w)
    line_h = int(font_size * 1.28)
    total_h = line_h * len(lines)
    base_y = int(h / 2 + dy - total_h / 2)

    if template == "editorial-step-card":
        pad_x, pad_y = 32, 22
        max_line_w = max((draw.textbbox((0, 0), ln, font=font)[2] - draw.textbbox((0, 0), ln, font=font)[0]) for ln in lines)
        card_w = min(int(w * 0.88), max_line_w + pad_x * 2)
        card_h = total_h + pad_y * 2 + (46 if badge_text else 0)
        card_x = int(w / 2 + dx - card_w / 2)
        card_y = int(h / 2 + dy - card_h / 2)
        draw.rounded_rectangle(
            [card_x, card_y, card_x + card_w, card_y + card_h],
            radius=24,
            fill=(10, 25, 49, 225),
            outline=(226, 255, 0, 210),
            width=3,
        )
        cur_y = card_y + pad_y
        if badge_text:
            badge_font = load_font("tech-mono", max(20, int(font_size * 0.44)))
            bb = draw.textbbox((0, 0), badge_text, font=badge_font)
            bw, bh = bb[2] - bb[0], bb[3] - bb[1]
            bx = int(w / 2 + dx - (bw + 28) / 2)
            draw.rounded_rectangle([bx, cur_y, bx + bw + 28, cur_y + bh + 14], radius=10, fill=(226, 255, 0, 255))
            draw.text((bx + 14, cur_y + 5), badge_text, font=badge_font, fill=(10, 25, 49, 255))
            cur_y += bh + 28
        for ln in lines:
            lb = draw.textbbox((0, 0), ln, font=font)
            lx = int(w / 2 + dx - (lb[2] - lb[0]) / 2)
            draw.text((lx, cur_y), ln, font=font, fill=(248, 250, 252, 255))
            cur_y += line_h
        img.save(output_path, "PNG")
        return

    # neon-pill-highlight or kinetic-bold-pop
    stroke_w = 5 if template == "kinetic-bold-pop" else 4
    stroke_color = (10, 25, 49, 255)
    pill_bg = (226, 255, 0, 255)      # #E2FF00 neon lime-yellow
    pill_fg = (10, 25, 49, 255)       # #0A1931 deep navy
    normal_fg = (255, 255, 255, 255)

    for idx, ln in enumerate(lines):
        words = ln.split()
        # Pick emphasis word: explicit highlightWord or last word of first/last line
        target_word = highlight_word
        if not target_word and template == "neon-pill-highlight" and len(words) >= 2 and idx == len(lines) - 1:
            target_word = words[-1]

        word_boxes = []
        space_w = int(font_size * 0.28)
        total_w = 0
        for wi, wd in enumerate(words):
            wb = draw.textbbox((0, 0), wd, font=font)
            ww = wb[2] - wb[0]
            wh = wb[3] - wb[1]
            is_hi = bool(target_word and wd.strip(".,!?'\"").lower() == target_word.strip(".,!?'\"").lower())
            pad = 14 if is_hi else 0
            word_boxes.append((wd, ww, wh, is_hi, pad))
            total_w += ww + pad * 2 + (space_w if wi < len(words) - 1 else 0)

        cur_x = int(w / 2 + dx - total_w / 2)
        cur_y = base_y + idx * line_h
        for wd, ww, wh, is_hi, pad in word_boxes:
            if is_hi:
                draw.rounded_rectangle(
                    [cur_x, cur_y - 4, cur_x + ww + pad * 2, cur_y + font_size + 6],
                    radius=14,
                    fill=pill_bg,
                )
                draw.text((cur_x + pad, cur_y), wd, font=font, fill=pill_fg)
            else:
                draw.text((cur_x + 2, cur_y + 4), wd, font=font, fill=(0, 0, 0, 180))
                draw.text(
                    (cur_x, cur_y),
                    wd,
                    font=font,
                    fill=normal_fg,
                    stroke_width=stroke_w,
                    stroke_fill=stroke_color,
                )
            cur_x += ww + pad * 2 + space_w

    img.save(output_path, "PNG")


if __name__ == "__main__":
    payload = json.loads(sys.stdin.read())
    render_caption_png(payload, sys.argv[1])

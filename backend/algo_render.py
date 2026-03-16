"""
Algorithm / Coding visualization renderer for AnimaMentor.

Replaces Manim for Algo/Coding subjects — uses PIL + FFmpeg for fast,
reliable rendering of data-structure-heavy animations.

Pipeline:
  1. Extract narrations from DSL steps
  2. Generate TTS audio via edge-tts (reuses manim_render._generate_audio_files)
  3. For each step: render a 1920x1080 PIL frame, hold for audio duration
  4. Crossfade transitions between steps (10 frames = 0.33s at 30fps)
  5. FFmpeg: numbered PNGs + concatenated audio → H.264 MP4
"""

import math
import os
import re
import subprocess
import tempfile
import textwrap
from pathlib import Path
from typing import Any

from PIL import Image, ImageDraw, ImageFont, ImageFilter
from pydub import AudioSegment

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt

from manim_render import _generate_audio_files, OUT_DIR

# ─── Constants ────────────────────────────────────────────────────────────────

W, H = 1920, 1080
FPS = 30
CROSSFADE_FRAMES = 10  # ~0.33s

BG        = "#141419"
BG2       = "#1E1E26"
PANEL_BG  = "#22222C"
ACCENT    = "#7C3AED"
GOLD      = "#FBBF24"
GREEN     = "#10B981"
LTPUR     = "#A78BFA"
WHITE     = "#F0EFF4"
GREY      = "#6B7280"
DIMGREY   = "#374151"
RED       = "#F87171"
BLUE      = "#60A5FA"
AMBER     = "#F59E0B"
CORAL     = "#C47A5A"
ORANGE    = "#FB923C"
TEAL      = "#2DD4BF"

# ─── Fonts ────────────────────────────────────────────────────────────────────

_font_cache: dict[tuple[str, int], ImageFont.FreeTypeFont] = {}

def _load_font(name: str, size: int) -> ImageFont.FreeTypeFont:
    key = (name, size)
    if key in _font_cache:
        return _font_cache[key]
    paths = {
        "mono":  ["C:/Windows/Fonts/consola.ttf", "C:/Windows/Fonts/cour.ttf"],
        "sans":  ["C:/Windows/Fonts/arial.ttf", "C:/Windows/Fonts/segoeui.ttf"],
        "bold":  ["C:/Windows/Fonts/arialbd.ttf", "C:/Windows/Fonts/segoeuib.ttf"],
    }
    for p in paths.get(name, paths["sans"]):
        if os.path.exists(p):
            f = ImageFont.truetype(p, size)
            _font_cache[key] = f
            return f
    try:
        f = ImageFont.truetype("arial.ttf", size)
    except Exception:
        f = ImageFont.load_default()
    _font_cache[key] = f
    return f

FONT_MONO = lambda sz: _load_font("mono", sz)
FONT_SANS = lambda sz: _load_font("sans", sz)
FONT_BOLD = lambda sz: _load_font("bold", sz)

# ─── Color helpers ────────────────────────────────────────────────────────────

def _hex(color: str) -> tuple[int, int, int]:
    c = color.lstrip("#")
    if len(c) < 6:
        c = c * 2  # handle short hex
    return (int(c[0:2], 16), int(c[2:4], 16), int(c[4:6], 16))

def _hex_a(color: str, alpha: int) -> tuple[int, int, int, int]:
    r, g, b = _hex(color)
    return (r, g, b, alpha)

def _brighten(color: str, factor: float = 1.3) -> tuple[int, int, int]:
    r, g, b = _hex(color)
    return (min(255, int(r * factor)), min(255, int(g * factor)), min(255, int(b * factor)))

def _dim(color: str, factor: float = 0.5) -> tuple[int, int, int]:
    r, g, b = _hex(color)
    return (int(r * factor), int(g * factor), int(b * factor))

# ─── Drawing primitives ──────────────────────────────────────────────────────

def _draw_glow_circle(img: Image.Image, cx: int, cy: int, r: int, color: str, intensity: int = 40) -> None:
    """Draw a soft glow behind a circle for emphasis."""
    glow = Image.new("RGBA", (r * 6, r * 6), (0, 0, 0, 0))
    gd = ImageDraw.Draw(glow)
    cr, cg, cb = _hex(color)
    for i in range(3, 0, -1):
        gr = r + i * 8
        a = intensity // i
        gd.ellipse([r * 3 - gr, r * 3 - gr, r * 3 + gr, r * 3 + gr],
                    fill=(cr, cg, cb, a))
    glow = glow.filter(ImageFilter.GaussianBlur(radius=6))
    img.paste(glow, (cx - r * 3, cy - r * 3), glow)

def _draw_rounded_box(draw: ImageDraw.Draw, bbox: list, fill, outline=None, radius: int = 10, width: int = 2):
    """Draw a rounded rectangle with optional outline."""
    draw.rounded_rectangle(bbox, radius=radius, fill=fill, outline=outline, width=width)

def _center_text(draw: ImageDraw.Draw, text: str, cx: int, cy: int, font, fill) -> None:
    """Draw text centered at (cx, cy)."""
    bbox = draw.textbbox((0, 0), text, font=font)
    tw, th = bbox[2] - bbox[0], bbox[3] - bbox[1]
    draw.text((cx - tw // 2, cy - th // 2), text, fill=fill, font=font)

# ─── Keyword coloring for code ────────────────────────────────────────────────

_PY_KW = set("def class return if else elif for while import from as try except "
             "finally with raise pass break continue lambda yield async await "
             "True False None in not and or is".split())
_PY_BUILTIN = set("print len range int str list dict set tuple map filter sorted "
                  "enumerate zip min max sum abs round type isinstance".split())

_CPP_KW = set("int long double void string vector map set pair auto const struct "
              "using namespace return if else for while do switch case break continue "
              "true false nullptr sizeof template typename class new delete throw try "
              "catch static inline constexpr typedef bool char float short unsigned "
              "signed include define".split())
_CPP_BUILTIN = set("cout cin endl sort reverse push_back emplace_back begin end size "
                   "empty front back first second lower_bound upper_bound make_pair "
                   "INT_MAX LLONG_MAX INT_MIN LLONG_MIN min max abs swap fill "
                   "accumulate priority_queue unordered_map unordered_set bitset "
                   "greater less to_string stoi stoll getline memset".split())

_KW_COLOR   = _hex("#C792EA")
_BLT_COLOR  = _hex("#82AAFF")
_STR_COLOR  = _hex("#C3E88D")
_NUM_COLOR  = _hex("#F78C6C")
_CMT_COLOR  = _hex("#546E7A")
_DEF_COLOR  = _hex("#EEFFFF")
_FUNC_COLOR = _hex("#82AAFF")
_PREPR_COLOR = _hex("#89DDFF")  # preprocessor directives

def _detect_lang(label: str) -> str:
    """Detect language from show_code label field."""
    label_lower = label.lower()
    if label_lower.endswith(".cpp") or label_lower.endswith(".cc") or label_lower.endswith(".h"):
        return "cpp"
    if label_lower.endswith(".py"):
        return "py"
    # Heuristic: if label contains "solution" without extension, default to cpp for Coding
    return "cpp" if "solution" in label_lower else "py"

# ─── LaTeX via matplotlib mathtext → PIL ──────────────────────────────────────

def _render_latex(latex: str, fontsize: int = 32, color: str = WHITE) -> Image.Image:
    fig = plt.figure(figsize=(8, 1.2), facecolor="none")
    try:
        fig.text(0.5, 0.5, f"${latex}$", fontsize=fontsize, ha="center", va="center",
                 color=color, fontfamily="DejaVu Sans")
    except Exception:
        fig.clf()
        fig.text(0.5, 0.5, latex, fontsize=fontsize, ha="center", va="center",
                 color=color, fontfamily="DejaVu Sans")
    tmp = os.path.join(tempfile.gettempdir(), "_algo_latex.png")
    fig.savefig(tmp, dpi=150, transparent=True, bbox_inches="tight", pad_inches=0.05)
    plt.close(fig)
    return Image.open(tmp).convert("RGBA")

# ─── Frame creation ──────────────────────────────────────────────────────────

def _blank() -> Image.Image:
    """Dark gradient background."""
    img = Image.new("RGBA", (W, H), _hex_a(BG, 255))
    draw = ImageDraw.Draw(img)
    # Subtle vertical gradient
    for y in range(H):
        t = y / H
        r = int(20 + t * 10)
        g = int(20 + t * 8)
        b = int(25 + t * 13)
        draw.line([(0, y), (W, y)], fill=(r, g, b, 255))
    # Subtle grid dots for texture
    for gx in range(0, W, 60):
        for gy in range(0, H, 60):
            draw.point((gx, gy), fill=(255, 255, 255, 12))
    return img

# ─── Step renderers ───────────────────────────────────────────────────────────

def _render_show_code(img: Image.Image, anim: dict, x0: int, y0: int, w: int, h: int) -> None:
    draw = ImageDraw.Draw(img)
    code = anim.get("code", "")
    highlights = set(anim.get("highlight_lines", []))
    font = FONT_MONO(17)
    line_h = 26
    pad = 20
    num_w = 52

    # Language-aware keyword sets
    lang = _detect_lang(anim.get("label", ""))
    if lang == "cpp":
        kw_set, blt_set = _CPP_KW, _CPP_BUILTIN
    else:
        kw_set, blt_set = _PY_KW, _PY_BUILTIN

    # Panel with shadow
    shadow_off = 4
    draw.rounded_rectangle([x0 + shadow_off, y0 + shadow_off, x0 + w + shadow_off, y0 + h + shadow_off],
                           radius=14, fill=(0, 0, 0, 80))
    draw.rounded_rectangle([x0, y0, x0 + w, y0 + h], radius=14, fill=_hex(PANEL_BG))

    # Title bar with gradient feel
    title = anim.get("label", "Code")
    title_font = FONT_BOLD(18)
    bar_h = 42
    draw.rounded_rectangle([x0, y0, x0 + w, y0 + bar_h], radius=14, fill=_hex(ACCENT))
    draw.rectangle([x0, y0 + 14, x0 + w, y0 + bar_h], fill=_hex(ACCENT))
    # Traffic light dots
    for i, dc in enumerate(["#FF5F57", "#FFBD2E", "#28CA42"]):
        draw.ellipse([x0 + 16 + i * 22, y0 + 13, x0 + 30 + i * 22, y0 + 27], fill=_hex(dc))
    draw.text((x0 + 90, y0 + 10), title, fill=_hex(WHITE), font=title_font)

    # Line number gutter
    draw.rectangle([x0, y0 + bar_h, x0 + num_w + pad, y0 + h], fill=_dim(PANEL_BG, 0.7))

    lines = code.split("\n")
    y = y0 + bar_h + 12
    for i, line in enumerate(lines):
        if y + line_h > y0 + h - 10:
            break
        ln = i + 1
        if ln in highlights:
            # Subtle semi-transparent highlight overlay
            hi_x1, hi_y1 = x0 + num_w + pad - 2, y - 2
            hi_x2, hi_y2 = x0 + w - 6, y + line_h
            hi_w, hi_h = hi_x2 - hi_x1, hi_y2 - hi_y1
            if hi_w > 0 and hi_h > 0:
                overlay = Image.new("RGBA", (hi_w, hi_h), _hex_a(ACCENT, 25))
                img.paste(overlay, (hi_x1, hi_y1), overlay)
            # Thin gold accent bar on the left edge
            draw.rectangle([hi_x1, hi_y1, hi_x1 + 4, hi_y2], fill=_hex(GOLD))

        # Line number
        ln_color = _hex(GOLD) if ln in highlights else _hex(DIMGREY)
        draw.text((x0 + pad, y), str(ln).rjust(3), fill=ln_color, font=font)

        # Syntax coloring (language-aware)
        x = x0 + num_w + pad + 10
        in_comment = False
        prev_was_def = False
        for token in re.split(r'(\s+|"[^"]*"|\'[^\']*\')', line):
            if not token:
                continue
            stripped = token.strip()
            # Comment detection: // for C++, # for Python
            if lang == "cpp":
                if token.lstrip().startswith("//"):
                    in_comment = True
            else:
                if token.lstrip().startswith("#"):
                    in_comment = True
            # Preprocessor: #include, #define (C++)
            if lang == "cpp" and stripped.startswith("#"):
                color = _PREPR_COLOR
            elif in_comment:
                color = _CMT_COLOR
            elif prev_was_def and stripped:
                color = _FUNC_COLOR
                prev_was_def = False
            elif stripped in kw_set:
                color = _KW_COLOR
                if stripped in ("def", "class"):
                    prev_was_def = True
            elif stripped in blt_set:
                color = _BLT_COLOR
            elif token.startswith('"') or token.startswith("'"):
                color = _STR_COLOR
            elif re.match(r'^-?\d+\.?\d*$', stripped):
                color = _NUM_COLOR
            else:
                color = _DEF_COLOR
            draw.text((x, y), token, fill=color, font=font)
            bbox = draw.textbbox((0, 0), token, font=font)
            x += bbox[2] - bbox[0]
        y += line_h


def _render_show_array(img: Image.Image, anim: dict, x0: int, y0: int, w: int, h: int) -> None:
    draw = ImageDraw.Draw(img)
    values = anim.get("values", [])
    highlights = anim.get("highlights", {})
    caption = anim.get("caption", "")
    label = anim.get("label", "")

    if not values:
        return

    n = len(values)
    box_size = min(90, max(50, (w - 120) // max(n, 1)))
    gap = 4
    total_w = n * box_size + (n - 1) * gap
    start_x = x0 + (w - total_w) // 2
    cy = y0 + h // 2

    # Label
    if label:
        font_lbl = FONT_BOLD(26)
        draw.text((x0 + (w - len(label) * 14) // 2, cy - box_size - 50), label,
                  fill=_hex(LTPUR), font=font_lbl)

    font_val = FONT_MONO(min(26, box_size // 2 + 4))
    font_idx = FONT_MONO(16)
    # Use labels from the animation if provided (e.g. node names as indices)
    index_labels = anim.get("index_labels", None)

    for i, val in enumerate(values):
        bx = start_x + i * (box_size + gap)
        hi_color = highlights.get(str(i), highlights.get(i, None))
        is_hi = hi_color is not None

        if is_hi:
            # Glow effect for highlighted cells
            _draw_glow_circle(img, bx + box_size // 2, cy, box_size // 2, hi_color, intensity=55)

        # Even non-highlighted cells get a subtle border and slightly brighter fill
        fill = _hex(hi_color) if is_hi else _dim(PANEL_BG, 1.2)
        outline = _brighten(hi_color, 1.4) if is_hi else _hex(GREY)
        _draw_rounded_box(draw, [bx, cy - box_size // 2, bx + box_size, cy + box_size // 2],
                         fill=fill, outline=outline, radius=10, width=3 if is_hi else 2)

        # Value — white for highlighted, light for normal
        txt = str(val)
        txt_color = _hex(WHITE) if is_hi else _hex("#E5E7EB")
        _center_text(draw, txt, bx + box_size // 2, cy, font_val, txt_color)

        # Index below — always visible with decent contrast
        idx_label = str(index_labels[i]) if index_labels and i < len(index_labels) else str(i)
        idx_color = _hex(GOLD) if is_hi else _hex(LTPUR)
        _center_text(draw, idx_label, bx + box_size // 2, cy + box_size // 2 + 20, font_idx, idx_color)

    # Caption
    if caption:
        font_cap = FONT_SANS(20)
        bbox = draw.textbbox((0, 0), caption, font=font_cap)
        tw = bbox[2] - bbox[0]
        draw.text((x0 + (w - tw) // 2, cy + box_size // 2 + 50), caption,
                  fill=_hex(GOLD), font=font_cap)


def _render_show_graph_ds(img: Image.Image, anim: dict, x0: int, y0: int, w: int, h: int) -> None:
    draw = ImageDraw.Draw(img)
    nodes = anim.get("nodes", [])
    edges = anim.get("edges", [])
    highlights = anim.get("highlights", {})
    # Distance labels: {"A": "0", "B": "4", ...} — shown as badges on nodes
    distances = anim.get("distances", {})

    if not nodes:
        return

    cx, cy = x0 + w // 2, y0 + h // 2 - 20
    radius = min(w, h) // 3
    n = len(nodes)
    node_map = {}

    for i, node in enumerate(nodes):
        nid = str(node.get("id", node.get("label", i)))
        label = str(node.get("label", nid))
        if "x" in node and "y" in node:
            nx = x0 + int(node["x"] * w)
            ny = y0 + int(node["y"] * h)
        else:
            angle = 2 * math.pi * i / n - math.pi / 2
            nx = cx + int(radius * math.cos(angle))
            ny = cy + int(radius * math.sin(angle))
        node_map[nid] = (nx, ny, label)

    # Draw edges
    node_r = 32
    font_w = FONT_BOLD(18)
    for edge in edges:
        fid = str(edge.get("from", ""))
        tid = str(edge.get("to", ""))
        if fid not in node_map or tid not in node_map:
            continue
        fx, fy, _ = node_map[fid]
        tx, ty, _ = node_map[tid]
        e_color_str = edge.get("color", DIMGREY)
        e_color = _hex(e_color_str)

        # Shorten line to not overlap node circles
        dx, dy = tx - fx, ty - fy
        dist = math.sqrt(dx * dx + dy * dy) or 1
        ux, uy = dx / dist, dy / dist
        sx = fx + int(ux * (node_r + 4))
        sy = fy + int(uy * (node_r + 4))
        ex = tx - int(ux * (node_r + 4))
        ey = ty - int(uy * (node_r + 4))

        # Highlighted edges are thicker with glow
        is_edge_hi = e_color_str not in (DIMGREY, GREY, "#374151", "#6B7280")
        lw = 4 if is_edge_hi else 2
        if is_edge_hi:
            # Glow line
            draw.line([(sx, sy), (ex, ey)], fill=_hex_a(e_color_str, 60)[:3], width=lw + 6)
        draw.line([(sx, sy), (ex, ey)], fill=e_color, width=lw)

        # Arrowhead
        tip_x = ex
        tip_y = ey
        perp_x, perp_y = -uy, ux
        s = 10 if is_edge_hi else 7
        draw.polygon([
            (tip_x, tip_y),
            (tip_x - int(ux * 16) + int(perp_x * s), tip_y - int(uy * 16) + int(perp_y * s)),
            (tip_x - int(ux * 16) - int(perp_x * s), tip_y - int(uy * 16) - int(perp_y * s)),
        ], fill=e_color)

        # Weight label — pill shaped background
        weight = edge.get("weight")
        if weight is not None:
            mx, my = (fx + tx) // 2, (fy + ty) // 2
            # Offset perpendicular to edge
            off_x = int(perp_x * 18)
            off_y = int(perp_y * 18)
            wt = str(weight)
            wbbox = draw.textbbox((0, 0), wt, font=font_w)
            wtw = wbbox[2] - wbbox[0]
            pill_x = mx + off_x - wtw // 2 - 8
            pill_y = my + off_y - 12
            draw.rounded_rectangle([pill_x, pill_y, pill_x + wtw + 16, pill_y + 24],
                                   radius=12, fill=_hex_a(BG, 220)[:3], outline=_hex(GOLD), width=1)
            draw.text((pill_x + 8, pill_y + 3), wt, fill=_hex(GOLD), font=font_w)

    # Draw nodes
    font_n = FONT_BOLD(22)
    font_dist = FONT_BOLD(16)
    for nid, (nx, ny, label) in node_map.items():
        n_color_str = highlights.get(nid, BLUE)
        is_hi = nid in highlights

        # Glow for highlighted nodes
        if is_hi:
            _draw_glow_circle(img, nx, ny, node_r, n_color_str, intensity=60)

        # Node circle with gradient-like fill
        n_color = _hex(n_color_str)
        n_outline = _brighten(n_color_str, 1.3)
        draw.ellipse([nx - node_r, ny - node_r, nx + node_r, ny + node_r],
                     fill=n_color, outline=n_outline, width=3)
        # Inner highlight for depth
        inner_r = node_r - 6
        draw.ellipse([nx - inner_r, ny - inner_r + 2, nx + inner_r, ny + inner_r + 2],
                     fill=_brighten(n_color_str, 1.15), outline=None)

        # Node label
        _center_text(draw, label, nx, ny, font_n, _hex(WHITE))

        # Distance badge — shown below the node
        dist_val = distances.get(nid, distances.get(label))
        if dist_val is not None:
            dist_str = str(dist_val)
            dbbox = draw.textbbox((0, 0), dist_str, font=font_dist)
            dtw = dbbox[2] - dbbox[0]
            badge_x = nx - dtw // 2 - 10
            badge_y = ny + node_r + 8
            # Badge pill
            badge_color = n_color_str if is_hi else ACCENT
            draw.rounded_rectangle([badge_x, badge_y, badge_x + dtw + 20, badge_y + 24],
                                   radius=12, fill=_hex(badge_color),
                                   outline=_brighten(badge_color, 1.2), width=2)
            draw.text((badge_x + 10, badge_y + 3), dist_str, fill=_hex(WHITE), font=font_dist)


def _render_show_tree(img: Image.Image, anim: dict, x0: int, y0: int, w: int, h: int) -> None:
    draw = ImageDraw.Draw(img)
    nodes = anim.get("nodes", [])
    highlights = anim.get("highlights", {})

    if not nodes:
        return

    children_map: dict[str, list[str]] = {}
    label_map: dict[str, str] = {}
    for node in nodes:
        nid = str(node.get("id", node.get("label", "")))
        label_map[nid] = str(node.get("label", nid))
        children_map[nid] = [str(c) for c in node.get("children", [])]

    root = str(nodes[0].get("id", nodes[0].get("label", "0")))
    layers: list[list[str]] = []
    visited = {root}
    queue = [root]
    while queue:
        layers.append(queue[:])
        next_q = []
        for nid in queue:
            for cid in children_map.get(nid, []):
                if cid not in visited:
                    visited.add(cid)
                    next_q.append(cid)
        queue = next_q

    num_layers = len(layers)
    layer_h = min(140, h // (num_layers + 1))
    positions: dict[str, tuple[int, int]] = {}

    for li, layer in enumerate(layers):
        n = len(layer)
        layer_w = w // (n + 1)
        for ni, nid in enumerate(layer):
            px = x0 + layer_w * (ni + 1)
            py = y0 + 60 + layer_h * li
            positions[nid] = (px, py)

    node_r = 26

    # Draw edges with slight curves
    for nid, children in children_map.items():
        if nid not in positions:
            continue
        px, py = positions[nid]
        for cid in children:
            if cid in positions:
                cpx, cpy = positions[cid]
                draw.line([(px, py + node_r), (cpx, cpy - node_r)],
                         fill=_hex(DIMGREY), width=2)

    # Draw nodes
    font_n = FONT_BOLD(20)
    for nid, (px, py) in positions.items():
        n_color_str = highlights.get(nid, BLUE)
        is_hi = nid in highlights
        if is_hi:
            _draw_glow_circle(img, px, py, node_r, n_color_str, intensity=50)
        draw.ellipse([px - node_r, py - node_r, px + node_r, py + node_r],
                     fill=_hex(n_color_str), outline=_brighten(n_color_str, 1.3), width=3)
        label = label_map.get(nid, nid)
        _center_text(draw, label, px, py, font_n, _hex(WHITE))


def _render_show_stack_queue(img: Image.Image, anim: dict, x0: int, y0: int, w: int, h: int) -> None:
    draw = ImageDraw.Draw(img)
    values = anim.get("values", [])
    mode = anim.get("mode", "stack")
    label = anim.get("label", mode.capitalize())
    highlights = anim.get("highlights", {})

    font_val = FONT_MONO(24)
    font_lbl = FONT_BOLD(24)

    # Title centered
    _center_text(draw, label, x0 + w // 2, y0 + 30, font_lbl, _hex(LTPUR))

    box_w, box_h = 100, 50
    gap = 6

    if mode == "queue":
        total = (box_w + gap) * len(values) - gap
        sx = x0 + (w - total) // 2
        cy = y0 + h // 2
        for i, val in enumerate(values):
            bx = sx + i * (box_w + gap)
            hi = highlights.get(str(i), highlights.get(i, None))
            is_hi = hi is not None
            fill = _hex(hi) if is_hi else _hex(PANEL_BG)
            outline = _brighten(hi, 1.3) if is_hi else _hex(DIMGREY)
            if is_hi:
                _draw_glow_circle(img, bx + box_w // 2, cy, 20, hi, intensity=30)
            _draw_rounded_box(draw, [bx, cy - box_h // 2, bx + box_w, cy + box_h // 2],
                             fill=fill, outline=outline, radius=8, width=3 if is_hi else 2)
            _center_text(draw, str(val), bx + box_w // 2, cy, font_val, _hex(WHITE))
        # Arrow showing direction
        if len(values) > 1:
            font_dir = FONT_SANS(14)
            draw.text((sx - 40, cy - 8), "OUT", fill=_hex(GREEN), font=font_dir)
            draw.text((sx + total + 10, cy - 8), "IN", fill=_hex(AMBER), font=font_dir)
    else:
        total = (box_h + gap) * len(values) - gap
        lcx = x0 + w // 2
        sy = y0 + (h - total) // 2 + 20
        for i, val in enumerate(values):
            by = sy + i * (box_h + gap)
            hi = highlights.get(str(i), highlights.get(i, None))
            is_hi = hi is not None
            fill = _hex(hi) if is_hi else _hex(PANEL_BG)
            outline = _brighten(hi, 1.3) if is_hi else _hex(DIMGREY)
            if is_hi:
                _draw_glow_circle(img, lcx, by + box_h // 2, 20, hi, intensity=30)
            _draw_rounded_box(draw, [lcx - box_w, by, lcx + box_w, by + box_h],
                             fill=fill, outline=outline, radius=8, width=3 if is_hi else 2)
            _center_text(draw, str(val), lcx, by + box_h // 2, font_val, _hex(WHITE))
        # Top label
        if values:
            font_dir = FONT_SANS(14)
            draw.text((lcx + box_w + 10, sy + 12), "TOP", fill=_hex(GREEN), font=font_dir)


def _render_show_table(img: Image.Image, anim: dict, x0: int, y0: int, w: int, h: int) -> None:
    draw = ImageDraw.Draw(img)
    rows = anim.get("rows", [])
    row_labels = anim.get("row_labels", [])
    col_labels = anim.get("col_labels", [])
    highlights = anim.get("highlights", {})
    label = anim.get("label", "")

    if not rows:
        return

    num_rows = len(rows)
    num_cols = max(len(r) for r in rows) if rows else 0
    cell_w = min(90, (w - 140) // max(num_cols + 1, 1))
    cell_h = min(50, (h - 100) // max(num_rows + 1, 1))
    font_val = FONT_MONO(20)
    font_lbl = FONT_BOLD(17)
    font_title = FONT_BOLD(24)

    if label:
        _center_text(draw, label, x0 + w // 2, y0 + 20, font_title, _hex(LTPUR))

    offset_x = x0 + (w - cell_w * (num_cols + 1)) // 2
    offset_y = y0 + 60

    # Column labels
    for c, cl in enumerate(col_labels):
        ccx = offset_x + (c + 1) * cell_w + cell_w // 2
        _center_text(draw, str(cl), ccx, offset_y + cell_h // 2, font_lbl, _hex(GOLD))

    for r, row in enumerate(rows):
        ry = offset_y + (r + 1) * cell_h
        if r < len(row_labels):
            _center_text(draw, str(row_labels[r]), offset_x + cell_w // 2, ry + cell_h // 2,
                        font_lbl, _hex(GOLD))
        for c, val in enumerate(row):
            ccx = offset_x + (c + 1) * cell_w
            key = f"{r},{c}"
            hi = highlights.get(key)
            is_hi = hi is not None
            fill = _hex(hi) if is_hi else _hex(PANEL_BG)
            outline = _brighten(hi, 1.2) if is_hi else _hex(DIMGREY)
            _draw_rounded_box(draw, [ccx + 2, ry + 2, ccx + cell_w - 2, ry + cell_h - 2],
                             fill=fill, outline=outline, radius=6, width=2)
            txt_color = _hex(WHITE) if is_hi else _hex("#D1D5DB")
            _center_text(draw, str(val), ccx + cell_w // 2, ry + cell_h // 2, font_val, txt_color)


def _render_show_pointer(img: Image.Image, anim: dict, x0: int, y0: int, w: int, h: int) -> None:
    draw = ImageDraw.Draw(img)
    index = anim.get("index", 0)
    array_len = anim.get("array_len", 10)
    plabel = anim.get("label", "")
    color = anim.get("color", GOLD)

    box_size = min(90, max(50, (w - 120) // max(array_len, 1)))
    gap = 4
    total_w = array_len * (box_size + gap) - gap
    start_x = x0 + (w - total_w) // 2
    ptr_x = start_x + index * (box_size + gap) + box_size // 2
    ptr_y = y0 + h // 2 + 60

    s = 14
    draw.polygon([(ptr_x, ptr_y - s), (ptr_x - s, ptr_y + s), (ptr_x + s, ptr_y + s)],
                 fill=_hex(color))
    if plabel:
        font = FONT_BOLD(18)
        _center_text(draw, plabel, ptr_x, ptr_y + s + 16, font, _hex(color))


def _render_show_text(img: Image.Image, anim: dict, x0: int, y0: int, w: int, h: int) -> None:
    draw = ImageDraw.Draw(img)
    text = _strip_dollar(anim.get("text", ""))
    color = anim.get("color", TEAL)
    font = FONT_SANS(28)

    wrapped = textwrap.fill(text, width=52)
    lines = wrapped.split("\n")
    line_h = 40
    total_h = len(lines) * line_h

    # Auto-sized card centered on screen
    card_pad_x, card_pad_y = 60, 36
    card_w = min(w - 160, 900)
    card_h = total_h + card_pad_y * 2
    card_x = x0 + (w - card_w) // 2
    card_y = y0 + (h - card_h) // 2

    # Shadow
    draw.rounded_rectangle([card_x + 4, card_y + 4, card_x + card_w + 4, card_y + card_h + 4],
                           radius=16, fill=(0, 0, 0, 50))
    # Card background
    draw.rounded_rectangle([card_x, card_y, card_x + card_w, card_y + card_h],
                           radius=16, fill=_hex(PANEL_BG), outline=_hex(DIMGREY), width=1)
    # Left accent bar
    draw.rounded_rectangle([card_x, card_y, card_x + 6, card_y + card_h],
                           radius=3, fill=_hex(color))

    # Text content — centered in card
    text_y = card_y + card_pad_y
    for i, line in enumerate(lines):
        bbox = draw.textbbox((0, 0), line, font=font)
        tw = bbox[2] - bbox[0]
        draw.text((card_x + (card_w - tw) // 2, text_y + i * line_h), line, fill=_hex(WHITE), font=font)


def _render_write_expr(img: Image.Image, anim: dict, x0: int, y0: int, w: int, h: int) -> None:
    expr = anim.get("expr", "")
    if not expr:
        return
    try:
        latex_img = _render_latex(expr, fontsize=36, color=WHITE)
        lw, lh = latex_img.size
        max_w, max_h = w - 80, h - 80
        scale = min(max_w / lw, max_h / lh, 1.5)
        new_w, new_h = int(lw * scale), int(lh * scale)
        latex_img = latex_img.resize((new_w, new_h), Image.LANCZOS)
        px = x0 + (w - new_w) // 2
        py = y0 + (h - new_h) // 2
        img.paste(latex_img, (px, py), latex_img)
    except Exception:
        _render_show_text(img, {"text": expr}, x0, y0, w, h)


def _strip_dollar(text: str) -> str:
    """Remove $...$ delimiters so bullet text renders cleanly as plain text."""
    return re.sub(r'\$([^$]+)\$', r'\1', text)

def _render_show_approach(img: Image.Image, anim: dict, x0: int, y0: int, w: int, h: int) -> None:
    draw = ImageDraw.Draw(img)
    title = anim.get("title", "Approach")
    bullets = [_strip_dollar(b) for b in anim.get("bullets", [])]
    color = anim.get("color", ACCENT)

    font_title = FONT_BOLD(30)
    font_bullet = FONT_SANS(22)

    # Measure content height first to auto-size card
    content_h = 90  # title + divider + padding
    for bullet in bullets:
        wrapped = textwrap.fill(bullet, width=55)
        content_h += wrapped.count("\n") * 30 + 44
    content_h += 30  # bottom padding

    card_w = min(w - 160, 1000)
    card_h = max(content_h, 160)  # minimum height
    card_x = x0 + (w - card_w) // 2
    card_y = y0 + (h - card_h) // 2  # vertically center

    # Shadow
    draw.rounded_rectangle([card_x + 5, card_y + 5, card_x + card_w + 5, card_y + card_h + 5],
                           radius=16, fill=(0, 0, 0, 60))
    # Card
    draw.rounded_rectangle([card_x, card_y, card_x + card_w, card_y + card_h],
                           radius=16, fill=_hex(PANEL_BG), outline=_hex(DIMGREY), width=1)
    # Left accent bar
    draw.rounded_rectangle([card_x, card_y, card_x + 8, card_y + card_h],
                           radius=4, fill=_hex(color))

    # Title
    draw.text((card_x + 32, card_y + 28), title, fill=_hex(GOLD), font=font_title)
    # Divider
    draw.line([(card_x + 32, card_y + 70), (card_x + card_w - 32, card_y + 70)],
             fill=_hex(DIMGREY), width=1)

    # Bullets
    by = card_y + 90
    for bullet in bullets:
        wrapped = textwrap.fill(bullet, width=55)
        # Bullet dot
        draw.ellipse([card_x + 38, by + 8, card_x + 48, by + 18], fill=_hex(color))
        draw.text((card_x + 60, by), wrapped, fill=_hex("#D1D5DB"), font=font_bullet)
        by += wrapped.count("\n") * 30 + 44


def _render_show_complexity(img: Image.Image, anim: dict, x0: int, y0: int, w: int, h: int) -> None:
    draw = ImageDraw.Draw(img)
    time_c = anim.get("time", "")
    space_c = anim.get("space", "")

    # Card
    card_x = x0 + 200
    card_y = y0 + h // 2 - 120
    card_w = w - 400
    card_h = 240
    draw.rounded_rectangle([card_x + 4, card_y + 4, card_x + card_w + 4, card_y + card_h + 4],
                           radius=16, fill=(0, 0, 0, 60))
    draw.rounded_rectangle([card_x, card_y, card_x + card_w, card_y + card_h],
                           radius=16, fill=_hex(PANEL_BG), outline=_hex(DIMGREY), width=1)

    font_title = FONT_BOLD(28)
    font_label = FONT_BOLD(24)
    font_val = FONT_MONO(32)

    _center_text(draw, "Complexity Analysis", card_x + card_w // 2, card_y + 35, font_title, _hex(LTPUR))
    draw.line([(card_x + 40, card_y + 60), (card_x + card_w - 40, card_y + 60)],
             fill=_hex(DIMGREY), width=1)

    row_y = card_y + 85
    if time_c:
        draw.text((card_x + 60, row_y), "Time:", fill=_hex(TEAL), font=font_label)
        draw.text((card_x + 200, row_y), time_c, fill=_hex(GOLD), font=font_val)
    if space_c:
        draw.text((card_x + 60, row_y + 60), "Space:", fill=_hex(TEAL), font=font_label)
        draw.text((card_x + 200, row_y + 60), space_c, fill=_hex(GOLD), font=font_val)


# ─── Dispatch ─────────────────────────────────────────────────────────────────

_RENDERERS = {
    "show_code":        _render_show_code,
    "show_array":       _render_show_array,
    "show_graph_ds":    _render_show_graph_ds,
    "show_tree":        _render_show_tree,
    "show_stack_queue": _render_show_stack_queue,
    "show_table":       _render_show_table,
    "show_pointer":     _render_show_pointer,
    "show_text":        _render_show_text,
    "write_expr":       _render_write_expr,
    "show_approach":    _render_show_approach,
    "show_complexity":  _render_show_complexity,
}

def _render_step_frame(step: dict) -> Image.Image:
    img = _blank()
    anim = step.get("animation", {})
    kind = anim.get("type", "")

    if kind == "clear":
        return img

    renderer = _RENDERERS.get(kind)
    if renderer is None:
        narration = step.get("narration", "")
        _render_show_text(img, {"text": narration or kind}, 60, 60, W - 120, H - 120)
        return img

    margin = 60
    renderer(img, anim, margin, margin, W - 2 * margin, H - 2 * margin)
    return img


# ─── Crossfade ────────────────────────────────────────────────────────────────

def _crossfade(img_a: Image.Image, img_b: Image.Image, alpha: float) -> Image.Image:
    return Image.blend(img_a.convert("RGB"), img_b.convert("RGB"), alpha).convert("RGBA")


# ─── Main pipeline ────────────────────────────────────────────────────────────

def render_algo_script(
    script: dict,
    job_id: str,
    level: str = "High School",
    question: str = "",
    explanation: str = "",
    on_progress: callable = None,
    subject: str = "Algo",
) -> str:
    def _progress(msg: str):
        print(f"[algo_render:{job_id}] {msg}", flush=True)
        if on_progress:
            on_progress(msg)

    import tempfile as _tempfile

    with _tempfile.TemporaryDirectory() as tmp_dir:
        steps = script.get("steps", [])
        if not steps:
            raise RuntimeError("No steps to render")

        narrations = [s.get("narration", "") for s in steps]

        _progress("Generating audio...")
        audio_paths, audio_durs = _generate_audio_files(narrations, tmp_dir)
        total_audio = sum(audio_durs)
        print(f"[algo_render:{job_id}] Audio: {total_audio:.1f}s across {len(audio_durs)} clips", flush=True)

        _progress("Rendering frames...")
        frames_dir = os.path.join(tmp_dir, "frames")
        os.makedirs(frames_dir)
        frame_idx = 0

        prev_img = None
        for si, step in enumerate(steps):
            anim = step.get("animation", {})
            kind = anim.get("type", "")
            if kind == "pause":
                dur = anim.get("duration", 1.0)
                hold_frames = max(1, int(dur * FPS))
                if prev_img:
                    for _ in range(hold_frames):
                        prev_img.convert("RGB").save(os.path.join(frames_dir, f"frame_{frame_idx:05d}.png"))
                        frame_idx += 1
                continue

            cur_img = _render_step_frame(step)

            if prev_img is not None and CROSSFADE_FRAMES > 0:
                for cf in range(CROSSFADE_FRAMES):
                    alpha = (cf + 1) / (CROSSFADE_FRAMES + 1)
                    blended = _crossfade(prev_img, cur_img, alpha)
                    blended.convert("RGB").save(os.path.join(frames_dir, f"frame_{frame_idx:05d}.png"))
                    frame_idx += 1

            dur = audio_durs[si] if si < len(audio_durs) else 3.0
            hold_frames = max(1, int(dur * FPS) - CROSSFADE_FRAMES)
            for _ in range(hold_frames):
                cur_img.convert("RGB").save(os.path.join(frames_dir, f"frame_{frame_idx:05d}.png"))
                frame_idx += 1

            prev_img = cur_img

        if frame_idx == 0:
            raise RuntimeError("No frames generated")

        _progress("Combining audio...")
        combined_audio = AudioSegment.empty()
        for p in audio_paths:
            try:
                combined_audio += AudioSegment.from_mp3(p)
            except Exception:
                combined_audio += AudioSegment.silent(duration=3000)

        combined_path = os.path.join(tmp_dir, "combined.mp3")
        combined_audio.export(combined_path, format="mp3")

        _progress("Encoding video...")
        out_dir = str(OUT_DIR / job_id)
        os.makedirs(out_dir, exist_ok=True)
        mp4_path = os.path.join(out_dir, "output.mp4")

        cmd = [
            "ffmpeg", "-y",
            "-framerate", str(FPS),
            "-i", os.path.join(frames_dir, "frame_%05d.png"),
            "-i", combined_path,
            "-c:v", "libx264", "-preset", "fast",
            "-pix_fmt", "yuv420p",
            "-c:a", "aac", "-b:a", "192k",
            "-shortest",
            mp4_path,
        ]
        print(f"[algo_render:{job_id}] FFmpeg cmd: {' '.join(cmd[:6])}...", flush=True)
        result = subprocess.run(cmd, capture_output=True, text=True, timeout=300)
        if result.returncode != 0:
            print(f"[algo_render:{job_id}] FFmpeg stderr: {result.stderr[-500:]}", flush=True)
            raise RuntimeError(f"FFmpeg failed: {result.stderr[-300:]}")

        _progress("Done!")
        print(f"[algo_render:{job_id}] Output: {mp4_path}", flush=True)
        return mp4_path

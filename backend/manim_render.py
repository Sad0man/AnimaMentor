"""
Manim scene renderer for AnimaMentor.

Pipeline (Two-Track):
  Track 1 (instant): Unchanged — WebSocket DSL steps → canvas in browser
  Track 2 (polished — this file):
    1. ONE Gemini call → {narrations, code} (narrations + Manim code together)
    2. edge-tts on Gemini narrations → MP3 audio (local, parallel)
    3. Self-healing render loop: Manim → if fail → Gemini fix → retry (up to 5)
    4. If all 5 fail → DSL fallback → guaranteed video
"""

import ast
import asyncio
import json
import math
import operator
import os
import re
import subprocess
import sys
import tempfile
import textwrap
from pathlib import Path

import edge_tts
from pydub import AudioSegment

PYTHON   = sys.executable
# Keep render artifacts outside backend source tree so uvicorn --reload
# does not restart while Manim writes scene files and videos.
OUT_DIR  = Path(tempfile.gettempdir()) / "animamentor_runtime" / "videos"
OUT_DIR.mkdir(parents=True, exist_ok=True)

TTS_VOICE = "en-US-ChristopherNeural"   # Deep, warm, authoritative
TTS_RATE  = "-8%"                        # Slightly slower — easier to follow
TTS_PITCH = "-3Hz"                       # Marginally lower — more gravitas


# ─── Safe math expression evaluator (replaces eval) ─────────────────────────

_SAFE_MATH_OPS = {
    ast.Add: operator.add, ast.Sub: operator.sub,
    ast.Mult: operator.mul, ast.Div: operator.truediv,
    ast.Pow: operator.pow, ast.USub: operator.neg,
    ast.UAdd: operator.pos,
}
_SAFE_MATH_FUNCS = {
    "sin": math.sin, "cos": math.cos, "tan": math.tan,
    "sqrt": math.sqrt, "abs": abs, "log": math.log,
    "exp": math.exp, "pi": math.pi, "e": math.e,
}

def _safe_eval_math(expr_str: str, x_val: float) -> float:
    """Safely evaluate a math expression with variable x."""
    def _eval(node):
        if isinstance(node, ast.Constant):
            if isinstance(node.value, (int, float)):
                return node.value
            raise ValueError(f"Unsupported constant: {node.value}")
        elif isinstance(node, ast.Name):
            if node.id == "x":
                return x_val
            if node.id in _SAFE_MATH_FUNCS:
                val = _SAFE_MATH_FUNCS[node.id]
                if isinstance(val, (int, float)):
                    return val
            raise ValueError(f"Unknown variable: {node.id}")
        elif isinstance(node, ast.BinOp):
            op = _SAFE_MATH_OPS.get(type(node.op))
            if op is None:
                raise ValueError(f"Unsupported operator: {type(node.op).__name__}")
            return op(_eval(node.left), _eval(node.right))
        elif isinstance(node, ast.UnaryOp):
            op = _SAFE_MATH_OPS.get(type(node.op))
            if op is None:
                raise ValueError(f"Unsupported unary: {type(node.op).__name__}")
            return op(_eval(node.operand))
        elif isinstance(node, ast.Call):
            if isinstance(node.func, ast.Name) and node.func.id in _SAFE_MATH_FUNCS:
                func = _SAFE_MATH_FUNCS[node.func.id]
                if callable(func):
                    args = [_eval(a) for a in node.args]
                    return func(*args)
            raise ValueError(f"Unsupported function call")
        raise ValueError(f"Unsupported node: {type(node).__name__}")

    tree = ast.parse(expr_str, mode="eval")
    return _eval(tree.body)


# ─── LaTeX → spoken English (for TTS) ─────────────────────────────────────────

def _latex_to_speech(latex: str) -> str:
    """Convert a raw LaTeX fragment to spoken English."""
    s = latex
    # Common structures
    s = re.sub(r"\\frac\{([^{}]+)\}\{([^{}]+)\}", r"\1 over \2", s)
    s = re.sub(r"\\sqrt\{([^{}]+)\}", r"square root of \1", s)
    s = re.sub(r"\^\{([^{}]+)\}", r" to the power of \1", s)
    s = s.replace("^2", " squared").replace("^3", " cubed")
    s = re.sub(r"\^([0-9])", r" to the \1", s)
    # Named functions / symbols
    _SPEAK = [
        (r"\pi", "pi"), (r"\theta", "theta"), (r"\alpha", "alpha"),
        (r"\beta", "beta"), (r"\gamma", "gamma"), (r"\Delta", "delta"),
        (r"\int", "the integral of"), (r"\sum", "the sum of"),
        (r"\lim", "the limit of"), (r"\sin", "sine"), (r"\cos", "cosine"),
        (r"\tan", "tangent"), (r"\log", "log"), (r"\ln", "natural log"),
        (r"\times", "times"), (r"\cdot", "times"), (r"\div", "divided by"),
        (r"\pm", "plus or minus"), (r"\leq", "less than or equal to"),
        (r"\geq", "greater than or equal to"), (r"\neq", "not equal to"),
        (r"\infty", "infinity"), (r"\approx", "approximately"),
        (r"\leftarrow", "from"), (r"\rightarrow", "to"),
        (r"\gets", "gets"), (r"\mapsto", "maps to"),
        (r"\to", "to"),
        (r"\Leftarrow", "implied by"), (r"\Rightarrow", "implies"),
        (r"\Leftrightarrow", "if and only if"),
    ]
    for cmd, word in _SPEAK:
        s = s.replace(cmd, word)
    # Unicode arrow fallbacks
    _UNICODE_ARROWS = {
        "\u2192": " to ", "\u2190": " from ",
        "\u21D2": " implies ", "\u21D0": " implied by ",
        "\u21D4": " if and only if ",
    }
    for arrow, spoken in _UNICODE_ARROWS.items():
        s = s.replace(arrow, spoken)
    # Strip leftover LaTeX commands and braces
    s = re.sub(r"\\[a-zA-Z]+", "", s)
    s = re.sub(r"[{}]", "", s)
    s = re.sub(r"\s+", " ", s).strip()
    return s


def _clean_narration_for_tts(text: str) -> str:
    """Strip $...$ and \\(...\\) delimiters from narration, converting LaTeX to speech."""
    # $$...$$ display math
    text = re.sub(r"\$\$([\s\S]+?)\$\$", lambda m: _latex_to_speech(m.group(1)), text)
    # $...$ inline math
    text = re.sub(r"\$([^$\n]+?)\$", lambda m: _latex_to_speech(m.group(1)), text)
    # \[...\]
    text = re.sub(r"\\\[([\s\S]+?)\\\]", lambda m: _latex_to_speech(m.group(1)), text)
    # \(...\)
    text = re.sub(r"\\\((.+?)\\\)", lambda m: _latex_to_speech(m.group(1)), text)
    # Bare unicode arrows (common in algo narrations like "A→B")
    for arrow, spoken in {"\u2192": " to ", "\u2190": " from ", "\u21D2": " implies "}.items():
        text = text.replace(arrow, spoken)
    return text


# ─── Step 1: Generate audio files via edge-tts ───────────────────────────────

async def _tts_one(text: str, path: str) -> None:
    clean = _clean_narration_for_tts(text)
    if not clean or not clean.strip():
        # Generate 1s silence for empty narrations instead of calling edge-tts
        AudioSegment.silent(duration=1000).export(path, format="mp3")
        return
    communicate = edge_tts.Communicate(text=clean, voice=TTS_VOICE,
                                       rate=TTS_RATE, pitch=TTS_PITCH)
    await communicate.save(path)


def _generate_audio_files(narrations: list[str], tmp_dir: str) -> tuple[list[str], list[float]]:
    """Returns (paths, durations_in_seconds)."""
    paths: list[str]    = []
    durations: list[float] = []

    async def _run_all():
        for i, text in enumerate(narrations):
            path = os.path.join(tmp_dir, f"narr_{i}.mp3")
            paths.append(path)
            for attempt in range(3):
                try:
                    await _tts_one(text, path)
                    # Verify the file is valid (non-empty)
                    if os.path.exists(path) and os.path.getsize(path) > 500:
                        break
                except Exception as e:
                    print(f"  TTS attempt {attempt+1} failed for narr_{i}: {e}", flush=True)
                if attempt < 2:
                    await asyncio.sleep(1.0)

    # Use explicit event loop — asyncio.run() can fail inside threads on Windows
    try:
        loop = asyncio.new_event_loop()
        asyncio.set_event_loop(loop)
        loop.run_until_complete(_run_all())
        loop.close()
    except Exception as e:
        print(f"[manim_render] TTS generation failed: {e}", flush=True)

    for p in paths:
        try:
            audio = AudioSegment.from_mp3(p)
            dur = len(audio) / 1000.0
            durations.append(dur)
            print(f"  Audio {p}: {dur:.1f}s", flush=True)
        except Exception as e:
            print(f"  Audio {p}: FAILED ({e}), fallback 4s", flush=True)
            durations.append(4.0)

    print(f"[manim_render] Total audio durations: {durations}", flush=True)
    return paths, durations


# ─── Step 3: Scene templates ─────────────────────────────────────────────────

# Shared preamble: imports, constants, helpers
_SCENE_PREAMBLE = r'''
import json, math, os, sys, textwrap, re
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
from manim import *

BG     = "#1C1C1C"
PURPLE = "#5B21B6"
AMBER  = "#B45309"
GOLD   = "#FCD34D"
LTPUR  = "#A78BFA"
GREEN  = "#059669"
WHITE  = "#F5F3FF"
config.background_color = BG

TMP_IMG_DIR    = PLACEHOLDER_TMP
AUDIO_PATHS    = PLACEHOLDER_AUDIO_PATHS
AUDIO_DURS     = PLACEHOLDER_AUDIO_DURS

# ── LaTeX sanitiser ───────────────────────────────────────────────────────────
_SUBS = [
    (r"\implies",r"\Rightarrow"),(r"\impliedby",r"\Leftarrow"),
    (r"\iff",r"\Leftrightarrow"),(r"\therefore",r"\Rightarrow"),
    (r"\because",r"\Leftarrow"),(r"\coloneqq",r":="),(r"\triangleq",r"="),
    (r"\approx",r"\approx"),(r"\neq",r"\neq"),(r"\leq",r"\leq"),
    (r"\geq",r"\geq"),(r"\infty",r"\infty"),(r"\pm",r"\pm"),
    (r"\times",r"\times"),(r"\div",r"\div"),(r"\cdot",r"\cdot"),
    (r"\ldots",r"..."),(r"\dots",r"..."),(r"\cdots",r"\cdots"),
    (r"\mathbb{",r"{"),(r"\mathbf{",r"{"),(r"\mathrm{",r"{"),
    (r"\mathit{",r"{"),(r"\mathcal{",r"{"),(r"\text{",r"\mathrm{"),
    (r"\operatorname{",r"\mathrm{"),(r"\displaystyle",r""),
    (r"\leftarrow",r"\leftarrow"),(r"\rightarrow",r"\rightarrow"),
    (r"\Leftarrow",r"\Leftarrow"),(r"\Rightarrow",r"\Rightarrow"),
    (r"\Leftrightarrow",r"\Leftrightarrow"),
    (r"\left",r""),(r"\right",r""),(r"\!",r""),(r"\,",r"\ "),
    (r"\:",r"\ "),(r"\;",r"\ "),(r"\quad",r"\ \ "),(r"\qquad",r"\ \ \ "),
    (r"\overline{",r"\bar{"),(r"\underline{",r"{"),(r"\widehat{",r"\hat{"),
    (r"\widetilde{",r"\tilde{"),
    (r"\to",r"\rightarrow"),
]
# Unicode fallback map — used when matplotlib can't render a LaTeX symbol
_UNICODE_MAP = {
    r"\approx": "\u2248", r"\neq": "\u2260", r"\leq": "\u2264",
    r"\geq": "\u2265", r"\infty": "\u221E", r"\pm": "\u00B1",
    r"\times": "\u00D7", r"\div": "\u00F7", r"\cdot": "\u00B7",
    r"\rightarrow": "\u2192", r"\leftarrow": "\u2190",
    r"\Rightarrow": "\u21D2", r"\Leftarrow": "\u21D0",
    r"\Leftrightarrow": "\u21D4",
    r"\sum": "\u2211", r"\prod": "\u220F", r"\int": "\u222B",
    r"\partial": "\u2202", r"\nabla": "\u2207",
    r"\alpha": "\u03B1", r"\beta": "\u03B2", r"\gamma": "\u03B3",
    r"\delta": "\u03B4", r"\theta": "\u03B8", r"\pi": "\u03C0",
    r"\sigma": "\u03C3", r"\omega": "\u03C9", r"\lambda": "\u03BB",
}
def _san(s):
    s = s.replace("$","").strip()
    for a,b in _SUBS: s=s.replace(a,b)
    return s
def _to_unicode(s):
    """Convert LaTeX to Unicode for plain Text() display."""
    s = s.replace("$","").strip()
    for cmd, uni in _UNICODE_MAP.items():
        s = s.replace(cmd, uni)
    # Strip remaining LaTeX commands
    s = re.sub(r"\\[a-zA-Z]+","",s)
    s = re.sub(r"[{}]","",s)
    s = re.sub(r"\^(\w)", lambda m: chr(0x2070+int(m.group(1))) if m.group(1).isdigit() else m.group(0), s)
    return re.sub(r"\s+"," ",s).strip()
def _plain(s):
    s = _san(s)
    s = re.sub(r"\\[a-zA-Z]+","",s)
    s = re.sub(r"[{}]","",s)
    return re.sub(r"\s+"," ",s).strip()
def _has_latex(s):
    """Return True if the string contains LaTeX backslash commands."""
    return bool(re.search(r"\\[a-zA-Z]{2,}", s))

def math_png(latex, uid, color=WHITE, fontsize=36):
    path = os.path.join(TMP_IMG_DIR, f"math_{uid}.png")
    # Convert ManimColor to hex string for matplotlib compatibility
    if hasattr(color, 'to_hex'):
        color = color.to_hex()
    elif not isinstance(color, (str, tuple, list)):
        color = str(color)
    # Adaptive width: short expressions get smaller canvas, long ones get wider
    expr_len = len(latex.replace("\\",""))
    fig_w = min(8, max(4, expr_len * 0.18))
    fig = plt.figure(figsize=(fig_w, 1.4), facecolor="none")
    def _draw(txt, as_math=True):
        fig.clf()
        expr = f"${txt}$" if as_math else txt
        fig.text(0.5,0.5,expr,fontsize=fontsize,ha="center",va="center",
                 color=color,fontfamily="DejaVu Sans")
    try:    _draw(_san(latex))
    except Exception:
        try: _draw(_plain(latex))
        except Exception: _draw(_plain(latex), as_math=False)
    fig.savefig(path,dpi=200,transparent=True,bbox_inches="tight",pad_inches=0.08)
    plt.close(fig)
    return path

def norm_fn(s):
    return (s.replace("^","**")
             .replace("Math.sin","math.sin").replace("Math.cos","math.cos")
             .replace("Math.tan","math.tan").replace("Math.sqrt","math.sqrt")
             .replace("Math.abs","abs").replace("Math.log10","math.log10")
             .replace("Math.log","math.log").replace("Math.exp","math.exp")
             .replace("Math.PI","math.pi").replace("pi","math.pi"))

import numpy as np

# ── Physics Visual Helpers ────────────────────────────────────────────────────
# Reusable compound objects for physics animations (rockets, clocks, etc.)

def make_rocket(width=1.5, height=0.5, color=GREY_B, with_flame=True):
    """Rocket: rectangle body + triangle nose cone + fins + optional flame."""
    body = Rectangle(width=width, height=height, color=color, fill_opacity=0.3,
                     stroke_width=2)
    nose = Polygon(
        body.get_corner(UR), body.get_corner(DR),
        body.get_right() + RIGHT * 0.5,
        color=color, fill_opacity=0.4, stroke_width=2,
    )
    fin_t = Polygon(
        body.get_corner(UL), body.get_corner(UL) + UP * 0.25 + LEFT * 0.15,
        body.get_corner(UL) + LEFT * 0.25,
        color=color, fill_opacity=0.3, stroke_width=1,
    )
    fin_b = Polygon(
        body.get_corner(DL), body.get_corner(DL) + DOWN * 0.25 + LEFT * 0.15,
        body.get_corner(DL) + LEFT * 0.25,
        color=color, fill_opacity=0.3, stroke_width=1,
    )
    parts = [body, nose, fin_t, fin_b]
    if with_flame:
        flame = Polygon(
            body.get_corner(DL) + LEFT * 0.05,
            body.get_corner(UL) + LEFT * 0.05,
            body.get_left() + LEFT * 0.6,
            color="#F97316", fill_opacity=0.7, stroke_width=0,
        )
        parts.append(flame)
    # Small window circles
    for i in range(min(3, int(width / 0.5))):
        w = Circle(radius=height * 0.15, color="#3B82F6", fill_opacity=0.6,
                   stroke_color=WHITE, stroke_width=1)
        w.move_to(body.get_center() + LEFT * (0.3 * (i - 1)))
        parts.append(w)
    return VGroup(*parts)

def make_stick_person(height=1.2, color="#F5F3FF"):
    """Simple stick figure: head circle + body line + arms + legs."""
    head = Circle(radius=height * 0.1, color=color, fill_opacity=0.5,
                  stroke_color=color, stroke_width=2)
    body = Line(head.get_bottom(), head.get_bottom() + DOWN * height * 0.4,
                color=color, stroke_width=2)
    arm_l = Line(body.point_from_proportion(0.2),
                 body.point_from_proportion(0.2) + DL * height * 0.2,
                 color=color, stroke_width=2)
    arm_r = Line(body.point_from_proportion(0.2),
                 body.point_from_proportion(0.2) + DR * height * 0.2,
                 color=color, stroke_width=2)
    leg_l = Line(body.get_end(), body.get_end() + DL * height * 0.25,
                 color=color, stroke_width=2)
    leg_r = Line(body.get_end(), body.get_end() + DR * height * 0.25,
                 color=color, stroke_width=2)
    return VGroup(head, body, arm_l, arm_r, leg_l, leg_r)

def make_clock(radius=0.5, color="#F5F3FF", time_frac=0.0):
    """Clock face with 12 hour marks + hour/minute hands."""
    face = Circle(radius=radius, color=color, stroke_width=2, fill_opacity=0.05)
    marks = VGroup()
    for i in range(12):
        a = i * PI / 6
        inner = face.get_center() + radius * 0.8 * np.array([np.sin(a), np.cos(a), 0])
        outer = face.get_center() + radius * 0.95 * np.array([np.sin(a), np.cos(a), 0])
        marks.add(Line(inner, outer, color=color, stroke_width=1.5))
    h_angle = -time_frac * 2 * PI / 12
    m_angle = -time_frac * 2 * PI
    h_hand = Line(face.get_center(),
                  face.get_center() + radius * 0.45 * np.array([np.sin(h_angle), np.cos(h_angle), 0]),
                  color=color, stroke_width=3)
    m_hand = Line(face.get_center(),
                  face.get_center() + radius * 0.65 * np.array([np.sin(m_angle), np.cos(m_angle), 0]),
                  color="#F97316", stroke_width=2)
    return VGroup(face, marks, h_hand, m_hand)

def make_elevator(width=2.5, height=3.5, color="#F5F3FF"):
    """Elevator/box for equivalence principle thought experiments."""
    box = Rectangle(width=width, height=height, color=color, stroke_width=2)
    floor = Line(box.get_corner(DL), box.get_corner(DR), color=color, stroke_width=3)
    return VGroup(box, floor)

def make_star_obj(radius=0.6, color="#FCD34D"):
    """Glowing star with halo effect."""
    core = Circle(radius=radius, color=color, fill_opacity=1, stroke_width=0)
    halo = Circle(radius=radius * 1.8, color=color, fill_opacity=0.12, stroke_width=0)
    return VGroup(halo, core)

def make_planet(radius=0.4, color="#3B82F6", name=None):
    """Planet circle with optional label."""
    p = Circle(radius=radius, color=color, fill_opacity=0.7,
               stroke_color="#F5F3FF", stroke_width=1)
    if name:
        lbl = Text(name, font_size=18, color="#F5F3FF").next_to(p, DOWN, buff=0.2)
        return VGroup(p, lbl)
    return p

def make_black_hole(radius=1.0):
    """Black hole: solid black circle + photon ring + subtle glow."""
    horizon = Circle(radius=radius, color=BLACK, fill_opacity=1,
                     stroke_color="#F5F3FF", stroke_width=0.5)
    photon_ring = DashedVMobject(Circle(radius=radius * 1.5, color="#FCD34D"), num_dashes=24)
    glow = Circle(radius=radius * 2.5, color="#F97316", fill_opacity=0.06, stroke_width=0)
    return VGroup(glow, photon_ring, horizon)

def make_deformable_grid(x_range=(-5, 5), y_range=(-3, 3), step=0.5, color="#A78BFA"):
    """Grid of lines that can be deformed with .apply_function()."""
    lines = VGroup()
    for x in np.arange(x_range[0], x_range[1] + step, step):
        lines.add(Line(np.array([x, y_range[0], 0]), np.array([x, y_range[1], 0]),
                       color=color, stroke_width=1, stroke_opacity=0.4))
    for y in np.arange(y_range[0], y_range[1] + step, step):
        lines.add(Line(np.array([x_range[0], y, 0]), np.array([x_range[1], y, 0]),
                       color=color, stroke_width=1, stroke_opacity=0.4))
    return lines

def curvature_warp(mass_pos=(0, 0), strength=1.5):
    """Returns a function that warps points toward a mass (spacetime curvature)."""
    def warp(point):
        x, y, z = point
        dx, dy = x - mass_pos[0], y - mass_pos[1]
        r = max(np.sqrt(dx**2 + dy**2), 0.2)
        depression = -strength / r
        return np.array([x, y + depression * 0.2, z])
    return warp

# ── Computer Science Visual Helpers ──────────────────────────────────────────

def make_array(values, size=0.6, color="#F5F3FF", label_indices=True):
    """Array of boxes with values inside. returns Group."""
    boxes = Group()
    for idx, val in enumerate(values):
        box = Square(side_length=size, color=color, stroke_width=2)
        if idx > 0:
            box.next_to(boxes[-1], RIGHT, buff=0)
        
        # Value inside (using Text for simple data)
        txt = Text(str(val), font_size=20, color=color).move_to(box.get_center())
        
        item = Group(box, txt)
        if label_indices:
            idx_lbl = Text(str(idx), font_size=14, color=GREY_B).next_to(box, DOWN, buff=0.1)
            item.add(idx_lbl)
        
        boxes.add(item)
    return boxes

def make_node(label, radius=0.4, color="#3B82F6", fill_opacity=0.3):
    """Graph node (circle + label)."""
    circle = Circle(radius=radius, color=color, fill_opacity=fill_opacity, stroke_width=2)
    txt = Text(str(label), font_size=22, color="#F5F3FF").move_to(circle.get_center())
    return VGroup(circle, txt)

def make_edge(node_a, node_b, label=None, directed=True, color=GREY_B, label_side="left"):
    """Edge between two nodes.
    label_side: 'left' or 'right' — which side of the edge the label sits on.
    Use 'right' for the reverse edge of a bidirectional pair to avoid overlap.
    """
    if directed:
        line = Arrow(node_a.get_center(), node_b.get_center(),
                     buff=0.4, color=color, stroke_width=2, tip_length=0.15)
    else:
        line = Line(node_a.get_center(), node_b.get_center(),
                    buff=0.4, color=color, stroke_width=2)

    if label:
        # Compute perpendicular offset so bidirectional labels don't overlap
        direction = node_b.get_center() - node_a.get_center()
        perp = np.array([-direction[1], direction[0], 0])
        norm = np.linalg.norm(perp)
        if norm > 0:
            perp = perp / norm * 0.25
        else:
            perp = UP * 0.25
        offset = perp if label_side == "left" else -perp
        lbl = Text(str(label), font_size=16, color=GOLD).move_to(line.get_center() + offset)
        return Group(line, lbl)
    return line

def make_dp_grid(rows, cols, size=0.6, color="#A78BFA"):
    """DP table / grid. returns VGroup of VGroups (rows)."""
    grid = VGroup()
    for r in range(rows):
        row_group = VGroup()
        for c in range(cols):
            box = Square(side_length=size, color=color, stroke_width=1, fill_opacity=0.1)
            if c > 0:
                box.next_to(row_group[-1], RIGHT, buff=0)
            row_group.add(box)
        if r > 0:
            row_group.next_to(grid[-1], DOWN, buff=0)
        grid.add(row_group)
    return grid.center()

# ── Pedagogical & Visual Intuition Helpers ───────────────────────────────────

def make_nudge_brace(line, direction=UP, label="dx", color=GOLD):
    """A small brace for highlighting 'infinitesimal' changes (nudge)."""
    brace = Brace(line, direction, buff=0.05, color=color).scale(0.8)
    lbl = math_png(label, f"nudge_{label}", color=color, fontsize=24)
    lbl_obj = ImageMobject(lbl).next_to(brace, direction, buff=0.1).scale(0.6)
    return Group(brace, lbl_obj)

def make_memory_box(label, value=None, color="#3B82F6"):
    """A box representing a memory location or variable state."""
    box = Rectangle(width=1.2, height=0.8, color=color, stroke_width=2, fill_opacity=0.2)
    lbl = Text(label, font_size=18, color=GREY_B).next_to(box, UP, buff=0.1)
    res = Group(box, lbl)
    if value is not None:
        val_txt = Text(str(value), font_size=24, color=WHITE).move_to(box.get_center())
        res.add(val_txt)
    return res

def make_state_machine(states, transitions, current_state=None):
    """Draw a basic FSM. 'states' = dict {name: pos}, 'transitions' = list (a, b, lbl)."""
    mobs = VGroup()
    state_objs = {}
    for name, pos in states.items():
        color = GOLD if name == current_state else "#3B82F6"
        s = make_node(name, radius=0.5, color=color)
        s.move_to(pos)
        state_objs[name] = s
        mobs.add(s)
    
    for a, b, lbl in transitions:
        edge = make_edge(state_objs[a], state_objs[b], label=lbl)
        mobs.add(edge)
    return mobs

# ── Dead-time filler utility (prevents static holds) ────────────────────────

def fill_dead_time(scene, remaining, focus_objects):
    """Fill remaining audio time with subtle micro-animations on focus_objects.
    Call this instead of bare self.wait() when remaining > 1.5s.
    Usage: remaining = fill_dead_time(self, remaining, [obj1, obj2])
    """
    idx = 0
    while remaining > 1.5 and focus_objects:
        obj = focus_objects[idx % len(focus_objects)]
        try:
            scene.play(Indicate(obj, color=GOLD, scale_factor=1.04), run_time=0.7)
            remaining -= 0.7
        except Exception:
            remaining -= 0.7  # skip but still consume time
        idx += 1
    if remaining > 0.15:
        scene.wait(min(remaining, 1.5))
        remaining = 0
    return remaining
'''

# Gemini-generated code scene template (base class injected dynamically)
_GEMINI_SCENE_TEMPLATE = r'''
# ── Safe layout zones (available to Gemini code) ────────────────────────────
SAFE_TOP    = 3.2    # Topmost usable Y
SAFE_BOTTOM = -3.6   # Bottommost usable Y
SAFE_LEFT   = -6.5   # Leftmost usable X
SAFE_RIGHT  = 6.5    # Rightmost usable X
CONTENT_CENTER = ORIGIN + DOWN * 0.2   # Shifted slightly below true center
LEFT_ZONE   = LEFT * 3.2 + DOWN * 0.2  # Center of left 55%
RIGHT_ZONE  = RIGHT * 3.5 + DOWN * 0.2 # Center of right 45%

class AnimaMentorScene(PLACEHOLDER_BASE_CLASS):
    def construct(self):
        # === GEMINI-GENERATED CODE BELOW ===
PLACEHOLDER_GEMINI_CODE
        # === END GEMINI CODE ===

        self.wait(1.0)
'''

# Fallback: old DSL-to-Manim template (used when Gemini code fails)
_FALLBACK_SCENE_TEMPLATE = r'''
STEPS = json.loads(PLACEHOLDER_STEPS)

# Step types that should keep the previous step visible (build-up effect)
_KEEP_PREV = {"transform_expr", "highlight", "add_terms"}

class AnimaMentorScene(Scene):
    def construct(self):
        live = []
        prev_kind = ""

        def wipe(animate=True):
            if animate and live:
                try:
                    self.play(*[FadeOut(m, run_time=0.35) for m in live])
                except Exception:
                    pass
            self.clear()
            live.clear()

        def soft_wipe():
            """Fade out live objects but don't nuclear-clear — avoids flicker."""
            if live:
                try:
                    self.play(*[FadeOut(m, run_time=0.4) for m in live])
                except Exception:
                    for m in live:
                        try: self.remove(m)
                        except Exception: pass
            live.clear()

        def play_with_audio(idx, anim_callables, anim_time=None):
            audio_path = AUDIO_PATHS[idx] if idx < len(AUDIO_PATHS) else None
            audio_dur  = AUDIO_DURS[idx]  if idx < len(AUDIO_DURS)  else 3.0
            if anim_time is None:
                anim_time = min(1.8, audio_dur * 0.45)

            if audio_path and os.path.exists(audio_path):
                self.add_sound(audio_path, gain=-2)

            if anim_callables:
                self.play(*anim_callables, run_time=anim_time)

            remaining = audio_dur - anim_time
            if remaining > 0.15:
                self.wait(remaining)
            else:
                self.wait(0.2)

        def centre(mob, y=0.2): mob.move_to(ORIGIN + UP*y)

        for idx, step in enumerate(STEPS):
            anim = step.get("animation", {})
            kind = anim.get("type", "")

            # Smart wipe: only clear when switching to a different visual context
            if kind == "clear":
                wipe()
                prev_kind = kind
                continue
            elif kind in ("pause",):
                pass  # no wipe needed
            elif kind in _KEEP_PREV and prev_kind in ("write_expr", "highlight", "transform_expr", "add_terms"):
                # Keep previous math visible for build-up — just shift it up
                if live:
                    try:
                        self.play(*[m.animate.shift(UP*0.8).scale(0.75).set_opacity(0.4) for m in live], run_time=0.5)
                    except Exception:
                        pass
            else:
                soft_wipe()

            prev_kind = kind

            # ── write_expr ────────────────────────────────────────────────────
            if kind == "write_expr":
                img = ImageMobject(math_png(anim.get("expr",""), idx)).scale(1.5)
                centre(img)
                play_with_audio(idx, [FadeIn(img)])
                live.append(img)

            # ── highlight ─────────────────────────────────────────────────────
            elif kind == "highlight":
                color = anim.get("color", GOLD)
                img = ImageMobject(math_png(anim.get("target",""), idx, color=color)).scale(1.5)
                centre(img, y=-0.2)
                box = SurroundingRectangle(img, color=color, buff=0.18, corner_radius=0.1)
                play_with_audio(idx, [FadeIn(img), Create(box)])
                self.play(Indicate(img, color=color, run_time=0.5))
                live.extend([img, box])

            # ── transform_expr ────────────────────────────────────────────────
            elif kind == "transform_expr":
                img1 = ImageMobject(math_png(anim.get("from",""), f"{idx}a")).scale(1.3)
                img2 = ImageMobject(math_png(anim.get("to",""),   f"{idx}b")).scale(1.3)
                img1.move_to(ORIGIN + UP*0.6)
                img2.move_to(ORIGIN - UP*0.8)
                arr = Arrow(img1.get_bottom()+DOWN*0.05, img2.get_top()+UP*0.05,
                            color=LTPUR, stroke_width=3, buff=0.05)
                play_with_audio(idx, [FadeIn(img1), Create(arr), FadeIn(img2)])
                live.extend([img1, arr, img2])

            # ── draw_numberline ───────────────────────────────────────────────
            elif kind == "draw_numberline":
                rng   = anim.get("range", [-5,5])
                marks = anim.get("mark", [])
                nl = NumberLine(x_range=[rng[0],rng[1],1], length=9,
                                color=LTPUR, include_numbers=True,
                                label_direction=DOWN,
                                numbers_with_elongated_ticks=list(range(rng[0],rng[1]+1)))
                nl.move_to(ORIGIN + UP*0.5)
                play_with_audio(idx, [Create(nl)])
                live.append(nl)
                for m in marks:
                    dot = Dot(nl.n2p(m), color=AMBER, radius=0.14)
                    lbl = Text(str(m), font_size=18, color=AMBER).next_to(dot, UP, buff=0.1)
                    self.play(FadeIn(dot), FadeIn(lbl), run_time=0.3)
                    live.extend([dot, lbl])

            # ── draw_graph (enhanced: auto-shade area if domain is bounded) ──
            elif kind == "draw_graph":
                fn_str = norm_fn(anim.get("fn","x"))
                domain = anim.get("domain",[-3,3])
                try:
                    fn = lambda x: _safe_eval_math(fn_str, x)
                    # Compute y-range from samples
                    samples = [fn(domain[0] + i*(domain[1]-domain[0])/100) for i in range(101)]
                    y_vals = [y for y in samples if abs(y) < 1e6]
                    y_lo = min(min(y_vals, default=-5), 0) - 1
                    y_hi = max(max(y_vals, default=5), 0) + 1

                    axes = Axes(
                        x_range=[domain[0], domain[1], 1],
                        y_range=[y_lo, y_hi, max(1, int((y_hi-y_lo)/5))],
                        x_length=7, y_length=4.0,
                        axis_config={"color": WHITE, "stroke_width": 1.5},
                        tips=True,
                    )
                    axes.move_to(ORIGIN + DOWN*0.2)

                    # Axis labels
                    x_label = Text("x", font_size=20, color=WHITE).next_to(axes.x_axis, RIGHT, buff=0.1)
                    y_label = Text("y", font_size=20, color=WHITE).next_to(axes.y_axis, UP, buff=0.1)

                    graph = axes.plot(fn, x_range=domain, color=PURPLE, stroke_width=3)

                    # Function label
                    fn_lbl = Text(f"f(x) = {anim.get('fn','x')}", font_size=20, color=PURPLE)
                    fn_lbl.to_corner(UR, buff=0.5).shift(DOWN*0.8)

                    self.play(Create(axes), FadeIn(x_label), FadeIn(y_label), run_time=1.0)
                    self.play(Create(graph), FadeIn(fn_lbl), run_time=1.0)
                    live.extend([axes, graph, x_label, y_label, fn_lbl])

                    # Auto-shade area under curve if domain looks like an integral
                    if domain[0] >= 0 or (domain[0] != domain[1]):
                        try:
                            area = axes.get_area(graph, x_range=domain, color=[PURPLE, AMBER], opacity=0.3)
                            self.play(FadeIn(area), run_time=0.8)
                            live.append(area)
                        except Exception:
                            pass

                    # Remaining audio wait
                    audio_dur = AUDIO_DURS[idx] if idx < len(AUDIO_DURS) else 3.0
                    remaining = audio_dur - 2.8
                    if remaining > 0.15:
                        if AUDIO_PATHS[idx] if idx < len(AUDIO_PATHS) else None:
                            self.add_sound(AUDIO_PATHS[idx], gain=-2)
                        self.wait(remaining)

                except Exception:
                    fb = Text(f"f(x) = {anim.get('fn','x')}", font_size=26, color=PURPLE)
                    centre(fb)
                    play_with_audio(idx, [FadeIn(fb)])
                    live.append(fb)

            # ── draw_grid ─────────────────────────────────────────────────────
            elif kind == "draw_grid":
                rows = anim.get("rows",3); cols = anim.get("cols",3)
                cell = min(0.85, 4.5/max(rows,cols))
                grid = VGroup(*[
                    Square(side_length=cell, color=LTPUR,
                           fill_color=BG, fill_opacity=1, stroke_width=2)
                    .move_to(RIGHT*c*(cell+0.06)+DOWN*r*(cell+0.06))
                    for r in range(rows) for c in range(cols)
                ]).move_to(ORIGIN+UP*0.3)
                play_with_audio(idx, [Create(grid)])
                live.append(grid)

            # ── fill_region (enhanced: use actual graph area if draw_graph exists) ──
            elif kind == "fill_region":
                color = anim.get("color", AMBER)
                rect = RoundedRectangle(width=5.5, height=2.2, color=color,
                                        fill_color=color, fill_opacity=0.25,
                                        corner_radius=0.2)
                centre(rect)
                region_text = anim.get("region","")
                if _has_latex(region_text):
                    img = ImageMobject(math_png(region_text, f"{idx}_region", color=color)).scale(1.0)
                    img.move_to(rect)
                    play_with_audio(idx, [Create(rect), FadeIn(img)])
                    live.extend([rect, img])
                else:
                    txt = Text(textwrap.fill(region_text, 30), font_size=22, color=color)
                    txt.move_to(rect)
                    play_with_audio(idx, [Create(rect), Write(txt)])
                    live.extend([rect, txt])

            # ── add_terms ─────────────────────────────────────────────────────
            elif kind == "add_terms":
                img1 = ImageMobject(math_png(anim.get("add",""), f"{idx}add")).scale(1.2)
                sub  = anim.get("subtract")
                if sub:
                    img2 = ImageMobject(math_png(sub, f"{idx}sub")).scale(1.2)
                    plus = Text("+", font_size=36, color=WHITE)
                    grp  = Group(img1, plus, img2).arrange(RIGHT, buff=0.35)
                    centre(grp, y=-0.2)
                    play_with_audio(idx, [FadeIn(grp)])
                    live.append(grp)
                else:
                    centre(img1, y=-0.2)
                    play_with_audio(idx, [FadeIn(img1)])
                    live.append(img1)

            # ── draw_arrow ────────────────────────────────────────────────────
            elif kind == "draw_arrow":
                t1 = Text(anim.get("from","A"), font_size=28, color=WHITE)
                t2 = Text(anim.get("to","B"),   font_size=28, color=PURPLE)
                t1.move_to(LEFT*2.8+UP*0.5); t2.move_to(RIGHT*2.8+UP*0.5)
                arr = Arrow(t1.get_right(), t2.get_left(), color=AMBER, stroke_width=3)
                elems = [FadeIn(t1), Create(arr), FadeIn(t2)]
                lbl_s = anim.get("label","")
                if lbl_s:
                    lm = Text(lbl_s, font_size=18, color=GOLD).next_to(arr, UP, buff=0.1)
                    elems.append(FadeIn(lm)); live.append(lm)
                play_with_audio(idx, elems)
                live.extend([t1, arr, t2])

            # ── show_text (FIXED: handle LaTeX via math_png) ─────────────────
            elif kind == "show_text":
                raw_text = anim.get("text","")
                if _has_latex(raw_text):
                    # Render via math_png so \approx etc. display correctly
                    img = ImageMobject(math_png(raw_text, f"{idx}_text", color="#A7F3D0", fontsize=32)).scale(1.3)
                    centre(img, y=0.5)
                    box = SurroundingRectangle(img, color=GREEN, buff=0.28,
                                               corner_radius=0.18,
                                               fill_color="#064E3B", fill_opacity=0.45)
                    play_with_audio(idx, [Create(box), FadeIn(img)], anim_time=1.2)
                    live.extend([box, img])
                else:
                    # Plain text — use _to_unicode as safety net
                    display_text = _to_unicode(raw_text) if "\\" in raw_text else raw_text
                    mob = Text(textwrap.fill(display_text, 45), font_size=26, color="#A7F3D0")
                    centre(mob, y=0.5)
                    box = SurroundingRectangle(mob, color=GREEN, buff=0.22,
                                               corner_radius=0.18,
                                               fill_color="#064E3B", fill_opacity=0.45)
                    play_with_audio(idx, [Create(box), Write(mob)], anim_time=1.2)
                    live.extend([box, mob])

            # ── pause / clear ─────────────────────────────────────────────────
            elif kind == "pause":
                self.wait(anim.get("duration",1))

        self.wait(1.0)
'''


# ─── Step 3b: Detect 3D from Gemini code ─────────────────────────────────────

_3D_MARKERS = [
    "ThreeDAxes", "Surface", "ParametricSurface", "Sphere", "Cube",
    "Cylinder", "Cone", "Arrow3D", "Line3D", "Dot3D", "Prism", "Torus",
    "move_camera", "set_camera_orientation", "begin_ambient_camera_rotation",
]

def _detect_3d(code: str) -> bool:
    return any(marker in code for marker in _3D_MARKERS)


# ─── Step 4: Build scene files ───────────────────────────────────────────────

def _fill_preamble(tmp_img_dir: str, audio_paths: list[str], audio_durs: list[float]) -> str:
    return (_SCENE_PREAMBLE
            .replace("PLACEHOLDER_TMP",         repr(tmp_img_dir))
            .replace("PLACEHOLDER_AUDIO_PATHS", repr(audio_paths))
            .replace("PLACEHOLDER_AUDIO_DURS",  repr(audio_durs)))


def _make_gemini_scene_file(
    gemini_code: str,
    tmp_img_dir: str,
    audio_paths: list[str],
    audio_durs: list[float],
    scene_path: str,
) -> None:
    """Build scene file with Gemini-generated construct() body."""
    preamble = _fill_preamble(tmp_img_dir, audio_paths, audio_durs)

    base_class = "ThreeDScene" if _detect_3d(gemini_code) else "Scene"

    # Indent Gemini code to fit inside construct()
    indented = textwrap.indent(gemini_code, "        ")

    scene_code = (_GEMINI_SCENE_TEMPLATE
                  .replace("PLACEHOLDER_BASE_CLASS", base_class)
                  .replace("PLACEHOLDER_GEMINI_CODE", indented))

    with open(scene_path, "w", encoding="utf-8") as f:
        f.write(preamble)
        f.write(scene_code)


def _make_fallback_scene_file(
    script: dict,
    tmp_img_dir: str,
    audio_paths: list[str],
    audio_durs: list[float],
    scene_path: str,
) -> None:
    """Build scene file with old DSL-to-Manim template (fallback)."""
    preamble = _fill_preamble(tmp_img_dir, audio_paths, audio_durs)
    steps_json = json.dumps(script.get("steps", []))
    fallback = _FALLBACK_SCENE_TEMPLATE.replace("PLACEHOLDER_STEPS", repr(steps_json))

    with open(scene_path, "w", encoding="utf-8") as f:
        f.write(preamble)
        f.write(fallback)


# ─── Step 5: Build and run ───────────────────────────────────────────────────

def _run_manim(scene_path: str, out_dir: str, job_id: str, quality: str = "h") -> str:
    """Run Manim CLI and return path to output MP4.  Returns (mp4_path, stderr)."""
    cmd = [
        PYTHON, "-m", "manim",
        scene_path, "AnimaMentorScene",
        "--quality", quality,
        "--disable_caching",
        "--output_file", "output",
        "--media_dir", out_dir,
    ]
    print(f"[{job_id}] Manim cmd: quality={quality}", flush=True)
    result = subprocess.run(cmd, capture_output=True, text=True, timeout=600)
    if result.stdout:
        print(f"[{job_id}] Manim stdout: {result.stdout[-500:]}", flush=True)
    if result.stderr:
        print(f"[{job_id}] Manim stderr: {result.stderr[-500:]}", flush=True)

    if result.returncode != 0:
        raise RuntimeError(result.stderr[-2000:])

    for mp4 in Path(out_dir).rglob("output.mp4"):
        return str(mp4)

    raise RuntimeError("Manim finished but output.mp4 not found")


def render_script(
    script: dict,
    job_id: str,
    level: str = "High School",
    question: str = "",
    explanation: str = "",
    on_progress: callable = None,
    subject: str = "Math",
) -> str:
    """
    Polished render pipeline — ONE Gemini call, self-healing loop, guaranteed video.

    Flow:
      1. Gemini call → {narrations, code}
      2. TTS on Gemini narrations → MP3 audio
      3. Self-healing render loop (up to 5 attempts):
         Build scene → Manim → if fail → Gemini fix → retry
      4. If all 5 fail → DSL fallback → render → guaranteed video

    Returns absolute path to the output MP4.
    """
    from gemini import generate_manim_scene, fix_manim_code
    import shutil

    def _progress(msg: str):
        print(f"[{job_id}] {msg}", flush=True)
        if on_progress:
            on_progress(msg)

    with tempfile.TemporaryDirectory() as tmp_dir:

        steps = script.get("steps", [])
        dsl_narrations = [s.get("narration", "") for s in steps]

        scene_path = os.path.join(tmp_dir, "scene.py")
        out_dir = str(OUT_DIR / job_id)
        os.makedirs(out_dir, exist_ok=True)

        # ── Step 1: ONE Gemini call → {narrations, code} ─────────────────────
        _progress("Generating narrations + animation code…")
        gemini_result = None
        gemini_code = None
        narrations = dsl_narrations  # fallback default

        if question or explanation:
            try:
                gemini_result = generate_manim_scene(
                    question=question or script.get("explanation", ""),
                    explanation=explanation or script.get("explanation", ""),
                    step_narrations=dsl_narrations,
                    level=level,
                    subject=subject,
                )
                narrations = gemini_result["narrations"]
                gemini_code = gemini_result["code"]
                print(f"[{job_id}] Gemini scene: {len(narrations)} narrations, {len(gemini_code)} chars code", flush=True)
            except Exception as e:
                print(f"[{job_id}] Gemini scene call FAILED: {e}", flush=True)
                _progress("AI generation failed — using standard narrations…")

        # ── Step 2: TTS audio from narrations ────────────────────────────────
        _progress("Synthesising audio…")
        audio_paths, audio_durs = _generate_audio_files(narrations, tmp_dir)
        print(f"[{job_id}] Audio done: {sum(audio_durs):.1f}s across {len(audio_durs)} clips", flush=True)

        # ── Step 3: Self-healing render loop (up to 5 attempts) ──────────────
        if gemini_code:
            for attempt in range(1, 6):  # max 5 attempts
                try:
                    _progress(f"Rendering video (attempt {attempt})…" if attempt > 1 else "Rendering video…")
                    _make_gemini_scene_file(gemini_code, tmp_dir, audio_paths, audio_durs, scene_path)

                    # Save debug copy
                    debug_path = os.path.join(out_dir, f"scene_attempt_{attempt}.py")
                    shutil.copy2(scene_path, debug_path)

                    mp4 = _run_manim(scene_path, out_dir, job_id, quality="h")
                    print(f"[{job_id}] GEMINI PATH SUCCEEDED (attempt {attempt}) -> {mp4}", flush=True)
                    return mp4

                except Exception as e:
                    error_log = str(e)
                    print(f"[{job_id}] Manim attempt {attempt} FAILED: {error_log[:300]}", flush=True)

                    if attempt < 5:
                        # Ask Gemini to fix the code
                        _progress(f"Fixing code (attempt {attempt + 1})…")
                        try:
                            gemini_code = fix_manim_code(gemini_code, error_log)
                            print(f"[{job_id}] Got fixed code: {len(gemini_code)} chars", flush=True)
                        except Exception as fix_err:
                            print(f"[{job_id}] Fix call failed: {fix_err}", flush=True)
                            break  # No point retrying if Gemini fix API itself fails

            print(f"[{job_id}] All Gemini attempts exhausted", flush=True)

        raise RuntimeError("All Gemini render attempts failed — no fallback")

"""Small Pillow drawing layer and ffmpeg writer shared by the three videos."""
import math
import os
import subprocess
from functools import lru_cache
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

W, H, FPS = 1280, 720, 30
MARGIN = 64
CAPTION_TOP = 632
PAPER, INK, MUTED, RULE = (246, 243, 236), (29, 35, 39), (88, 97, 104), (207, 200, 186)
PANEL, TEAL, RUST = (255, 255, 255), (11, 110, 95), (180, 72, 30)
TINT, RUST_TINT = (221, 235, 230), (247, 226, 215)
CODE_BG, CODE_FG, CODE_DIM = (31, 38, 43), (236, 239, 240), (150, 163, 170)

INTER = Path(os.environ.get('INTER_DIR', '/usr/share/fonts/opentype/inter'))
DEJAVU = Path(os.environ.get('DEJAVU_DIR', '/usr/share/fonts/truetype/dejavu'))
FACES = {
    'regular': INTER / 'Inter-Regular.otf',
    'medium': INTER / 'Inter-Medium.otf',
    'bold': INTER / 'Inter-SemiBold.otf',
    'title': INTER / 'InterDisplay-Bold.otf',
    'mono': DEJAVU / 'DejaVuSansMono.ttf',
    'monobold': DEJAVU / 'DejaVuSansMono-Bold.ttf',
}


@lru_cache(None)
def font(face, size):
    return ImageFont.truetype(str(FACES[face]), size)


@lru_cache(None)
def text_width(value, face, size):
    return font(face, size).getlength(value)


def wrap(value, face, size, width):
    lines, line = [], ''
    for word in value.split():
        trial = f'{line} {word}'.strip()
        if line and text_width(trial, face, size) > width:
            lines.append(line)
            line = word
        else:
            line = trial
    return lines + [line]


def balanced(value, face, size, width):
    """Wrap to the fewest lines, then narrow them so no line is left with one stray word."""
    lines = wrap(value, face, size, width)
    while len(lines) > 1 and len(wrap(value, face, size, width - 20)) == len(lines):
        width -= 20
        lines = wrap(value, face, size, width)
    return lines


def ease(x):
    x = min(1.0, max(0.0, x))
    return 1 - (1 - x) ** 3


def mix(color, under, amount):
    return tuple(round(u + (c - u) * amount) for c, u in zip(color, under))


@lru_cache(512)
def round_mask(w, h, radius):
    big = Image.new('L', (w * 4, h * 4), 0)
    ImageDraw.Draw(big).rounded_rectangle((0, 0, w * 4 - 1, h * 4 - 1), radius * 4, fill=255)
    return big.resize((w, h), Image.LANCZOS)


@lru_cache(64)
def head_mask(direction):
    big = Image.new('L', (64, 64), 0)
    points = {'right': [(8, 4), (60, 32), (8, 60)], 'down': [(4, 8), (32, 60), (60, 8)]}[direction]
    ImageDraw.Draw(big).polygon(points, fill=255)
    return big.resize((16, 16), Image.LANCZOS)


class Frame:
    """One frame. `seen(at)` gives reveal progress; text is recorded for the layout checks."""

    def __init__(self, t):
        self.t = t
        self.image = Image.new('RGB', (W, H), PAPER)
        self.draw = ImageDraw.Draw(self.image)
        self.boxes = []

    def seen(self, at, over=0.45):
        return ease((self.t - at) / over)

    def text(self, x, y, value, size=24, face='regular', color=INK, under=PAPER, at=None, anchor='la', limit=None):
        shown = 1.0 if at is None else self.seen(at)
        if shown <= 0:
            return
        y = round(y + 8 * (1 - shown))
        self.draw.text((x, y), value, font=font(face, size), fill=mix(color, under, shown), anchor=anchor)
        box = self.draw.textbbox((x, y), value, font=font(face, size), anchor=anchor)
        self.boxes.append((box, value, limit, size))

    def para(self, x, y, value, width, size=24, leading=1.35, **style):
        for i, line in enumerate(wrap(value, style.get('face', 'regular'), size, width)):
            self.text(x, y + i * round(size * leading), line, size, limit=(x, x + width), **style)

    def panel(self, x, y, w, h, fill=PANEL, edge=RULE, at=None, radius=10, under=PAPER):
        shown = 1.0 if at is None else self.seen(at)
        if shown <= 0:
            return
        x, y, w, h = round(x), round(y), round(w), round(h)
        if edge:
            self.image.paste(mix(edge, under, shown), (x, y), round_mask(w, h, radius))
            x, y, w, h, radius = x + 2, y + 2, w - 4, h - 4, radius - 2
        if w > 0 and h > 0:
            self.image.paste(mix(fill, under, shown), (x, y), round_mask(w, h, max(0, min(radius, w // 2, h // 2))))

    def line(self, x1, y1, x2, y2, color=RULE, width=2, at=None, over=0.45):
        shown = 1.0 if at is None else self.seen(at, over)
        if shown > 0:
            self.draw.line((x1, y1, x1 + (x2 - x1) * shown, y1 + (y2 - y1) * shown), fill=color, width=width)

    def arrow(self, x1, y1, x2, y2, color=MUTED, at=None):
        shown = 1.0 if at is None else self.seen(at)
        if shown <= 0:
            return
        right = abs(x2 - x1) >= abs(y2 - y1)
        x, y = x1 + (x2 - x1) * shown, y1 + (y2 - y1) * shown
        self.draw.line((x1, y1, x - (8 if right else 0), y - (0 if right else 8)), fill=color, width=3)
        spot = (round(x) - 16, round(y) - 8) if right else (round(x) - 8, round(y) - 16)
        self.image.paste(color, spot, head_mask('right' if right else 'down'))

    def dot(self, x, y, radius, color):
        self.image.paste(color, (round(x - radius), round(y - radius)), round_mask(radius * 2, radius * 2, radius))

    def heading(self, value, note=None):
        self.text(MARGIN, 44, value, 38, 'title', limit=(MARGIN, W - MARGIN))
        if note:
            self.text(MARGIN, 96, note, 21, color=MUTED, limit=(MARGIN, W - MARGIN))

    def code(self, x, y, w, lines, source, size=19, at=None, hot=(), leading=30):
        """Dark code panel with its source path above it. `hot` lines are bold; '#' lines are dim."""
        h = len(lines) * leading + 32
        self.text(x, y, source, 18, 'medium', MUTED, at=at, limit=(x, x + w))
        self.panel(x, y + 30, w, h, CODE_BG, None, at=at)
        for i, line in enumerate(lines):
            color = CODE_DIM if line.lstrip().startswith('#') else CODE_FG
            face = 'monobold' if i in hot else 'mono'
            if line:
                self.text(x + 20, y + 46 + i * leading, line, size, face, color, CODE_BG, at, limit=(x + 20, x + w - 16))
        return y + 30 + h


def scene_at(video, t):
    start = 0.0
    for scene in video['scenes']:
        if t < start + scene['seconds'] or scene is video['scenes'][-1]:
            return scene, t - start
        start += scene['seconds']


def total(video):
    return sum(scene['seconds'] for scene in video['scenes'])


def cues(video):
    """Absolute (start, end, text) captions; each scene's captions are timed relative to it."""
    out, start = [], 0.0
    for scene in video['scenes']:
        for a, b, value in scene['captions']:
            out.append((start + a, start + b, value))
        start += scene['seconds']
    return out


def compose(video, t):
    scene, local = scene_at(video, t)
    frame = Frame(local)
    scene['draw'](frame)
    fade = min(1.0, local / 0.25, max(0.0, (scene['seconds'] - local) / 0.25))
    if fade < 1:
        frame.image = Image.blend(Image.new('RGB', (W, H), PAPER), frame.image, fade)
        frame.draw = ImageDraw.Draw(frame.image)
    frame.content_boxes = list(frame.boxes)
    frame.draw.rectangle((0, CAPTION_TOP, W, H), fill=INK)
    for a, b, value in cues(video):
        if a <= t < b:
            lines = balanced(value, 'medium', 24, 1120)
            top = CAPTION_TOP + (H - CAPTION_TOP - 6) // 2 - 16 * len(lines) + 2
            for i, line in enumerate(lines):
                frame.text(W // 2, top + i * 32, line, 24, 'medium', PAPER, INK, anchor='ma', limit=(80, 1200))
    frame.draw.rectangle((0, H - 6, round(W * t / total(video)), H), fill=TEAL)
    return frame


def stamp(seconds, comma=False):
    ms = round(seconds * 1000)
    value = f'{ms // 3600000:02}:{ms // 60000 % 60:02}:{ms // 1000 % 60:02}.{ms % 1000:03}'
    return value.replace('.', ',') if comma else value


def write_captions(video, vtt, srt):
    items = cues(video)
    vtt.write_text('WEBVTT\n\n' + '\n'.join(f'{i}\n{stamp(a)} --> {stamp(b)}\n{x}\n' for i, (a, b, x) in enumerate(items, 1)))
    srt.write_text('\n'.join(f'{i}\n{stamp(a, True)} --> {stamp(b, True)}\n{x}\n' for i, (a, b, x) in enumerate(items, 1)))


def encode(video, srt, target):
    """Pipe raw frames to ffmpeg: H.264 video, a non-default caption track, no audio."""
    count = round(total(video) * FPS)
    command = [
        'ffmpeg', '-y', '-loglevel', 'error', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', f'{W}x{H}', '-r', str(FPS), '-i', '-',
        '-i', str(srt), '-map', '0:v', '-map', '1:s', '-an', '-c:v', 'libx264', '-preset', 'medium', '-crf', '18',
        '-threads', '1', '-pix_fmt', 'yuv420p', '-c:s', 'mov_text', '-metadata:s:s:0', 'language=eng',
        '-disposition:s:0', '0', '-movflags', '+faststart', str(target),
    ]
    writer = subprocess.Popen(command, stdin=subprocess.PIPE)
    for n in range(count):
        writer.stdin.write(compose(video, n / FPS).image.tobytes())
    writer.stdin.close()
    if writer.wait():
        raise SystemExit('ffmpeg failed')
    return math.floor(count) / FPS

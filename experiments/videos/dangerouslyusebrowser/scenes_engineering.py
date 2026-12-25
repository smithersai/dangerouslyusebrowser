"""Engineering video: one clock_advance call traced through Dub's source."""
import json
from pathlib import Path

from engine import INK, MARGIN, MUTED, PANEL, RULE, RUST, RUST_TINT, TEAL, TINT, W

HERE = Path(__file__).parent
RUN = json.loads((HERE / 'data' / 'example-receipt.json').read_text())
# Every excerpt is checked against the source tree by check.py.
EXCERPTS = json.loads((HERE / 'data' / 'excerpts.json').read_text())


def excerpt(f, key, x, y, w, **style):
    item = EXCERPTS[key]
    return f.code(x, y, w, item['lines'], item['path'], **style)


def title(f):
    f.text(MARGIN, 186, '31 days in one call', 68, 'title', at=0.1)
    f.text(MARGIN, 282, 'How Dub moves the clock in a single browser tab', 32, color=TEAL, at=0.5)
    f.code(MARGIN, 348, 760, ['clock_advance  { "tab": 7, "by": "31d" }'], 'The request we will follow', 22, at=1.0, hot=(0,))
    f.text(MARGIN, 486, 'Source at f3be388, read and partly run on 25 December 2026', 22, color=MUTED, at=1.2)


def route(f):
    f.heading('Three processes, one request')
    bands = [('Node process', ['src/http.ts', 'src/commands.ts', 'src/native.ts', 'native/dub.cc'], 128),
             ('Browser process', ['dub_server.cc', 'dub_dispatch.cc'], 292),
             ('Renderer process', ['dub_render_frame_observer.cc', 'dub_page_clock.cc'], 456)]
    note = {'src/http.ts': 'checks access', 'src/commands.ts': 'types the input', 'src/native.ts': 'adds an ID', 'native/dub.cc': 'writes bytes',
            'dub_server.cc': 'reads the frame', 'dub_dispatch.cc': 'finds the tab', 'dub_render_frame_observer.cc': 'enters the page', 'dub_page_clock.cc': 'moves time'}
    step = 0
    for b, (name, files, y) in enumerate(bands):
        f.panel(MARGIN, y, 1152, 134, TINT if b else PANEL, RULE, 0)
        under = TINT if b else PANEL
        f.text(MARGIN + 20, y + 12, name, 21, 'bold', TEAL, under)
        wide = 262 if len(files) == 4 else 400
        for i, file in enumerate(files):
            at = 0.5 + step * 0.95
            x = 84 + i * 280 if len(files) == 4 else 280 + i * 460
            f.panel(x, y + 46, wide, 74, PANEL, TEAL if f.t < at + 0.95 and f.t >= at else RULE, at, under=under)
            f.text(x + wide // 2, y + 54, file, 20, 'monobold', under=PANEL, at=at, anchor='ma', limit=(x + 4, x + wide - 4))
            f.text(x + wide // 2, y + 84, note[file], 20, color=MUTED, under=PANEL, at=at, anchor='ma')
            step += 1
    f.text(1200, 300, 'AF_UNIX socket', 20, 'bold', RUST, TINT, 4.3, 'ra')
    f.text(1200, 464, 'Mojo message', 20, 'bold', RUST, TINT, 6.2, 'ra')


def typed(f):
    f.heading('Text becomes a checked number')
    excerpt(f, 'command', MARGIN, 104, 1152, at=0.3, hot=(2,))
    excerpt(f, 'duration', MARGIN, 290, 1152, at=3.4, hot=(1,))
    f.text(MARGIN, 494, '"31d"', 40, 'monobold', at=6.0)
    f.arrow(214, 520, 276, 520, TEAL, 6.2)
    f.text(296, 494, '31 × 86,400,000', 40, 'title', at=6.4)
    f.arrow(640, 520, 702, 520, TEAL, 6.8)
    f.text(722, 494, '2,678,400,000 ms', 40, 'title', TEAL, at=7.0)
    f.text(MARGIN, 562, 'Zero, negative and unit-less values are rejected before anything reaches the browser.', 22, color=MUTED, at=7.4)


def wire(f):
    f.heading('Four bytes of length, then JSON', 'Captured in our run of the real native addon')
    prefix = RUN['wire']['prefixHex']
    for i in range(4):
        x, at = MARGIN + i * 74, 0.4 + i * 0.2
        f.panel(x, 148, 66, 74, TINT, TEAL, at)
        f.text(x + 33, 170, prefix[i * 2:i * 2 + 2], 26, 'monobold', TEAL, TINT, at, 'ma')
    f.panel(MARGIN + 304, 148, 848, 74, PANEL, RULE, 1.4)
    f.text(MARGIN + 324, 172, '{"protocol":1,"id":"…","method":"clock.advance", …}', 22, 'mono', under=PANEL, at=1.4, limit=(MARGIN + 320, 1210))
    f.text(MARGIN, 236, f"0x92 = {RUN['wire']['bodyBytes']} bytes", 23, 'bold', TEAL, at=2.4)
    f.text(MARGIN + 304, 236, f"{RUN['wire']['bodyBytes']}-byte body", 23, color=MUTED, at=2.4)
    excerpt(f, 'transfer', MARGIN, 290, 1152, size=18, at=4.0, hot=(0,))
    f.text(MARGIN, 500, 'One deadline covers the whole exchange', 25, 'bold', at=6.8)
    f.para(MARGIN, 536, 'Every transfer shares it, so a slow peer cannot extend the call one byte at a time. Frames hold 1 byte to 16 MiB.', 1140, 22, color=MUTED, at=6.8)


def latency(f):
    fast, full = RUN['latency']['nativeOnly'], RUN['latency']['fullMcp']
    f.heading('Most host-side time is above the native bridge', 'Same command, 300 calls each, instant fixture, no browser work. One run on a shared 4-CPU sandbox.')
    scale = 1000 / 11
    for i, (name, row, color) in enumerate([('Native bridge only', fast, TEAL), ('Full MCP call', full, INK)]):
        y, at = 180 + i * 150, 0.4 + i * 1.2
        f.text(MARGIN, y, name, 26, 'bold', at=at)
        width = max(1, round(row['medianMs'] * scale * f.seen(at, 0.9)))
        f.draw.rectangle((MARGIN, y + 42, MARGIN + width, y + 82), fill=color)
        end, p95 = MARGIN + row['medianMs'] * scale, MARGIN + row['p95Ms'] * scale
        f.line(end, y + 62, p95, y + 62, color, 3, at + 0.8)
        f.line(p95, y + 50, p95, y + 74, color, 3, at + 0.8)
        f.text(MARGIN, y + 92, f"median {row['medianMs']:.2f} ms, 95th percentile {row['p95Ms']:.2f} ms", 22, color=MUTED, at=at + 0.8)
    f.line(MARGIN, 496, MARGIN + 1000, 496, RULE, 2)
    for ms in range(0, 12, 2):
        x = MARGIN + ms * scale
        f.line(x, 496, x, 504, RULE, 2)
        f.text(x, 508, f'{ms}', 19, color=MUTED, anchor='ma')
    f.text(MARGIN + 1024, 508, 'ms', 19, color=MUTED)
    f.text(MARGIN, 556, f"The gap is about {full['medianMs'] - fast['medianMs']:.0f} ms: HTTP, access checks, MCP and parsing, on client and server.", 22, at=4.6, limit=(MARGIN, W - MARGIN))


def dispatch(f):
    f.heading('The browser finds the tab and waits for its frames')
    excerpt(f, 'mojom', MARGIN, 104, 1152, at=0.3, hot=(0,))
    f.panel(MARGIN, 256, 300, 192, PANEL, RULE, 2.6)
    f.text(MARGIN + 150, 318, 'Tab 7', 26, 'bold', under=PANEL, at=2.6, anchor='ma')
    f.text(MARGIN + 150, 354, 'checked on the UI thread', 20, color=MUTED, under=PANEL, at=2.6, anchor='ma')
    f.arrow(370, 298, 474, 298, TEAL, 3.6)
    f.arrow(370, 406, 474, 406, TEAL, 3.6)
    for i, (name, note) in enumerate([('Main frame', 'always notified'), ('Out-of-process frames', 'one message per extra process')]):
        y = 256 + i * 108
        f.panel(480, y, 350, 84, TINT, TEAL, 4.0)
        f.text(655, y + 12, name, 24, 'bold', under=TINT, at=4.0, anchor='ma')
        f.text(655, y + 46, note, 20, color=MUTED, under=TINT, at=4.0, anchor='ma')
    f.arrow(836, 298, 926, 298, TEAL, 5.4)
    f.arrow(836, 406, 926, 406, TEAL, 5.4)
    f.panel(932, 256, 284, 192, PANEL, RULE, 5.6)
    f.text(1074, 318, 'Barrier', 26, 'bold', under=PANEL, at=5.6, anchor='ma')
    f.text(1074, 354, 'replies after all finish', 20, color=MUTED, under=PANEL, at=5.6, anchor='ma')
    f.text(MARGIN, 500, 'If the page has gone, the caller gets FRAME_GONE', 25, 'bold', at=7.0)
    f.para(MARGIN, 536, 'A timeout never means the action was undone, so Dub does not retry it.', 1140, 22, color=MUTED, at=7.0)


def timers(f):
    f.heading('The page clock stops at every due timer')
    excerpt(f, 'drain', MARGIN, 104, 560, at=0.3, hot=(0, 3))
    f.text(664, 136, 'It does not jump straight to day 31.', 25, 'bold', at=3.0)
    f.para(664, 178, 'It moves to the earliest due timer, fires it, then looks again. Each callback sees the exact time it was due.', 540, 23, color=MUTED, at=3.0)
    f.text(664, 292, 'Limit: 10,000 timers per call', 25, 'bold', RUST, at=8.6)
    left, right, y = 90, 1190, 470
    place = lambda day: left + (right - left) * day / 31
    f.line(left, y, right, y, RULE, 3)
    now = 31 * min(1.0, max(0.0, (f.t - 3.4) / 5.6))
    for day in range(32):
        fired = day <= now and f.t > 3.4
        f.line(place(day), y - 9, place(day), y + 9, TEAL if fired else RULE, 3)
    for day, label in [(0, 'frozen'), (20, '20-day timeout'), (30, 'trial expires')]:
        fired = day <= now and f.t > 3.4
        f.text(place(day), y - 54, label, 22, 'bold', (RUST if day == 30 else TEAL) if fired else MUTED, anchor='ma' if day == 20 else ('la' if day == 0 else 'ra'))
    for day in (0, 10, 20, 31):
        f.text(place(day), y + 34, f'day {day}', 20, color=MUTED, anchor='ma')
    f.dot(place(now), y, 11, RUST if now >= 30 else TEAL)
    f.text(MARGIN, 562, 'Ticks are the daily check in the project’s own clock test. Animation of the source logic, not a recording.', 20, color=MUTED)


def isolation(f):
    f.heading('Only one tab moves', 'Project recording, 24 November 2026, real Dub browser. We did not repeat it.')
    excerpt(f, 'v8', MARGIN, 136, 780, size=18, at=0.3, hot=(2,))
    f.text(872, 170, 'Which page is asking?', 25, 'bold', at=1.6)
    f.para(872, 210, 'V8 calls back into Blink. A frozen page answers with its own time. Every other page falls through to the real clock.', 344, 23, color=MUTED, at=1.6)
    left, span = 250, 800
    for i, (name, moved, label, color) in enumerate([('Tab 1', 1.0, '+31 days', TEAL), ('Tab 2', 0.004, '+2.2 seconds', INK)]):
        y, at = 400 + i * 84, 4.4 + i * 1.2
        f.text(MARGIN, y + 6, name, 28, 'bold', color, at=at)
        width = max(4, round(span * moved * f.seen(at + 0.2, 1.2)))
        if f.t >= at:
            f.draw.rectangle((left, y, left + width, y + 46), fill=color)
        f.text(left + span + 14 if moved == 1 else left + 22, y + 6, label, 28, 'bold', color, at=at + 1.0)
    f.text(MARGIN, 572, 'Time that passed on each page’s clock. Both tabs ran in the same Chromium.', 21, color=MUTED, at=5.8)


def recap(f):
    f.heading('What the trace shows')
    rows = [('Checked by our run', TEAL, 'Access checks, 31 days to 2,678,400,000 ms, the 146-byte frame, and host latency.'),
            ('Read in source', INK, 'Browser dispatch, the frame barrier, the timer loop and the V8 hook.'),
            ('Recorded by the project', RUST, 'The isolated 31-day jump, last captured on 24 November 2026.')]
    for i, (name, color, note) in enumerate(rows):
        y, at = 150 + i * 144, 0.2 + i * 0.6
        f.line(MARGIN, y, MARGIN, y + 100, color, 5, at)
        f.text(94, y + 4, name, 31, 'bold', color, at=at)
        f.text(94, y + 54, note, 24, at=at, limit=(94, W - MARGIN))


VIDEO = {'name': 'engineering', 'scenes': [
    {'seconds': 6, 'draw': title, 'captions': [
        (0.3, 5.8, 'An agent asks Dub to move one tab forward by 31 days. We will follow that request through the source.')]},
    {'seconds': 11, 'draw': route, 'captions': [
        (0.2, 4.4, 'In Node, the request is checked, typed and turned into bytes.'),
        (4.4, 10.8, 'A Unix socket carries it to the browser process. A Mojo message then takes it into the renderer.')]},
    {'seconds': 11, 'draw': typed, 'captions': [
        (0.2, 5.6, 'The command accepts a tab and a short duration. A strict pattern parses the text.'),
        (5.6, 10.8, 'Thirty-one days becomes a whole number of milliseconds.')]},
    {'seconds': 12, 'draw': wire, 'captions': [
        (0.2, 6.2, 'The C++ client sends a four-byte length, then the JSON body. Ours was 146 bytes.'),
        (6.2, 11.8, 'One deadline covers sending the request and reading the reply.')]},
    {'seconds': 10, 'draw': latency, 'captions': [
        (0.2, 4.8, 'With an instant fixture, the native bridge took about 0.2 milliseconds.'),
        (4.8, 9.8, 'The full MCP call took about 5. Browser time would come on top of both.')]},
    {'seconds': 11, 'draw': dispatch, 'captions': [
        (0.2, 5.4, 'The browser validates the tab, then sends the same operation to each renderer process behind it.'),
        (5.4, 10.8, 'A barrier holds the reply until every frame has answered or gone away.')]},
    {'seconds': 12, 'draw': timers, 'captions': [
        (0.2, 6.0, 'Inside the page, the clock walks from timer to timer, firing each one at its exact due time.'),
        (6.0, 11.8, 'A limit stops a very short interval from running for a month of page time.')]},
    {'seconds': 11, 'draw': isolation, 'captions': [
        (0.2, 5.2, 'A V8 hook looks up the page that is asking for the time, so the change stays in one tab.'),
        (5.2, 10.8, 'In the project’s recording, one tab moved 31 days while the other moved about two seconds.')]},
    {'seconds': 6, 'draw': recap, 'captions': [
        (0.2, 5.8, 'We ran the Node side. The browser side rests on source and project recordings.')]},
]}

"""Product video: a checked tutorial that gives an agent limited access to Dub."""
import json
from pathlib import Path

from engine import INK, MARGIN, MUTED, PANEL, RULE, RUST, RUST_TINT, TEAL, TINT, W

RUN = json.loads((Path(__file__).parent / 'data' / 'example-receipt.json').read_text())
WIRE = RUN['wire']['request']


def title(f):
    f.text(MARGIN, 176, 'Give an agent limited', 60, 'title', at=0.1)
    f.text(MARGIN, 246, 'access to your browser', 60, 'title', at=0.1)
    f.text(MARGIN, 338, 'Mint a one-time key, use it, and check what it cannot do', 30, color=TEAL, at=0.6)
    f.line(MARGIN, 402, 520, 402, at=0.9)
    f.text(MARGIN, 424, 'Dub at f3be388. We ran the token and tool steps on 25 December 2026.', 24, 'medium', at=1.0)
    f.text(MARGIN, 460, 'A test fixture stood in for the Chromium fork, which has no published build.', 24, color=RUST, at=1.0)


def setup(f):
    f.heading('Start the server')
    f.code(MARGIN, 116, 1152, ['npm ci', 'npm run build:native', 'npm run build'], 'In a source checkout', at=0.3)
    f.code(MARGIN, 292, 1152, ['export DUB_TOKEN=<your owner token>', 'DUB_BROWSER=/path/to/chrome dub serve --port 7777'], 'With a compiled Dub browser', at=2.2)
    f.panel(MARGIN, 442, 1152, 150, RUST_TINT, RUST, 5.0)
    f.text(92, 462, 'What we ran instead', 24, 'bold', RUST, RUST_TINT, 5.0)
    f.para(92, 498, 'dub serve needs the fork. We started the same HTTP server, MCP tools and native bridge in front of a test fixture that records each request.', 1090, 23, under=RUST_TINT, at=5.0)


def mint(f):
    f.heading('1. Mint a one-time token')
    f.code(MARGIN, 116, 1152, ['dub auth mint --principal agent:reviewer --role agent'], 'You run this with DUB_TOKEN set', 21, at=0.3, hot=(0,))
    f.code(MARGIN, 262, 640, ['{', '  "oneTimeToken": "dub_ott_…",', '  "role": "agent",', '  "trust": "untrusted",', '  "scopes": ["mcp:read", "cache:read"]', '}'], 'Output (token shortened)', at=2.6, hot=(1, 3))
    notes = [('Works once', 'It expires after 120 seconds by default.'), ('Untrusted', 'The agent role gets this trust level by default.')]
    for i, (name, note) in enumerate(notes):
        y, at = 300 + i * 124, 4.6 + i * 1.4
        f.line(744, y, 744, y + 92, TEAL, 5, at)
        f.text(766, y, name, 28, 'bold', at=at)
        f.para(766, y + 40, note, 440, 23, color=MUTED, at=at)


def exchange(f):
    f.heading('2. The agent swaps it for a session')
    f.code(MARGIN, 116, 1152, ['DUB_ONE_TIME_TOKEN=dub_ott_… dub auth exchange'], 'The agent runs this', 21, at=0.3, hot=(0,))
    f.code(MARGIN, 262, 1152, ['{ "sessionToken": "dub_ses_…",', '  "principal": { "principal": "agent:reviewer", "trust": "untrusted" } }'], 'Output (shortened)', at=2.4, hot=(0,))
    f.code(MARGIN, 420, 1152, ['http://127.0.0.1:7777/mcp', 'Authorization: Bearer dub_ses_…'], 'Point the MCP client here, with this header', at=5.0, hot=(1,))


def use(f):
    f.heading('3. Call a tool')
    f.code(MARGIN, 116, 540, ['clock_advance', '{ "tab": 7, "by": "31d" }'], 'The agent sends', 21, at=0.3, hot=(0,))
    f.arrow(620, 192, 664, 192, TEAL, 2.0)
    p = WIRE['params']
    f.code(676, 116, 540, [WIRE['method'], f'{{ "tab": {p["tab"]}, "milliseconds": {p["milliseconds"]} }}'], 'The browser socket received', 21, at=2.4, hot=(0,))
    f.panel(MARGIN, 286, 1152, 100, TINT, TEAL, 4.8)
    f.text(W // 2, 316, '31 days × 86,400,000 ms = 2,678,400,000 ms', 32, 'bold', TEAL, TINT, 4.8, 'ma')
    f.text(MARGIN, 424, 'With the real fork', 24, 'bold', RUST, at=7.4)
    f.para(MARGIN, 460, 'Call clock_freeze on the tab first, or clock_advance returns CLOCK_NOT_FROZEN. We read that rule in the source; the fixture does not enforce it.', 1140, 24, at=7.4)


def refuse(f):
    f.heading('4. Try something it must not do')
    f.code(MARGIN, 116, 1152, ['profile_attach  {}'], 'The same agent sends', 21, at=0.3, hot=(0,))
    f.panel(MARGIN, 258, 1152, 156, RUST_TINT, RUST, 2.2)
    f.text(92, 276, f"HTTP {RUN['blocked']['status']}", 44, 'title', RUST, RUST_TINT, 2.2)
    f.text(92, 344, RUN['blocked']['message'], 23, 'medium', under=RUST_TINT, at=2.2, limit=(92, 1200))
    f.text(1188, 290, f"{RUN['blocked']['framesReachingSocket']} requests reached the browser socket", 24, 'bold', RUST, RUST_TINT, 3.4, 'ra')
    f.text(MARGIN, 456, 'Limited does not mean read-only', 26, 'bold', at=6.2)
    f.para(MARGIN, 496, 'The gate blocks 8 named tools, plus file-path arguments on 5 others. The rest, such as clock_advance, still work.', 1140, 24, color=MUTED, at=6.2)


def replay(f):
    f.heading('5. Try the one-time token again')
    f.code(MARGIN, 116, 1152, ['POST /auth/exchange  {"token": "dub_ott_…"}'], 'A second exchange with the same token', 21, at=0.3, hot=(0,))
    f.panel(MARGIN, 258, 1152, 110, RUST_TINT, RUST, 2.0)
    f.text(92, 288, f"HTTP {RUN['replay']['status']}", 40, 'title', RUST, RUST_TINT, 2.0)
    f.text(320, 298, RUN['replay']['code'], 28, 'monobold', INK, RUST_TINT, 2.0)
    f.text(MARGIN, 412, 'The audit log shows all three events', 24, 'bold', at=4.4)
    for i, name in enumerate(RUN['audit']):
        x, at = MARGIN + i * 392, 4.6 + i * 0.6
        bad = name == 'replay_rejected'
        f.panel(x, 456, 340, 72, RUST_TINT if bad else PANEL, RUST if bad else RULE, at)
        f.text(x + 170, 478, name, 23, 'monobold', RUST if bad else INK, RUST_TINT if bad else PANEL, at, 'ma', (x + 8, x + 332))
        if i:
            f.arrow(x - 46, 492, x - 6, 492, at=at)


def finish(f):
    f.heading('How to tell it worked')
    rows = [('200', 'The first exchange returns a dub_ses_ token'), ('2678400000', 'The allowed call arrives with the right duration'),
            ('403', 'The blocked tool never reaches the browser socket'), ('409', 'The used token is refused')]
    for i, (code, note) in enumerate(rows):
        y, at = 130 + i * 76, 0.3 + i * 0.9
        f.panel(MARGIN, y, 220, 56, TINT, None, at)
        f.text(MARGIN + 110, y + 14, code, 25, 'monobold', TEAL, TINT, at, 'ma', (MARGIN + 6, MARGIN + 214))
        f.text(310, y + 12, note, 26, at=at, limit=(310, W - MARGIN))
    f.panel(MARGIN, 460, 1152, 128, RUST_TINT, RUST, 5.0)
    f.text(92, 480, 'Not tested here', 24, 'bold', RUST, RUST_TINT, 5.0)
    f.para(92, 516, "The page’s reaction inside the Chromium fork. Repeat step 3 against a real build to check it.", 1090, 24, under=RUST_TINT, at=5.0)


VIDEO = {'name': 'product', 'scenes': [
    {'seconds': 8, 'draw': title, 'captions': [
        (0.3, 4.0, 'You want an agent to use your browser without giving it everything.'),
        (4.0, 7.8, 'Dub can issue a one-time key for that. Here is the full exchange.')]},
    {'seconds': 11, 'draw': setup, 'captions': [
        (0.2, 5.0, 'Build Dub from source, set an owner token and start the server.'),
        (5.0, 10.8, 'There is no published browser build, so a test fixture took the browser’s place in our run.')]},
    {'seconds': 10, 'draw': mint, 'captions': [
        (0.2, 4.6, 'As the owner, mint a token for the agent. The secret appears once in the output.'),
        (4.6, 9.8, 'It works one time, expires quickly, and marks the agent as untrusted.')]},
    {'seconds': 10, 'draw': exchange, 'captions': [
        (0.2, 5.0, 'The agent exchanges that token for a session token.'),
        (5.0, 9.8, 'Its MCP client then sends the session token with every request.')]},
    {'seconds': 13, 'draw': use, 'captions': [
        (0.2, 4.8, 'Now call a tool. The agent asks to move a tab’s clock forward by 31 days.'),
        (4.8, 7.4, 'The right number of milliseconds arrived.'),
        (7.4, 12.8, 'In the real browser, freeze the tab’s clock before advancing it.')]},
    {'seconds': 12, 'draw': refuse, 'captions': [
        (0.2, 6.0, 'Next, ask for the owner’s browser profile. The server refuses, and the browser never sees the request.'),
        (6.0, 11.8, 'This is not a read-only mode. The agent can still change pages with the tools it is allowed.')]},
    {'seconds': 9, 'draw': replay, 'captions': [
        (0.2, 4.4, 'Finally, reuse the one-time token. The server answers with a conflict.'),
        (4.4, 8.8, 'The owner’s audit log records the mint, the exchange and the rejected replay.')]},
    {'seconds': 10, 'draw': finish, 'captions': [
        (0.2, 5.0, 'Four results tell you it worked: 200, the exact duration, 403 and 409.'),
        (5.0, 9.8, 'What the page does next still needs a check in a real Dub browser.')]},
]}

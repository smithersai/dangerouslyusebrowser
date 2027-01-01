"""State video: what is proven about Dub, and what cannot be measured yet."""
import json
from datetime import date
from pathlib import Path

from engine import INK, MARGIN, MUTED, PANEL, RULE, RUST, RUST_TINT, TEAL, TINT, W

REGISTRY = json.loads((Path(__file__).parent / 'data' / 'registry.json').read_text())
SHA = 'f3be388'


def title(f):
    f.text(MARGIN, 196, 'Dub: state of the project', 64, 'title', at=0.1)
    f.text(MARGIN, 288, 'What is proven, and what cannot be measured yet', 32, color=TEAL, at=0.5)
    f.line(MARGIN, 356, 520, 356, at=0.8)
    f.text(MARGIN, 380, 'smithersai/dangerouslyusebrowser', 24, 'medium', at=0.9)
    f.text(MARGIN, 416, f'main at {SHA}, checked 25 December 2026', 24, color=MUTED, at=0.9)


def workflow(f):
    f.heading('An agent drives a modified Chromium', 'Source: README.md at f3be388')
    boxes = [('Coding agent', 'any MCP client'), ('Dub server', '76 MCP tools'), ('Native bridge', 'C++ N-API addon'), ('Chromium fork', '157.0.8082.0')]
    for i, (name, note) in enumerate(boxes):
        x, at = MARGIN + i * 296, 0.3 + i * 0.7
        last = i == 3
        f.panel(x, 160, 244, 116, TINT if last else PANEL, TEAL if last else RULE, at)
        under = TINT if last else PANEL
        f.text(x + 122, 184, name, 26, 'bold', under=under, at=at, anchor='ma', limit=(x + 8, x + 236))
        f.text(x + 122, 226, note, 21, color=MUTED, under=under, at=at, anchor='ma', limit=(x + 8, x + 236))
        if i:
            f.arrow(x - 48, 218, x - 6, 218, at=at)
    jobs = [('Rewrite the network', 'Mock, block, redirect or patch live responses.'),
            ('Control time', "Freeze or advance one tab’s clock."),
            ('Act in a profile', 'Click and type in a signed-in browser.')]
    f.text(MARGIN, 338, 'Documented workflows', 24, 'bold', TEAL, at=5.4)
    for i, (name, note) in enumerate(jobs):
        x, at = MARGIN + i * 392, 5.6 + i * 0.7
        f.line(x, 384, x + 352, 384, TEAL, 3, at)
        f.text(x, 402, name, 28, 'bold', at=at)
        f.para(x, 446, note, 340, 23, color=MUTED, at=at)


EVENTS = [
    (date(2026, 9, 30), '30 Sep', 'Design and native bridge committed'),
    (date(2026, 11, 23), '23 Nov', 'Fork compiled, browser suites pass'),
    (date(2026, 11, 30), '30 Nov', 'Alpha release assets documented'),
    (date(2026, 12, 6), '6 Dec', 'Proofs, fuzzing and safety audit added'),
    (date(2026, 12, 18), '18 Dec', 'Current main'),
]


def timeline(f):
    f.heading('Twelve weeks from design to current main', 'Sources: project history page, launch evidence, README. Axis is to scale, 2026.')
    first, last = EVENTS[0][0], EVENTS[-1][0]
    left, right, y = 130, 1110, 366
    f.line(left, y, right, y, RULE, 4, 0.2, 2.5)
    widths = [236, 144, 190, 230, 100]
    for i, (day, label, note) in enumerate(EVENTS):
        x = left + (right - left) * (day - first).days / (last - first).days
        at = 0.6 + i * 1.6
        if f.t < at:
            continue
        color = TEAL if day == date(2026, 11, 23) else INK
        above = i in (0, 1, 3)
        ty = 164 if above else 400
        f.line(x, y, x, ty if above else ty + 126, color, 2, at)
        f.text(x + 12, ty, label, 28, 'bold', color, at=at)
        f.para(x + 12, ty + 38, note, widths[i], 22, color=MUTED, at=at)
        f.dot(x, y, 9, color)


def evidence(f):
    f.heading('Host-side tests grew from 13 to 83', 'Tests passing under npm test; each bar is one dated run')
    rows = [('23 Nov', 13, 'project evidence', MUTED), ('6 Dec', 78, 'project README', MUTED), ('25 Dec', 83, 'our run at f3be388', TEAL)]
    base = 540
    f.line(MARGIN, base, 660, base, RULE, 2)
    for i, (day, value, who, color) in enumerate(rows):
        x, at = 96 + i * 196, 0.4 + i * 0.8
        grown = f.seen(at, 0.8)
        height = round(value * 4 * grown)
        if height:
            f.draw.rectangle((x, base - height, x + 112, base - 1), fill=color)
        f.text(x + 56, base - 332 - 44 + (332 - value * 4), str(value), 32, 'bold', color if color == TEAL else INK, at=at + 0.5, anchor='ma')
        f.text(x + 56, base + 12, day, 23, 'bold', at=at, anchor='ma')
        f.text(x + 56, base + 42, who, 19, color=MUTED, at=at, anchor='ma')
    f.panel(724, 170, 492, 176, TINT, TEAL, 3.6)
    f.text(752, 192, 'Real-browser suites', 24, 'bold', TEAL, TINT, 3.6)
    f.text(752, 228, '4 of 4 passed', 34, 'title', INK, TINT, 3.6)
    f.text(752, 290, '23 November, Linux x86-64', 22, color=MUTED, under=TINT, at=3.6)
    f.panel(724, 370, 492, 170, RUST_TINT, RUST, 6.0)
    f.text(752, 392, 'Not yet repeated', 24, 'bold', RUST, RUST_TINT, 6.0)
    f.para(752, 430, 'The README says those suites have not been re-run since the 6 December auth, gate and N-API changes.', 440, 22, under=RUST_TINT, at=6.0)


def adoption(f):
    f.heading('Adoption is unknown, not zero', 'Checked 25 December 2026')
    rows = [('npm package', 'Not published', 'The npm registry returns 404 for the package name', RUST),
            ('npm downloads', 'None to count', 'There is no package to download', RUST),
            ('Stars, forks, issues', 'Unavailable', "GitHub’s API was not readable from our environment", MUTED),
            ('Release downloads', 'Unavailable', 'Same limit', MUTED),
            ('Users', 'No figure found', 'The README and docs publish no user count', MUTED)]
    for i, (name, value, why, color) in enumerate(rows):
        y, at = 164 + i * 88, 0.3 + i * 1.1
        if i:
            f.line(MARGIN, y - 18, W - MARGIN, y - 18, at=at)
        f.text(MARGIN, y + 6, name, 25, 'medium', at=at, limit=(MARGIN, 350))
        f.text(356, y + 4, value, 27, 'bold', color, at=at, limit=(356, 610))
        f.text(620, y + 8, why, 22, color=MUTED, at=at, limit=(620, W - MARGIN))


def barrier(f):
    f.heading('Trying Dub still means building Chromium', 'Source: README platform note at f3be388')
    steps = [('1', 'Check out the source', 'The package is not on npm.'),
             ('2', 'Use Linux x86-64', 'The only platform where the fork is verified.'),
             ('3', 'Build the browser', 'The alpha release has no browser archive.')]
    for i, (n, name, note) in enumerate(steps):
        x, at = MARGIN + i * 392, 0.4 + i * 1.6
        f.panel(x, 190, 368, 250, PANEL, RUST if i == 2 else RULE, at)
        f.text(x + 28, 212, n, 48, 'title', RUST if i == 2 else TEAL, PANEL, at)
        f.text(x + 28, 290, name, 28, 'bold', under=PANEL, at=at, limit=(x + 28, x + 350))
        f.para(x + 28, 336, note, 312, 23, color=MUTED, under=PANEL, at=at)
    f.text(MARGIN, 492, 'The project packaged a 390 MiB browser bundle on 23 November, but it is not attached to the alpha.', 23, at=6.4, limit=(MARGIN, W - MARGIN))


def field(f):
    f.heading('Established tools ship often', 'Stable npm releases, 26 Sep to 24 Dec 2026. This shows release pace, not usage.')
    top = max(p.get('stableReleasesInWindow', 0) for p in REGISTRY['packages'])
    for i, package in enumerate(REGISTRY['packages']):
        y, at = 156 + i * 58, 0.3 + i * 0.5
        dub = not package['published']
        f.text(MARGIN, y, 'Dub' if dub else package['name'], 24, 'bold' if dub else 'medium', TEAL if dub else INK, at=at, limit=(MARGIN, 350))
        if dub:
            f.text(360, y, '0', 24, 'bold', TEAL, at=at)
            f.text(860, y + 2, 'not on npm', 21, color=MUTED, at=at)
            continue
        count = package['stableReleasesInWindow']
        width = round(400 * count / top * f.seen(at, 0.8))
        if width:
            f.draw.rectangle((360, y + 2, 360 + width, y + 28), fill=MUTED)
        f.text(372 + round(400 * count / top), y, str(count), 24, 'bold', at=at + 0.4)
        day = date.fromisoformat(package['latestDate'])
        f.text(860, y + 2, f"latest {package['latest']}, {day.day} {day:%b}", 21, color=MUTED, at=at, limit=(860, W - MARGIN))
    f.panel(MARGIN, 520, 1152, 86, TINT, TEAL, 6.4)
    f.text(90, 550, 'Puppeteer works over the DevTools Protocol. Dub patches Chromium itself, so it must carry a browser build.', 21, 'medium', under=TINT, at=6.4, limit=(90, 1200))


def signals(f):
    f.heading('Three signals to watch next')
    rows = [('A browser archive in a release', 'People could try Dub without compiling Chromium.'),
            ('A fresh real-browser run', 'It would cover the changes made since 6 December.'),
            ('A published npm package', 'Downloads would give a public usage figure.')]
    for i, (name, why) in enumerate(rows):
        y, at = 160 + i * 140, 0.3 + i * 1.3
        f.line(MARGIN, y, MARGIN, y + 92, TEAL, 5, at)
        f.text(94, y + 4, name, 32, 'bold', at=at)
        f.text(94, y + 52, why, 24, color=MUTED, at=at)


VIDEO = {'name': 'state', 'scenes': [
    {'seconds': 8, 'draw': title, 'captions': [
        (0.3, 4.0, 'Dub is a Chromium fork that gives coding agents control of a browser.'),
        (4.0, 7.8, 'This is where it stands on 25 December 2026, from dated sources.')]},
    {'seconds': 11, 'draw': workflow, 'captions': [
        (0.2, 5.2, 'An agent connects over MCP. Dub passes each request through a native bridge into its own Chromium build.'),
        (5.2, 10.8, "It documents three main workflows: rewriting network traffic, controlling a tab’s clock, and acting in a profile.")]},
    {'seconds': 12, 'draw': timeline, 'captions': [
        (0.2, 6.0, 'The design landed on 30 September. By 23 November the fork compiled and passed its real-browser suites.'),
        (6.0, 11.8, 'Alpha assets, proofs and a safety audit followed. The current main dates from 18 December.')]},
    {'seconds': 12, 'draw': evidence, 'captions': [
        (0.2, 5.8, 'Host-side tests grew from 13 to 83. We ran all 83 on 25 December, and they passed.'),
        (5.8, 11.8, 'The browser itself has older evidence. Its suites have not been repeated since the 6 December changes.')]},
    {'seconds': 12, 'draw': adoption, 'captions': [
        (0.2, 5.6, 'Nobody can measure adoption from npm, because the package is not published there.'),
        (5.6, 11.8, 'We could not read GitHub stars, issues or release downloads. We found no published user count.')]},
    {'seconds': 10, 'draw': barrier, 'captions': [
        (0.2, 5.2, 'Trying it takes a source checkout, a Linux x86-64 machine and a Chromium build.'),
        (5.2, 9.8, 'The alpha release does not include the compiled browser.')]},
    {'seconds': 13, 'draw': field, 'captions': [
        (0.2, 6.2, 'Alternatives are easy to install and ship often: agent-browser had 15 stable releases in 90 days.'),
        (6.2, 12.8, 'Dub trades that ease for deeper access. It changes Chromium instead of driving a stock browser.')]},
    {'seconds': 9, 'draw': signals, 'captions': [
        (0.2, 4.6, 'Watch for a browser archive, a fresh browser test run and an npm package.'),
        (4.6, 8.8, 'Each one would replace an unknown in this video with a fact.')]},
]}

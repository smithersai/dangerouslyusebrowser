"""Checks for the bundle.

    python3 check.py                     # layout, captions, recorded data (no ffmpeg, no checkout)
    python3 check.py --tree DIR          # also match every code excerpt and quoted fact to the source
    python3 check.py --media DIR         # also probe the rendered MP4s
"""
import argparse
import json
import subprocess
from pathlib import Path

import engine
from render import VIDEOS

HERE = Path(__file__).resolve().parent
problems = []


def expect(condition, message):
    if not condition:
        problems.append(message)


def check_captions(name, video):
    seconds, items = engine.total(video), engine.cues(video)
    expect(45 <= seconds <= 90, f'{name}: {seconds}s is outside 45-90s')
    previous = 0.0
    for start, end, value in items:
        expect(start >= previous - 1e-6, f'{name}: caption overlaps the one before: {value}')
        expect(start - previous <= 1.0, f'{name}: caption gap of {start - previous:.1f}s before: {value}')
        expect(len(value) / (end - start) <= 23, f'{name}: {len(value) / (end - start):.1f} characters/s: {value}')
        expect(len(engine.balanced(value, 'medium', 24, 1120)) <= 2, f'{name}: caption needs over two lines: {value}')
        previous = end
    expect(seconds - previous <= 1.0, f'{name}: no caption at the end')
    vtt = (HERE / 'captions' / f'{name}.vtt').read_text()
    expect(all(f'{engine.stamp(a)} --> {engine.stamp(b)}\n{x}\n' in vtt for a, b, x in items) and vtt.count('-->') == len(items),
           f'{name}: captions/{name}.vtt is stale; run render.py --captions')
    covered = sum(b - a for a, b, _ in items) / seconds
    print(f'{name}: {seconds}s, {len(items)} captions covering {covered:.0%}')


def check_layout(name, video):
    """Twice a second: text stays in its box and the frame, is readable, and never overlaps other text."""
    found = set()
    for n in range(int(engine.total(video) * 2)):
        t = n / 2 + 0.01
        frame = engine.compose(video, t)
        for (x1, y1, x2, y2), value, limit, size in frame.boxes:
            if size < 18:
                found.add(f'too small ({size}px): {value}')
            if x1 < 40 or x2 > engine.W - 40 or y1 < 20 or y2 > engine.H - 8:
                found.add(f'outside the frame: {value}')
            if limit and (x1 < limit[0] - 2 or x2 > limit[1] + 2):
                found.add(f'overflows its box by {max(limit[0] - x1, x2 - limit[1]):.0f}px: {value}')
        for box, value, _, _ in frame.content_boxes:
            if box[3] > engine.CAPTION_TOP - 6:
                found.add(f'runs into the captions: {value}')
        items = frame.content_boxes
        for i, (a, first, _, _) in enumerate(items):
            for b, second, _, _ in items[i + 1:]:
                if min(a[2], b[2]) - max(a[0], b[0]) > 1 and min(a[3], b[3]) - max(a[1], b[1]) > 1:
                    found.add(f'overlap: {first!r} and {second!r}')
    problems.extend(f'{name}: {item}' for item in sorted(found))


def check_data():
    run = json.loads((HERE / 'data' / 'example-receipt.json').read_text())
    wire = run['wire']
    expect(wire['request']['params'] == {'tab': 7, 'milliseconds': 31 * 86_400_000}, 'receipt: wrong duration')
    expect(int(wire['prefixHex'], 16) == wire['bodyBytes'] == 146, 'receipt: frame length differs from the video')
    expect((run['blocked']['status'], run['blocked']['framesReachingSocket'], run['replay']['status']) == (403, 0, 409), 'receipt: refusals differ')
    expect(run['toolCount'] == 76 and run['audit'] == ['mint', 'redeem', 'replay_rejected'], 'receipt: tool count or audit differs')
    expect(run['latency']['fullMcp']['p95Ms'] < 11, 'receipt: latency is beyond the chart axis')


def check_tree(tree):
    squash = lambda value: ''.join(value.split())
    for key, item in json.loads((HERE / 'data' / 'excerpts.json').read_text()).items():
        source = (tree / item['file']).read_text()
        if item.get('patch'):
            source = '\n'.join(line[1:] for line in source.splitlines() if line.startswith('+'))
        source = squash(source)
        parts = item['lines'] if item.get('separate') else [''.join(item['lines'])]
        for part in parts:
            expect(squash(part) in source, f'excerpt {key} is not in {item["file"]}: {part[:60]}')
    facts = {
        'README.md': ['157.0.8082.0', '78 of 78 pass', 'all 76 MCP tools', 'has not been re-run since the 2026-12-06', 'Dub is not on npm yet', 'is absent from this release'],
        'docs/evidence/2026-11-23/README.md': ['13 / 13 passed', '4 / 4 passed', '390 MiB'],
        '.smithers/wiki/mythical-history.md': ['`2566fee2` (2026-09-30)', '`429abfd3` (2026-11-23)', '`afcf462a` (2026-11-30)'],
        'demos/video/captures/capture-manifest.json': ['2026-02-01T09:00:01.000Z', '2026-11-24T18:53:25.100Z', '2026-11-24T18:53:27.296Z'],
        'chromium/overlay/third_party/blink/renderer/core/page/dub_page_clock.h': ['uint32_t max_fires = 10000'],
        'chromium/overlay/third_party/blink/renderer/core/page/dub_page_clock.cc': ['CLOCK_NOT_FROZEN'],
        'src/cli.ts': ['ttlSeconds: z.number().int().min(5).max(900).default(120)'],
    }
    for file, needles in facts.items():
        source = (tree / file).read_text()
        for needle in needles:
            expect(needle in source, f'{file} no longer says: {needle}')
    print('excerpts and quoted facts compared with the source tree')


def check_media(folder):
    for name, video in VIDEOS.items():
        path = folder / f'{name}.mp4'
        info = json.loads(subprocess.check_output(['ffprobe', '-v', 'error', '-show_streams', '-show_format', '-of', 'json', str(path)]))
        streams = info['streams']
        kinds = [s['codec_type'] for s in streams]
        picture = streams[kinds.index('video')]
        duration = float(picture['duration'])
        expect('audio' not in kinds, f'{name}: has an audio stream')
        expect('subtitle' in kinds, f'{name}: has no caption track')
        expect((picture['width'], picture['height'], picture['avg_frame_rate']) == (1280, 720, '30/1'), f'{name}: wrong size or rate')
        expect(abs(duration - engine.total(video)) < 0.05, f'{name}: {duration}s, expected {engine.total(video)}s')
        expect(int(picture['nb_frames']) == engine.total(video) * engine.FPS, f'{name}: wrong frame count')
        track = subprocess.check_output(['ffmpeg', '-v', 'error', '-i', str(path), '-map', '0:s:0', '-f', 'webvtt', '-'], text=True)
        expect(track.count('-->') == len(engine.cues(video)), f'{name}: caption track is incomplete')
        print(f'{name}.mp4: {duration:.2f}s, {picture["nb_frames"]} frames, streams {kinds}, {path.stat().st_size / 1e6:.1f} MB')


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('--tree', type=Path)
    parser.add_argument('--media', type=Path)
    args = parser.parse_args()
    for name, video in VIDEOS.items():
        check_captions(name, video)
        check_layout(name, video)
    check_data()
    if args.tree:
        check_tree(args.tree)
    if args.media:
        check_media(args.media)
    for item in problems:
        print('PROBLEM', item)
    print('FAIL' if problems else 'PASS')
    raise SystemExit(bool(problems))


main()

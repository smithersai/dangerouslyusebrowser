"""Render entry point.

    python3 render.py state|product|engineering [--out DIR]
    python3 render.py state --still 12.5 --out DIR     # one PNG, no ffmpeg
    python3 render.py --captions                       # rewrite captions/*.vtt only
"""
import argparse
from pathlib import Path

import engine
from scenes_engineering import VIDEO as ENGINEERING
from scenes_product import VIDEO as PRODUCT
from scenes_state import VIDEO as STATE

VIDEOS = {'state': STATE, 'product': PRODUCT, 'engineering': ENGINEERING}
HERE = Path(__file__).resolve().parent


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('video', nargs='?', choices=VIDEOS)
    parser.add_argument('--out', type=Path, default=HERE / 'out')
    parser.add_argument('--still', type=float, nargs='*')
    parser.add_argument('--captions', action='store_true')
    args = parser.parse_args()
    args.out.mkdir(parents=True, exist_ok=True)
    if args.captions:
        for name, video in VIDEOS.items():
            engine.write_captions(video, HERE / 'captions' / f'{name}.vtt', args.out / f'{name}.srt')
        return
    if not args.video:
        parser.error('name a video')
    video = VIDEOS[args.video]
    if args.still is not None:
        for t in args.still:
            engine.compose(video, t).image.save(args.out / f'{args.video}-{t:05.1f}.png')
        return
    srt = args.out / f'{args.video}.srt'
    engine.write_captions(video, HERE / 'captions' / f'{args.video}.vtt', srt)
    seconds = engine.encode(video, srt, args.out / f'{args.video}.mp4')
    print(f'{args.video}: {seconds:.2f}s -> {args.out / (args.video + ".mp4")}')


if __name__ == '__main__':
    main()

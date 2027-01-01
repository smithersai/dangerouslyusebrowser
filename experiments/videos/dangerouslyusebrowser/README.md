# Dub explainer videos

Three silent, captioned videos about Dub at `f3be388c8f8e11d3b14a957edf873ab7624c88ed`, checked on 25 December 2026.

| Video | Length | Subject |
| --- | --- | --- |
| `state` | 87 s | What is proven, and what cannot be measured yet |
| `product` | 83 s | A tutorial: give an agent limited access with a one-time token |
| `engineering` | 90 s | One `clock_advance` call traced from MCP to the page clock |

Each is 1280x720 at 30 fps with no audio. Captions are drawn into the picture, stored as a caption track that is off by default, and written to `captions/*.vtt` for a future voiceover.

## Render

Needs Python 3.10+, Pillow 13.0.0, ffmpeg with libx264, and the Inter and DejaVu fonts. Set `INTER_DIR` and `DEJAVU_DIR` if the fonts are not in the Debian/Ubuntu locations. Last rendered with ffmpeg 6.1.1.

```sh
pip install -r requirements.txt
for v in state product engineering; do python3 render.py $v --out out; done
python3 check.py --tree /path/to/dub --media out
python3 render.py product --still 30 55 --out out    # single frames
```

After a caption edit, run `python3 render.py --captions` to refresh the VTT files.

## Refresh the data

- `data/example-receipt.json`: build a Dub checkout (`npm ci && npm run build:native && npm run build`), then run
  `DUB_TREE=/path/to/dub node run_example.mjs <empty-work-dir> data/example-receipt.json`. Keep the work-dir path short, because it holds a Unix socket. Latency changes from run to run, and the 146-byte frame does not.
- `data/registry.json`: `python3 collect_registry.py 2026-09-26 2026-12-24`.
- `data/excerpts.json`: code shown on screen. `check.py --tree` matches it to the source.

## What was not tested

The example uses a protocol fixture in place of the Chromium fork. It proves what reaches the browser socket, not how a page reacts. Statements about the browser side come from the source and from the project's own recordings of 23 and 24 November 2026.

Sources are listed in [CITATIONS.md](CITATIONS.md).

"""Rebuild data/registry.json from the public npm registry (anonymous, read-only).

    python3 collect_registry.py 2026-09-26 2026-12-24
"""
import json
import sys
import urllib.error
import urllib.request
from pathlib import Path

PACKAGES = ['agent-browser', 'puppeteer', 'playwright', 'chrome-devtools-mcp', '@playwright/mcp', 'dangerouslyusebrowser']


def fetch(name):
    request = urllib.request.Request('https://registry.npmjs.org/' + name.replace('/', '%2f'), headers={'User-Agent': 'registry-snapshot'})
    try:
        return json.load(urllib.request.urlopen(request, timeout=60))
    except urllib.error.HTTPError as error:
        if error.code == 404:
            return None
        raise


def main():
    first, last = sys.argv[1:3]
    rows = []
    for name in PACKAGES:
        record = fetch(name)
        if record is None:
            rows.append({'name': name, 'published': False})
            continue
        latest = record['dist-tags']['latest']
        stable = [d[:10] for v, d in record['time'].items() if v not in ('created', 'modified') and '-' not in v]
        rows.append({'name': name, 'published': True, 'latest': latest, 'latestDate': record['time'][latest][:10],
                     'stableReleasesInWindow': sum(first <= d <= last for d in stable), 'description': record.get('description')})
    out = Path(__file__).resolve().parent / 'data' / 'registry.json'
    out.write_text(json.dumps({'window': [first, last], 'packages': rows}, indent=2) + '\n')
    print(out.read_text())


main()

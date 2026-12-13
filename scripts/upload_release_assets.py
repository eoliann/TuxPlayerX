#!/usr/bin/env python3
"""Upload missing assets without replacing published files or resetting their counters."""
import argparse
import json
import os
from pathlib import Path
import re
import subprocess
import sys


def upload_missing(tag, paths, repository, run=subprocess.run):
    if not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._/-]*', tag) or not re.fullmatch(r'[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+', repository):
        raise ValueError('Invalid release tag or repository')
    files = [Path(path).resolve() for path in paths]
    if not files or len({path.name for path in files}) != len(files) or any(not path.is_file() for path in files):
        raise ValueError('Release files are missing or have duplicate names')

    def assets():
        result = run(['gh', 'release', 'view', tag, '--repo', repository, '--json', 'assets'],
                     capture_output=True, text=True, check=True, timeout=60)
        payload = json.loads(result.stdout)
        if not isinstance(payload.get('assets'), list):
            raise ValueError('Invalid release metadata')
        return {asset['name'] for asset in payload['assets']}

    present = assets()
    for path in files:
        if path.name in present:
            print(f'Existing release asset retained: {path.name}')
            continue
        result = run(['gh', 'release', 'upload', tag, '--repo', repository, str(path)],
                     capture_output=True, text=True, check=False, timeout=120)
        if result.returncode:
            # Another authorized publisher may have uploaded it after our initial read.
            if path.name not in assets():
                raise ValueError(f'Could not upload release asset: {path.name}; no existing files were replaced')
            print(f'Concurrent release asset retained: {path.name}')
        else:
            print(f'Uploaded missing release asset: {path.name}')
        present.add(path.name)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--tag', required=True)
    parser.add_argument('--repository', default=os.environ.get('GITHUB_REPOSITORY', ''))
    parser.add_argument('paths', nargs='+')
    args = parser.parse_args()
    try:
        upload_missing(args.tag, args.paths, args.repository)
        return 0
    except (ValueError, KeyError, OSError, subprocess.SubprocessError) as error:
        print(f'Release upload stopped: {error}', file=sys.stderr)
        return 1


if __name__ == '__main__':
    raise SystemExit(main())

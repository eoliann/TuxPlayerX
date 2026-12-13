#!/usr/bin/env python3
"""Publish generated statistics from an isolated checkout, with safe conflict retries."""
import argparse
import os
from pathlib import Path
import subprocess
import sys
import time

import downloads_chart as charts


def publish(data_dir, repository, collect, *, expected_checkout, sleep=time.sleep):
    data_dir, expected = Path(data_dir).resolve(), Path(expected_checkout).resolve()
    if data_dir != expected or not data_dir.is_dir():
        raise charts.DataError('Refusing to modify an unexpected checkout')

    def git(*args, allow_failure=False):
        result = subprocess.run(['git', *args], cwd=data_dir, text=True, capture_output=True,
                                timeout=45, env={**os.environ, 'GIT_TERMINAL_PROMPT': '0'})
        if result.returncode and not allow_failure:
            raise charts.DataError(f'Git {args[0]} failed; previously published statistics retained')
        return result

    if Path(git('rev-parse', '--show-toplevel').stdout.strip()).resolve() != expected:
        raise charts.DataError('The generated-data checkout root does not match')
    git('config', 'user.name', 'github-actions[bot]')
    git('config', 'user.email', '41898282+github-actions[bot]@users.noreply.github.com')
    for attempt in range(1, 4):
        # Reset only the explicitly verified, isolated generated-data checkout.
        git('fetch', '--depth=1', 'origin', 'downloads-data')
        git('reset', '--hard', 'FETCH_HEAD')
        snapshot = collect()
        if snapshot.get('repository') != repository:
            raise charts.DataError('Snapshot belongs to another repository')
        state_file = data_dir / 'downloads-state.json'
        previous = charts.read_json(state_file) if state_file.exists() else None
        state = charts.apply_snapshot(previous, snapshot)
        charts.write_outputs(data_dir, state, snapshot)
        paths = [name for name in charts.OUTPUTS if (data_dir / name).exists()]
        if (data_dir / 'legacy-history.json').exists():
            paths.append('legacy-history.json')
        git('add', '--', *paths)
        if git('diff', '--cached', '--quiet', allow_failure=True).returncode == 0:
            print('Statistics are already up to date.')
            return state
        git('commit', '-m', 'chore: update observed package download statistics')
        if git('push', 'origin', 'HEAD:downloads-data', allow_failure=True).returncode == 0:
            print(f'Published observed package counters: {charts.summary(state)["observed_package_downloads"]}')
            return state
        print(f'Push rejected; refetching ledger and API snapshot (attempt {attempt}/3).')
        if attempt < 3:
            sleep(attempt * 2)
    raise charts.DataError('Statistics publication failed after 3 attempts; no force push was used')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--data-dir', type=Path, required=True)
    args = parser.parse_args()
    try:
        # This command performs Git resets; local inspection uses downloads_chart.py instead.
        if os.environ.get('GITHUB_ACTIONS') != 'true' or not os.environ.get('GITHUB_WORKSPACE'):
            raise charts.DataError('Publication is restricted to the isolated GitHub Actions checkout')
        repository = os.environ.get('GITHUB_REPOSITORY', '')
        api = charts.GitHub(repository, os.environ.get('GITHUB_TOKEN', ''))
        publish(args.data_dir, repository, api.collect, expected_checkout=Path(os.environ['GITHUB_WORKSPACE']) / 'statistics')
        return 0
    except (charts.DataError, OSError, subprocess.SubprocessError) as error:
        print(f'Statistics were not published: {error}', file=sys.stderr)
        return 1


if __name__ == '__main__':
    raise SystemExit(main())

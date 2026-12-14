"""Statistics fixtures only: no release downloads, secrets or network access."""
import importlib.util
import io
import json
from pathlib import Path
import tempfile
import subprocess
import sys
import unittest
import urllib.error
import urllib.request
import xml.etree.ElementTree as ET

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('downloads_chart', ROOT / 'scripts/downloads_chart.py')
chart = importlib.util.module_from_spec(spec); spec.loader.exec_module(chart)
sys.modules['downloads_chart'] = chart
publish_spec = importlib.util.spec_from_file_location('publish_downloads_stats', ROOT / 'scripts/publish_downloads_stats.py')
publisher = importlib.util.module_from_spec(publish_spec); publish_spec.loader.exec_module(publisher)


def asset(ident, name='TuxPlayerXSetup.exe', count=0):
    return {'id': ident, 'name': name, 'count': count, 'platform': chart.platform(name), 'release_id': 1, 'tag': 'v2.2.2'}


def snapshot(assets, stamp='2026-12-13T10:00:00Z'):
    return {'schema_version': 1, 'repository': 'eoliann/TuxPlayerX', 'observed_at': stamp, 'assets': assets}


class DownloadStatistics(unittest.TestCase):
    def test_only_application_packages_are_counted(self):
        files = [(1, 'TuxPlayerXSetup.exe', 10), (2, 'TuxPlayerX_amd64.deb', 5), (3, 'TuxPlayerX_x86_64.rpm', 3),
                 (4, 'tuxplayerx-bin-2.2.2-1-x86_64.pkg.tar.zst', 2), (5, 'TuxPlayerX-android.apk', 9),
                 (6, 'PKGBUILD', 100), (7, 'TuxPlayerX-portal.zip', 200), (8, 'TuxPlayerXSetup.exe.sha256', 300)]
        state = chart.apply_snapshot(None, snapshot([asset(*row) for row in files]))
        self.assertEqual(chart.summary(state)['observed_package_downloads'], {'windows': 10, 'linux': 10, 'android': 9, 'total': 29})
        self.assertEqual(state['daily'][0]['increases'], dict.fromkeys(chart.PLATFORMS, 0), 'Do not attribute historical baseline to collection day')

    def test_replacements_deletions_and_replays_preserve_observed_downloads(self):
        first = chart.apply_snapshot(None, snapshot([asset(1, count=10), asset(2, 'TuxPlayerX-android.apk', 4)]))
        second = chart.apply_snapshot(first, snapshot([asset(3, count=2)], '2026-12-13T11:00:00Z'))
        self.assertEqual(chart.totals(second['assets']), {'windows': 12, 'linux': 0, 'android': 4})
        self.assertEqual(chart.summary(second)['currently_available_asset_counters']['total'], 2)
        self.assertEqual(chart.summary(second)['retired_package_assets'], 2)
        self.assertEqual(second['daily'][0]['increases']['windows'], 2)
        third = chart.apply_snapshot(second, snapshot([asset(3, count=2)], '2026-12-13T12:00:00Z'))
        self.assertEqual(third['daily'][0]['increases']['windows'], 2, 'Repeated runs must not count twice')

    def test_counter_regression_is_flagged_instead_of_negative_downloads(self):
        first = chart.apply_snapshot(None, snapshot([asset(1, count=10)]))
        second = chart.apply_snapshot(first, snapshot([asset(1, count=8)], '2026-12-14T10:00:00Z'))
        self.assertEqual(second['counter_regressions'], [1])
        self.assertEqual(second['daily'][1]['increases']['windows'], 0)
        self.assertEqual(chart.summary(second)['currently_available_asset_counters']['windows'], 8)
        self.assertEqual(chart.summary(second)['observed_package_downloads']['windows'], 10)

    def test_observation_periods_do_not_invent_missing_days(self):
        first = chart.apply_snapshot(None, snapshot([asset(1, count=10)]))
        second = chart.apply_snapshot(first, snapshot([asset(1, count=14)], '2027-01-03T10:00:00Z'))
        self.assertEqual([row['date'] for row in second['daily']], ['2026-12-13', '2027-01-03'])
        self.assertEqual(second['daily'][1]['increases']['windows'], 4)
        for kind in ['daily', 'monthly', 'yearly']:
            text = chart.svg(second, kind); ET.fromstring(text)
            self.assertNotIn('nan', text.lower()); self.assertNotIn('inf,', text.lower())
            if kind != 'daily': self.assertIn('initial historical counters', text)

    def test_archived_history_is_included_in_all_charts_without_changing_ledger(self):
        state = chart.apply_snapshot(None, snapshot([asset(1, count=10)]))
        state = chart.apply_snapshot(state, snapshot([asset(1, count=14)], '2027-01-03T10:00:00Z'))
        baseline = state['baseline'].copy()
        historical = [{'d': '2026-04-26', 'n': 0, 'e': 1},
                      {'d': '2026-05-01', 'n': 4, 'e': 1},
                      {'d': '2026-12-12', 'n': 8}]
        with tempfile.TemporaryDirectory() as work:
            directory = Path(work)
            (directory / 'legacy-history.json').write_text(json.dumps(historical))
            chart.write_outputs(directory, state)
            daily = (directory / 'chart.svg').read_text(encoding='utf-8')
            monthly = (directory / 'chart-monthly.svg').read_text(encoding='utf-8')
            yearly = (directory / 'chart-yearly.svg').read_text(encoding='utf-8')
            self.assertIn('2026-04-26', daily)
            self.assertIn('line estimated', daily)
            self.assertIn('2026-04', monthly)
            self.assertIn('2026-05', monthly)
            for svg in [monthly, yearly]:
                self.assertIn('14 total', svg)
                self.assertIn('estimated until 2026-05-01', svg)
                ET.fromstring(svg)
            self.assertEqual(chart.read_json(directory / 'downloads-state.json')['baseline'], baseline)
            self.assertNotIn('chart_history', chart.read_json(directory / 'downloads-state.json'))

    def test_zero_downloads_is_valid(self):
        state = chart.apply_snapshot(None, snapshot([]))
        self.assertEqual(chart.summary(state)['observed_package_downloads']['total'], 0)
        for kind in ['daily', 'monthly', 'yearly']: ET.fromstring(chart.svg(state, kind))

    def test_partial_or_stale_data_fails_closed(self):
        state = chart.apply_snapshot(None, snapshot([asset(1)]))
        for invalid in [snapshot([asset(1), asset(1)]), snapshot([asset(1, count=-1)]),
                        snapshot([dict(asset(1), count=True)]), snapshot([dict(asset(1), platform='android')])]:
            with self.assertRaises(chart.DataError): chart.apply_snapshot(state, invalid)
        with self.assertRaises(chart.DataError): chart.apply_snapshot({'schema_version': 2}, snapshot([]))
        with self.assertRaises(chart.DataError): chart.apply_snapshot(state, snapshot([], '2026-12-12T10:00:00Z'))
        with self.assertRaises(chart.DataError):
            chart.apply_snapshot(state, snapshot([dict(asset(1), name='TuxPlayerX-android.apk', platform='android')], '2026-12-13T11:00:00Z'))

    def test_legacy_estimates_are_archived_without_polluting_metrics(self):
        with tempfile.TemporaryDirectory() as work:
            directory = Path(work); original = b'[{"d":"2026-04-01","n":99999,"e":1}]'
            (directory / 'history.json').write_bytes(original)
            chart.write_outputs(directory, chart.apply_snapshot(None, snapshot([asset(1, count=2)])))
            self.assertEqual((directory / 'history.json').read_bytes(), original)
            self.assertEqual((directory / 'legacy-history.json').read_bytes(), original)
            self.assertEqual(json.loads((directory / 'stats.json').read_text())['observed_package_downloads']['total'], 2)
            self.assertIn('Legacy updater retired', (directory / 'downloads_chart.py').read_text())

    def test_corrupt_json_cannot_replace_valid_charts(self):
        with tempfile.TemporaryDirectory() as work:
            directory = Path(work); (directory / 'downloads-state.json').write_text('{broken')
            (directory / 'chart.svg').write_text('KEEP PREVIOUS VALID CHART')
            source = directory / 'snapshot.json'; source.write_text(json.dumps(snapshot([])))
            self.assertEqual(chart.main(['--repository', 'eoliann/TuxPlayerX', '--data-dir', work, '--snapshot', str(source)]), 1)
            self.assertEqual((directory / 'chart.svg').read_text(), 'KEEP PREVIOUS VALID CHART')

    def test_release_assets_are_paginated_and_drafts_prereleases_excluded(self):
        client = chart.GitHub('eoliann/TuxPlayerX'); calls = []
        def get(path):
            calls.append(path)
            if path.startswith('releases?'):
                return [{'id': 1, 'draft': False, 'prerelease': False, 'tag_name': 'v2.2.2'},
                        {'id': 2, 'draft': True, 'prerelease': False}, {'id': 3, 'draft': False, 'prerelease': True}]
            if urllib.parse.parse_qs(path.partition('?')[2])['page'] == ['1']:
                return [{'id': n, 'state': 'uploaded', 'name': 'TuxPlayerXSetup.exe', 'download_count': 1} for n in range(1, 101)]
            return [{'id': 101, 'state': 'uploaded', 'name': 'TuxPlayerX-android.apk', 'download_count': 2}]
        client.get = get
        self.assertEqual(len(client.collect()['assets']), 101)
        self.assertIn('releases/1/assets?per_page=100&page=2', calls)
        self.assertFalse(any('/2/assets' in path or '/3/assets' in path for path in calls))

    def test_incomplete_or_duplicate_api_pages_are_rejected(self):
        client = chart.GitHub('eoliann/TuxPlayerX'); client.get = lambda _: {'message': 'rate limited'}
        with self.assertRaises(chart.DataError): list(client.pages('releases'))
        client.get = lambda _: [{'id': 1}] * 100
        with self.assertRaises(chart.DataError): list(client.pages('releases'))

    def test_transient_api_error_retries_without_exposing_credentials(self):
        attempts, waits = [], []
        def opener(request, timeout):
            attempts.append(request)
            if len(attempts) == 1: raise urllib.error.HTTPError(request.full_url, 503, 'unavailable', {}, None)
            return io.BytesIO(b'[]')
        client = chart.GitHub('eoliann/TuxPlayerX', 'PRIVATE_FIXTURE', opener, waits.append)
        self.assertEqual(client.get('releases'), []); self.assertEqual(waits, [1])
        self.assertEqual(attempts[-1].get_header('Authorization'), 'Bearer PRIVATE_FIXTURE')
        self.assertTrue(all(item.full_url.startswith('https://api.github.com/repos/eoliann/TuxPlayerX/') for item in attempts))

    def test_permission_error_is_not_an_empty_snapshot(self):
        waits = []
        def opener(request, timeout): raise urllib.error.HTTPError(request.full_url, 401, 'no permission', {}, None)
        with self.assertRaisesRegex(chart.DataError, 'HTTP 401'):
            chart.GitHub('eoliann/TuxPlayerX', opener=opener, sleep=waits.append).get('releases')
        self.assertEqual(waits, [])

    def test_api_token_cannot_follow_an_external_redirect(self):
        request = urllib.request.Request('https://api.github.com/repos/eoliann/TuxPlayerX/releases')
        with self.assertRaises(chart.DataError):
            chart.SafeRedirect().redirect_request(request, None, 302, '', {}, 'https://attacker.invalid/collect')

    def test_real_git_conflict_refetches_and_recomputes_without_losing_history(self):
        with tempfile.TemporaryDirectory(prefix='tpx-statistics-git-') as work:
            root = Path(work).resolve(); remote, first, competitor = [root / name for name in ['remote.git', 'statistics', 'competitor']]
            def git(directory, *args):
                result = subprocess.run(['git', *args], cwd=directory, text=True, capture_output=True)
                self.assertEqual(result.returncode, 0, 'Fixture Git operation failed')
                return result.stdout.strip()
            git(root, 'init', '--bare', str(remote)); git(root, 'clone', str(remote), str(first))
            git(first, 'switch', '-c', 'downloads-data'); git(first, 'config', 'user.name', 'Fixture'); git(first, 'config', 'user.email', 'fixture@example.test')
            chart.write_outputs(first, chart.apply_snapshot(None, snapshot([asset(1, count=10)])))
            git(first, 'add', '.'); git(first, 'commit', '-m', 'Fixture baseline'); git(first, 'push', '-u', 'origin', 'downloads-data')
            git(root, 'clone', '--branch', 'downloads-data', str(remote), str(competitor)); git(competitor, 'config', 'user.name', 'Fixture'); git(competitor, 'config', 'user.email', 'fixture@example.test')
            observations = []
            def collect():
                observations.append(1)
                if len(observations) == 1:
                    state = chart.read_json(competitor / 'downloads-state.json')
                    chart.write_outputs(competitor, chart.apply_snapshot(state, snapshot([asset(1, count=12)], '2026-12-13T12:00:00Z')))
                    git(competitor, 'add', '.'); git(competitor, 'commit', '-m', 'Concurrent observation'); git(competitor, 'push', 'origin', 'downloads-data')
                    return snapshot([asset(1, count=11)], '2026-12-13T11:00:00Z')
                return snapshot([asset(1, count=13)], '2026-12-13T13:00:00Z')
            result = publisher.publish(first, 'eoliann/TuxPlayerX', collect, expected_checkout=first, sleep=lambda _: None)
            self.assertEqual(len(observations), 2)
            self.assertEqual(result['daily'][0]['increases']['windows'], 3)
            self.assertEqual(result['daily'][0]['totals']['windows'], 13)
            self.assertEqual(git(remote, 'rev-parse', 'downloads-data'), git(first, 'rev-parse', 'HEAD'))
            self.assertIn('Concurrent observation', git(first, 'log', '--format=%s', '-3'), 'The competing commit must remain in published history')


if __name__ == '__main__': unittest.main()

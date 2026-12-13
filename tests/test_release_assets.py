import importlib.util
import json
from pathlib import Path
import subprocess
import tempfile
import unittest

spec = importlib.util.spec_from_file_location('release_assets', Path(__file__).resolve().parents[1] / 'scripts/upload_release_assets.py')
uploader = importlib.util.module_from_spec(spec); spec.loader.exec_module(uploader)


class ReleaseAssets(unittest.TestCase):
    def test_existing_assets_are_never_overwritten_and_only_missing_files_upload(self):
        with tempfile.TemporaryDirectory() as work:
            files = [Path(work) / name for name in ['TuxPlayerXSetup.exe', 'TuxPlayerX-android.apk']]
            for path in files: path.write_bytes(b'fixture')
            calls = []
            def run(args, **kwargs):
                calls.append(args)
                data = json.dumps({'assets': [{'name': files[0].name}]}) if args[2] == 'view' else ''
                return subprocess.CompletedProcess(args, 0, stdout=data)
            uploader.upload_missing('v2.2.2', files, 'eoliann/TuxPlayerX', run)
            uploads = [call for call in calls if call[2] == 'upload']
            self.assertEqual(len(uploads), 1); self.assertEqual(uploads[0][-1], str(files[1].resolve()))
            self.assertFalse(any('--clobber' in call for call in calls))

    def test_concurrent_upload_keeps_the_other_file_instead_of_failing(self):
        with tempfile.TemporaryDirectory() as work:
            path = Path(work) / 'TuxPlayerXSetup.exe'; path.write_bytes(b'fixture')
            reads = []
            def run(args, **kwargs):
                if args[2] == 'view':
                    reads.append(1)
                    return subprocess.CompletedProcess(args, 0, stdout=json.dumps({'assets': [] if len(reads) == 1 else [{'name': path.name}]}))
                return subprocess.CompletedProcess(args, 1, stderr='already exists')
            uploader.upload_missing('v2.2.2', [path], 'eoliann/TuxPlayerX', run)
            self.assertEqual(len(reads), 2)

    def test_permission_failure_is_reported_without_replacement(self):
        with tempfile.TemporaryDirectory() as work:
            path = Path(work) / 'TuxPlayerXSetup.exe'; path.write_bytes(b'fixture')
            def run(args, **kwargs):
                return subprocess.CompletedProcess(args, 0 if args[2] == 'view' else 1, stdout='{"assets":[]}', stderr='denied')
            with self.assertRaisesRegex(ValueError, 'Could not upload'):
                uploader.upload_missing('v2.2.2', [path], 'eoliann/TuxPlayerX', run)


if __name__ == '__main__': unittest.main()

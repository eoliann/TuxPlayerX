"""Real PHP HTTP integration checks. Uses only temporary test users/devices and loopback."""
import http.cookiejar
import json
import os
from pathlib import Path
import secrets
import shutil
import socket
import sqlite3
import subprocess
import tempfile
import time
import unittest
import urllib.error
import urllib.request

ROOT = Path(__file__).resolve().parents[1]
PHP = os.environ.get('PHP_BIN', 'php')


class PortalIntegration(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.temp = tempfile.TemporaryDirectory(prefix='tpx-portal-test-')
        cls.work = Path(cls.temp.name)
        cls.public = cls.work / 'public'
        cls.data = cls.work / 'private'
        cls.password = secrets.token_hex(12)
        with socket.socket() as sock:
            sock.bind(('127.0.0.1', 0))
            cls.port = sock.getsockname()[1]
        cls.origin = f'http://127.0.0.1:{cls.port}'
        env = dict(os.environ, TUX_PORTAL_INITIAL_PASSWORD=cls.password)
        result = subprocess.run([PHP, str(ROOT / 'portal/dist-package/install.php'), '--url=' + cls.origin,
                                 '--target=' + str(cls.public), '--data=' + str(cls.data), '--development'],
                                env=env, capture_output=True)
        if result.returncode:
            raise RuntimeError('Test portal installation failed (details withheld)')
        cls.db = sqlite3.connect(cls.data / 'portal.sqlite3')
        hashed = subprocess.run([PHP, '-r', 'echo password_hash(stream_get_contents(STDIN), PASSWORD_DEFAULT);'], input=cls.password.encode(), capture_output=True, check=True).stdout.decode()
        cls.db.execute('insert into users(username,password_hash) values(?,?)', ('other-user', hashed))
        cls.db.commit()
        cls.log = open(cls.work / 'server.log', 'wb')
        cls.server = subprocess.Popen([PHP, '-S', f'127.0.0.1:{cls.port}', '-t', str(cls.public)], stdout=cls.log, stderr=cls.log)
        for _ in range(100):
            try:
                urllib.request.urlopen(cls.origin + '/api.php?route=session', timeout=1).close()
                break
            except OSError:
                time.sleep(.1)
        else:
            raise RuntimeError('Test PHP server did not start')

    @classmethod
    def tearDownClass(cls):
        cls.server.terminate()
        cls.server.wait(timeout=10)
        cls.db.close()
        cls.log.close()
        cls.temp.cleanup()

    def client(self):
        jar = http.cookiejar.CookieJar()
        return urllib.request.build_opener(urllib.request.HTTPCookieProcessor(jar))

    def call(self, route, body=None, client=None, csrf=None, key=None, origin=True, query=''):
        headers = {}
        if body is not None:
            headers['Content-Type'] = 'application/json'
        if csrf:
            headers['X-Portal-CSRF'] = csrf
        if key:
            headers['X-Tux-Device-Key'] = key
        if origin:
            headers['Origin'] = self.origin
        request = urllib.request.Request(self.origin + '/api.php?route=' + route + query,
                                         data=json.dumps(body).encode() if body is not None else None, headers=headers)
        try:
            response = (client or urllib.request.build_opener()).open(request, timeout=15)
        except urllib.error.HTTPError as error:
            response = error
        with response:
            return response.status, json.loads(response.read())

    def login(self, username='admin'):
        client = self.client()
        _, session = self.call('session', client=client)
        status, result = self.call('login', {'username': username, 'password': self.password}, client, session['csrf'])
        self.assertEqual(status, 200)
        return client, result['csrf']

    def device(self):
        status, device = self.call('device/register', {'name': 'Living room TV', 'platform': 'android'})
        self.assertEqual(status, 200)
        return device

    def pair(self, client, csrf, device):
        status, _ = self.call('pair', {'code': device['pairCode']}, client, csrf)
        self.assertEqual(status, 200)

    def test_account_device_delivery_and_isolation(self):
        client, csrf = self.login()
        other, other_csrf = self.login('other-user')
        device = self.device()
        status, result = self.call('device/poll', {}, key=device['deviceKey'])
        self.assertEqual((status, result['paired'], result['commands']), (200, False, []))
        self.pair(client, csrf, device)
        status, _ = self.call('pair', {'code': device['pairCode']}, other, other_csrf)
        self.assertEqual(status, 404, 'Pairing codes are single use')
        sub = {'name': 'Private M3U', 'type': 'm3u', 'url': 'https://example.test/get.php?username=test-secret&password=private-value', 'isDefault': True}
        status, result = self.call('queue', {'deviceId': device['deviceId'], 'subscription': sub}, client, csrf)
        self.assertEqual(status, 201)
        command = result['id']
        cipher = self.db.execute('select cipher from commands where id=?', (command,)).fetchone()[0]
        self.assertNotIn('private-value', cipher)
        self.assertNotIn('test-secret', cipher)
        status, history = self.call('commands', client=client, query='&deviceId=' + device['deviceId'])
        self.assertEqual(status, 200)
        self.assertNotIn('private-value', json.dumps(history))
        self.assertEqual(self.call('commands', client=other, query='&deviceId=' + device['deviceId'])[0], 404)
        self.assertEqual(self.call('queue', {'deviceId': device['deviceId'], 'subscription': sub}, other, other_csrf)[0], 404)
        self.assertEqual(self.call('revoke', {'deviceId': device['deviceId']}, other, other_csrf)[0], 404)
        self.assertEqual(self.call('device/poll', {}, key='a' * 64)[0], 401)
        status, received = self.call('device/poll', {}, key=device['deviceKey'])
        self.assertEqual(status, 200)
        self.assertTrue(received['paired'])
        self.assertEqual(received['commands'][0]['subscription']['url'], sub['url'])
        self.assertTrue(received['commands'][0]['subscription']['isDefault'])
        stranger = self.device()
        self.pair(other, other_csrf, stranger)
        self.call('device/ack', {'id': command, 'status': 'applied'}, key=stranger['deviceKey'])
        self.assertEqual(self.db.execute('select status from commands where id=?', (command,)).fetchone()[0], 'pending')
        self.assertEqual(self.call('device/ack', {'id': command, 'status': 'applied'}, key=device['deviceKey'])[0], 200)
        self.assertIsNone(self.db.execute('select cipher from commands where id=?', (command,)).fetchone()[0])
        self.assertEqual(self.call('device/poll', {}, key=device['deviceKey'])[1]['commands'], [])
        mac = {'name': 'MAC test', 'type': 'mac', 'portalUrl': 'https://example.test/c/', 'macAddress': '00:1a:79:00:00:01'}
        status, result = self.call('queue', {'deviceId': device['deviceId'], 'subscription': mac}, client, csrf)
        self.assertEqual(status, 201)
        self.assertEqual(self.call('device/poll', {}, key=device['deviceKey'])[1]['commands'][0]['subscription']['macAddress'], '00:1A:79:00:00:01')
        self.assertEqual(self.call('revoke', {'deviceId': device['deviceId']}, client, csrf)[0], 200)
        self.assertEqual(self.call('device/poll', {}, key=device['deviceKey'])[0], 401)

    def test_csrf_validation_expiry_and_limits(self):
        client, csrf = self.login()
        self.assertEqual(self.call('pair', {'code': 'ABCD2345'}, client, None)[0], 403)
        self.assertEqual(self.call('pair', {'code': 'ABCD2345'}, client, csrf, origin=False)[0], 403)
        self.assertEqual(self.call('devices')[0], 401)
        device = self.device()
        self.db.execute('update devices set expires_at=? where id=?', (int(time.time()) - 1, device['deviceId']))
        self.db.commit()
        self.assertEqual(self.call('pair', {'code': device['pairCode']}, client, csrf)[0], 404)
        self.assertEqual(self.call('device/poll', {}, key=device['deviceKey'])[0], 410)
        device = self.device()
        self.pair(client, csrf, device)
        bad = {'name': 'Bad file', 'type': 'm3u', 'url': 'file:///etc/passwd'}
        self.assertEqual(self.call('queue', {'deviceId': device['deviceId'], 'subscription': bad}, client, csrf)[0], 400)
        bad = {'name': 'Bad MAC', 'type': 'mac', 'portalUrl': 'https://example.test', 'macAddress': 'not-a-mac'}
        self.assertEqual(self.call('queue', {'deviceId': device['deviceId'], 'subscription': bad}, client, csrf)[0], 400)
        self.assertEqual(self.call('queue', {'deviceId': device['deviceId'], 'subscription': 'not-an-object'}, client, csrf)[0], 400)
        self.assertEqual(self.call('device/register', {'name': 'x' * 17000, 'platform': 'android'})[0], 413)
        for _ in range(12):
            status, _ = self.call('pair', {'code': 'ABCD2345'}, client, csrf)
        self.assertEqual(status, 429)

    def test_installer_preserves_existing_website(self):
        target = self.work / 'existing-site'; target.mkdir()
        (target / 'index.html').write_text('KEEP EXISTING WEBSITE')
        result = subprocess.run([PHP, str(ROOT / 'portal/dist-package/install.php'), '--url=' + self.origin,
                                 '--target=' + str(target), '--data=' + str(self.work / 'other-private'), '--development'], capture_output=True)
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual((target / 'index.html').read_text(), 'KEEP EXISTING WEBSITE')

    def test_password_change_invalidates_other_sessions(self):
        client, csrf = self.login()
        other_session, other_csrf = self.login()
        next_password = secrets.token_hex(12)
        status, _ = self.call('password', {'current': self.password, 'next': next_password}, client, csrf)
        self.assertEqual(status, 200)
        self.assertEqual(self.call('devices', client=other_session)[0], 401)
        self.assertIsNone(self.call('session', client=other_session)[1]['user'])
        self.assertEqual(self.call('devices', client=client)[0], 200)


if __name__ == '__main__':
    unittest.main()

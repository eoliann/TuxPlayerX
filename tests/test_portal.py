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

    def setUp(self):
        self.db.execute('delete from limits')
        self.db.commit()

    def call(self, route, body=None, client=None, csrf=None, key=None, origin=True, query=''):
        headers = {}
        if body is not None:
            headers['Content-Type'] = 'application/json'
        if csrf:
            headers['X-Portal-CSRF'] = csrf
        if key:
            headers['X-Tux-Device-Key'] = key
        if origin:
            headers['Origin'] = self.origin if origin is True else origin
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

    def register_fixture(self, prefix='member'):
        name = prefix + secrets.token_hex(4)
        email = name + '@example.test'
        client = self.client()
        _, session = self.call('session', client=client)
        body = {'username': name, 'email': email, 'password': self.password, 'role': 'admin', 'status': 'active', 'emailVerified': True}
        status, _ = self.call('register', body, client, session['csrf'])
        self.assertEqual(status, 200)
        return name, email, client, session['csrf']

    def email_token(self, email, purpose):
        messages = [json.loads(path.read_text()) for path in sorted((self.data / 'test-mail').glob('*.json'), key=lambda item: item.stat().st_mtime_ns)]
        message = next(row for row in reversed(messages) if row['to'] == email and row['purpose'] == purpose)
        return message['link'].split('#', 1)[1].split('=', 1)[1]

    def verified_fixture(self):
        name, email, client, csrf = self.register_fixture()
        self.assertEqual(self.call('verify-email', {'token': self.email_token(email, 'verify')}, client, csrf)[0], 200)
        client, csrf = self.login(name)
        return name, email, client, csrf

    def test_account_watched_without_shared_lines(self):
        owner, csrf = self.login()
        a, b, outsider = self.device(), self.device(), self.device()
        for d in (a, b):
            self.pair(owner, csrf, d)
        self.pair(*self.login('other-user'), outsider)
        def poll(d):
            return self.call('device/poll', {'watched': True}, key=d['deviceKey'])[1]['watched']
        scope = poll(a)['scope']
        self.assertEqual(poll(b)['scope'], scope)
        self.assertNotEqual(poll(outsider)['scope'], scope)
        def sync(d, changes=[], since=0):
            return self.call('device/watched', dict(scope=scope, changes=changes, since=since), key=d['deviceKey'])
        film = dict(key='movie:test', watched=True, updatedAt=10)
        episode = dict(film, key='episode:1:2:test')
        self.assertEqual(sync(a, [film, episode])[0], 200)
        self.assertEqual(sync(b)[1]['items'], [film, episode])
        self.assertEqual(sync(outsider, [film])[0], 409)
        self.assertEqual(sync(b, [dict(film, key='series:test')])[0], 400)
        rev = poll(b)['revision']
        undo = dict(film, watched=False, updatedAt=20)
        self.assertEqual(sync(b, [undo], rev)[1]['items'], [undo])
        self.assertEqual(sync(a, [film], poll(a)['revision'])[1]['items'], [undo])
        for page in range(3):
            self.assertEqual(sync(a, [dict(film, key=f'movie:{page}-{i}') for i in range(35)])[0], 200)
        batch = sync(b)[1]
        self.assertTrue(batch['more'])
        self.assertEqual(len(sync(b, [], batch['revision'])[1]['items']), 7)

    def test_progress_sync_is_scoped_and_respects_offline_completion(self):
        owner, csrf = self.login()
        a, b, outsider = self.device(), self.device(), self.device()
        self.pair(*self.login('other-user'), outsider)
        sub = {'name': 'Progress', 'type': 'm3u', 'url': 'https://1.1.1.1/progress.m3u'}
        line = self.call('line/save', {'subscription': sub}, owner, csrf)[1]['id']

        def sync(device, *changes):
            return self.call('device/progress', {'commandId': device['command'], 'changes': changes}, key=device['deviceKey'])

        for device in (a, b):
            self.pair(owner, csrf, device)
            device['command'] = self.call('line/send', {'id': line, 'deviceId': device['deviceId']}, owner, csrf)[1]['id']
            self.assertEqual(sync(device)[0], 404)
            self.call('device/ack', {'id': device['command'], 'status': 'applied'}, key=device['deviceKey'])
        outsider['command'] = a['command']
        self.assertEqual(sync(outsider)[0], 404)
        movie = {'key': 'movie|private-id|', 'time': 720.5, 'duration': 5400, 'updatedAt': 100}
        episode = dict(movie, key='episode|private-id|3', time=120, updatedAt=101)
        other = dict(episode, key='episode|private-id|4', updatedAt=102)
        self.assertEqual(sync(a, movie, episode)[1]['revision'], 1)
        self.assertEqual(sync(b)[1]['points'], [episode, movie])
        poll = self.call('device/poll', {'protocol': 2, 'watchlists': True, 'progress': True}, key=b['deviceKey'])[1]
        self.assertEqual(poll['watchlists'], [{'commandId': b['command'], 'revision': 0, 'progressRevision': 1}])
        rewind = dict(movie, time=320, updatedAt=103)
        finished = dict(episode, time=0, updatedAt=104)
        self.assertEqual(sync(b, rewind, finished, other)[1]['revision'], 2)
        self.assertEqual(sync(a, movie, episode)[1], {'revision': 2, 'points': [finished, rewind, other]})
        for bad in [dict(movie, time=-1), dict(movie, key='1|movie|id|'), dict(movie, updatedAt=9999999999999)]:
            self.assertEqual(sync(a, bad)[0], 400)
        self.assertNotIn('private-id', self.db.execute('select cipher from viewing_progress where line_id=?', (line,)).fetchone()[0])
        self.assertEqual(self.call('line/remove', {'id': line}, owner, csrf)[0], 200)
        self.assertEqual(sync(a)[0], 404)
        self.assertIsNone(self.db.execute('select * from viewing_progress where line_id=?', (line,)).fetchone())

    def test_watchlist_follows_the_delivered_line_and_merges_device_changes(self):
        owner, csrf = self.login()
        a, b, outsider = self.device(), self.device(), self.device()
        self.pair(*self.login('other-user'), outsider)
        sub = {'name': 'Watchlist', 'type': 'mac', 'portalUrl': 'https://1.1.1.1/watch', 'macAddress': '00:1A:79:11:22:33'}
        line = self.call('line/save', {'subscription': sub}, owner, csrf)[1]['id']

        def sync(device, *changes):
            return self.call('device/watchlist', {'commandId': device['command'], 'changes': changes}, key=device['deviceKey'])

        for device in (a, b):
            self.pair(owner, csrf, device)
            device['command'] = self.call('line/send', {'id': line, 'deviceId': device['deviceId']}, owner, csrf)[1]['id']
            self.assertEqual(sync(device)[0], 404)
            self.call('device/ack', {'id': device['command'], 'status': 'applied'}, key=device['deviceKey'])
        outsider['command'] = a['command']
        self.assertEqual(sync(outsider)[0], 404)
        movie = {'token': secrets.token_hex(16), 'remove': False, 'item': {'id': '42', 'kind': 'movie', 'name': 'Private Film', 'cmd': 'vod 42'}}
        series = {'token': secrets.token_hex(16), 'remove': False, 'item': {'id': '42', 'kind': 'series', 'name': 'Show', 'episodes': [1, 2]}}
        self.assertEqual(sync(a, movie)[1]['revision'], 1)
        self.assertEqual(sync(b, series)[1]['items'], [series['item'], movie['item']])
        poll = self.call('device/poll', {'protocol': 2, 'watchlists': True}, key=a['deviceKey'])[1]
        self.assertEqual(poll['watchlists'], [{'commandId': a['command'], 'revision': 2}])
        self.assertEqual(sync(b, dict(movie, remove=True, token=secrets.token_hex(16)))[0], 200)
        self.assertEqual(sync(a, movie)[1], {'revision': 3, 'items': [series['item']]})
        self.assertEqual(sync(b, dict(series, item={'kind': 'other'}))[0], 400)
        self.assertNotIn('Show', self.db.execute('select cipher from watchlists where line_id=?', (line,)).fetchone()[0])
        self.assertEqual(self.call('line/remove', {'id': line}, owner, csrf)[0], 200)
        self.assertEqual(sync(a)[0], 404)
        self.assertIsNone(self.db.execute('select * from watchlists where line_id=?', (line,)).fetchone())

    def test_public_registration_requires_email_and_cannot_grant_admin(self):
        name, email, client, csrf = self.register_fixture()
        row = self.db.execute('select id,role,status,email_verified from users where username=?', (name,)).fetchone()
        self.assertEqual(row[1:], ('user', 'pending', 0))
        self.assertEqual(self.call('login', {'username': name, 'password': self.password}, client, csrf)[0], 401)
        self.assertEqual(self.call('queue', {'deviceId': '0' * 32}, client, csrf)[0], 401)
        raw = self.email_token(email, 'verify')
        self.assertEqual(len(raw), 64)
        self.assertNotEqual(self.db.execute('select token_hash from account_tokens where user_id=?', (row[0],)).fetchone()[0], raw)
        self.assertEqual(self.call('verify-email', {'token': raw}, client, csrf)[0], 200)
        self.assertEqual(self.call('verify-email', {'token': raw}, client, csrf)[0], 400)
        client, csrf = self.login(name)
        self.assertEqual(self.call('session', client=client)[1]['user']['role'], 'user')
        for route in ['admin/users', 'admin/status', 'admin/delete', 'admin/create']:
            self.assertEqual(self.call(route, None if route == 'admin/users' else {'id': 1, 'role': 'admin', 'adminPassword': self.password}, client, csrf)[0], 403)
        self.assertEqual(self.call('register', {'username': name.upper(), 'email': email, 'password': self.password}, client, csrf)[0], 200)
        self.assertEqual(self.db.execute('select count(*) from users where lower(username)=?', (name,)).fetchone()[0], 1)

    def test_password_recovery_is_single_use_expires_and_revokes_sessions(self):
        name, email, client, csrf = self.verified_fixture()
        other = self.client(); _, anon = self.call('session', client=other)
        known = self.call('forgot-password', {'email': email}, other, anon['csrf'])
        unknown = self.call('forgot-password', {'email': 'unknown@example.test'}, other, anon['csrf'])
        self.assertEqual(known, unknown)
        raw = self.email_token(email, 'reset')
        self.assertNotIn(raw, json.dumps(known))
        new_password = secrets.token_hex(14)
        self.assertEqual(self.call('reset-password', {'token': raw, 'password': new_password}, other, anon['csrf'])[0], 200)
        self.assertEqual(self.call('devices', client=client)[0], 401)
        _, fresh = self.call('session', client=other)
        self.assertEqual(self.call('reset-password', {'token': raw, 'password': new_password}, other, fresh['csrf'])[0], 400)
        self.assertEqual(self.call('login', {'username': name, 'password': self.password}, other, fresh['csrf'])[0], 401)
        status, logged = self.call('login', {'username': name, 'password': new_password}, other, fresh['csrf'])
        self.assertEqual(status, 200)
        self.call('forgot-password', {'email': email}, other, logged['csrf'])
        expired = self.email_token(email, 'reset')
        self.db.execute("update account_tokens set expires_at=0 where user_id=(select id from users where username=?)", (name,)); self.db.commit()
        self.assertEqual(self.call('reset-password', {'token': expired, 'password': self.password}, other, logged['csrf'])[0], 400)

    def test_admin_controls_revoke_sessions_and_device_sync_and_cascade_delete(self):
        name, email, member, member_csrf = self.verified_fixture()
        admin, csrf = self.login()
        user_id = self.db.execute('select id from users where username=?', (name,)).fetchone()[0]
        device = self.device(); self.pair(member, member_csrf, device)
        sub = {'name': 'Private member source', 'type': 'm3u', 'url': 'https://example.test/get.php?password=PRIVATE_MEMBER'}
        self.call('queue', {'deviceId': device['deviceId'], 'subscription': sub}, member, member_csrf)
        details = self.call('admin/users', client=admin)[1]
        self.assertNotIn('password_hash', json.dumps(details)); self.assertNotIn('PRIVATE_MEMBER', json.dumps(details))
        body = {'id': user_id, 'status': 'suspended', 'suspendedUntil': int(time.time()) + 3600, 'adminPassword': self.password}
        self.assertEqual(self.call('admin/status', dict(body, adminPassword='wrong'), admin, csrf)[0], 403)
        self.assertEqual(self.call('admin/status', body, admin, csrf)[0], 200)
        self.assertEqual(self.call('devices', client=member)[0], 401)
        self.assertEqual(self.call('device/poll', {'protocol': 2}, key=device['deviceKey'])[0], 403)
        self.db.execute('update users set suspended_until=? where id=?', (int(time.time()) - 1, user_id)); self.db.commit()
        member, member_csrf = self.login(name)
        self.assertEqual(self.call('device/poll', {'protocol': 2}, key=device['deviceKey'])[0], 200)
        self.assertEqual(self.call('admin/status', dict(body, status='blocked', suspendedUntil=None), admin, csrf)[0], 200)
        messages_before = len(list((self.data / 'test-mail').glob('*.json')))
        self.call('forgot-password', {'email': email}, member, member_csrf)
        self.assertEqual(len(list((self.data / 'test-mail').glob('*.json'))), messages_before, 'Recovery must not reactivate a blocked account')
        self.assertEqual(self.call('devices', client=member)[0], 401)
        self.assertEqual(self.call('device/poll', {'protocol': 2}, key=device['deviceKey'])[0], 403)
        self.assertEqual(self.call('admin/delete', {'id': 1, 'adminPassword': self.password}, admin, csrf)[0], 409)
        self.assertEqual(self.call('admin/status', dict(body, status='active', suspendedUntil=None), admin, csrf)[0], 200)
        self.assertEqual(self.call('admin/delete', {'id': user_id, 'adminPassword': self.password}, admin, csrf)[0], 200)
        self.assertEqual(self.db.execute('select count(*) from devices where id=?', (device['deviceId'],)).fetchone()[0], 0)
        self.assertEqual(self.db.execute('select count(*) from lines where owner_id=?', (user_id,)).fetchone()[0], 0)
        self.assertEqual(self.call('device/poll', {'protocol': 2}, key=device['deviceKey'])[0], 401)

    def test_admin_created_accounts_still_require_email_and_csrf(self):
        admin, csrf = self.login()
        name = 'created' + secrets.token_hex(4); email = name + '@example.test'
        body = {'username': name, 'email': email, 'password': self.password, 'adminPassword': self.password, 'role': 'admin'}
        self.assertEqual(self.call('admin/create', body, admin)[0], 403)
        self.assertEqual(self.call('admin/create', body, admin, csrf, origin='https://attacker.invalid')[0], 403)
        status, created = self.call('admin/create', body, admin, csrf)
        self.assertEqual(status, 201)
        self.assertEqual(self.db.execute('select role,status from users where id=?', (created['id'],)).fetchone(), ('user', 'pending'))
        self.call('admin/status', {'id': created['id'], 'status': 'suspended', 'suspendedUntil': int(time.time()) + 3600, 'adminPassword': self.password}, admin, csrf)
        self.db.execute('update users set suspended_until=0 where id=?', (created['id'],)); self.db.commit()
        guest = self.client(); _, guest_session = self.call('session', client=guest)
        self.assertEqual(self.call('login', {'username': name, 'password': self.password}, guest, guest_session['csrf'])[0], 401)
        self.assertEqual(self.db.execute('select status,email_verified from users where id=?', (created['id'],)).fetchone(), ('pending', 0), 'Suspension expiry must not skip email confirmation')
        _, anon = self.call('session')
        self.assertEqual(self.call('register', body)[0], 403)
        self.assertEqual(self.call('register', dict(body, username='bad name'), csrf=anon['csrf'])[0], 403)

    def test_smtp_configuration_requires_private_authenticated_tls_settings(self):
        folder = self.work / 'smtp-check'; folder.mkdir()
        code = r'''
require $argv[1];$config=['dataDir'=>$argv[2],'baseUrl'=>'https://example.test'];$path=$argv[2].'/mail.json';
$settings=['host'=>'mail.example.test','port'=>465,'security'=>'ssl','username'=>'sender@example.test','password'=>'PRIVATE_TEST_PASSWORD','from'=>'sender@example.test'];
file_put_contents($path,json_encode($settings));if(account_smtp($config)!==$settings)throw new Exception('valid private SMTP configuration rejected');
foreach([['port'=>25],['security'=>'plain'],['host'=>"mail.example.test;ssl://attacker.test"],['password'=>''],['username'=>"sender@example.test\r\nBcc: other@example.test"]] as $change){file_put_contents($path,json_encode(array_replace($settings,$change)));if(account_smtp($config)!==null)throw new Exception('unsafe SMTP setting accepted');}
echo 'safe';
'''
        result = subprocess.run([PHP, '-r', code, str(ROOT / 'portal/server/accounts.php'), str(folder)], capture_output=True)
        self.assertEqual(result.returncode, 0, 'SMTP configuration validation must fail closed')
        self.assertEqual(result.stdout, b'safe')

    def test_saved_line_edit_send_is_owned_deduplicated_and_replaces_previous_import(self):
        owner, csrf = self.login(); other, other_csrf = self.login('other-user')
        device = self.device(); self.pair(owner, csrf, device)
        stranger = self.device(); self.pair(other, other_csrf, stranger)
        sub = {'name': 'Saved source', 'type': 'm3u', 'url': 'https://1.1.1.1/original.m3u?password=PRIVATE_EDIT'}
        line_id = self.call('line/save', {'subscription': sub}, owner, csrf)[1]['id']
        self.assertEqual(self.call('line/details', {'id': line_id}, other, other_csrf)[0], 404)
        self.assertEqual(self.call('line/update', {'id': line_id, 'subscription': sub}, other, other_csrf)[0], 404)
        self.assertEqual(self.call('line/send', {'id': line_id, 'deviceId': stranger['deviceId']}, owner, csrf)[0], 404)
        self.assertEqual(self.call('line/send', {'id': line_id, 'deviceId': stranger['deviceId']}, other, other_csrf)[0], 404)
        self.assertEqual(self.call('line/details', {'id': line_id}, owner, csrf)[1]['subscription']['url'], sub['url'])
        body = {'id': line_id, 'deviceId': device['deviceId']}
        status, first = self.call('line/send', body, owner, csrf); self.assertEqual(status, 201)
        self.assertTrue(self.call('line/send', body, owner, csrf)[1]['alreadySent'])
        delivery = self.call('device/poll', {'protocol': 2}, key=device['deviceKey'])[1]['commands']
        self.assertEqual(len(delivery), 1)
        self.call('device/ack', {'id': first['id'], 'status': 'applied'}, key=device['deviceKey'])
        edited = dict(sub, name='Changed source', url='https://1.1.1.1/changed.m3u?password=NEW_PRIVATE_EDIT')
        self.assertEqual(self.call('line/update', {'id': line_id, 'subscription': edited}, owner, csrf)[0], 200)
        self.assertEqual(self.call('device/poll', {'protocol': 2}, key=device['deviceKey'])[1]['commands'], [], 'Editing must not send automatically')
        second = self.call('line/send', body, owner, csrf)[1]
        self.assertNotEqual(first['id'], second['id'])
        delivery = self.call('device/poll', {'protocol': 2}, key=device['deviceKey'])[1]['commands']
        self.assertEqual([row['action'] for row in delivery], ['delete', 'add'])
        self.assertEqual(delivery[0]['targetId'], first['id'])
        self.assertEqual(delivery[1]['subscription']['url'], edited['url'])
        self.assertTrue(self.call('line/send', body, owner, csrf)[1]['alreadySent'])
        self.assertNotIn('NEW_PRIVATE_EDIT', json.dumps(self.call('lines', client=owner)[1]))
        self.call('device/disconnect', {}, key=device['deviceKey']); self.call('device/disconnect', {}, key=stranger['deviceKey'])

    def test_http_body_reader_finishes_with_content_length_and_decodes_gzip(self):
        import threading
        listener = socket.socket(); listener.bind(('127.0.0.1', 0)); listener.listen(1)
        port = listener.getsockname()[1]
        def server():
            connection, _ = listener.accept()
            with connection:
                connection.sendall(b'hello')
                # Keep the connection open: the reader must honor Content-Length instead of waiting for EOF.
                time.sleep(2)
            listener.close()
        worker = threading.Thread(target=server); worker.start()
        code = r'''
require $argv[1];$socket=stream_socket_client('tcp://127.0.0.1:'.$argv[2]);stream_set_timeout($socket,1);$start=microtime(true);$r=line_read_body($socket,['content-length'=>'5'],microtime(true)+1);if($r['body']!=='hello'||microtime(true)-$start>.8)throw new Exception('reader waited for EOF');fclose($socket);
$text="#EXTM3U\n#EXTINF:-1,Fixture\nhttps://media.invalid/not-opened.ts\n";$compressed=gzencode($text);$stream=fopen('php://temp','w+');fwrite($stream,$compressed);rewind($stream);$r=line_read_body($stream,['content-length'=>(string)strlen($compressed),'content-encoding'=>'gzip'],microtime(true)+1);if($r['body']!==$text)throw new Exception('gzip decode failed');fclose($stream);echo 'safe';
'''
        result = subprocess.run([PHP, '-r', code, str(ROOT / 'portal/server/checker.php'), str(port)], capture_output=True)
        worker.join(timeout=3)
        self.assertEqual(result.returncode, 0, 'HTTP reader must finish at Content-Length and decode bounded gzip')
        self.assertEqual(result.stdout, b'safe')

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

    def test_authorization_cannot_be_bypassed_by_anonymous_csrf_device_keys_or_injection(self):
        anonymous = self.client()
        _, session = self.call('session', client=anonymous)
        device = self.device()
        body = {'deviceId': device['deviceId'], 'id': '0' * 32, 'code': device['pairCode'],
                'owner_id': 1, 'user': {'id': 1, 'username': 'admin'},
                'subscription': {'name': 'Blocked anonymous input', 'type': 'm3u', 'url': 'https://example.invalid/security-check'}}
        count = self.db.execute('select count(*) from commands').fetchone()[0]
        for route in ['queue', 'pair', 'delete-subscription', 'forget', 'check-subscription', 'check-all', 'cancel', 'revoke', 'password']:
            status, _ = self.call(route, body, anonymous, session['csrf'], key=device['deviceKey'])
            self.assertEqual(status, 401, 'Anonymous CSRF token and a device key do not grant portal login: ' + route)
        self.assertEqual(self.db.execute('select count(*) from commands').fetchone()[0], count)
        self.assertEqual(self.call('device/poll', {'protocol': 2, 'owner_id': 1, 'paired': True}, key=device['deviceKey'])[1]['commands'], [])
        self.assertFalse(self.call('device/poll', {'protocol': 2}, key=device['deviceKey'])[1]['paired'])
        status, _ = self.call('login', {'username': "admin' OR 1=1 --", 'password': self.password}, anonymous, session['csrf'])
        self.assertEqual(status, 401)
        owner, owner_csrf = self.login()
        self.assertEqual(self.call('queue', body, owner, owner_csrf, origin='https://attacker.invalid')[0], 403)
        self.assertEqual(self.call('queue', body, owner, session['csrf'])[0], 403, 'CSRF tokens are bound to their own session')
        for source in ['javascript:alert(1)', 'file:///etc/passwd', 'data:text/html,test', 'ftp://example.test/x', 'https://user:pass@example.test/']:
            # Only the owner can pair; do it once after anonymous attempts were denied.
            if self.db.execute('select owner_id from devices where id=?', (device['deviceId'],)).fetchone()[0] is None:
                self.pair(owner, owner_csrf, device)
            body['subscription']['url'] = source
            self.assertEqual(self.call('queue', body, owner, owner_csrf)[0], 400)
        self.call('device/disconnect', {}, key=device['deviceKey'])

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

    def test_deletion_is_acknowledged_isolated_and_compatible_with_old_devices(self):
        client, csrf = self.login()
        other, other_csrf = self.login('other-user')
        device = self.device(); self.pair(client, csrf, device)
        sub = {'name': 'Remove fixture', 'type': 'm3u', 'url': 'https://example.test/get.php?username=u&password=p'}
        _, queued = self.call('queue', {'deviceId': device['deviceId'], 'subscription': sub}, client, csrf)
        original = queued['id']
        # Simulate the add being in flight when deletion is requested.
        self.assertEqual(self.call('device/poll', {}, key=device['deviceKey'])[1]['commands'][0]['id'], original)
        body = {'deviceId': device['deviceId'], 'id': original}
        self.assertEqual(self.call('delete-subscription', body, other, other_csrf)[0], 404)
        self.assertEqual(self.call('delete-subscription', body, client, csrf)[0], 200)
        self.assertEqual(self.call('delete-subscription', body, client, csrf)[0], 200)
        self.assertEqual(self.db.execute("select count(*) from commands where target_id=? and action='delete'", (original,)).fetchone()[0], 1)
        self.assertEqual(self.call('forget', body, client, csrf)[0], 409)
        hidden = self.call('commands', client=client, query='&deviceId=' + device['deviceId'])[1]
        self.assertFalse(any(row['id'] == original for row in hidden['commands']))
        self.assertEqual(hidden['pendingDeletions'], 1)
        # The command stays queued even though the browser entry is removed immediately.
        self.assertEqual(self.call('device/poll', {}, key=device['deviceKey'])[1]['commands'], [], 'Old clients must not receive unsupported deletions')
        self.call('device/ack', {'id': original, 'status': 'applied'}, key=device['deviceKey'])
        self.assertEqual(self.db.execute('select status from commands where id=?', (original,)).fetchone()[0], 'delete_pending')
        _, received = self.call('device/poll', {'protocol': 2}, key=device['deviceKey'])
        deletion = received['commands'][0]
        self.assertEqual((deletion['action'], deletion['targetId']), ('delete', original))
        self.assertNotIn('subscription', deletion)
        stranger = self.device(); self.pair(other, other_csrf, stranger)
        self.call('device/ack', {'id': deletion['id'], 'status': 'applied'}, key=stranger['deviceKey'])
        self.assertEqual(self.db.execute('select status from commands where id=?', (original,)).fetchone()[0], 'delete_pending')
        self.call('device/ack', {'id': deletion['id'], 'status': 'failed'}, key=device['deviceKey'])
        self.assertEqual(self.db.execute('select status from commands where id=?', (original,)).fetchone()[0], 'delete_failed')
        self.call('delete-subscription', body, client, csrf)
        self.assertEqual(self.call('device/poll', {'protocol': 2}, key=device['deviceKey'])[1]['commands'][0]['id'], deletion['id'])
        self.call('device/ack', {'id': deletion['id'], 'status': 'applied'}, key=device['deviceKey'])
        self.call('device/ack', {'id': deletion['id'], 'status': 'applied'}, key=device['deviceKey'])
        self.assertEqual(self.db.execute('select status from commands where id=?', (original,)).fetchone()[0], 'deleted')
        self.assertEqual(self.call('device/poll', {'protocol': 2}, key=device['deviceKey'])[1]['commands'], [])
        self.assertEqual(self.call('forget', body, other, other_csrf)[0], 404)
        self.assertEqual(self.call('forget', body, client, csrf)[0], 200)
        self.assertEqual(self.db.execute('select count(*) from commands where id=? or target_id=?', (original, original)).fetchone()[0], 0)
        self.call('device/disconnect', {}, key=device['deviceKey'])
        self.call('device/disconnect', {}, key=stranger['deviceKey'])

    def test_migration_preserves_existing_records_and_private_backup(self):
        folder = self.work / 'migration'; folder.mkdir()
        schema = (ROOT / 'tests/fixtures/portal-v1.sql').read_text()
        db_path = folder / 'old.sqlite3'
        db = sqlite3.connect(db_path); db.executescript(schema)
        db.execute("insert into users(id,username,password_hash) values(1,'existing','fixture-hash')")
        db.execute("insert into devices(id,owner_id,name,platform,key_hash,expires_at,last_seen) values('existing-device',1,'Existing TV','android','fixture-key',123,123)")
        db.execute("insert into commands(id,device_id,name,kind,cipher,status,created_at) values('existing-command','existing-device','Existing list','m3u','fixture-cipher','pending',123)")
        db.commit(); db.close()
        code = 'require $argv[1];$db=new SQLite3($argv[2]);$db->enableExceptions(true);portal_migrate($db,$argv[3]);portal_migrate($db,$argv[3]);'
        result = subprocess.run([PHP, '-r', code, str(ROOT / 'portal/server/migrations.php'), str(db_path), str(folder)], capture_output=True)
        self.assertEqual(result.returncode, 0, 'Existing database migration must succeed')
        db = sqlite3.connect(db_path)
        self.addCleanup(db.close)
        self.assertEqual(db.execute('pragma user_version').fetchone()[0], 9)
        self.assertEqual(db.execute('select username,password_hash,role,status from users').fetchone(), ('existing', 'fixture-hash', 'admin', 'active'))
        self.assertTrue((folder / 'portal-before-accounts.sqlite3').is_file())
        self.assertEqual(db.execute('select owner_id,protocol from devices').fetchone(), (1, 1))
        self.assertEqual(db.execute('select cipher,action,target_id from commands').fetchone(), ('fixture-cipher', 'add', None))
        db.close()
        backup = sqlite3.connect(folder / 'portal-before-deletion.sqlite3')
        self.assertEqual(backup.execute('select cipher from commands').fetchone()[0], 'fixture-cipher')
        backup.close()

    def test_health_checks_are_device_scoped_bound_to_saved_subscriptions_and_redacted(self):
        owner, csrf = self.login()
        other, other_csrf = self.login('other-user')
        device = self.device(); self.pair(owner, csrf, device)
        ids = []
        for name in ['Health fixture one', 'Health fixture two']:
            _, queued = self.call('queue', {'deviceId': device['deviceId'], 'subscription': {'name': name, 'type': 'm3u', 'url': 'https://example.test/list.m3u'}}, owner, csrf)
            ids.append(queued['id'])
            self.call('device/ack', {'id': queued['id'], 'status': 'applied'}, key=device['deviceKey'])
        body = {'deviceId': device['deviceId'], 'id': ids[0], 'url': 'file:///etc/passwd'}
        self.assertEqual(self.call('check-subscription', body, other, other_csrf)[0], 404)
        self.assertEqual(self.call('check-all', body, other, other_csrf)[0], 404)
        self.assertEqual(self.call('check-subscription', body, owner, csrf)[0], 200)
        self.assertEqual(self.call('check-subscription', body, owner, csrf)[1]['queued'], 0)
        self.call('check-all', {'deviceId': device['deviceId']}, owner, csrf)
        self.assertEqual(self.call('device/poll', {}, key=device['deviceKey'])[1]['commands'], [])
        _, result = self.call('device/poll', {'protocol': 2}, key=device['deviceKey'])
        self.assertEqual(len(result['commands']), 1, 'Only one network probe per sync batch')
        check = result['commands'][0]
        self.assertEqual(check['action'], 'check')
        self.assertNotIn('url', check); self.assertNotIn('subscription', check)
        target = check['targetId']
        self.call('device/ack', {'id': check['id'], 'status': 'applied', 'health': {'status': 'unavailable', 'expiresAt': 'https://example.test/password=secret', 'channelCount': -1, 'message': 'password=secret'}}, key=device['deviceKey'])
        _, history = self.call('commands', client=owner, query='&deviceId=' + device['deviceId'])
        row = next(item for item in history['commands'] if item['id'] == target)
        self.assertEqual(row['healthStatus'], 'unavailable')
        self.assertIsNone(row['healthExpiresAt']); self.assertIsNone(row['healthChannelCount'])
        self.assertNotIn('password=secret', json.dumps(history))
        pending = self.call('device/poll', {'protocol': 2}, key=device['deviceKey'])[1]['commands'][0]
        self.call('delete-subscription', {'deviceId': device['deviceId'], 'id': pending['targetId']}, owner, csrf)
        self.call('device/ack', {'id': pending['id'], 'status': 'applied', 'health': {'status': 'functional'}}, key=device['deviceKey'])
        self.assertEqual(self.db.execute('select status from commands where id=?', (pending['targetId'],)).fetchone()[0], 'delete_pending')
        self.call('device/disconnect', {}, key=device['deviceKey'])

    def test_independent_lines_work_without_device_and_reject_internal_networks(self):
        owner, csrf = self.login()
        other, other_csrf = self.login('other-user')
        sub = {'name': 'Independent encrypted source', 'type': 'm3u', 'url': 'https://1.1.1.1/list.m3u?password=PRIVATE_FIXTURE', 'isDefault': False}
        status, saved = self.call('line/save', {'subscription': sub}, owner, csrf)
        self.assertEqual(status, 201)
        line_id = saved['id']
        self.assertEqual(self.call('line/save', {'subscription': sub}, owner, csrf)[1]['id'], line_id)
        self.assertTrue(any(row['id'] == line_id for row in self.call('lines', client=owner)[1]['lines']))
        self.assertFalse(any(row['id'] == line_id for row in self.call('lines', client=other)[1]['lines']))
        self.assertNotIn('PRIVATE_FIXTURE', json.dumps(self.call('lines', client=owner)[1]))
        self.assertNotIn('PRIVATE_FIXTURE', self.db.execute('select source_cipher from lines where id=?', (line_id,)).fetchone()[0])
        self.assertEqual(self.call('line/check', {'id': line_id}, other, other_csrf)[0], 404)
        self.assertEqual(self.call('line/remove', {'id': line_id}, other, other_csrf)[0], 404)
        for url in ['http://127.0.0.1/list', 'http://169.254.169.254/latest/meta-data/', 'http://[::1]/list', 'file:///etc/passwd', 'http://2130706433/list', 'http://localhost/list']:
            self.assertIn(self.call('line/save', {'subscription': dict(sub, url=url)}, owner, csrf)[0], [400, 422])
        self.assertEqual(self.call('line/remove', {'id': line_id}, owner, csrf)[0], 200)
        self.assertFalse(any(row['id'] == line_id for row in self.call('lines', client=owner)[1]['lines']))

    def test_checker_blocks_ssrf_and_only_reads_metadata(self):
        code = r'''
require $argv[1];
foreach(['127.0.0.1','10.0.0.1','169.254.169.254','100.64.0.1','224.0.0.1','::1','::ffff:127.0.0.1','64:ff9b::a00:1','2002:7f00:1::'] as $ip) if(line_public_ip($ip))throw new Exception('private/reserved address allowed');
foreach(['http://127.0.0.1/a','http://[::1]/a','http://2130706433/a','http://0x7f000001/a','http://example.test/a','http://user:pass@1.1.1.1/','file:///etc/passwd',"http://1.1.1.1/\r\nX-Test:1"] as $url){$blocked=false;try{line_target($url,fn($host)=>[['ip'=>'1.1.1.1'],['ip'=>'10.0.0.1']]);}catch(Throwable $e){$blocked=true;}if(!$blocked)throw new Exception('unsafe target allowed');}
if(line_target('https://1.1.1.1/')[3]!=='1.1.1.1')throw new Exception('valid public target rejected');
$requests=[];
$fixture=function($url,$headers)use(&$requests){$requests[]=$url;if(str_contains($url,'player_api.php'))return ['status'=>200,'body'=>'{"user_info":{"auth":1,"status":"Active","exp_date":"1829174400"}}'];return ['status'=>200,'body'=>"#EXTM3U\n#EXTINF:-1,Fixture\nhttps://media.invalid/never-start-this.ts\n"];};
$health=line_health(['type'=>'m3u','url'=>'https://provider.test/get.php?username=u&password=SECRET'],$fixture);
if($health['status']!=='functional'||$health['channelCount']!==1||count($requests)!==2||str_contains(json_encode($health),'SECRET'))throw new Exception('metadata check failed');
foreach($requests as $url)if(str_contains($url,'never-start-this'))throw new Exception('video stream requested');
$health=line_health(['type'=>'m3u','url'=>'https://provider.test/list.m3u'],fn($url,$headers)=>['status'=>503,'body'=>'temporary failure']);if($health['status']!=='unavailable')throw new Exception('unavailable source marked healthy');
$health=line_health(['type'=>'m3u','url'=>'https://provider.test/list.m3u'],fn($url,$headers)=>['status'=>200,'body'=>'<html>login required</html>']);if($health['status']==='functional')throw new Exception('HTML login page marked healthy');
$actions=[];
$macFixture=function($url,$headers)use(&$actions){parse_str(parse_url($url,PHP_URL_QUERY),$q);$actions[]=$q['action'];$js=match($q['action']){'handshake'=>['token'=>'test-token'],'get_profile'=>['blocked'=>0],'get_main_info'=>['end_date'=>'2027-12-19'],'get_all_channels'=>['data'=>[['id'=>'1','cmd'=>'ffmpeg https://media.invalid/do-not-start.ts']]],default=>[]};return ['status'=>200,'body'=>json_encode(['js'=>$js])];};
$health=line_health(['type'=>'mac','portalUrl'=>'https://provider.test/c/','macAddress'=>'00:1A:79:00:00:01'],$macFixture);if($health['status']!=='functional'||$health['channelCount']!==1||$health['expiresAt']!=='2027-12-19'||count($actions)!==4)throw new Exception('MAC metadata check failed');
echo 'safe';
'''
        result = subprocess.run([PHP, '-r', code, str(ROOT / 'portal/server/checker.php')], capture_output=True)
        self.assertEqual(result.returncode, 0, result.stderr.decode(errors='replace'))
        self.assertEqual(result.stdout, b'safe')

    def test_installer_preserves_existing_website(self):
        target = self.work / 'existing-site'; target.mkdir()
        (target / 'index.html').write_text('KEEP EXISTING WEBSITE')
        result = subprocess.run([PHP, str(ROOT / 'portal/dist-package/install.php'), '--url=' + self.origin,
                                 '--target=' + str(target), '--data=' + str(self.work / 'other-private'), '--development'], capture_output=True)
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual((target / 'index.html').read_text(), 'KEEP EXISTING WEBSITE')

    def test_password_change_invalidates_other_sessions(self):
        old_hash = self.db.execute("select password_hash from users where username='admin'").fetchone()[0]
        def restore_admin_password():
            self.db.execute("update users set password_hash=? where username='admin'", (old_hash,)); self.db.commit()
        self.addCleanup(restore_admin_password)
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

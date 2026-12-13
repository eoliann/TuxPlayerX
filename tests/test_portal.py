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
        self.assertEqual(db.execute('pragma user_version').fetchone()[0], 4)
        self.assertEqual(db.execute('select username,password_hash from users').fetchone(), ('existing', 'fixture-hash'))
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

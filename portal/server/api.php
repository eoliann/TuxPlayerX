<?php
declare(strict_types=1);

// Configuration and database live outside the document root; no credentials in this file.
ini_set('display_errors', '0');
header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store');
header('X-Content-Type-Options: nosniff');
header('Referrer-Policy: no-referrer');

function reply(array $data, int $status = 200): never {
    http_response_code($status);
    echo json_encode($data, JSON_UNESCAPED_UNICODE | JSON_THROW_ON_ERROR);
    exit;
}
function reject(string $message, int $status = 400): never { reply(['error' => $message], $status); }
function token(int $bytes = 32): string { return bin2hex(random_bytes($bytes)); }
function pair_digest(string $code, string $key): string {
    return 'hmac:' . hash_hmac('sha256', $code, hash_hmac('sha256', 'TuxPlayerX pairing v1', $key, true));
}
// cPanel commonly enables sqlite3 without pdo_sqlite. Use the available native driver.
final class PortalDb {
    public SQLite3 $connection;
    public function __construct(string $path) {
        $this->connection = new SQLite3($path); $this->connection->enableExceptions(true);
        $this->connection->busyTimeout(5000);
    }
    public function exec(string $sql): void { $this->connection->exec($sql); }
    public function prepare(string $sql): PortalStatement { return new PortalStatement($this, $this->connection->prepare($sql)); }
}
final class PortalStatement {
    private SQLite3Result|false $result = false;
    public function __construct(private PortalDb $db, private SQLite3Stmt $statement) {}
    public function execute(array $values): void {
        foreach ($values as $index => $value) $this->statement->bindValue($index + 1, $value, $value === null ? SQLITE3_NULL : (is_int($value) ? SQLITE3_INTEGER : SQLITE3_TEXT));
        $this->result = $this->statement->execute();
    }
    public function fetch(): array|false { return $this->result ? $this->result->fetchArray(SQLITE3_ASSOC) : false; }
    public function fetchColumn(): mixed { $row = $this->result ? $this->result->fetchArray(SQLITE3_NUM) : false; return $row === false ? false : $row[0]; }
    public function fetchAll(): array { $rows = []; while ($row = $this->fetch()) $rows[] = $row; return $rows; }
    public function rowCount(): int { return $this->db->connection->changes(); }
}
function query(PortalDb $db, string $sql, array $values = []): PortalStatement {
    $statement = $db->prepare($sql); $statement->execute($values); return $statement;
}
function bounded(mixed $value, int $limit = 256): string {
    if (!is_string($value) || strlen($value) > $limit || !preg_match('//u', $value) || preg_match('/[\x00-\x1f\x7f]/', $value)) reject('Text invalid sau prea lung.');
    return trim($value);
}
function limit_requests(PortalDb $db, string $key, int $max, int $window): void {
    $bucket = (int) floor(time() / $window);
    query($db, 'INSERT INTO limits(bucket_key,bucket,hits,expires_at) VALUES(?,?,1,?) ON CONFLICT(bucket_key,bucket) DO UPDATE SET hits=hits+1', [$key, $bucket, ($bucket + 1) * $window]);
    $hits = query($db, 'SELECT hits FROM limits WHERE bucket_key=? AND bucket=?', [$key, $bucket])->fetchColumn();
    if ($hits > $max) { header('Retry-After: ' . $window); reject('Prea multe încercări. Încearcă mai târziu.', 429); }
}
function subscription(array $body): array {
    $name = bounded($body['name'] ?? '');
    $kind = $body['type'] ?? '';
    if ($name === '' || !in_array($kind, ['m3u', 'mac'], true)) reject('Completează numele și tipul abonamentului.');
    $source = bounded($body[$kind === 'm3u' ? 'url' : 'portalUrl'] ?? '', 8192);
    $parts = parse_url($source);
    if (!$parts || !in_array(strtolower($parts['scheme'] ?? ''), ['http', 'https'], true) || empty($parts['host']) || isset($parts['user']) || isset($parts['pass'])) reject('Introdu o adresă HTTP sau HTTPS validă.');
    $mac = $kind === 'mac' ? strtoupper(bounded($body['macAddress'] ?? '', 32)) : null;
    if ($kind === 'mac' && !preg_match('/^([0-9A-F]{2}:){5}[0-9A-F]{2}$/D', $mac)) reject('MAC-ul portalului trebuie să aibă forma 00:1A:79:12:34:56.');
    return ['name' => $name, 'type' => $kind, 'url' => $kind === 'm3u' ? $source : null,
        'portalUrl' => $kind === 'mac' ? $source : null, 'macAddress' => $mac,
        'username' => null, 'password' => null, 'isDefault' => ($body['isDefault'] ?? false) === true];
}
function seal(array $data, string $key): string {
    $iv = random_bytes(12); $tag = '';
    $cipher = openssl_encrypt(json_encode($data, JSON_THROW_ON_ERROR), 'aes-256-gcm', $key, OPENSSL_RAW_DATA, $iv, $tag, 'TuxPlayerX portal v1');
    if ($cipher === false) throw new RuntimeException('Encryption failed');
    return base64_encode($iv . $tag . $cipher);
}
function unseal(string $data, string $key): array {
    $raw = base64_decode($data, true);
    if ($raw === false || strlen($raw) < 29) throw new RuntimeException('Invalid encrypted record');
    $plain = openssl_decrypt(substr($raw, 28), 'aes-256-gcm', $key, OPENSSL_RAW_DATA, substr($raw, 0, 12), substr($raw, 12, 16), 'TuxPlayerX portal v1');
    if ($plain === false) throw new RuntimeException('Decryption failed');
    return json_decode($plain, true, 16, JSON_THROW_ON_ERROR);
}

// The authenticated device must have received this exact line. Never accept an owner or line ID from the client.
function device_watchlist(PortalDb $db, array $device, array $body, string $key): never {
    $command = bounded($body['commandId'] ?? '', 32);
    $changes = $body['changes'] ?? [];
    if (!is_array($changes) || !array_is_list($changes) || count($changes) > 40) reject('Modificări Watchlist invalide.');
    foreach ($changes as $change) {
        $item = $change['item'] ?? null;
        if (!is_array($item) || !is_bool($change['remove'] ?? null)
            || !is_string($change['token'] ?? null) || !preg_match('/^[a-f0-9]{32}$/D', $change['token'])
            || !in_array($item['kind'] ?? null, ['movie','series'], true)
            || !is_string($item['id'] ?? null) || $item['id'] === '' || strlen($item['id']) > 512
            || !is_string($item['name'] ?? null) || strlen($item['name']) > 1024) reject('Titlu Watchlist invalid.');
        foreach (['poster','year','rating','extension','cmd'] as $field) {
            if (isset($item[$field]) && !is_string($item[$field])) reject('Metadate Watchlist invalide.');
        }
        if (isset($item['poster']) && !preg_match('~^https?://~i', $item['poster'])) reject('Poster invalid.');
        if (isset($item['episodes']) && (!is_array($item['episodes']) || !array_is_list($item['episodes'])
            || count(array_filter($item['episodes'], 'is_int')) !== count($item['episodes']))) reject('Episoade invalide.');
    }
    $db->exec('BEGIN IMMEDIATE');
    $row = query($db, "SELECT l.id,w.revision,w.cipher FROM commands c JOIN lines l ON l.id=c.line_id
        LEFT JOIN watchlists w ON w.line_id=l.id
        WHERE c.id=? AND c.device_id=? AND c.action='add' AND c.status='applied' AND l.owner_id=?",
        [$command,$device['id'],$device['owner_id']])->fetch();
    if (!$row) { $db->exec('ROLLBACK'); reject('Abonament indisponibil.',404); }
    $state = $row['cipher'] === null ? ['items'=>[], 'recent'=>[]] : unseal($row['cipher'], $key);
    $revision = (int)$row['revision'];
    foreach ($changes as $change) {
        if (in_array($change['token'], $state['recent'], true)) continue;
        $item = array_intersect_key($change['item'], array_flip(['kind','id','name','poster','year','rating','extension','cmd','episodes']));
        $id = $item['kind'].'/'.$item['id'];
        unset($state['items'][$id]);
        if (!$change['remove']) $state['items'] = [$id=>$item] + $state['items'];
        $state['recent'][] = $change['token'];
        $revision++;
    }
    $items = array_values($state['items']);
    if ($revision !== (int)$row['revision']) {
        if (strlen(json_encode($items, JSON_UNESCAPED_UNICODE | JSON_THROW_ON_ERROR)) > 480 * 1024) {
            $db->exec('ROLLBACK'); reject('Lista Watchlist este prea mare.',413);
        }
        $state['recent'] = array_slice($state['recent'], -256);
        query($db, 'INSERT INTO watchlists(line_id,revision,cipher) VALUES(?,?,?)
            ON CONFLICT(line_id) DO UPDATE SET revision=excluded.revision,cipher=excluded.cipher',
            [$row['id'],$revision,seal($state,$key)]);
    }
    $db->exec('COMMIT');
    reply(['revision'=>$revision,'items'=>$items]);
}

// Keys contain only the provider's movie/episode identity. The authenticated delivery selects the line.
function device_progress(PortalDb $db, array $device, array $body, string $key): never {
    $command = bounded($body['commandId'] ?? '', 32);
    $changes = $body['changes'] ?? [];
    if (!is_array($changes) || !array_is_list($changes) || count($changes) > 40) reject('Progres invalid.');
    $now = (int)floor(microtime(true) * 1000);
    foreach ($changes as $point) {
        if (!is_array($point) || !is_string($point['key'] ?? null) || strlen($point['key']) > 512
            || !preg_match('/^(?:movie\|[^|\x00-\x1f]+\||episode\|[^|\x00-\x1f]+\|[0-9]*)$/D', $point['key'])
            || !is_int($point['updatedAt'] ?? null) || $point['updatedAt'] < 1 || $point['updatedAt'] > $now + 300000
            || !(is_int($point['duration'] ?? null) || is_float($point['duration'] ?? null))
            || !(is_int($point['time'] ?? null) || is_float($point['time'] ?? null))
            || !is_finite($point['duration']) || $point['duration'] <= 0 || !is_finite($point['time'])
            || ($point['time'] != 0 && ($point['time'] < 30 || $point['time'] > $point['duration'] * 0.95))) {
            reject('Poziție de vizionare invalidă.');
        }
    }

    $db->exec('BEGIN IMMEDIATE');
    $row = query($db, "SELECT l.id,p.revision,p.cipher FROM commands c JOIN lines l ON l.id=c.line_id
        LEFT JOIN viewing_progress p ON p.line_id=l.id
        WHERE c.id=? AND c.device_id=? AND c.action='add' AND c.status='applied' AND l.owner_id=?",
        [$command,$device['id'],$device['owner_id']])->fetch();
    if (!$row) { $db->exec('ROLLBACK'); reject('Abonament indisponibil.',404); }
    $points = $row['cipher'] === null ? [] : unseal($row['cipher'], $key);
    $revision = (int)$row['revision'];
    $changed = false;
    foreach ($changes as $point) {
        $id = $point['key'];
        // A finished title keeps a zero marker so an older offline device cannot restore it.
        if (($points[$id]['updatedAt'] ?? 0) >= $point['updatedAt']) continue;
        $points[$id] = ['key'=>$id, 'time'=>$point['time'], 'duration'=>$point['duration'], 'updatedAt'=>$point['updatedAt']];
        $changed = true;
    }
    if ($changed) {
        uasort($points, fn($a,$b) => $b['updatedAt'] <=> $a['updatedAt']);
        $points = array_slice($points, 0, 200, true);
        query($db, 'INSERT INTO viewing_progress(line_id,revision,cipher) VALUES(?,?,?)
            ON CONFLICT(line_id) DO UPDATE SET revision=excluded.revision,cipher=excluded.cipher',
            [$row['id'],++$revision,seal($points,$key)]);
    }
    $db->exec('COMMIT');
    reply(['revision'=>$revision,'points'=>array_values($points)]);
}

function device_watched(PortalDb $db, array $device, array $body, string $key): never {
    $owner = $device['owner_id'];
    $since = $body['since'] ?? 0;
    $changes = $body['changes'] ?? [];
    if (!is_int($since) || $since < 0 || !is_array($changes) || !array_is_list($changes) || count($changes) > 40) reject('Istoric invalid.');
    $now = (int)floor(microtime(true) * 1000);
    foreach ($changes as $item) {
        if (!is_array($item) || !is_bool($item['watched'] ?? null) || !is_int($item['updatedAt'] ?? null)
            || $item['updatedAt'] < 1 || $item['updatedAt'] > $now + 300000
            || !preg_match('/^(movie|episode:[0-9]+:[0-9]+):.+$/uD', bounded($item['key'] ?? '', 512))) reject('Marcaj invalid.');
    }
    $db->exec('BEGIN IMMEDIATE');
    $scope = query($db,'SELECT scope FROM watched_accounts WHERE owner_id=?',[$owner])->fetchColumn();
    if (!$scope || $scope !== ($body['scope'] ?? null)) { $db->exec('ROLLBACK'); reject('Cont schimbat.',409); }
    $items = [];
    foreach ($changes as $item) {
        $hash = hash_hmac('sha256', $scope . $item['key'], $key);
        $old = query($db,'SELECT cipher FROM watched_titles WHERE owner_id=? AND fingerprint=?',[$owner,$hash])->fetchColumn();
        $previous = $old ? unseal($old, $key) : null;
        if ($previous && $previous['updatedAt'] >= $item['updatedAt']) {
            $items[] = $previous;
            continue;
        }
        $record = ['key'=>$item['key'],'watched'=>$item['watched'],'updatedAt'=>$item['updatedAt']];
        // A fresh sequence number makes concurrent updates visible to devices paging through history.
        query($db,'INSERT OR REPLACE INTO watched_titles(owner_id,fingerprint,cipher) VALUES(?,?,?)',[$owner,$hash,seal($record,$key)]);
    }
    $rows = query($db,'SELECT seq,cipher FROM watched_titles WHERE owner_id=? AND seq>? ORDER BY seq LIMIT 101',[$owner,$since])->fetchAll();
    $db->exec('COMMIT');
    foreach (array_slice($rows,0,100) as $row) {
        $items[] = unseal($row['cipher'], $key);
        $since = $row['seq'];
    }
    reply(['revision'=>$since,'more'=>count($rows)>100,'items'=>$items]);
}

function save_line(PortalDb $db, int $owner, array $sub, string $key): string {
    $fingerprint=hash_hmac('sha256',json_encode([$sub['type'],$sub['url']??null,$sub['portalUrl']??null,$sub['macAddress']??null],JSON_THROW_ON_ERROR),$key);
    $id=token(16);
    query($db,'INSERT INTO lines(id,owner_id,name,kind,source_cipher,source_hash,created_at) VALUES(?,?,?,?,?,?,?) ON CONFLICT(owner_id,source_hash) DO UPDATE SET source_cipher=excluded.source_cipher,name=excluded.name',[$id,$owner,$sub['name'],$sub['type'],seal($sub,$key),$fingerprint,time()]);
    return query($db,'SELECT id FROM lines WHERE owner_id=? AND source_hash=?',[$owner,$fingerprint])->fetchColumn();
}
function queue_removal(PortalDb $db,string $deviceId,string $id): bool {
    $target=query($db,"SELECT name,kind,status FROM commands WHERE id=? AND device_id=? AND action='add'",[$id,$deviceId])->fetch();
    if(!$target)return false;if($target['status']==='deleted')return true;
    $existing=query($db,"SELECT id FROM commands WHERE device_id=? AND target_id=? AND action='delete'",[$deviceId,$id])->fetch();
    if($existing)query($db,"UPDATE commands SET status='pending',applied_at=NULL WHERE id=?",[$existing['id']]);
    else query($db,"INSERT INTO commands(id,device_id,name,kind,status,created_at,action,target_id) VALUES(?,?,?,?,?,?,?,?)",[token(16),$deviceId,$target['name'],$target['kind'],'pending',time(),'delete',$id]);
    query($db,"UPDATE commands SET status='delete_pending',cipher=NULL WHERE id=?",[$id]);
    query($db,"UPDATE commands SET status='cancelled' WHERE device_id=? AND target_id=? AND action='check' AND status='pending'",[$deviceId,$id]);return true;
}
try {
    $configPath = getenv('TUX_PORTAL_CONFIG');
    if (!$configPath) {
        $pointer = __DIR__ . '/.portal-path.php';
        if (!is_file($pointer)) reject('Portalul nu este instalat. Rulează instalatorul din Terminal.', 503);
        $configPath = require $pointer;
    }
    $config = require $configPath;
    if (PHP_OS_FAMILY !== 'Windows') {
        if (!chmod($config['dataDir'], 0700) || !chmod($configPath, 0600)) throw new RuntimeException('Private directory permissions unavailable');
        foreach (['portal.sqlite3','portal.sqlite3-wal','portal.sqlite3-shm'] as $name) {
            $file = $config['dataDir'] . '/' . $name;
            if (is_file($file) && !chmod($file, 0600)) throw new RuntimeException('Private database permissions unavailable');
        }
    }
    $base = parse_url($config['baseUrl']);
    $origin = $base['scheme'] . '://' . $base['host'] . (isset($base['port']) ? ':' . $base['port'] : '');
    $dev = ($config['development'] ?? false) && in_array($base['host'], ['127.0.0.1', 'localhost'], true);
    if (!$dev && ($base['scheme'] !== 'https' || empty($_SERVER['HTTPS']) || $_SERVER['HTTPS'] === 'off')) reject('Conexiunea HTTPS este obligatorie.', 403);
    $expectedHost = $base['host'] . (isset($base['port']) ? ':' . $base['port'] : '');
    if (strtolower($_SERVER['HTTP_HOST'] ?? '') !== strtolower($expectedHost)) reject('Adresă de portal invalidă.', 403);
    $db = new PortalDb($config['dataDir'] . '/portal.sqlite3');
    $db->exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;');
    require_once __DIR__ . '/migrations.php';
    portal_migrate($db->connection, $config['dataDir']);
    $key = base64_decode($config['encryptionKey'], true);
    if ($key === false || strlen($key) !== 32) throw new RuntimeException('Invalid encryption key');
    require_once __DIR__ . '/checker.php';
    require_once __DIR__ . '/accounts.php';
    $ip = hash_hmac('sha256', $_SERVER['REMOTE_ADDR'] ?? 'unknown', $key);
    $route = $_GET['route'] ?? '';
    $method = $_SERVER['REQUEST_METHOD'] ?? '';
    if (!is_string($route) || !in_array($method, ['GET', 'POST'], true)) reject('Rută necunoscută.', 404);
    $raw = file_get_contents('php://input', false, null, 0, 16385);
    if (strlen($raw) > 16384) reject('Cererea este prea mare.', 413);
    $body = $raw === '' ? [] : json_decode($raw, true, 16, JSON_THROW_ON_ERROR);
    if (!is_array($body) || ($method === 'POST' && !str_starts_with(strtolower($_SERVER['CONTENT_TYPE'] ?? ''), 'application/json'))) reject('Este necesar un obiect JSON.');

    // Maintenance contains no remote addresses or tokens and bounds pending credential retention.
    query($db, 'DELETE FROM limits WHERE expires_at < ?', [time() - 86400]);
    query($db,'DELETE FROM account_tokens WHERE expires_at<?',[time()]);
    query($db, 'DELETE FROM devices WHERE owner_id IS NULL AND expires_at < ?', [time() - 86400]);
    query($db, "UPDATE commands SET status='expired',cipher=NULL WHERE action='add' AND status='pending' AND created_at < ?", [time() - 30 * 86400]);

    if (str_starts_with($route, 'device/')) {
        if ($method !== 'POST') reject('Metodă invalidă.', 405);
        if ($route === 'device/register') {
            limit_requests($db, 'register:' . $ip, 12, 3600);
            $name = bounded($body['name'] ?? ''); $platform = $body['platform'] ?? '';
            if ($name === '' || !in_array($platform, ['windows', 'linux', 'android'], true)) reject('Dispozitiv invalid.');
            $id = token(16); $secret = token();
            $alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; $code = '';
            for ($n = 0; $n < 8; $n++) $code .= $alphabet[random_int(0, strlen($alphabet) - 1)];
            $expiry = time() + 600;
            query($db, 'INSERT INTO devices(id,name,platform,key_hash,pair_hash,expires_at,last_seen) VALUES(?,?,?,?,?,?,?)', [$id, $name, $platform, hash('sha256', $secret), pair_digest($code, $key), $expiry, time()]);
            reply(['deviceId' => $id, 'deviceKey' => $secret, 'pairCode' => $code, 'expiresAt' => $expiry]);
        }
        $secret = $_SERVER['HTTP_X_TUX_DEVICE_KEY'] ?? '';
        if (!preg_match('/^[a-f0-9]{64}$/D', $secret)) reject('Dispozitiv neautorizat.', 401);
        $device = query($db, 'SELECT * FROM devices WHERE key_hash=?', [hash('sha256', $secret)])->fetch();
        if (!$device) { limit_requests($db, 'device-auth:' . $ip, 60, 300); reject('Dispozitiv revocat sau neautorizat.', 401); }
        limit_requests($db, 'poll:' . $device['id'], 1200, 3600);
        if ($route === 'device/disconnect') {
            query($db, 'DELETE FROM devices WHERE id=?', [$device['id']]); reply(['ok' => true]);
        }
        if (!$device['owner_id']) {
            if ($device['expires_at'] < time()) reject('Codul de asociere a expirat.', 410);
            if ($route === 'device/poll') reply(['paired' => false, 'owner' => null, 'commands' => []]);
            reject('Dispozitivul nu este asociat.', 403);
        }
        $account=account_current($db,(int)$device['owner_id']);
        if(!$account||$account['status']!=='active')reject('Contul nu este activ. Contactează administratorul.',403);
        if ($route === 'device/watched') device_watched($db, $device, $body, $key);
        if ($route === 'device/progress') device_progress($db, $device, $body, $key);
        if ($route === 'device/watchlist') device_watchlist($db, $device, $body, $key);
        if ($route === 'device/poll') {
            $protocol = ($body['protocol'] ?? 1) === 2 ? 2 : 1;
            query($db, 'UPDATE devices SET last_seen=?,protocol=? WHERE id=?', [time(), $protocol, $device['id']]);
            $commands = query($db, "SELECT id,cipher,action,target_id FROM commands WHERE device_id=? AND status='pending' AND (action='add' OR ?=2) ORDER BY CASE action WHEN 'delete' THEN 0 WHEN 'add' THEN 1 ELSE 2 END,created_at,id LIMIT 20", [$device['id'], $protocol])->fetchAll();
            $result = []; $hasCheck = false;
            foreach ($commands as $item) {
                if ($item['action'] === 'check') { if ($hasCheck) continue; $hasCheck = true; }
                $result[] = $item['action'] !== 'add'
                    ? ['id' => $item['id'], 'action' => $item['action'], 'targetId' => $item['target_id']]
                    : ['id' => $item['id'], 'action' => 'add', 'subscription' => unseal($item['cipher'], $key)];
            }
            $owner = query($db, 'SELECT username FROM users WHERE id=?', [$device['owner_id']])->fetchColumn();
            $response = ['paired' => true, 'owner' => $owner, 'commands' => $result];
            if (($body['watched'] ?? false) === true) {
                $id = $device['owner_id'];
                query($db,'INSERT OR IGNORE INTO watched_accounts(owner_id,scope) VALUES(?,?)',[$id,token(16)]);
                $response['watched'] = query($db,'SELECT scope,COALESCE((SELECT MAX(seq) FROM watched_titles WHERE owner_id=?),0) AS revision FROM watched_accounts WHERE owner_id=?',[$id,$id])->fetch();
            }
            if (($body['watchlists'] ?? false) === true) {
                $progress = ($body['progress'] ?? false) === true ? ',COALESCE(p.revision,0) AS progressRevision' : '';
                $response['watchlists'] = query($db, "SELECT c.id AS commandId,COALESCE(w.revision,0) AS revision{$progress}
                    FROM commands c JOIN lines l ON l.id=c.line_id LEFT JOIN watchlists w ON w.line_id=l.id
                    LEFT JOIN viewing_progress p ON p.line_id=l.id
                    WHERE c.device_id=? AND c.action='add' AND c.status='applied' AND l.owner_id=?",
                    [$device['id'],$device['owner_id']])->fetchAll();
            }
            reply($response);
        }
        if ($route === 'device/ack') {
            $id = bounded($body['id'] ?? '', 64); $status = $body['status'] ?? '';
            if (!in_array($status, ['applied', 'failed'], true)) reject('Confirmare invalidă.');
            $db->exec('BEGIN IMMEDIATE');
            $command = query($db, "SELECT action,target_id FROM commands WHERE id=? AND device_id=? AND status='pending'", [$id, $device['id']])->fetch();
            query($db, "UPDATE commands SET status=?,cipher=NULL,applied_at=? WHERE id=? AND device_id=? AND status='pending'", [$status, time(), $id, $device['id']]);
            if ($command && $command['action'] === 'delete') query($db, "UPDATE commands SET status=?,cipher=NULL WHERE id=? AND device_id=? AND action='add'", [$status === 'applied' ? 'deleted' : 'delete_failed', $command['target_id'], $device['id']]);
            if ($command && $command['action'] === 'check') {
                $health = is_array($body['health'] ?? null) ? $body['health'] : [];
                $result = $health['status'] ?? 'unknown';
                if (!in_array($result, ['functional','unavailable','expired','unknown','missing'], true) || $status !== 'applied') $result = 'unknown';
                $expiry = $health['expiresAt'] ?? null;
                if (!is_string($expiry) || !preg_match('/^(?:\d{4}-\d{2}-\d{2}|Unlimited)$/D', $expiry)) $expiry = null;
                $count = $health['channelCount'] ?? null;
                if (!is_int($count) || $count < 0 || $count > 1000000) $count = null;
                query($db, "UPDATE commands SET health_status=?,health_checked_at=?,health_expires_at=?,health_channel_count=? WHERE id=? AND device_id=? AND action='add' AND status NOT IN ('delete_pending','deleted')", [$result,time(),$expiry,$count,$command['target_id'],$device['id']]);
            }
            $db->exec('COMMIT');
            reply(['ok' => true]);
        }
        reject('Rută necunoscută.', 404);
    }

    ini_set('session.use_strict_mode', '1'); ini_set('session.use_only_cookies', '1');
    session_save_path($config['dataDir'] . '/sessions');
    session_name('tuxportal_session');
    session_set_cookie_params(['lifetime' => 43200, 'path' => rtrim($base['path'] ?? '', '/') . '/', 'secure' => !$dev, 'httponly' => true, 'samesite' => 'Strict']);
    session_start();
    if (isset($_SESSION['lastSeen']) && $_SESSION['lastSeen'] < time() - 14400) { $_SESSION = []; session_regenerate_id(true); }
    $_SESSION['lastSeen'] = time(); $_SESSION['csrf'] ??= token();
    if ($method === 'POST') {
        if (($_SERVER['HTTP_ORIGIN'] ?? '') !== $origin || !hash_equals($_SESSION['csrf'], $_SERVER['HTTP_X_PORTAL_CSRF'] ?? '')) reject('Reîncarcă pagina înainte de a continua.', 403);
    }
    if ($route === 'session' && $method === 'GET') {
        if (isset($_SESSION['user'])) {
            $account=account_current($db,(int)$_SESSION['user']['id']);
            if (!$account || $account['status']!=='active' || (int)$account['session_version']!==($_SESSION['version']??-1)) { $_SESSION = ['csrf' => token(), 'lastSeen' => time()]; session_regenerate_id(true); }
            else $_SESSION['user']=account_public($account);
        }
        reply(['user' => $_SESSION['user'] ?? null, 'csrf' => $_SESSION['csrf']]);
    }
    account_anonymous_routes($db,$config,$route,$method,$body,$ip,$key);
    if ($route === 'login' && $method === 'POST') {
        limit_requests($db, 'login:' . $ip, 15, 900);
        $username = bounded($body['username'] ?? '', 64); $password = $body['password'] ?? '';
        if (!is_string($password) || strlen($password) > 256) reject('Date de autentificare invalide.', 401);
        $user = query($db, 'SELECT * FROM users WHERE username=? COLLATE NOCASE', [$username])->fetch();
        if($user)$user=account_current($db,(int)$user['id']);
        // The fixed dummy hash prevents skipping the password work for unknown usernames.
        $valid = password_verify($password, $user['password_hash'] ?? '$2y$12$4TtjAYCck3NANL.ZN0UHcuO11wQTXwacm8ta7HxvCvP/yKroQYxpa');
        if (!$user || !$valid || $user['status']!=='active') reject('Date incorecte sau cont neactivat, suspendat ori blocat.', 401);
        session_regenerate_id(true); $_SESSION['user'] = account_public($user); $_SESSION['version'] = (int) $user['session_version']; $_SESSION['csrf'] = token();
        reply(['user' => $_SESSION['user'], 'csrf' => $_SESSION['csrf']]);
    }
    $user = $_SESSION['user'] ?? null;
    if (!$user) reject('Autentificare necesară.', 401);
    $account=account_current($db,(int)$user['id']);
    if (!$account || $account['status']!=='active' || (int)$account['session_version']!==($_SESSION['version']??-1)) { $_SESSION = []; reject('Sesiunea a expirat. Autentifică-te din nou.', 401); }
    account_admin_routes($db,$config,$route,$method,$body,$account);
    if ($route === 'logout' && $method === 'POST') { $_SESSION = []; session_regenerate_id(true); reply(['ok' => true]); }
    if ($route === 'password' && $method === 'POST') {
        limit_requests($db, 'password:' . $user['id'], 5, 900);
        $current = $body['current'] ?? ''; $next = $body['next'] ?? '';
        $hash = query($db, 'SELECT password_hash FROM users WHERE id=?', [$user['id']])->fetchColumn();
        if (!is_string($current) || !password_verify($current, $hash)) reject('Parola actuală este incorectă.', 403);
        if (!is_string($next) || strlen($next) < 12 || strlen($next) > 72) reject('Parola nouă trebuie să aibă între 12 și 72 de octeți.');
        query($db, 'UPDATE users SET password_hash=?,session_version=session_version+1 WHERE id=?', [password_hash($next, PASSWORD_DEFAULT), $user['id']]);
        $_SESSION['version']++; session_regenerate_id(true); $_SESSION['csrf'] = token(); reply(['csrf' => $_SESSION['csrf']]);
    }
    if ($route === 'devices' && $method === 'GET') {
        $items = query($db, 'SELECT id,name,platform,last_seen AS lastSeen,protocol FROM devices WHERE owner_id=? ORDER BY name,id', [$user['id']])->fetchAll();
        reply(['devices' => $items]);
    }
    if ($route === 'pair' && $method === 'POST') {
        limit_requests($db, 'claim-ip:' . $ip, 20, 900); limit_requests($db, 'claim-user:' . $user['id'], 10, 900);
        $code = strtoupper(str_replace([' ', '-'], '', bounded($body['code'] ?? '', 16)));
        if (!preg_match('/^[A-HJ-NP-Z2-9]{8}$/D', $code)) reject('Cod de asociere invalid.');
        if (query($db, 'SELECT COUNT(*) FROM devices WHERE owner_id=?', [$user['id']])->fetchColumn() >= 100) reject('Limita de 100 de dispozitive a fost atinsă.');
        // Existing unclaimed SHA-256 codes retain their original ten-minute expiry
        // during rollout. New registrations always use a server-keyed digest.
        $updated = query($db, 'UPDATE devices SET owner_id=?,pair_hash=NULL WHERE pair_hash IN (?,?) AND owner_id IS NULL AND expires_at>=?', [$user['id'], pair_digest($code, $key), hash('sha256', $code), time()]);
        if ($updated->rowCount() !== 1) reject('Cod expirat, utilizat sau incorect. Generează alt cod în aplicație.', 404);
        reply(['ok' => true]);
    }
    // Account-level catalogue: checks never require an online or paired device.
    if ($route === 'lines' && $method === 'GET') {
        foreach(query($db,"SELECT c.id,c.cipher FROM commands c JOIN devices d ON d.id=c.device_id WHERE d.owner_id=? AND c.action='add' AND c.cipher IS NOT NULL AND c.line_id IS NULL",[$user['id']])->fetchAll() as $old){
            $lineId=save_line($db,(int)$user['id'],unseal($old['cipher'],$key),$key);
            query($db,'UPDATE commands SET line_id=? WHERE id=?',[$lineId,$old['id']]);
        }
        query($db,"UPDATE lines SET health_status='unknown',check_started_at=NULL WHERE owner_id=? AND health_status='checking' AND check_started_at<?",[$user['id'],time()-60]);
        $items=query($db,'SELECT id,name,kind,created_at AS createdAt,health_status AS healthStatus,health_reason AS healthReason,health_checked_at AS healthCheckedAt,health_expires_at AS healthExpiresAt,health_channel_count AS healthChannelCount FROM lines WHERE owner_id=? ORDER BY created_at DESC,id DESC LIMIT 500',[$user['id']])->fetchAll();
        $legacy=query($db,"SELECT COUNT(*) FROM commands c JOIN devices d ON d.id=c.device_id WHERE d.owner_id=? AND c.action='add' AND c.line_id IS NULL AND c.status NOT IN ('deleted','delete_pending','cancelled')",[$user['id']])->fetchColumn();
        reply(['lines'=>$items,'legacyCount'=>$legacy]);
    }
    if ($route === 'line/save' && $method === 'POST') {
        limit_requests($db,'line-save:'.$user['id'],100,3600);
        if(!is_array($body['subscription']??null))reject('Abonament invalid.');
        if(query($db,'SELECT COUNT(*) FROM lines WHERE owner_id=?',[$user['id']])->fetchColumn()>=500)reject('Limita de 500 de linii a fost atinsă.');
        $sub=subscription($body['subscription']);
        try{line_target($sub['type']==='m3u'?$sub['url']:$sub['portalUrl']);}catch(Throwable $ignored){reject('Adresa nu este publică sau nu poate fi rezolvată în DNS.',422);}
        reply(['id'=>save_line($db,(int)$user['id'],$sub,$key)],201);
    }
    if(in_array($route,['line/details','line/update'],true)&&$method==='POST'){
        $id=bounded($body['id']??'',64);$line=query($db,'SELECT * FROM lines WHERE id=? AND owner_id=?',[$id,$user['id']])->fetch();
        if(!$line)reject('Linie necunoscută.',404);
        if($route==='line/details')reply(['subscription'=>unseal($line['source_cipher'],$key)]);
        if(!is_array($body['subscription']??null))reject('Linie invalidă.');$sub=subscription($body['subscription']);
        try{line_target($sub['type']==='m3u'?$sub['url']:$sub['portalUrl']);}catch(Throwable $ignored){reject('Adresa nu este publică sau nu poate fi rezolvată în DNS.',422);}
        $hash=hash_hmac('sha256',json_encode([$sub['type'],$sub['url']??null,$sub['portalUrl']??null,$sub['macAddress']??null],JSON_THROW_ON_ERROR),$key);
        if(query($db,'SELECT id FROM lines WHERE owner_id=? AND source_hash=? AND id<>?',[$user['id'],$hash,$id])->fetch())reject('Această linie există deja în catalog.',409);
        $changed=query($db,"UPDATE lines SET name=?,kind=?,source_cipher=?,source_hash=?,health_status=NULL,health_reason=NULL,health_checked_at=NULL,health_expires_at=NULL,health_channel_count=NULL WHERE id=? AND owner_id=? AND (check_started_at IS NULL OR check_started_at<?)",[$sub['name'],$sub['type'],seal($sub,$key),$hash,$id,$user['id'],time()-60]);
        if(!$changed->rowCount())reject('Așteaptă finalizarea verificării înainte de editare.',409);reply(['ok'=>true]);
    }
    if ($route === 'line/check' && $method === 'POST') {
        limit_requests($db,'server-check:'.$user['id'],100,3600);
        $id=bounded($body['id']??'',64);
        $line=query($db,'SELECT * FROM lines WHERE id=? AND owner_id=?',[$id,$user['id']])->fetch();
        if(!$line)reject('Linie necunoscută.',404);
        $lock=query($db,"UPDATE lines SET health_status='checking',check_started_at=? WHERE id=? AND owner_id=? AND (check_started_at IS NULL OR check_started_at<?)",[time(),$id,$user['id'],time()-60]);
        if(!$lock->rowCount())reject('Verificarea este deja în curs.',409);
        session_write_close();
        $health=line_health(unseal($line['source_cipher'],$key));
        query($db,'UPDATE lines SET health_status=?,health_reason=?,health_checked_at=?,health_expires_at=?,health_channel_count=?,check_started_at=NULL WHERE id=? AND owner_id=?',[$health['status'],$health['reason']??null,time(),$health['expiresAt'],$health['channelCount'],$id,$user['id']]);
        reply(['health'=>$health]);
    }
    if ($route === 'line/remove' && $method === 'POST') {
        $id=bounded($body['id']??'',64);
        $line=query($db,'SELECT id FROM lines WHERE id=? AND owner_id=?',[$id,$user['id']])->fetch();
        if(!$line)reject('Linie necunoscută.',404);
        $db->exec('BEGIN IMMEDIATE');
        query($db,"UPDATE commands SET status='cancelled',cipher=NULL WHERE line_id=? AND status='pending' AND action='add' AND device_id IN (SELECT id FROM devices WHERE owner_id=?)",[$id,$user['id']]);
        query($db,"UPDATE commands SET line_id='' WHERE line_id=? AND device_id IN (SELECT id FROM devices WHERE owner_id=?)",[$id,$user['id']]);
        query($db,'DELETE FROM lines WHERE id=? AND owner_id=?',[$id,$user['id']]);
        $db->exec('COMMIT');reply(['ok'=>true]);
    }
    $deviceId = $method === 'GET' ? ($_GET['deviceId'] ?? '') : ($body['deviceId'] ?? '');
    if (!is_string($deviceId) || !preg_match('/^[a-f0-9]{32}$/D', $deviceId)) reject('Dispozitiv necunoscut.', 404);
    $device = query($db, 'SELECT id FROM devices WHERE id=? AND owner_id=?', [$deviceId, $user['id']])->fetch();
    if (!$device) reject('Dispozitiv necunoscut.', 404);
    if ($route === 'commands' && $method === 'GET') {
        reply(['commands' => query($db, "SELECT id,name,kind,status,created_at AS createdAt,applied_at AS appliedAt,health_status AS healthStatus,health_checked_at AS healthCheckedAt,health_expires_at AS healthExpiresAt,health_channel_count AS healthChannelCount FROM commands WHERE device_id=? AND action='add' AND status NOT IN ('delete_pending','deleted') ORDER BY created_at DESC,id DESC LIMIT 100", [$deviceId])->fetchAll(),
            'pendingDeletions' => query($db, "SELECT COUNT(*) FROM commands WHERE device_id=? AND action='add' AND status='delete_pending'", [$deviceId])->fetchColumn()]);
    }
    if ($route === 'queue' && $method === 'POST') {
        limit_requests($db, 'queue:' . $user['id'], 100, 3600);
        if (query($db, "SELECT COUNT(*) FROM commands WHERE device_id=? AND action='add' AND status='pending'", [$deviceId])->fetchColumn() >= 100) reject('Există deja 100 de abonamente în așteptare.');
        if (!is_array($body['subscription'] ?? null)) reject('Abonament invalid.');
        $sub = subscription($body['subscription']); $id = token(16);
        $lineId=save_line($db,(int)$user['id'],$sub,$key);
        query($db, 'INSERT INTO commands(id,device_id,name,kind,cipher,status,created_at,line_id,delivery_hash) VALUES(?,?,?,?,?,?,?,?,?)', [$id, $deviceId, $sub['name'], $sub['type'], seal($sub, $key), 'pending', time(),$lineId,hash_hmac('sha256',json_encode($sub,JSON_THROW_ON_ERROR),$key)]);
        reply(['id' => $id], 201);
    }
    if($route==='line/send'&&$method==='POST'){
        limit_requests($db,'queue:'.$user['id'],100,3600);
        $lineId=bounded($body['id']??'',64);$line=query($db,'SELECT * FROM lines WHERE id=? AND owner_id=?',[$lineId,$user['id']])->fetch();if(!$line)reject('Linie necunoscută.',404);
        $sub=unseal($line['source_cipher'],$key);$sub['isDefault']=($body['isDefault']??false)===true;$hash=hash_hmac('sha256',json_encode($sub,JSON_THROW_ON_ERROR),$key);
        $db->exec('BEGIN IMMEDIATE');
        $old=query($db,"SELECT id,delivery_hash,status FROM commands WHERE device_id=? AND line_id=? AND action='add' AND status IN ('pending','applied','failed','delete_failed')",[$deviceId,$lineId])->fetchAll();
        foreach($old as $item)if($item['delivery_hash']===$hash&&in_array($item['status'],['pending','applied'],true)){$db->exec('COMMIT');reply(['id'=>$item['id'],'alreadySent'=>true]);}
        if($old){$protocol=query($db,'SELECT protocol FROM devices WHERE id=?',[$deviceId])->fetchColumn();if((int)$protocol<2){$db->exec('ROLLBACK');reject('Retrimiterea unei linii modificate necesită Windows/Linux 2.2.1 sau Android 1.3.1.',409);}foreach($old as $item)queue_removal($db,$deviceId,$item['id']);}
        if(query($db,"SELECT COUNT(*) FROM commands WHERE device_id=? AND action='add' AND status='pending'",[$deviceId])->fetchColumn()>=100){$db->exec('ROLLBACK');reject('Există deja 100 de abonamente în așteptare.');}
        $id=token(16);query($db,'INSERT INTO commands(id,device_id,name,kind,cipher,status,created_at,line_id,delivery_hash) VALUES(?,?,?,?,?,?,?,?,?)',[$id,$deviceId,$sub['name'],$sub['type'],seal($sub,$key),'pending',time(),$lineId,$hash]);
        $db->exec('COMMIT');reply(['id'=>$id,'alreadySent'=>false],201);
    }
    if ($route === 'cancel' && $method === 'POST') {
        query($db, "UPDATE commands SET status='cancelled',cipher=NULL WHERE id=? AND device_id=? AND status='pending'", [bounded($body['id'] ?? '', 64), $deviceId]); reply(['ok' => true]);
    }
    if (in_array($route, ['check-subscription','check-all'], true) && $method === 'POST') {
        $id = bounded($body['id'] ?? '', 64);
        $db->exec('BEGIN IMMEDIATE');
        $sql = "SELECT id,name,kind FROM commands WHERE device_id=? AND action='add' AND status NOT IN ('delete_pending','deleted')";
        $targets = $route === 'check-all' ? query($db, $sql . ' ORDER BY created_at DESC LIMIT 100', [$deviceId])->fetchAll()
            : query($db, $sql . ' AND id=?', [$deviceId,$id])->fetchAll();
        if ($route !== 'check-all' && !$targets) { $db->exec('ROLLBACK'); reject('Abonament necunoscut sau în curs de ștergere.', 404); }
        $queued = 0;
        foreach ($targets as $target) {
            $pending = query($db, "SELECT id FROM commands WHERE device_id=? AND action='check' AND target_id=? AND status='pending'", [$deviceId,$target['id']])->fetch();
            if ($pending) continue;
            limit_requests($db, 'checks:' . $user['id'], 100, 3600);
            query($db, "INSERT INTO commands(id,device_id,name,kind,status,created_at,action,target_id) VALUES(?,?,?,?,?,?,?,?)", [token(16),$deviceId,$target['name'],$target['kind'],'pending',time(),'check',$target['id']]);
            query($db, "UPDATE commands SET health_status='pending' WHERE id=?", [$target['id']]);
            $queued++;
        }
        $db->exec('COMMIT'); reply(['queued' => $queued]);
    }
    if ($route === 'delete-subscription' && $method === 'POST') {
        limit_requests($db, 'delete:' . $user['id'], 100, 3600);
        $id = bounded($body['id'] ?? '', 64);
        $db->exec('BEGIN IMMEDIATE');
        if(!queue_removal($db,$deviceId,$id)){$db->exec('ROLLBACK');reject('Abonament necunoscut.',404);}
        $db->exec('COMMIT'); reply(['ok' => true]);
    }
    if ($route === 'forget' && $method === 'POST') {
        $id = bounded($body['id'] ?? '', 64);
        $db->exec('BEGIN IMMEDIATE');
        $target = query($db, "SELECT status FROM commands WHERE id=? AND device_id=? AND action='add'", [$id, $deviceId])->fetch();
        if (!$target || $target['status'] !== 'deleted') { $db->exec('ROLLBACK'); reject('Istoricul poate fi eliminat după confirmarea ștergerii de către dispozitiv.', 409); }
        query($db, 'DELETE FROM commands WHERE device_id=? AND (id=? OR target_id=?)', [$deviceId, $id, $id]);
        $db->exec('COMMIT'); reply(['ok' => true]);
    }
    if ($route === 'revoke' && $method === 'POST') {
        query($db, 'DELETE FROM devices WHERE id=? AND owner_id=?', [$deviceId, $user['id']]); reply(['ok' => true]);
    }
    reject('Rută necunoscută.', 404);
} catch (JsonException $error) { reject('JSON invalid.'); }
catch (Throwable $error) {
    // Exception messages, SQL arguments and stack traces can contain subscription credentials.
    error_log('TuxPlayerX portal: internal request failure (' . get_class($error) . ').');
    reject('Portalul nu poate procesa cererea acum. Verifică instalarea sau încearcă mai târziu.', 503);
}

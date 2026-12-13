<?php
declare(strict_types=1);
if (PHP_SAPI !== 'cli') { http_response_code(404); exit; }
ini_set('display_errors', '0');
umask(0077);

function install_error(string $message): never { fwrite(STDERR, $message . PHP_EOL); exit(1); }
function beneath(string $path, string $parent): bool {
    $clean = static fn(string $value): string => rtrim(str_replace('\\', '/', $value), '/');
    return $clean($path) === $clean($parent) || str_starts_with($clean($path) . '/', $clean($parent) . '/');
}
function copy_public(string $from, string $to): void {
    foreach (new DirectoryIterator($from) as $entry) {
        if ($entry->isDot()) continue;
        if ($entry->isLink()) install_error('Pachetul nu poate conține legături simbolice.');
        $target = $to . '/' . $entry->getFilename();
        if ($entry->isDir()) { if (!is_dir($target) && !mkdir($target, 0755)) install_error('Nu pot crea directorul public.'); copy_public($entry->getPathname(), $target); }
        else { if ($entry->getFilename() === '.htaccess') continue; if (!copy($entry->getPathname(), $target)) install_error('Nu pot copia fișierele publice.'); chmod($target, 0644); }
    }
}

try {
    if (version_compare(PHP_VERSION, '8.1.0', '<') || !extension_loaded('sqlite3') || !extension_loaded('openssl')) install_error('Sunt necesare PHP 8.1+, sqlite3 și openssl.');
    $options = getopt('', ['url:', 'target:', 'data:', 'username:', 'mail-from:', 'upgrade', 'development']);
    $url = rtrim($options['url'] ?? '', '/'); $parts = parse_url($url);
    $dev = isset($options['development']) && $parts && in_array($parts['host'] ?? '', ['localhost', '127.0.0.1'], true);
    if (!$parts || !isset($parts['host']) || (($parts['scheme'] ?? '') !== 'https' && !$dev) || isset($parts['query']) || isset($parts['fragment']) || isset($parts['user'])) install_error('Folosește --url=https://tpx.adymedia.ro');
    $home = getenv('HOME') ?: getenv('USERPROFILE');
    $target = $options['target'] ?? '';
    if ($target === '' && PHP_OS_FAMILY !== 'Windows' && function_exists('shell_exec')) {
        // The cPanel API reads the existing domain configuration; it creates or changes nothing.
        $command = '/usr/local/cpanel/bin/uapi --output=json DomainInfo single_domain_data domain=' . escapeshellarg($parts['host']) . ' 2>/dev/null';
        $info = json_decode(shell_exec($command) ?: '{}', true);
        $target = $info['result']['data']['documentroot'] ?? '';
    }
    if ($target === '') install_error('Nu pot detecta directorul domeniului. Adaugă --target=/calea/documentroot din cPanel.');
    if (!is_dir($target) && !mkdir($target, 0755, true)) install_error('Directorul public nu poate fi creat.');
    $target = realpath($target);
    if (!$target || is_link($target)) install_error('Director public invalid.');
    $data = $options['data'] ?? ($home . '/.tuxplayerx-portals/' . substr(hash('sha256', $url), 0, 16));
    if (!is_dir($data) && !mkdir($data, 0700, true)) install_error('Directorul privat nu poate fi creat.');
    $data = realpath($data);
    if (!$data || beneath($data, $target) || ($home && beneath($data, $home . '/public_html'))) install_error('Directorul datelor trebuie să fie în afara directoarelor publice.');
    chmod($data, 0700);
    $pointer = $target . '/.portal-path.php'; $configPath = $data . '/config.php';
    if (isset($options['upgrade'])) {
        if (!is_file($pointer) || (require $pointer) !== $configPath || !is_file($configPath)) install_error('Actualizarea este permisă doar peste instalarea acestui portal.');
        $config = require $configPath;
        if ($config['baseUrl'] !== $url) install_error('Adresa portalului existent nu corespunde.');
    } else {
        if (is_file($configPath) || is_file($pointer)) install_error('Portalul există deja. Folosește --upgrade pentru actualizare.');
        foreach (new DirectoryIterator(__DIR__ . '/public') as $entry) if (!$entry->isDot() && $entry->getFilename() !== '.htaccess' && file_exists($target . '/' . $entry->getFilename())) install_error('Există deja fișiere cu aceleași nume în directorul public. Nu a fost suprascris site-ul.');
        $config = ['baseUrl' => $url, 'dataDir' => $data, 'encryptionKey' => base64_encode(random_bytes(32)), 'development' => $dev];
    }
    $sessions = $data . '/sessions';
    if(isset($options['mail-from'])){
        if(!filter_var($options['mail-from'],FILTER_VALIDATE_EMAIL))install_error('Adresa --mail-from nu este validă.');
        $config['mailFrom']=$options['mail-from'];
        if(isset($options['upgrade'])){file_put_contents($configPath,"<?php\nreturn ".var_export($config,true).";\n",LOCK_EX);chmod($configPath,0600);}
    }
    if (!is_dir($sessions)) mkdir($sessions, 0700);
    $db = new SQLite3($data . '/portal.sqlite3'); $db->enableExceptions(true); $db->busyTimeout(5000);
    $db->exec(file_get_contents(__DIR__ . '/private/schema.sql'));
    require_once __DIR__ . '/private/migrations.php';
    portal_migrate($db, $data);
    $password = null;
    if (!isset($options['upgrade'])) {
        $username = $options['username'] ?? 'admin';
        if (!preg_match('/^[a-zA-Z0-9._-]{3,64}$/D', $username)) install_error('Numele utilizatorului trebuie să aibă 3–64 de litere/cifre sau caractere ._-');
        $password = getenv('TUX_PORTAL_INITIAL_PASSWORD') ?: bin2hex(random_bytes(12));
        if (strlen($password) < 12 || strlen($password) > 72) install_error('Parola inițială trebuie să aibă 12–72 de octeți.');
        $stmt = $db->prepare("INSERT INTO users(username,password_hash,role,created_at) VALUES(?,?,'admin'," . time() . ")");
        $stmt->bindValue(1, $username, SQLITE3_TEXT); $stmt->bindValue(2, password_hash($password, PASSWORD_DEFAULT), SQLITE3_TEXT); $stmt->execute();
        $file = fopen($configPath, 'x'); if (!$file) install_error('Nu pot crea configurația privată.');
        fwrite($file, "<?php\nreturn " . var_export($config, true) . ";\n"); fclose($file); chmod($configPath, 0600);
    }
    $db->close();
    foreach (['portal.sqlite3', 'portal.sqlite3-wal', 'portal.sqlite3-shm'] as $name) if (is_file($data . '/' . $name)) chmod($data . '/' . $name, 0600);
    copy_public(__DIR__ . '/public', $target);
    $rulesPath = $target . '/.htaccess';
    $existing = is_file($rulesPath) ? file_get_contents($rulesPath) : '';
    $existing = preg_replace('/\n?# BEGIN TuxPlayerX Portal\n.*?# END TuxPlayerX Portal\n?/s', '', $existing);
    file_put_contents($rulesPath, $existing . "\n# BEGIN TuxPlayerX Portal\n" . file_get_contents(__DIR__ . '/public/.htaccess') . "\n# END TuxPlayerX Portal\n");
    chmod($rulesPath, 0644);
    file_put_contents($pointer, "<?php\nreturn " . var_export($configPath, true) . ";\n"); chmod($pointer, 0644);
    echo "Portal instalat: {$url}\n";
    if ($password !== null) echo "Utilizator: {$username}\nParolă inițială: {$password}\nPăstrează parola în siguranță și schimb-o după autentificare.\n";
    echo "Date private: {$data}\nBaza de date și cheia trebuie păstrate împreună în copiile de siguranță.\n";
} catch (Throwable $error) { install_error('Instalarea nu a reușit (' . get_class($error) . '). Verifică extensiile și permisiunile directoarelor.'); }

<?php
declare(strict_types=1);

/** Preserve existing users, device keys and deliveries when adding deletion support. */
function portal_migrate(SQLite3 $db, string $dataDir): void {
    $version=(int)$db->querySingle('PRAGMA user_version');
    if ($version >= 9) return;
    if($version<5 && (int)$db->querySingle('SELECT COUNT(*) FROM users')>0 && !is_file($dataDir.'/portal-before-accounts.sqlite3')){
        $backupPath=$dataDir.'/portal-before-accounts.sqlite3';$temporary=$backupPath.'.'.bin2hex(random_bytes(6)).'.tmp';$backup=new SQLite3($temporary);
        if(!$db->backup($backup)){$backup->close();unlink($temporary);throw new RuntimeException('Account migration backup failed');}
        $backup->close();chmod($temporary,0600);if(!rename($temporary,$backupPath))throw new RuntimeException('Account migration backup could not be preserved');
    }
    $columns = [];
    $result = $db->query('PRAGMA table_info(commands)');
    while ($row = $result->fetchArray(SQLITE3_ASSOC)) $columns[] = $row['name'];
    if (!in_array('action', $columns, true)) {
        $backupPath = $dataDir . '/portal-before-deletion.sqlite3';
        if (!is_file($backupPath)) {
            $temporary = $backupPath . '.' . bin2hex(random_bytes(6)) . '.tmp';
            $backup = new SQLite3($temporary);
            if (!$db->backup($backup)) { $backup->close(); unlink($temporary); throw new RuntimeException('Could not back up portal before migration'); }
            $backup->close(); chmod($temporary, 0600);
            if (!rename($temporary, $backupPath)) throw new RuntimeException('Could not preserve portal migration backup');
        }
    }
    $db->exec('BEGIN IMMEDIATE');
    try {
        foreach (['users'=>['role'=>"TEXT NOT NULL DEFAULT 'user'",'status'=>"TEXT NOT NULL DEFAULT 'active'",'email'=>'TEXT','email_verified'=>'INTEGER NOT NULL DEFAULT 0','suspended_until'=>'INTEGER','created_at'=>'INTEGER NOT NULL DEFAULT 0'], 'devices' => ['protocol' => 'INTEGER NOT NULL DEFAULT 1'], 'commands' => ['action' => "TEXT NOT NULL DEFAULT 'add'", 'target_id' => 'TEXT', 'health_status' => 'TEXT', 'health_checked_at' => 'INTEGER', 'health_expires_at' => 'TEXT', 'health_channel_count' => 'INTEGER', 'line_id' => 'TEXT', 'delivery_hash'=>'TEXT']] as $table => $fields) {
            $columns = []; $result = $db->query('PRAGMA table_info(' . $table . ')');
            while ($row = $result->fetchArray(SQLITE3_ASSOC)) $columns[] = $row['name'];
            foreach ($fields as $name => $type) if (!in_array($name, $columns, true)) $db->exec("ALTER TABLE {$table} ADD COLUMN {$name} {$type}");
        }
        $db->exec("CREATE UNIQUE INDEX IF NOT EXISTS command_deletion ON commands(device_id,target_id) WHERE action='delete'");
        $db->exec('CREATE TABLE IF NOT EXISTS lines(id TEXT PRIMARY KEY,owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,name TEXT NOT NULL,kind TEXT NOT NULL,source_cipher TEXT NOT NULL,source_hash TEXT NOT NULL,created_at INTEGER NOT NULL,health_status TEXT,health_checked_at INTEGER,health_expires_at TEXT,health_channel_count INTEGER,check_started_at INTEGER,UNIQUE(owner_id,source_hash))');
        // Only the original installation owner becomes admin. New users always default to user.
        if($version<5)$db->exec("UPDATE users SET role='admin' WHERE id=(SELECT MIN(id) FROM users)");
        $db->exec('CREATE UNIQUE INDEX IF NOT EXISTS unique_account_name ON users(lower(username))');
        $db->exec('CREATE UNIQUE INDEX IF NOT EXISTS unique_account_email ON users(lower(email)) WHERE email IS NOT NULL');
        $db->exec('CREATE TABLE IF NOT EXISTS account_tokens(token_hash TEXT PRIMARY KEY,user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,purpose TEXT NOT NULL,expires_at INTEGER NOT NULL)');
        $db->exec('CREATE TABLE IF NOT EXISTS admin_events(id INTEGER PRIMARY KEY,actor_id INTEGER, target_id INTEGER,action TEXT NOT NULL,created_at INTEGER NOT NULL)');
        $columns=[];$result=$db->query('PRAGMA table_info(lines)');while($row=$result->fetchArray(SQLITE3_ASSOC))$columns[]=$row['name'];
        if(!in_array('health_reason',$columns,true))$db->exec('ALTER TABLE lines ADD COLUMN health_reason TEXT');
        $db->exec('CREATE TABLE IF NOT EXISTS watchlists(line_id TEXT PRIMARY KEY REFERENCES lines(id) ON DELETE CASCADE,revision INTEGER NOT NULL,cipher TEXT NOT NULL)');
        $db->exec('CREATE TABLE IF NOT EXISTS viewing_progress(line_id TEXT PRIMARY KEY REFERENCES lines(id) ON DELETE CASCADE,revision INTEGER NOT NULL,cipher TEXT NOT NULL)');
        $db->exec('CREATE TABLE IF NOT EXISTS watched_accounts(owner_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,scope TEXT NOT NULL UNIQUE)');
        $db->exec('CREATE TABLE IF NOT EXISTS watched_titles(seq INTEGER PRIMARY KEY AUTOINCREMENT,owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,fingerprint TEXT NOT NULL,cipher TEXT NOT NULL,UNIQUE(owner_id,fingerprint))');
        $db->exec('CREATE INDEX IF NOT EXISTS watched_changes ON watched_titles(owner_id,seq)');
        $db->exec('PRAGMA user_version=9; COMMIT');
    } catch (Throwable $error) { $db->exec('ROLLBACK'); throw $error; }
}

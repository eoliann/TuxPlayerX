<?php
declare(strict_types=1);

/** Preserve existing users, device keys and deliveries when adding deletion support. */
function portal_migrate(SQLite3 $db, string $dataDir): void {
    if ((int) $db->querySingle('PRAGMA user_version') >= 4) return;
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
        foreach (['devices' => ['protocol' => 'INTEGER NOT NULL DEFAULT 1'], 'commands' => ['action' => "TEXT NOT NULL DEFAULT 'add'", 'target_id' => 'TEXT', 'health_status' => 'TEXT', 'health_checked_at' => 'INTEGER', 'health_expires_at' => 'TEXT', 'health_channel_count' => 'INTEGER', 'line_id' => 'TEXT']] as $table => $fields) {
            $columns = []; $result = $db->query('PRAGMA table_info(' . $table . ')');
            while ($row = $result->fetchArray(SQLITE3_ASSOC)) $columns[] = $row['name'];
            foreach ($fields as $name => $type) if (!in_array($name, $columns, true)) $db->exec("ALTER TABLE {$table} ADD COLUMN {$name} {$type}");
        }
        $db->exec("CREATE UNIQUE INDEX IF NOT EXISTS command_deletion ON commands(device_id,target_id) WHERE action='delete'");
        $db->exec('CREATE TABLE IF NOT EXISTS lines(id TEXT PRIMARY KEY,owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,name TEXT NOT NULL,kind TEXT NOT NULL,source_cipher TEXT NOT NULL,source_hash TEXT NOT NULL,created_at INTEGER NOT NULL,health_status TEXT,health_checked_at INTEGER,health_expires_at TEXT,health_channel_count INTEGER,check_started_at INTEGER,UNIQUE(owner_id,source_hash))');
        $db->exec('PRAGMA user_version=4; COMMIT');
    } catch (Throwable $error) { $db->exec('ROLLBACK'); throw $error; }
}

PRAGMA journal_mode=WAL;
PRAGMA foreign_keys=ON;
CREATE TABLE IF NOT EXISTS users(id INTEGER PRIMARY KEY, username TEXT UNIQUE NOT NULL, password_hash TEXT NOT NULL, session_version INTEGER NOT NULL DEFAULT 0,role TEXT NOT NULL DEFAULT 'user',status TEXT NOT NULL DEFAULT 'active',email TEXT,email_verified INTEGER NOT NULL DEFAULT 0,suspended_until INTEGER,created_at INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS devices(id TEXT PRIMARY KEY, owner_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
 name TEXT NOT NULL, platform TEXT NOT NULL, key_hash TEXT UNIQUE NOT NULL, pair_hash TEXT UNIQUE,
 expires_at INTEGER NOT NULL, last_seen INTEGER NOT NULL, protocol INTEGER NOT NULL DEFAULT 1);
CREATE TABLE IF NOT EXISTS commands(id TEXT PRIMARY KEY, device_id TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
 name TEXT NOT NULL, kind TEXT NOT NULL, cipher TEXT, status TEXT NOT NULL, created_at INTEGER NOT NULL, applied_at INTEGER,
 action TEXT NOT NULL DEFAULT 'add', target_id TEXT, health_status TEXT, health_checked_at INTEGER,
 health_expires_at TEXT, health_channel_count INTEGER);
CREATE INDEX IF NOT EXISTS pending_commands ON commands(device_id,status,created_at);
CREATE TABLE IF NOT EXISTS limits(bucket_key TEXT NOT NULL,bucket INTEGER NOT NULL,hits INTEGER NOT NULL,expires_at INTEGER NOT NULL,PRIMARY KEY(bucket_key,bucket));
CREATE TABLE IF NOT EXISTS lines(id TEXT PRIMARY KEY,owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,name TEXT NOT NULL,kind TEXT NOT NULL,source_cipher TEXT NOT NULL,source_hash TEXT NOT NULL,created_at INTEGER NOT NULL,health_status TEXT,health_checked_at INTEGER,health_expires_at TEXT,health_channel_count INTEGER,check_started_at INTEGER,UNIQUE(owner_id,source_hash));

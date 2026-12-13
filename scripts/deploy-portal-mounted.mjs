// Deploy a NEW portal through an explicitly supplied mounted cPanel home directory.
// It refuses to overwrite an existing portal or site. Account credentials are written
// only to the caller's private local output directory, never to stdout or Git.
import { randomBytes } from 'node:crypto';
import { mkdir, readFile, writeFile, access, realpath, readdir } from 'node:fs/promises';
import { resolve, dirname, relative, join, isAbsolute, sep } from 'node:path';
import { spawnSync } from 'node:child_process';
const [publicArg, privateArg, outputArg, portalUrl] = process.argv.slice(2);
if (!publicArg || !privateArg || !outputArg || !portalUrl) throw new Error('Provide public-directory private-directory local-output-directory https-url');
const base = new URL(portalUrl);
if (base.protocol !== 'https:' || base.username || base.password || base.search || base.hash) throw new Error('An HTTPS portal URL is required');
const publicDir = await realpath(resolve(publicArg));
// Async realpath resolves a mapped WebDAV drive to UNC. Resolve BOTH targets
// through the same mounted home, rather than comparing UNC with a drive letter.
const privateRelative = relative(dirname(resolve(publicArg)), resolve(privateArg));
if (privateRelative === '' || privateRelative === '..' || privateRelative.startsWith('..' + sep) || isAbsolute(privateRelative)) throw new Error('Private directory must be under the mounted cPanel home');
const privateDir = join(dirname(publicDir), privateRelative);
const within = (child, parent) => { const part = relative(parent, child); return part === '' || (!part.startsWith('..' + sep) && part !== '..' && !isAbsolute(part)); };
if (within(privateDir, publicDir) || within(privateDir, join(dirname(publicDir), 'public_html'))) throw new Error('Private data must be outside web roots');
const exists = async path => { try { await access(path); return true; } catch { return false; } };
for (const name of ['index.html', 'api.php', 'migrations.php', 'checker.php', 'accounts.php', 'vendor', '.portal-path.php', 'assets']) if (await exists(join(publicDir, name))) throw new Error('Target already contains website files; no files were overwritten');
const resume = process.argv.includes('--resume');
if (await exists(privateDir) && !resume) throw new Error('Private target already exists; refusing to replace credentials or data');
const output = resolve(outputArg); await mkdir(output, { recursive: true });
const stage = join(output, 'private-stage');
const phpQuote = value => "'" + value.replaceAll('\\', '\\\\').replaceAll("'", "\\'") + "'";
if (resume) {
  const credentials = JSON.parse(await readFile(join(output, 'portal-access.json'), 'utf8'));
  if (credentials.url !== portalUrl) throw new Error('Resume destination does not match local installation record');
  for (const name of ['config.php', 'portal.sqlite3']) {
    const saved = await readFile(join(stage, name)); const remote = await readFile(join(privateDir, name));
    if (!saved.equals(remote)) throw new Error('Existing private files differ from this installation; refusing to resume');
  }
} else {
const password = randomBytes(18).toString('base64url');
const hash = spawnSync(process.env.PHP_BIN || 'php', ['-r', 'echo password_hash(stream_get_contents(STDIN), PASSWORD_DEFAULT);'], { input: password, encoding: 'utf8', windowsHide: true });
if (hash.status !== 0 || !hash.stdout.startsWith('$2')) throw new Error('Could not generate account hash');
await mkdir(stage, { recursive: true });
const dbCode = '$db=new SQLite3(' + phpQuote(join(stage, 'portal.sqlite3')) + ');$db->enableExceptions(true);$db->exec(file_get_contents(' + phpQuote(resolve('portal/server/schema.sql')) + '));$s=$db->prepare("INSERT INTO users(username,password_hash) VALUES(?,?)");$s->bindValue(1,"admin",SQLITE3_TEXT);$s->bindValue(2,stream_get_contents(STDIN),SQLITE3_TEXT);$s->execute();$db->exec("PRAGMA wal_checkpoint(TRUNCATE)");$db->close();';
const db = spawnSync(process.env.PHP_BIN || 'php', ['-r', dbCode], { input: hash.stdout, encoding: 'utf8', windowsHide: true });
if (db.status !== 0) throw new Error('Could not initialize private database');
const key = randomBytes(32).toString('base64');
const config = '<?php\nreturn [\'baseUrl\'=>' + phpQuote(portalUrl.replace(/\/$/, '')) + ", 'dataDir'=>__DIR__, 'encryptionKey'=>" + phpQuote(key) + ", 'development'=>false];\n";
await writeFile(join(stage, 'config.php'), config, { mode: 0o600 });
const oldRules = await exists(join(publicDir, '.htaccess')) ? await readFile(join(publicDir, '.htaccess'), 'utf8') : '';
await writeFile(join(output, 'original-server.htaccess'), oldRules, { mode: 0o600 });
const credentials = { url: portalUrl, username: 'admin', password };
await writeFile(join(output, 'portal-access.json'), JSON.stringify(credentials), { mode: 0o600 });
await writeFile(join(output, 'portal-access.txt'), `TuxPlayerX Device Portal\n${portalUrl}\n\nUtilizator: admin\nParolă inițială: ${password}\n\nSchimbă parola din portal după prima autentificare.\n`, { mode: 0o600 });
// Every target below is either the explicitly authorized new portal or its new private directory.
await mkdir(join(privateDir, 'sessions'), { recursive: true, mode: 0o700 });
for (const name of ['config.php', 'portal.sqlite3']) await writeFile(join(privateDir, name), await readFile(join(stage, name)), { mode: 0o600 });
await writeFile(join(privateDir, '.htaccess'), 'Require all denied\n', { mode: 0o600 });
}
const oldRules = await exists(join(publicDir, '.htaccess')) ? await readFile(join(publicDir, '.htaccess'), 'utf8') : '';
const pointerRelative = relative(dirname(publicDir), join(privateDir, 'config.php')).split(sep).join('/');
if (pointerRelative.startsWith('../') || isAbsolute(pointerRelative)) throw new Error('Private directory must be under the mounted cPanel home');
await writeFile(join(publicDir, '.portal-path.php'), '<?php\nreturn dirname(__DIR__) . ' + phpQuote('/' + pointerRelative) + ';\n');
for (const name of ['src/Exception.php','src/PHPMailer.php','src/SMTP.php','LICENSE']) {
  const destination=join(publicDir,'vendor/phpmailer/phpmailer',name);await mkdir(dirname(destination),{recursive:true});
  await writeFile(destination,await readFile(resolve('portal/vendor/phpmailer/phpmailer',name)));
}
await writeFile(join(publicDir, 'api.php'), await readFile(resolve('portal/server/api.php')));
await writeFile(join(publicDir, 'migrations.php'), await readFile(resolve('portal/server/migrations.php')));
await writeFile(join(publicDir, 'checker.php'), await readFile(resolve('portal/server/checker.php')));
await writeFile(join(publicDir, 'accounts.php'), await readFile(resolve('portal/server/accounts.php')));
const assets = resolve('portal/dist/assets'); await mkdir(join(publicDir, 'assets'));
for (const entry of await readdir(assets, { withFileTypes: true })) {
  if (!entry.isFile()) throw new Error('Unexpected non-file asset');
  await writeFile(join(publicDir, 'assets', entry.name), await readFile(join(assets, entry.name)));
}
const rules = await readFile(resolve('portal/server/.htaccess'), 'utf8');
await writeFile(join(publicDir, '.htaccess'), oldRules + '\n# BEGIN TuxPlayerX Portal\n' + rules + '\n# END TuxPlayerX Portal\n');
await writeFile(join(publicDir, 'index.html'), await readFile(resolve('portal/dist/index.html')));
console.log('Portal deployed. Private account details saved to the local output directory; credentials were not printed.');

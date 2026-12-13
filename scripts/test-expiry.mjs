import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

if (!process.argv.includes('--timezone-worker')) {
  for (const timezone of ['UTC', 'Europe/Bucharest', 'America/New_York']) {
    execFileSync(process.execPath, [fileURLToPath(import.meta.url), '--timezone-worker'], { env: { ...process.env, TZ: timezone }, stdio: 'inherit' });
  }
} else {
  const source = await readFile(new URL('../src/core/expiry.ts', import.meta.url), 'utf8');
  const { outputText } = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2021, module: ts.ModuleKind.ESNext } });
  const { daysUntilExpiry, formatExpiry } = await import(`data:text/javascript;base64,${Buffer.from(outputText).toString('base64')}`);
  const now = new Date(2026, 11, 13, 23, 30);
  for (const raw of [undefined, null, '', 'null', 'Unknown', 'garbage', '0000-00-00 00:00:00', '0000-01-01', '2026-00-01', '2026-01-00', '2026-13-01', '2026-02-29', '2026-02-30', '2026-04-31', '2026-12-13 invalid', '2026-12-13T25:00:00Z', '2026-12-13T00:00:00+24:00']) {
    assert.equal(daysUntilExpiry(raw, now), null, String(raw));
    assert.equal(formatExpiry(raw), 'Unknown', String(raw));
  }
  for (const raw of ['0', '-1', 'Unlimited', ' unlimited ']) {
    assert.equal(daysUntilExpiry(raw, now), null);
    assert.equal(formatExpiry(raw), 'Unlimited');
  }
  assert.equal(daysUntilExpiry('2026-12-12', now), -1);
  assert.equal(daysUntilExpiry('2026-12-13', now), 0);
  assert.equal(daysUntilExpiry('2026-12-14', now), 1);
  assert.equal(daysUntilExpiry('2026-12-20 23:59:59', now), 7);
  assert.equal(formatExpiry('2026-12-20T23:59:59+02:00'), '2026-12-20');
  assert.equal(formatExpiry('2028-02-29'), '2028-02-29');
  assert.equal(formatExpiry('1900-02-29'), 'Unknown');
  assert.equal(formatExpiry('2000-02-29'), '2000-02-29');
  assert.equal(formatExpiry('0099-12-13'), '0099-12-13');
  assert.equal(daysUntilExpiry('2026-03-30', new Date(2026, 2, 28, 12)), 2);
  assert.equal(daysUntilExpiry('2026-10-26', new Date(2026, 9, 24, 12)), 2);
  assert.equal(daysUntilExpiry('2026-12-13', new Date(NaN)), null);
  console.log(`Expiry checks passed (${process.env.TZ}): zero/cached dates, real expiry, unlimited, leap years and DST.`);
}

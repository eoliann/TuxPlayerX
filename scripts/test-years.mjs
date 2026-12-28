import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';

const code = await readFile(new URL('../src/core/vodYears.ts', import.meta.url), 'utf8');
const { outputText } = ts.transpileModule(code, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } });
const { vodYear, matchesYear, yearOptions } = await import('data:text/javascript;base64,' + Buffer.from(outputText).toString('base64'));
const year = (name, provided) => vodYear({ name, year: provided }, 2026);

assert.equal(year('Film', '1994'), 1994);
assert.equal(year('Film (2001)', '2003-05-01'), 2003, 'provider year wins');
assert.equal(year('Film (2001) [4K]', '0'), 2001);
assert.equal(year('Film [1999]', 'N/A'), 1999);
assert.equal(year('Film - 2019', null), 2019);
assert.equal(year('1917'), null, 'a title that is only a number is not a year');
assert.equal(year('1917 (2019)'), 2019);
assert.equal(year('Blade Runner 2049'), null, 'future years are part of the title');
assert.equal(year('2001: A Space Odyssey'), null);
assert.equal(year('Film 1080p'), null);

assert(matchesYear(null, '') && matchesYear(1994, '') && matchesYear(1994, '1994') && matchesYear(1990, '1990s') && matchesYear(1999, '1990s'));
assert(!matchesYear(2000, '1990s') && !matchesYear(null, '1990s') && !matchesYear(1994, 'unknown') && matchesYear(null, 'unknown'));

const full = yearOptions([1994, 1999, 1999, 2024, null], false, 2026);
assert.deepEqual(full.years.map(o => o.label), ['2024 (1)', '1999 (2)', '1994 (1)']);
assert.deepEqual(full.decades, [{ value: '2020s', label: '2020s (1)' }, { value: '1990s', label: '1990s (3)' }]);
assert.equal(full.unknown, 'Unknown year (1)');
assert.equal(yearOptions([2024], false, 2026).unknown, '');
const partial = yearOptions([1932], true, 2026);
assert.equal(partial.years[0].label, '2026');
assert.equal(partial.years.at(-1).value, '1932');
assert.equal(partial.years.length, 78);
console.log('Release year detection, filtering and options passed.');

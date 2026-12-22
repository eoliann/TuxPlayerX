import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';

const source = await readFile(new URL('../src/core/subtitles.ts', import.meta.url), 'utf8');
const { outputText } = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2021, module: ts.ModuleKind.ESNext } });
const { subtitleDefaults, rankSubtitles, parseSrt, srtToVtt, decodeSrt, MAX_SUBTITLE_BYTES } = await import(`data:text/javascript;base64,${Buffer.from(outputText).toString('base64')}`);
assert.deepEqual(subtitleDefaults({query:'RO | Dune.Part.Two.2024.1080p.WEB-DL'}), {query:'Dune Part Two', year:'2024', season:undefined, episode:undefined});
assert.equal(subtitleDefaults({query:'1917 (2019)'}).query, '1917');
assert.equal(subtitleDefaults({query:'Show S02E03 Title', episode:4}).episode, 4);
assert.equal(subtitleDefaults({query:'Show S02E03 Title'}).season, 2);
assert.equal(subtitleDefaults({query:'Show 2x03'}).episode, 3);
assert.equal(subtitleDefaults({query:'tt1234567'}).query, 'tt1234567');
const results = [ {fileId:1, release:'Dune 1984', name:''}, {fileId:'subsro:1',release:'Dune 2021',name:''} ];
assert.deepEqual(rankSubtitles([...results, results[0]],'Dune','2021'),[results[1],results[0]]);
const sample = '\uFEFF1\r\n00:00:01,250 --> 00:00:03,500\r\n<b>Bună seara!</b>\r\nLinia a doua.\r\n\r\n2\r\n00:01:00,000 --> 00:01:02,000\r\nȘtiință și țară.';
assert.deepEqual(parseSrt(sample), [
  { start: 1.25, end: 3.5, text: 'Bună seara!\nLinia a doua.' },
  { start: 60, end: 62, text: 'Știință și țară.' },
]);
assert.match(srtToVtt(sample, 2), /00:00:03.250 --> 00:00:05.500/);
assert.match(srtToVtt(sample, -2), /00:00:00.000 --> 00:00:01.500/);
assert.equal(srtToVtt(sample, -100), 'WEBVTT\n\n');
assert.throws(() => parseSrt('not a subtitle'), /No valid/);
assert.throws(() => parseSrt('1\n00:99:00,000 --> 00:99:01,000\nx'), /No valid/);
assert.throws(() => parseSrt('1\n00:00:03,000 --> 00:00:01,000\nx'), /No valid/);
assert.throws(() => parseSrt('x'.repeat(MAX_SUBTITLE_BYTES + 1)), /4 MB/);
assert.throws(() => parseSrt(sample + '\0'), /4 MB/);
assert.match(srtToVtt('1\n00:00:01,000 --> 00:00:02,000\n<script>alert(1)</script> & text'), /alert\(1\) &amp; text/);
const utf8 = new TextEncoder().encode(sample);
assert.equal(decodeSrt(utf8.buffer), sample.slice(1));
assert.equal(decodeSrt(new Uint8Array([0x42, 0x75, 0x6e, 0xe3]).buffer), 'Bună');
assert.equal(decodeSrt(new Uint8Array([0xff, 0xfe, 0x18, 0x02]).buffer), 'Ș');
console.log('Subtitle tests passed: timing, offsets, Romanian encodings, malformed input, size limits and markup.');

import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanText, decodeBytes, isAdText, parseCues, parseTimestamp, profile, toVtt, vietnameseRatio } from '../src/subtitle.js';

const SRT = `1
00:00:01,000 --> 00:00:02,500
<font color="#ff0000">Xin chào</font> {\\an8}anh

2
00:00:03,000 --> 00:00:04,000
<i>Đi thôi.</i>
3
00:00:05,000 --> 00:00:06,000
Quảng cáo: liên hệ www.example.com
`;

test('parses SRT incl. missing blank line, strips styling but keeps italics', () => {
  const cues = parseCues(SRT);
  assert.equal(cues.length, 3);
  assert.deepEqual(cues[0], { s: 1000, e: 2500, t: 'Xin chào anh' });
  assert.equal(cues[1].t, '<i>Đi thôi.</i>');
});

test('parses WebVTT short timestamps', () => {
  const cues = parseCues('WEBVTT\n\n01:02.500 --> 01:04.000\nMột\n');
  assert.deepEqual(cues, [{ s: 62500, e: 64000, t: 'Một' }]);
  assert.equal(parseTimestamp('garbage'), null);
});

test('decodes UTF-8 with BOM and falls back for legacy bytes', () => {
  const bom = new Uint8Array([0xef, 0xbb, 0xbf, ...new TextEncoder().encode('Tiếng Việt')]);
  assert.equal(decodeBytes(bom), 'Tiếng Việt');
  const latin = new Uint8Array([0x63, 0x61, 0x66, 0xe9]); // invalid UTF-8
  assert.ok(decodeBytes(latin).startsWith('caf'));
});

test('ad/watermark cues are detected and removed from output; shift applied', () => {
  const cues = parseCues(SRT);
  assert.ok(isAdText(cues[2].t));
  const vtt = toVtt(cues, 1500);
  assert.ok(vtt.startsWith('WEBVTT\n'));
  assert.ok(vtt.includes('00:00:02.500 --> 00:00:04.000'));
  assert.ok(!vtt.includes('Quảng cáo'));
  assert.equal(toVtt(cues, -10000).split('-->').length - 1, 0, 'cues shifted before 0 are dropped');
});

test('vietnamese detection and profile', () => {
  const vi = parseCues(SRT);
  assert.ok(vietnameseRatio(vi) > 0.1);
  assert.equal(vietnameseRatio([{ t: 'Hello there, how are you' }]), 0);
  const p = profile(vi);
  assert.equal(p.n, 2);
  assert.deepEqual(p.starts, [1000, 3000]);
  assert.equal(cleanText('a\n\n  b '), 'a\nb');
});

test('WebVTT NOTE/STYLE blocks are comments, even when they contain a timing line (OS PRO Dune)', () => {
  const vtt = 'WEBVTT\n\nNOTE \uFEFF1\nNOTE 00:00:05.800 --> 00:00:10.800\nNOTE GIẤC MƠ\n\nSTYLE\n::cue { color: red }\n\n2\n00:00:18.000 --> 00:00:28.900\nBiên dịch\n\n3\n00:00:41.918 --> 00:00:44.086\n\n\n4\n00:00:50.307 --> 00:00:52.000\nMột\n';
  const cues = parseCues(vtt);
  assert.deepEqual(cues.map((c) => c.t), ['Biên dịch', 'Một']);
  assert.ok(!toVtt(cues, 0).includes('NOTE'));
});

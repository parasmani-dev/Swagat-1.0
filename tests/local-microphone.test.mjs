import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createContext, runInContext } from 'node:vm';

const page = readFileSync(new URL('../apps/phone-agent/local_voice.html', import.meta.url), 'utf8');
const script = page.match(/<script>([\s\S]*?)<\/script>/)[1];

test('the local microphone ignores steady noise and ends a turn over background noise', () => {
  const sent = [];
  const browser = createContext({
    document: { querySelector: () => ({}) },
    window: { addEventListener() {} },
    socket: { readyState: 1, send: audio => sent.push(audio) },
  });
  runInContext(script, browser);
  runInContext(`
    context = { sampleRate: 16000 };
    ws = socket;
    started = true;
    function frame(level) { receiveSamples(new Float32Array(320).fill(level)); }
    for (let i = 0; i < 120; i++) frame(.015);
  `, browser);
  assert.equal(runInContext('speaking', browser), false);
  assert.equal(sent.length, 0);
  runInContext(`
    for (let i = 0; i < 30; i++) frame(i % 2 ? .04 : .08);
  `, browser);
  assert.equal(runInContext('speaking', browser), true);
  runInContext(`
    for (let i = 0; i < 130; i++) frame(i % 18 === 0 ? .08 : .015);
  `, browser);
  assert.equal(sent.length, 1);
  assert.equal(runInContext('speaking', browser), false);
  runInContext(`
    busy = false;
    for (let i = 0; i < 30; i++) frame(i % 3 ? .025 : .033);
  `, browser);
  assert.equal(runInContext('speaking', browser), true);
  runInContext(`
    for (let i = 0; i < 95; i++) frame(.015);
  `, browser);
  assert.equal(sent.length, 1, 'a 1.9-second pause stays within the same turn');
  runInContext(`
    for (let i = 0; i < 30; i++) frame(i % 3 ? .025 : .033);
    for (let i = 0; i < 120; i++) frame(.015);
  `, browser);
  assert.equal(sent.length, 2, 'the resumed quiet speech is submitted once');
});

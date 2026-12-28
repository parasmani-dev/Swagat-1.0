import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createContext, runInContext } from 'node:vm';

const script = readFileSync(new URL('../apps/phone-agent/local_voice_client.js', import.meta.url), 'utf8');

function harness() {
  const sent = [];
  const browser = createContext({
    document: { querySelector: selector => selector === '#mute' ? null : ({}) }, window: { addEventListener() {} },
    socket: { readyState: 1, send: value => sent.push(value), close() {} },
    atob, performance, setTimeout: () => 1, clearTimeout() {}, navigator: {mediaDevices: {getUserMedia: async () => ({
      getTracks: () => [], getAudioTracks: () => []
    })}},
    WebSocket: function () { return browser.socket; },
    location: {host:'localhost'},
    AudioContext: class {
      sampleRate = 16000;
      currentTime = 0;
      async resume() {}
      close() {}
      createMediaStreamSource() { return {connect(){}}; }
      createGain() { return {gain:{},connect(){}}; }
      createScriptProcessor() { return {connect(){},disconnect(){}}; }
      createBuffer() { return {duration:.25,getChannelData: () => new Float32Array(1)}; }
      createBufferSource() { return {connect(){},start(time){this.startTime=time;},disconnect(){},stop(){}}; }
    }
  });
  const run = code => runInContext(code, browser);
  run(script);
  run(`
    function frames(n, speech=false) {
      for(let i=0;i<n;i++) receiveSamples(new Float32Array(320).fill(speech ? i%2 ? .05 : .08 : .003));
    }
    function respond(state) {
      ws.onmessage({data:JSON.stringify({type:'reply',state,text:'test',audio:'AAA=',generation:1})});
    }
  `);
  return {run,sent};
}

test('normal turns end after 340 ms, short replies after 500 ms and IDs allow pauses', async () => {
  for (const [state, voiced, pause] of [['doctor',50,340], ['confirm',10,500], ['id',60,900]]) {
    const {run,sent} = harness();
    await run('start.onclick()');
    run(`ws.onopen(); frames(15); respond('${state}'); playback.onended(); frames(${voiced},true); frames(${pause/20-1})`);
    assert.equal(sent.length, 1); // Only the greeting playback acknowledgement
    run('frames(1); frames(100)');
    assert.equal(sent.length, 2);
    assert.ok(sent[1].byteLength > 0);
  }
});

test('one playback per turn, one interruption and no stale confirmation acknowledgement', async () => {
  const {run,sent} = harness();
  await run('start.onclick()');
  run("ws.onopen(); frames(15); respond('confirm'); const original = playback, ended = playback.onended; respond('confirm')");
  assert.equal(run('original === playback'), true);
  run('frames(12,true); ended(); frames(40)');
  assert.equal(sent.length, 2);
  assert.equal(JSON.parse(sent[0]).type, 'interrupt');
  assert.ok(sent[1].byteLength > 0);
  run('cleanup()');
  assert.equal(run('ws === null && socket.onmessage === null'), true);
});

test('the local microphone ignores steady noise and ends a turn over background noise', () => {
  const sent = [];
  const browser = createContext({
    performance,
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

test('streamed PCM plays sequentially, and confirmation waits for the final sample', async () => {
  const {run,sent} = harness();
  await run('start.onclick()');
  run(`
    ws.onopen(); frames(15);
    function server(message) {ws.onmessage({data:JSON.stringify(message)});}
    server({type:'reply_start',replyId:1,state:'confirm'});
    server({type:'reply_audio',replyId:1,audio:'AAA='});
    server({type:'reply_audio',replyId:1,audio:'AAA='});
    const [first,second] = streamedReply.nodes;
    server({type:'reply_end',replyId:1});
    first.onended();
  `);
  assert.equal(sent.length, 0);
  assert.ok(run('second.startTime >= first.startTime + first.buffer.duration'));
  run('second.onended(); frames(40,true)');
  assert.deepEqual(JSON.parse(sent[0]), {type:'played',replyId:1});
  assert.equal(JSON.parse(sent[1]).type, 'speech_start');
  assert.ok(sent[2].byteLength > 0, 'PCM arrives during the utterance');
  run('frames(40)');
  assert.equal(JSON.parse(sent.at(-1)).type, 'speech_end');
});

test('barge-in discards remaining streamed chunks without acknowledging readback', async () => {
  const {run,sent} = harness();
  await run('start.onclick()');
  run(`
    ws.onopen(); frames(15);
    beginReply({replyId:1,state:'confirm'});
    playChunk({replyId:1,audio:'AAA='});
    frames(12,true);
    playChunk({replyId:1,audio:'AAA='});
    ws.onmessage({data:'{"type":"reply_end","replyId":1}'});
  `);
  assert.equal(run('streamedReply'), null);
  assert.equal(JSON.parse(sent[0]).type, 'interrupt');
  assert.equal(JSON.parse(sent[1]).type, 'speech_start');
});

const assert = require('node:assert/strict');
const { createServer } = require('node:http');
const { readFile } = require('node:fs/promises');
const { once } = require('node:events');
const { chromium, devices } = require('playwright-core');

async function main() {
  const { createWebHandler } = await import('../apps/web/server.mjs');
  const serve = createWebHandler({ patientApiOrigin: null, deployedVoiceOrigin: 'wss://voice.example.test' });
  const source = await readFile('apps/phone-agent/local_voice_client.js');
  const state = { authenticated: true, unavailable: false, starts: 0, ends: 0 };
  const server = createServer((request, response) => {
    const json = (status, payload) => response.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(payload));
    if (request.url === '/calling-config') return json(200, { browser: {
      available: state.authenticated, mode: 'deployed-voice', callerUrl: '/browser-call.html',
      message: state.authenticated ? 'Ready for a browser call.' : 'Sign in to use browser calling.',
    } });
    if (request.url === '/auth/me') return json(state.authenticated ? 200 : 401, { csrfToken: 'fictional-test-csrf' });
    if (request.url === '/browser-voice-client.js') return response.writeHead(200, { 'Content-Type': 'text/javascript' }).end(source);
    if (request.url === '/browser-voice/start') {
      state.starts++;
      return json(state.unavailable ? 503 : 201, { url: 'wss://voice.example.test/conversation?stream=1', ticket: 'x'.repeat(43) });
    }
    if (request.url === '/browser-voice/end') {
      state.ends++;
      return json(200, { ok: true });
    }
    return serve(request, response);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const url = 'http://127.0.0.1:' + server.address().port + '/browser-call.html';
  let browser;
  try {
    browser = await chromium.launch({ executablePath: process.env.SWAGAT_TEST_CHROMIUM || undefined,
      args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] });
    for (const [label, device] of [['desktop', {}], ['mobile viewport', devices['Pixel 7']]]) {
      const page = await browser.newPage(device);
      await page.addInitScript(() => {
        window.micRequests = 0;
        window.micDenied = false;
        const tracks = [];
        let signal;
        const getUserMedia = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
        navigator.mediaDevices.getUserMedia = async options => {
          window.micRequests++;
          if (window.micDenied) throw new DOMException('Denied by fictional caller', 'NotAllowedError');
          const microphone = await getUserMedia(options);
          microphone.getTracks().forEach(track => track.stop());
          const context = new AudioContext();
          await context.resume();
          const destination = context.createMediaStreamDestination();
          const oscillator = context.createOscillator();
          const volume = context.createGain();
          volume.gain.value = 0;
          oscillator.connect(volume).connect(destination);
          oscillator.start();
          const [track] = destination.stream.getAudioTracks();
          const stop = track.stop.bind(track);
          track.stop = () => { stop(); void context.close(); };
          tracks.push(track);
          signal = { context, volume };
          return destination.stream;
        };
        window.sendFictionalAudio = () => {
          const start = signal.context.currentTime + .35;
          for (let step = 0; step < 12; step++) {
            signal.volume.gain.setValueAtTime(step % 2 ? .18 : .08, start + step * .08);
          }
          signal.volume.gain.setValueAtTime(0, start + .96);
        };
        window.micTracks = tracks;
      });
      const sockets = [];
      let played = 0;
      let sentAudio = 0;
      await page.routeWebSocket('wss://voice.example.test/conversation?stream=1', socket => {
        sockets.push(socket);
        socket.onMessage(message => {
          if (typeof message === 'string') {
            const {type} = JSON.parse(message);
            if (type === 'played') played++;
            if (type === 'speech_end') socket.send(JSON.stringify({type: 'ready'}));
          } else {
            sentAudio += message.length;
          }
        });
        socket.send(JSON.stringify({type: 'reply_start', state: 'intent', text: 'Fictional greeting', replyId: 1}));
        socket.send(JSON.stringify({type: 'reply_audio', replyId: 1, audio: Buffer.alloc(1600).toString('base64')}));
        socket.send(JSON.stringify({type: 'reply_end', replyId: 1}));
      });
      const start = page.getByRole('button', { name: 'Start call' });
      const status = (value) => page.locator('#status').filter({ hasText: value }).waitFor({ timeout: 8000 });

      state.authenticated = false;
      await page.goto(url);
      await page.getByText('Sign in to use browser calling.').waitFor();
      assert.equal(await start.isDisabled(), true);
      assert.equal(await page.evaluate(() => window.micRequests), 0);

      state.authenticated = true;
      await page.reload();
      await status('Ready to start');
      const originalStarts = state.starts;
      await page.evaluate(() => { window.micDenied = true; });
      await start.click();
      await status('Microphone permission denied');
      assert.equal(state.starts, originalStarts);

      await page.evaluate(() => { window.micDenied = false; });
      await start.click();
      await status('Listening');
      assert.ok(played > 0);
      await page.evaluate(() => window.sendFictionalAudio());
      await status('Listening to you');
      await status('Listening');
      assert.ok(sentAudio > 0);
      await page.getByRole('button', { name: 'Mute', exact: true }).click();
      assert.equal(await page.evaluate(() => window.micTracks.at(-1).enabled), false);
      await page.getByRole('button', { name: 'Unmute', exact: true }).click();
      assert.equal(await page.evaluate(() => window.micTracks.at(-1).enabled), true);
      await page.getByRole('button', { name: 'End call' }).click();
      await status('Call ended');
      assert.equal(await page.evaluate(() => window.micTracks.at(-1).readyState), 'ended');

      await start.click();
      await status('Listening');
      await sockets.at(-1).close();
      await status('Call disconnected');
      const ended = state.ends;
      await start.click();
      await status('Listening');
      await page.reload();
      await status('Ready to start');
      assert.ok(state.ends > ended);
      state.unavailable = true;
      await start.click();
      await status('Call could not start');
      state.unavailable = false;
      await page.close();
      console.log(label + ' passed: login, permission, PCM upload, playback, mute, end, disconnect, refresh, unavailable');
    }
  } finally {
    await browser?.close();
    await new Promise(resolve => server.close(resolve));
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });

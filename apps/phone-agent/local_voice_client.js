const voiceSocket = document.currentScript?.dataset.voiceSocket;
const deployedVoice = document.currentScript?.dataset.deployedVoice === 'true';
const start = document.querySelector('#start');
const stop = document.querySelector('#stop');
const muteButton = document.querySelector('#mute');
const status = document.querySelector('#status');
const reply = document.querySelector('#reply');
const error = document.querySelector('#error');
const mic = document.querySelector('#mic');
const meter = document.querySelector('#level');
const pinForm = document.querySelector('#pin-form');
const pinInput = document.querySelector('#private-pin');
let pinRequired = false;
let muted = false, attempt = 0, connectTimer, sessionCall;
function privateEntry(active) {
    pinRequired = active;
    pinForm.hidden = !active;
    pinInput.value = '';
    if (stream) stream.getAudioTracks().forEach(track => { track.enabled = !active && !muted; });
    resetRecording();
    if (active) {
        stopPlayback();
        pinInput.focus();
    }
}
pinForm.onsubmit = event => {
    event.preventDefault();
    if (!pinRequired || busy || !ws || ws.readyState !== 1) return;
    busy = true;
    ws.send(JSON.stringify({type: 'private_pin', pin: pinInput.value}));
    pinInput.value = '';
    show('Verifying private PIN');
};
let ws, context, stream, playback, capture, processor;
let streamedReply = null, streamCapture = false;
let started = false, busy = false;
let chunks = [], preRoll = [], sampleCount = 0, loudMs = 0, quietMs = 0;
let speaking = false;
let noiseFloor = 0.003, calibration = [], levels = [];
const minSpeechLevel = 0.005;
let stage = 'intent', peak = 0, releaseCall;
let voicedMs = 0;
function show(value) { status.textContent = value; }
function resetRecording() {
    chunks = []; preRoll = []; sampleCount = 0; loudMs = 0; quietMs = 0; speaking = false;
    voicedMs = 0; peak = 0; levels = [];
}
function stopPlayback() {
    if (streamedReply) {
        for (const node of streamedReply.nodes) {
            node.onended = null;
            node.stop();
            node.disconnect();
        }
        streamedReply = null;
    }
    if (!playback) return;
    const old = playback; playback = null; old.onended = null;
    old.disconnect();
    try { old.stop(); } catch {}
}
function endRemote(call) {
    if (!call) return;
    void fetch('/browser-voice/end', {
        method: 'POST', keepalive: true,
        headers: {'Content-Type': 'application/json', 'X-CSRF-Token': call.csrfToken},
        body: JSON.stringify({callId: call.id}),
    }).catch(() => {}); // The server expires disconnected calls independently.
}
function cleanup(finalState = 'Call ended') {
    attempt++;
    clearTimeout(connectTimer);
    endRemote(sessionCall);
    sessionCall = null;
    if (releaseCall) { releaseCall(); releaseCall = null; }
    if (ws) ws.onopen = ws.onmessage = ws.onerror = ws.onclose = null;
    if (capture) { capture.port.onmessage = null; capture.disconnect(); capture = null; }
    if (processor) { processor.onaudioprocess = null; processor.disconnect(); processor = null; }
    started = false; busy = false; muted = false; privateEntry(false); stopPlayback();
    document.querySelector('#transcript-panel').hidden = true;
    document.querySelector('#transcript').textContent = '';
    if (ws && ws.readyState < 2) ws.close();
    if (stream) stream.getTracks().forEach(track => track.stop());
    if (context && context.state !== 'closed') context.close();
    ws = stream = context = null;
    if (muteButton) {
        muteButton.disabled = true;
        muteButton.textContent = 'Mute';
        muteButton.setAttribute('aria-pressed', 'false');
    }
    mic.hidden = true; stop.disabled = true; start.disabled = false;
    if (deployedVoice) {
        reply.textContent = '';
        document.querySelector('#flow-state').textContent = '';
    }
    show(finalState);
}
function fail(message) {
    error.textContent = message; busy = false; stopPlayback(); resetRecording();
    show('Ready to retry — speak again');
}
function audioNode(encoded) {
    const bytes = Uint8Array.from(atob(encoded), c => c.charCodeAt(0));
    const samples = new Int16Array(bytes.buffer);
    const buffer = context.createBuffer(1, samples.length, 8000);
    const target = buffer.getChannelData(0);
    for (let i = 0; i < samples.length; i++) target[i] = samples[i] / 32768;
    const node = context.createBufferSource(); node.buffer = buffer;
    node.connect(context.destination);
    return node;
}
function showReply(message) {
    stage = message.state;
    reply.textContent = message.text;
    document.querySelector('#flow-state').textContent = 'Stage: ' + message.state + (message.action ? ' · Intent: ' + message.action : '');
}
function beginReply(message) {
    stopPlayback();
    resetRecording();
    showReply(message);
    streamedReply = {id: message.replyId, nodes: new Set(), end: false, nextTime: 0, receivedAudio: false};
    busy = false;
    show('Preparing audio');
}
function completeStream(turn) {
    if (streamedReply !== turn || !turn.end || turn.nodes.size) return;
    streamedReply = null;
    if (turn.receivedAudio && ws.readyState === 1) {
        ws.send(JSON.stringify({type:'played', replyId:turn.id}));
    }
    resetRecording();
    show('Listening');
}
function playChunk(message) {
    const turn = streamedReply;
    if (!turn || message.replyId !== turn.id || turn.end) return;
    const node = audioNode(message.audio);
    const startAt = Math.max(context.currentTime + .01, turn.nextTime);
    turn.receivedAudio = true;
    turn.nextTime = startAt + node.buffer.duration;
    turn.nodes.add(node);
    node.onended = () => {
        node.disconnect();
        turn.nodes.delete(node);
        completeStream(turn);
    };
    node.start(startAt);
    show('Assistant speaking');
}
function play(message) {
    stopPlayback(); resetRecording(); showReply(message);
    const node = audioNode(message.audio);
    playback = node; busy = false;
    show('Assistant speaking');
    node.onended = () => {
        if (playback !== node) return;
        playback = null; node.disconnect();
        // Discard speaker echo buffered during playback.
        resetRecording();
        if (ws.readyState === 1) ws.send(JSON.stringify({type:'played', generation:message.generation}));
        show('Listening');
    };
    node.start();
}
function encodePCM(samples, trailing = 0) {
    const ratio = context.sampleRate / 16000;
    const pcm = new Int16Array(Math.min(320000, Math.floor((samples.length - trailing) / ratio)));
    for (let i = 0; i < pcm.length; i++) {
        const from = Math.floor(i * ratio), to = Math.max(from + 1, Math.floor((i + 1) * ratio));
        let sum = 0, count = 0;
        for (let j = from; j < Math.min(to, samples.length); j++) { sum += samples[j]; count++; }
        pcm[i] = Math.round(Math.max(-1, Math.min(1, sum / count)) * 32767);
    }
    return pcm.buffer;
}
function sendTurn() {
    if (!sampleCount || busy || ws.readyState !== 1) { resetRecording(); return; }
    if (streamCapture) ws.send(JSON.stringify({type:'speech_end'}));
    else {
        const samples = new Float32Array(sampleCount);
        let offset = 0;
        for (const chunk of chunks) { samples.set(chunk, offset); offset += chunk.length; }
        const trailing = Math.max(0, quietMs - 180) * context.sampleRate / 1000;
        ws.send(encodePCM(samples, trailing));
    }
    resetRecording(); busy = true; show('Processing your speech');
    error.textContent = '';
}
function receiveSamples(samples) {
    if (muted) return;
    if (pinRequired) return;
    const responding = playback || streamedReply;
    const rms = Math.sqrt(samples.reduce((sum, value) => sum + value * value, 0) / samples.length);
    meter.value = Math.min(1, rms * 8);
    const duration = samples.length / context.sampleRate * 1000;
    if (!responding && calibration.length < 12) {
        calibration.push(rms);
        const sorted = [...calibration].sort((a, b) => a - b);
        noiseFloor = Math.max(.003, sorted[Math.floor(sorted.length / 3)]);
        return;
    }
    if (!started || busy) return;
    levels.push(rms);
    const frames = Math.max(2, Math.ceil(260 / duration));
    if (levels.length > frames) levels.shift();
    const low = Math.min(...levels), high = Math.max(...levels);
    const steady = levels.length === frames && high - low < Math.max(.001, high * .18);
    const threshold = Math.max(minSpeechLevel, noiseFloor * (speaking ? 1.35 : 1.6));
    // A constant fan or room tone can be louder than the initial noise floor.
    // Treat a sustained flat envelope as background, including during a turn.
    const loud = !steady && rms > (responding ? Math.max(.028, threshold * 1.8) : threshold);
    if (!responding && !loud) {
        const weight = steady ? .12 : .025;
        noiseFloor += (rms - noiseFloor) * weight;
    }
    if (!speaking) {
        preRoll.push(samples);
        let buffered = preRoll.reduce((sum, item) => sum + item.length, 0);
        while (buffered > context.sampleRate * .32 && preRoll.length > 1) buffered -= preRoll.shift().length;
        loudMs = loud ? loudMs + duration : 0;
        if (loudMs < (responding ? 150 : 60)) return;
        if (responding) {
            stopPlayback(); ws.send(JSON.stringify({type:'interrupt'}));
        }
        peak = high;
        speaking = true; chunks = preRoll; sampleCount = buffered; preRoll = [];
        if (streamCapture) {
            ws.send(JSON.stringify({type:'speech_start'}));
            for (const chunk of chunks) ws.send(encodePCM(chunk));
            chunks = [];
        }
        voicedMs = loudMs; quietMs = 0; loudMs = 0; show('Listening to you');
        return;
    }
    if (streamCapture) ws.send(encodePCM(samples));
    else chunks.push(samples);
    sampleCount += samples.length;
    if (loud) {
        voicedMs += duration; peak = Math.max(peak, rms);
    }
    loudMs = loud ? loudMs + duration : 0;
    quietMs = loudMs >= 60 ? 0 : quietMs + duration;
    // Leave extra room for softly spoken fragments and grouped patient ID digits.
    const faint = peak < noiseFloor * 2.5 && voicedMs < 1000;
    const pause = faint ? 2000 : stage === 'id' ? 900 : voicedMs < 400 ? 500 : 340;
    if (loud && quietMs >= pause && loudMs < 60) return;
    if (quietMs >= pause || sampleCount >= context.sampleRate * 19.8) sendTurn();
}
async function startCall() {
    const thisAttempt = ++attempt;
    streamCapture = true;
    start.disabled = true; error.textContent = '';
    stop.disabled = false;
    stage = 'intent';
    noiseFloor = .003; calibration = []; levels = [];
    let startingMicrophone = true;
    try {
        show('Waiting for microphone permission');
        context = new AudioContext();
        const resumed = context.resume().catch(() => {});
        const input = await navigator.mediaDevices.getUserMedia({audio:{channelCount:1,echoCancellation:true,noiseSuppression:true,autoGainControl:false}});
        if (thisAttempt !== attempt) { input.getTracks().forEach(track => track.stop()); return; }
        stream = input;
        await resumed;
        if (thisAttempt !== attempt) return;
        startingMicrophone = false;
        show('Connecting');
        connectTimer = setTimeout(() => {
            cleanup('Connection failed');
            error.textContent = 'Voice service took too long to connect. Try again.';
        }, 15000);
        const source = context.createMediaStreamSource(stream);
        const mute = context.createGain(); mute.gain.value = 0; mute.connect(context.destination);
        if (context.audioWorklet) {
            const code = `class Capture extends AudioWorkletProcessor {constructor(){super();this.buffer=new Float32Array(Math.round(sampleRate*.02));this.offset=0;}process(inputs){const samples=inputs[0]?.[0];if(samples){for(const sample of samples){this.buffer[this.offset++]=sample;if(this.offset===this.buffer.length){this.port.postMessage(this.buffer);this.offset=0;}}}return true;}} registerProcessor('swagat-capture',Capture);`;
            const url = URL.createObjectURL(new Blob([code], {type:'application/javascript'}));
            try { await context.audioWorklet.addModule(url); } finally { URL.revokeObjectURL(url); }
            if (thisAttempt !== attempt) return;
            capture = new AudioWorkletNode(context,'swagat-capture');
            capture.port.onmessage = event => receiveSamples(new Float32Array(event.data));
            source.connect(capture); capture.connect(mute);
        } else {
            processor = context.createScriptProcessor(1024,1,1);
            source.connect(processor); processor.connect(mute);
            processor.onaudioprocess = event => receiveSamples(new Float32Array(event.inputBuffer.getChannelData(0)));
        }
        let socketUrl = voiceSocket || 'ws://' + location.host + '/conversation?stream=1';
        let protocols;
        if (deployedVoice) {
            const account = await fetch('/auth/me', {cache: 'no-store', signal: AbortSignal.timeout(5000)});
            if (!account.ok) throw new Error('Sign in again to start a call.');
            if (thisAttempt !== attempt) return;
            const {csrfToken} = await account.json();
            if (thisAttempt !== attempt) return;
            const call = {id: crypto.randomUUID(), csrfToken};
            sessionCall = call;
            const result = await fetch('/browser-voice/start', {
                method: 'POST', signal: AbortSignal.timeout(8000),
                headers: {'Content-Type': 'application/json', 'X-CSRF-Token': csrfToken},
                body: JSON.stringify({callId: call.id}),
            });
            if (thisAttempt !== attempt) { endRemote(call); return; }
            const session = await result.json();
            if (thisAttempt !== attempt) { endRemote(call); return; }
            if (!result.ok) throw new Error(result.status === 409 ? 'End your other browser call first.' : 'Browser calling is unavailable. Try again.');
            if (new URL(session.url).protocol !== 'wss:' || !/^[A-Za-z0-9_-]{43}$/.test(session.ticket)) {
                throw new Error('The voice connection could not be verified.');
            }
            socketUrl = session.url;
            protocols = ['swagat-voice', 'swagat-call.' + session.ticket];
        }
        mic.hidden = false;
        ws = protocols ? new WebSocket(socketUrl, protocols) : new WebSocket(socketUrl);
        ws.onopen = () => {
            clearTimeout(connectTimer);
            started = true; busy = true; show('Call active');
            if (muteButton) muteButton.disabled = false;
        };
        ws.onmessage = event => {
            try {
                const message = JSON.parse(event.data);
                if (message.type === 'transcript') {
                    document.querySelector('#transcript-panel').hidden = false;
                    document.querySelector('#transcript').textContent = message.text;
                } else if (message.type === 'session_ended') {
                    cleanup();
                    error.textContent = message.message;
                } else if (message.type === 'pin_required') {
                    busy = false; privateEntry(true); show('Enter your private PIN'); reply.textContent = message.text;
                    document.querySelector('#flow-state').textContent = 'Stage: private PIN verification';
                } else if (message.type === 'reply') {
                    if (!busy) return;
                    streamCapture = false;
                    if (pinRequired) privateEntry(false);
                    play(message);
                } else if (message.type === 'reply_start') {
                    if (!busy) return;
                    if (pinRequired) privateEntry(false);
                    beginReply(message);
                } else if (message.type === 'reply_audio') {
                    playChunk(message);
                } else if (message.type === 'reply_end') {
                    if (streamedReply?.id !== message.replyId) return;
                    streamedReply.end = true;
                    completeStream(streamedReply);
                }
                else if (message.type === 'error') fail(message.message);
                else if (message.type === 'ready') { busy = false; resetRecording(); show('Listening'); }
            } catch { fail('Unable to play the response.'); }
        };
        ws.onclose = () => { cleanup('Call disconnected'); error.textContent = 'The voice connection closed. Start a new call to reconnect.'; };
        ws.onerror = () => { cleanup('Connection failed'); error.textContent = 'Unable to connect to the voice service. Try again.'; };
    } catch (reason) {
        if (thisAttempt !== attempt) return;
        const denied = startingMicrophone && ['NotAllowedError', 'PermissionDeniedError'].includes(reason?.name);
        cleanup(denied ? 'Microphone permission denied' : 'Call could not start');
        error.textContent = denied ? 'Allow microphone access in your browser and try again.'
            : startingMicrophone ? 'No usable microphone was found.'
            : 'Could not start the voice connection. Check your sign-in and try again.';
        if (reason?.message === 'End your other browser call first.') error.textContent = reason.message;
    }
}
start.onclick = () => {
    if (start.disabled) return;
    if (deployedVoice || !navigator.locks) return startCall();
    start.disabled = true;
    return navigator.locks.request('swagat-voice', {ifAvailable:true}, lock => {
        if (!lock) {
            start.disabled = false;
            error.textContent = 'End the call in the other tab first.';
            return;
        }
        return new Promise(resolve => {
            releaseCall = resolve;
            startCall();
        });
    });
};
if (muteButton) muteButton.onclick = () => {
    muted = !muted;
    if (muted && speaking && ws?.readyState === WebSocket.OPEN && streamCapture) {
        ws.send(JSON.stringify({type:'speech_cancel'}));
    }
    resetRecording();
    stream?.getAudioTracks().forEach(track => { track.enabled = !muted && !pinRequired; });
    muteButton.textContent = muted ? 'Unmute' : 'Mute';
    muteButton.setAttribute('aria-pressed', String(muted));
};
stop.onclick = () => {
    if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({type:'end_call'}));
    cleanup();
};
window.addEventListener('pagehide', () => cleanup());

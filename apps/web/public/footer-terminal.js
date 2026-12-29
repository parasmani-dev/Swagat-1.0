/* Interactive Swagat Care Channel Preview Terminal for the landing footer.
   Illustrative simulated display — does not represent live hospital telemetry. */

const terminal = document.querySelector('.sw-terminal');

if (terminal) {
  const CHANNELS = [
    {
      id: 'PORTAL',
      code: 'CH-01',
      angle: -102,
      status: 'READY / PREVIEW',
      state: 'ready',
      flow: { pct: 64, resp: 16, drift: 0, amp: 0.22, freq: 1.05, speed: 1.25, wobble: 0.02 },
      queue: { pct: 48, resp: 15, drift: 0, amp: 0.17, freq: 0.85, speed: 0.9, wobble: 0.04 },
      sync: { pct: 92, resp: 14, drift: 0, amp: 0.15, freq: 1.35, speed: 1.65, wobble: 0.03 },
    },
    {
      id: 'RECEPTION',
      code: 'CH-02',
      angle: -12,
      status: 'ACTIVE / PREVIEW',
      state: 'ready',
      flow: { pct: 82, resp: 19, drift: 0, amp: 0.18, freq: 1.28, speed: 1.55, wobble: 0.03 },
      queue: { pct: 61, resp: 20, drift: 0, amp: 0.15, freq: 0.95, speed: 1.05, wobble: 0.05 },
      sync: { pct: 94, resp: 17, drift: 0, amp: 0.14, freq: 1.6, speed: 1.9, wobble: 0.04 },
    },
    {
      id: 'CARE TEAM',
      code: 'CH-03',
      angle: 42,
      status: 'READY / PREVIEW',
      state: 'ready',
      flow: { pct: 76, resp: 15, drift: 0, amp: 0.14, freq: 1.15, speed: 1.4, wobble: 0.02 },
      queue: { pct: 54, resp: 15, drift: 0, amp: 0.13, freq: 0.82, speed: 0.88, wobble: 0.03 },
      sync: { pct: 96, resp: 14, drift: 0, amp: 0.12, freq: 1.5, speed: 1.8, wobble: 0.03 },
    },
    {
      id: 'VOICE LINE',
      code: 'CH-04',
      angle: 168,
      status: 'STANDBY / DEMO',
      state: 'standby',
      flow: { pct: 58, resp: 28, drift: 1, amp: 0.31, freq: 2.05, speed: 2.35, wobble: 0.14 },
      queue: { pct: 42, resp: 26, drift: 1, amp: 0.27, freq: 1.75, speed: 1.9, wobble: 0.12 },
      sync: { pct: 86, resp: 24, drift: 0, amp: 0.24, freq: 2.25, speed: 2.5, wobble: 0.1 },
    },
    {
      id: 'DIAGNOSTICS',
      code: 'CH-05',
      angle: 238,
      status: 'SCHEDULED / PREVIEW',
      state: 'ready',
      flow: { pct: 71, resp: 18, drift: 0, amp: 0.24, freq: 1.4, speed: 1.55, wobble: 0.05 },
      queue: { pct: 57, resp: 19, drift: 0, amp: 0.2, freq: 1.1, speed: 1.15, wobble: 0.04 },
      sync: { pct: 91, resp: 16, drift: 0, amp: 0.18, freq: 1.72, speed: 1.95, wobble: 0.05 },
    },
  ];

  const MODE_KEYS = ['flow', 'queue', 'sync'];
  const MODE_LABELS = { flow: 'ACTIVITY', queue: 'CAPACITY', sync: 'READINESS' };

  const screenEl = terminal.querySelector('#sw-crt-screen');
  const canvas = terminal.querySelector('#sw-scope-canvas');
  const ctx = canvas?.getContext('2d');
  const hudNode = terminal.querySelector('#sw-hud-node');
  const hudCode = terminal.querySelector('#sw-hud-code');
  const hudPct = terminal.querySelector('#sw-hud-pct');
  const hudStatus = terminal.querySelector('#sw-hud-status');
  const hudStatLabel = terminal.querySelector('#sw-stat-mode-label');
  const hudResp = terminal.querySelector('#sw-hud-resp');
  const hudDrift = terminal.querySelector('#sw-hud-drift');
  const ledEl = terminal.querySelector('#sw-status-led');
  const knobEl = terminal.querySelector('#sw-knob');
  const rotorEl = terminal.querySelector('#sw-knob-rotor');
  const modeBtns = Array.from(terminal.querySelectorAll('.sw-mode-btn'));

  if (!screenEl || !canvas || !ctx || !knobEl || !rotorEl) {
    // Missing expected markup; fail quietly.
  } else {
    const reducedMotionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
    let reducedMotion = reducedMotionQuery.matches;
    let nodeIndex = 0;
    let mode = 'flow';
    let targetAngle = CHANNELS[0].angle;
    let currentAngle = CHANNELS[0].angle;
    let ledTimer = null;
    let rafId = null;
    let inView = true;
    let phase = 0;
    let width = 280;
    let height = 180;
    let lastTime = performance.now();

    const initial = CHANNELS[0].flow;
    const live = { ...initial };

    function normalizeAngle(deg) {
      let a = deg % 360;
      if (a > 180) a -= 360;
      if (a < -180) a += 360;
      return a;
    }

    function shortestDelta(fromDeg, toDeg) {
      return normalizeAngle(toDeg - fromDeg);
    }

    function nearestNodeIndex(angleDeg) {
      let bestIdx = 0;
      let bestDist = Infinity;
      for (let i = 0; i < CHANNELS.length; i += 1) {
        const dist = Math.abs(shortestDelta(angleDeg, CHANNELS[i].angle));
        if (dist < bestDist) {
          bestDist = dist;
          bestIdx = i;
        }
      }
      return bestIdx;
    }

    function markInteracted() {
      // Reserved for future interaction feedback.
    }

    function pulseLed(isStandby) {
      clearTimeout(ledTimer);
      ledEl?.classList.remove('is-sync', 'is-standby');
      if (!ledEl) return;
      if (isStandby) {
        ledEl.classList.add('is-standby');
        return;
      }
      ledEl.classList.add('is-sync');
      ledTimer = setTimeout(() => ledEl.classList.remove('is-sync'), 560);
    }

    function applyReadouts(values) {
      const pctStr = String(Math.round(values.pct));
      const respStr = String(Math.round(values.resp));
      const driftStr = String(Math.round(values.drift));
      if (hudPct && hudPct.textContent !== pctStr) hudPct.textContent = pctStr;
      if (hudResp && hudResp.textContent !== respStr) hudResp.textContent = respStr;
      if (hudDrift && hudDrift.textContent !== driftStr) hudDrift.textContent = driftStr;
    }

    function drawGrid() {
      const cols = 4;
      const rows = 4;
      ctx.save();
      for (let r = 1; r < rows; r += 1) {
        const y = (height / rows) * r + 0.5;
        ctx.beginPath();
        ctx.strokeStyle = r === rows / 2 ? 'rgba(240, 218, 174, 0.14)' : 'rgba(240, 218, 174, 0.08)';
        ctx.lineWidth = 1;
        ctx.moveTo(0, y);
        ctx.lineTo(width, y);
        ctx.stroke();
      }
      for (let c = 1; c < cols; c += 1) {
        const x = (width / cols) * c + 0.5;
        ctx.beginPath();
        ctx.strokeStyle = 'rgba(240, 218, 174, 0.08)';
        ctx.lineWidth = 1;
        ctx.moveTo(x, 0);
        ctx.lineTo(x, height);
        ctx.stroke();
      }
      ctx.restore();
    }

    function traceWave(midY, ampPx, freq, ph, wobble) {
      const steps = 140;
      ctx.beginPath();
      for (let i = 0; i <= steps; i += 1) {
        const u = i / steps;
        const x = u * width;
        const y =
          Math.sin(u * Math.PI * 2 * freq - ph) * ampPx +
          Math.sin(u * Math.PI * 2 * (freq * 2.1) + ph * 1.3) * ampPx * wobble;
        if (i === 0) ctx.moveTo(x, midY + y);
        else ctx.lineTo(x, midY + y);
      }
    }

    function renderFrame(t) {
      ctx.clearRect(0, 0, width, height);
      drawGrid();

      const midY = height * 0.5;
      const ampPx = height * live.amp;
      const passes = [
        { blur: 16, width: 4.0, color: 'rgba(232, 192, 102, 0.24)' },
        { blur: 7, width: 2.5, color: 'rgba(244, 212, 134, 0.45)' },
        { blur: 2, width: 1.4, color: '#fbf0cf' },
      ];

      ctx.save();
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      for (const p of passes) {
        traceWave(midY, ampPx, live.freq, phase, live.wobble);
        ctx.shadowColor = p.color;
        ctx.shadowBlur = p.blur;
        ctx.strokeStyle = p.color;
        ctx.lineWidth = p.width;
        ctx.stroke();
      }
      ctx.restore();

      if (!reducedMotion) {
        const sweepY = ((t * 36) % (height + 40)) - 20;
        const grad = ctx.createLinearGradient(0, sweepY - 20, 0, sweepY + 20);
        grad.addColorStop(0, 'transparent');
        grad.addColorStop(0.5, 'rgba(255, 238, 194, 0.032)');
        grad.addColorStop(1, 'transparent');
        ctx.fillStyle = grad;
        ctx.fillRect(0, sweepY - 20, width, 40);
      }
    }

    function syncInstantState() {
      const target = CHANNELS[nodeIndex][mode];
      Object.assign(live, target);
      currentAngle = targetAngle;
      rotorEl.style.transform = `rotate(${currentAngle.toFixed(2)}deg)`;
      applyReadouts(live);
      renderFrame(0);
    }

    function syncMetadata() {
      const ch = CHANNELS[nodeIndex];
      if (hudNode) hudNode.textContent = ch.id;
      if (hudCode) hudCode.textContent = ch.code;
      if (hudStatus) hudStatus.textContent = `${MODE_LABELS[mode]} · ${ch.status}`;
      if (hudStatLabel) hudStatLabel.textContent = 'RESPONSE';
      screenEl.classList.toggle('is-standby', ch.state === 'standby');
      knobEl.setAttribute('aria-valuenow', String(nodeIndex + 1));
      knobEl.setAttribute('aria-valuetext', ch.id);
      pulseLed(ch.state === 'standby');
      if (reducedMotion) syncInstantState();
    }

    function selectChannel(nextIdx, snapAngle = true) {
      const idx = ((nextIdx % CHANNELS.length) + CHANNELS.length) % CHANNELS.length;
      const changed = idx !== nodeIndex;
      nodeIndex = idx;
      if (snapAngle) {
        targetAngle = currentAngle + shortestDelta(currentAngle, CHANNELS[idx].angle);
      }
      if (changed) syncMetadata();
      else if (reducedMotion) syncInstantState();
    }

    function selectMode(nextMode) {
      if (!MODE_KEYS.includes(nextMode) || mode === nextMode) return;
      mode = nextMode;
      markInteracted();
      for (const btn of modeBtns) {
        const active = btn.dataset.mode === nextMode;
        btn.classList.toggle('is-active', active);
        btn.setAttribute('aria-pressed', active ? 'true' : 'false');
      }
      syncMetadata();
    }

    // Pointer drag + click-to-step (does not hijack page scroll wheel)
    let dragging = false;
    let pointerMoved = false;
    let lastPointerAngle = 0;
    let freeAngle = currentAngle;

    function getPointerAngle(e) {
      const rect = knobEl.getBoundingClientRect();
      return Math.atan2(e.clientY - (rect.top + rect.height / 2), e.clientX - (rect.left + rect.width / 2)) * (180 / Math.PI) + 90;
    }

    knobEl.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 && e.pointerType === 'mouse') return;
      markInteracted();
      dragging = true;
      pointerMoved = false;
      knobEl.classList.add('is-dragging');
      knobEl.setPointerCapture(e.pointerId);
      lastPointerAngle = getPointerAngle(e);
      freeAngle = currentAngle;
    });

    knobEl.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      const nextAngle = getPointerAngle(e);
      const delta = shortestDelta(lastPointerAngle, nextAngle);
      if (Math.abs(delta) > 1.2) pointerMoved = true;
      lastPointerAngle = nextAngle;
      freeAngle += delta;
      targetAngle = freeAngle;

      const nearest = nearestNodeIndex(freeAngle);
      if (nearest !== nodeIndex) {
        nodeIndex = nearest;
        syncMetadata();
      } else if (reducedMotion) {
        currentAngle = targetAngle;
        rotorEl.style.transform = `rotate(${currentAngle.toFixed(2)}deg)`;
      }
    });

    function endDrag() {
      if (!dragging) return;
      dragging = false;
      knobEl.classList.remove('is-dragging');
      if (!pointerMoved) {
        selectChannel(nodeIndex + 1, true);
      } else {
        targetAngle = currentAngle + shortestDelta(currentAngle, CHANNELS[nodeIndex].angle);
        if (reducedMotion) syncInstantState();
      }
    }

    knobEl.addEventListener('pointerup', endDrag);
    knobEl.addEventListener('pointercancel', endDrag);

    knobEl.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowRight' || e.key === 'ArrowUp') {
        e.preventDefault();
        markInteracted();
        selectChannel(nodeIndex + 1, true);
      } else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') {
        e.preventDefault();
        markInteracted();
        selectChannel(nodeIndex - 1, true);
      }
    });

    for (const btn of modeBtns) {
      btn.addEventListener('click', () => selectMode(btn.dataset.mode));
    }

    function resizeCanvas() {
      const rect = screenEl.getBoundingClientRect();
      width = Math.max(1, Math.round(rect.width));
      height = Math.max(1, Math.round(rect.height));
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      renderFrame(performance.now() * 0.001);
    }

    const ro = new ResizeObserver(resizeCanvas);
    ro.observe(screenEl);
    resizeCanvas();

    function stopLoop() {
      if (rafId !== null) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
    }

    function tick(now) {
      if (reducedMotion || !inView) {
        rafId = null;
        return;
      }
      const dt = Math.min((now - lastTime) / 1000, 0.05);
      lastTime = now;
      const t = now * 0.001;

      const target = CHANNELS[nodeIndex][mode];
      const ease = 1 - Math.exp(-dt * 9.5);
      const fastEase = 1 - Math.exp(-dt * 14);

      currentAngle += (targetAngle - currentAngle) * (dragging ? 1 - Math.exp(-dt * 28) : fastEase);
      rotorEl.style.transform = `rotate(${currentAngle.toFixed(2)}deg)`;

      live.pct += (target.pct - live.pct) * ease;
      live.resp += (target.resp - live.resp) * ease;
      live.drift += (target.drift - live.drift) * ease;
      live.amp += (target.amp - live.amp) * ease;
      live.freq += (target.freq - live.freq) * ease;
      live.speed += (target.speed - live.speed) * ease;
      live.wobble += (target.wobble - live.wobble) * ease;

      applyReadouts(live);
      phase += dt * live.speed * 1.4;
      renderFrame(t);

      rafId = requestAnimationFrame(tick);
    }

    function startLoop() {
      if (reducedMotion || !inView || rafId !== null) return;
      lastTime = performance.now();
      rafId = requestAnimationFrame(tick);
    }

    if ('IntersectionObserver' in window) {
      const io = new IntersectionObserver(
        (entries) => {
          inView = entries.some((entry) => entry.isIntersecting);
          if (inView) startLoop();
          else stopLoop();
        },
        { threshold: 0.01 }
      );
      io.observe(terminal);
    }

    reducedMotionQuery.addEventListener?.('change', (e) => {
      reducedMotion = e.matches;
      if (reducedMotion) {
        stopLoop();
        syncInstantState();
      } else {
        startLoop();
      }
    });

    syncMetadata();
    if (reducedMotion) {
      syncInstantState();
    } else {
      startLoop();
    }
  }
}

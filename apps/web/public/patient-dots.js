export function mountPatientDots(main) {
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
  const canvas = document.createElement('canvas');
  canvas.className = 'ds-patient-dots';
  canvas.setAttribute('aria-hidden', 'true');
  main.prepend(canvas);
  const context = canvas.getContext('2d');
  if (!context) return;

  let width = 0;
  let height = 0;
  let frame = 0;
  let lastDraw = 0;
  let pointer = null;
  let current = null;
  let influence = 0;
  const spacing = 24;
  const radius = 145;

  function resize() {
    width = main.clientWidth;
    height = main.scrollHeight;
    const ratio = Math.min(devicePixelRatio || 1, 2);
    canvas.width = Math.round(width * ratio);
    canvas.height = Math.round(height * ratio);
    canvas.style.width = width + 'px';
    canvas.style.height = height + 'px';
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    draw();
  }

  function draw() {
    context.clearRect(0, 0, width, height);
    if (!document.documentElement.classList.contains('is-auth') || document.documentElement.classList.contains('session-pending')) return;
    context.fillStyle = '#819d91';
    for (let y = 12; y < height; y += spacing) {
      for (let x = 12; x < width; x += spacing) {
        let offsetX = 0;
        let offsetY = 0;
        let size = 1.45;
        let opacity = .78;
        if (current && influence > .005) {
          const dx = x - current.x;
          const dy = y - current.y;
          const distance = Math.hypot(dx, dy);
          if (distance < radius) {
            const force = (1 - distance / radius) ** 2 * influence;
            const angle = distance ? Math.atan2(dy, dx) : 0;
            offsetX = Math.cos(angle) * 17 * force;
            offsetY = Math.sin(angle) * 17 * force;
            size += 1.1 * force;
            opacity += .22 * force;
          }
        }
        context.globalAlpha = opacity;
        context.beginPath();
        context.arc(x + offsetX, y + offsetY, size, 0, Math.PI * 2);
        context.fill();
      }
    }
    context.globalAlpha = 1;
  }

  function animate(now) {
    frame = 0;
    if (now - lastDraw < 30) {
      frame = requestAnimationFrame(animate);
      return;
    }
    lastDraw = now;
    if (pointer) {
      current ??= { ...pointer };
      current.x += (pointer.x - current.x) * .2;
      current.y += (pointer.y - current.y) * .2;
      influence += (1 - influence) * .18;
    } else {
      influence *= .82;
    }
    draw();
    if (pointer || influence > .005) frame = requestAnimationFrame(animate);
    else current = null;
  }

  const watch = new ResizeObserver(resize);
  watch.observe(main);
  main.addEventListener('pointermove', event => {
    if (reducedMotion.matches || event.pointerType !== 'mouse' || !document.documentElement.classList.contains('is-auth') || document.documentElement.classList.contains('session-pending')) return;
    const bounds = main.getBoundingClientRect();
    pointer = { x: event.clientX - bounds.left, y: event.clientY - bounds.top };
    if (!frame) frame = requestAnimationFrame(animate);
  }, { passive: true });
  main.addEventListener('pointerleave', () => {
    pointer = null;
    if (!frame && influence > .005) frame = requestAnimationFrame(animate);
  });
  reducedMotion.addEventListener('change', () => {
    pointer = null;
    influence = 0;
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
    draw();
  });
  const authWatch = new MutationObserver(resize);
  authWatch.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
  resize();
}

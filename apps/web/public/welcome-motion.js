const preference = matchMedia('(prefers-reduced-motion: reduce)');
const hero = document.querySelector('.welcome-hero');
const sections = [...document.querySelectorAll('#features, #call-reception, #workspaces, #workflow, .closing-section')];

if (hero && !preference.matches) {
  let frame = 0;

  const updateParallax = () => {
    frame = 0;
    if (preference.matches) return;

    const viewport = window.innerHeight;
    const distance = Math.min(window.scrollY, 900);
    const positions = sections.map((section) => section.getBoundingClientRect());

    document.body.style.setProperty('--page-far-offset', `${distance * .28}px`);
    document.body.style.setProperty('--page-near-offset', `${distance * -.43}px`);

    sections.forEach((section, index) => {
      const bounds = positions[index];
      if (bounds.bottom < 0 || bounds.top > viewport) return;
      const progress = (viewport - bounds.top) / (viewport + bounds.height);
      section.style.setProperty('--section-offset', `${(progress - .5) * 430}px`);
    });
  };

  const requestFrame = () => {
    if (!frame) frame = requestAnimationFrame(updateParallax);
  };

  window.addEventListener('scroll', requestFrame, { passive: true });
  window.addEventListener('resize', requestFrame);
  requestFrame();
}

// The reveal plays once when an element reaches 90% of the viewport.
if (!preference.matches && 'IntersectionObserver' in window && 'animate' in Element.prototype) {
  const pending = new Map();
  const revealObserver = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      revealObserver.unobserve(entry.target);
      pending.get(entry.target)?.play();
    }
  }, { rootMargin: '0px 0px -10% 0px' });

  const groups = [
    { selector: '.app-preview, .voice-card', distance: 32 },
    { selector: '.section-intro', distance: 24 },
    { selector: '#workspaces article', distance: 44 },
    { selector: '#workflow article, .closing-section > *', distance: 36 },
  ];

  for (const { selector, distance } of groups) {
    const frames = Array.from({ length: 61 }, (_, index) => {
      const time = index / 60;
      const progress = time === 1 ? 1 : 1 - 2 ** (-10 * time);
      return { opacity: progress, translate: `0 ${distance * (1 - progress)}px` };
    });

    document.querySelectorAll(selector).forEach((element, index) => {
      if (element.getBoundingClientRect().top < innerHeight * .9) return;

      const staggerCards = selector === '#workspaces article' && matchMedia('(min-width: 768px)').matches;
      const animation = element.animate(frames, {
        duration: 1100,
        delay: staggerCards ? index * 80 : 0,
        fill: 'backwards',
      });
      animation.pause();
      animation.currentTime = 0;
      pending.set(element, animation);
      animation.onfinish = () => pending.delete(element);
      element.addEventListener('focusin', () => animation.finish(), { once: true });
      revealObserver.observe(element);
    });
  }

  preference.addEventListener('change', () => {
    if (!preference.matches) return;
    revealObserver.disconnect();
    pending.forEach((animation) => animation.finish());
  });
}
const dottedFeed = document.querySelector('.care-feed');
const dotMotion = matchMedia('(prefers-reduced-motion: no-preference) and (pointer: fine)');

if (dottedFeed) {
  dottedFeed.addEventListener('pointermove', (event) => {
    if (!dotMotion.matches || event.pointerType !== 'mouse') return;

    const x = event.clientX / document.documentElement.clientWidth - 0.5;
    const y = event.clientY / window.innerHeight - 0.5;
    dottedFeed.style.setProperty('--dots-x', `${x * 16}px`);
    dottedFeed.style.setProperty('--dots-y', `${y * 12}px`);
  });

  dottedFeed.addEventListener('pointerleave', () => {
    dottedFeed.style.removeProperty('--dots-x');
    dottedFeed.style.removeProperty('--dots-y');
  });
}

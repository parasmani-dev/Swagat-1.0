import { navIcon } from './nav-icons.js?v=feature-icons';

const feed = document.querySelector('.care-feed');
const layout = feed.querySelector('.care-feed-layout');
const events = [...feed.querySelectorAll('li')];
const summary = feed.querySelector('.care-feed-summary');
const title = feed.querySelector('[data-feed-title]');
const detail = feed.querySelector('[data-feed-detail]');
const canvas = feed.querySelector('canvas');
const context = canvas.getContext('2d');
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
const narrow = matchMedia('(max-width: 700px)');
const start = feed.querySelector('[data-feed-start]');
const kicker = feed.querySelector('[data-feed-kicker]');
const summaryIcon = feed.querySelector('[data-feed-icon]');
const statuses = [
  ['Patient access', 'Choose a department and a suitable appointment time.', 'Reception sees the request and keeps the visit moving.'],
  ['Nurse triage', 'Reception routes the patient request to the right nurse.', 'The nurse reviews the handoff and records the follow-up.'],
  ['Phone reception', 'Call the hospital reception from any phone.', 'The team can capture the request and coordinate the next step.'],
  ['Browser voice', 'Start a voice conversation from the patient portal.', 'Ask about departments, doctor availability, and appointments.'],
  ['WhatsApp updates', 'Receive appointment updates in a familiar chat.', 'Configured notifications help patients stay informed.'],
];

for (const event of events) {
  const icon = navIcon(event.dataset.icon);
  icon.classList.add('care-feed-icon');
  event.prepend(icon);
}

let active = -1;
let frame = 0;
let transitions = [];
let connectorY;
let connectorTime;

function drawConnector(bounds, source, panel, time) {
  if (!context || narrow.matches) return;
  const ratio = Math.min(devicePixelRatio, 2);
  const width = Math.ceil(bounds.width * ratio);
  const height = Math.ceil(bounds.height * ratio);
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width;
    canvas.height = height;
  }
  context.setTransform(ratio, 0, 0, ratio, 0, 0);
  context.clearRect(0, 0, bounds.width, bounds.height);
  const x1 = source.right - bounds.left + 10;
  const targetY = source.top - bounds.top + source.height / 2;
  const elapsed = connectorTime === undefined ? 16 : time - connectorTime;
  connectorTime = time;
  if (connectorY === undefined || reducedMotion.matches) connectorY = targetY;
  connectorY += (targetY - connectorY) * (1 - Math.exp(-elapsed / 95));
  if (Math.abs(targetY - connectorY) > .5) requestUpdate();
  else connectorY = targetY;
  const y1 = connectorY;
  const x2 = panel.left - bounds.left - 10;
  const y2 = panel.top - bounds.top + panel.height / 2;
  const mid = (x1 + x2) / 2;

  context.strokeStyle = context.fillStyle = '#94866c';
  context.lineWidth = 1.5;
  context.setLineDash([5, 6]);
  context.beginPath();
  context.moveTo(x1, y1);
  context.bezierCurveTo(mid, y1, mid, y2, x2, y2);
  context.stroke();
  for (const [x, y] of [[x1, y1], [x2, y2]]) {
    context.beginPath();
    context.arc(x, y, 2.5, 0, Math.PI * 2);
    context.fill();
  }
}

function update(time) {
  frame = 0;
  const bounds = layout.getBoundingClientRect();
  if (bounds.bottom < 0 || bounds.top > innerHeight) return;

  const eventBounds = events.map((event) => event.getBoundingClientRect());
  let next = 0;
  eventBounds.forEach((position, index) => {
    if (position.top <= innerHeight / 2) next = index;
  });

  if (next !== active) {
    events[active]?.classList.remove('is-current');
    events[next].classList.add('is-current');
    title.textContent = events[next].dataset.feature;
    kicker.textContent = statuses[next][0];
    start.textContent = statuses[next][1];
    detail.textContent = statuses[next][2];
    const activeIcon = navIcon(events[next].dataset.icon);
    activeIcon.classList.add('care-feed-icon');
    summaryIcon.replaceChildren(activeIcon);
    if (active !== -1 && !reducedMotion.matches) {
      transitions.forEach((animation) => animation.cancel());
      transitions = [title, start, detail].map((element) => element.animate(
        [{ opacity: .78, transform: 'translateY(4px)' }, { opacity: 1, transform: 'translateY(0)' }],
        { duration: 340, easing: 'cubic-bezier(.22,.72,.3,1)' },
      ));
    }
    active = next;
  }
  drawConnector(bounds, eventBounds[next], summary.getBoundingClientRect(), time);
}

function requestUpdate() {
  if (!frame) frame = requestAnimationFrame(update);
}

feed.classList.add('is-enhanced');
addEventListener('scroll', requestUpdate, { passive: true });
addEventListener('resize', requestUpdate);
reducedMotion.addEventListener('change', () => {
  transitions.forEach((animation) => animation.cancel());
  requestUpdate();
});
requestUpdate();

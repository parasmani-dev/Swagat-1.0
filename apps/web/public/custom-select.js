// Minimalist custom dropdown enhancement for every <select> across Swagat workspaces.
// Keeps the native <select> in the DOM and fully synced for forms, events, and accessibility.

const CHEVRON_SVG = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>';
const CHECK_SVG = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>';

const enhanced = new WeakMap();
let activeState = null;

function closeActive({ focusTrigger = false } = {}) {
  if (!activeState) return;
  const state = activeState;
  activeState = null;
  state.menu.remove();
  state.wrapper.classList.remove('is-open');
  state.trigger.setAttribute('aria-expanded', 'false');
  if (focusTrigger) state.trigger.focus({ preventScroll: true });
}

function positionMenu(state) {
  const rect = state.trigger.getBoundingClientRect();
  const margin = 8;
  const menuHeight = Math.min(state.menu.scrollHeight || 260, 296);
  const spaceBelow = window.innerHeight - rect.bottom - margin;
  const spaceAbove = rect.top - margin;
  const openUp = spaceBelow < Math.min(menuHeight, 180) && spaceAbove > spaceBelow;
  const maxHeight = Math.max(120, Math.min(296, openUp ? spaceAbove - 6 : spaceBelow - 6));

  state.menu.style.minWidth = `${Math.max(rect.width, 160)}px`;
  state.menu.style.maxWidth = `${Math.min(Math.max(rect.width, 280), window.innerWidth - margin * 2)}px`;
  state.menu.style.maxHeight = `${maxHeight}px`;

  const actualWidth = state.menu.offsetWidth || rect.width;
  const left = Math.max(margin, Math.min(rect.left, window.innerWidth - actualWidth - margin));
  state.menu.style.left = `${left}px`;

  if (openUp) {
    state.menu.style.top = 'auto';
    state.menu.style.bottom = `${window.innerHeight - rect.top + 6}px`;
    state.menu.dataset.side = 'top';
  } else {
    state.menu.style.bottom = 'auto';
    state.menu.style.top = `${rect.bottom + 6}px`;
    state.menu.dataset.side = 'bottom';
  }
}

function syncState(state) {
  const { select, trigger, labelEl } = state;
  const option = select.selectedOptions?.[0] ?? select.options?.[select.selectedIndex];
  const text = option?.textContent?.trim() || select.getAttribute('aria-label') || 'Select…';
  labelEl.textContent = text;
  labelEl.classList.toggle('is-placeholder', !option || option.value === '');
  trigger.disabled = select.disabled;
  state.wrapper.classList.toggle('is-disabled', select.disabled);
  const ariaLabel = select.getAttribute('aria-label')
    || (select.id && document.querySelector(`label[for="${CSS.escape(select.id)}"]`)?.textContent?.trim())
    || select.closest('label')?.childNodes?.[0]?.textContent?.trim()
    || select.name
    || '';
  if (ariaLabel) trigger.setAttribute('aria-label', ariaLabel);
  else trigger.removeAttribute('aria-label');
  if (activeState === state) buildMenuOptions(state);
}

function buildMenuOptions(state) {
  const { select, menu } = state;
  menu.replaceChildren();
  const options = [...select.options];
  if (!options.length) {
    const empty = document.createElement('div');
    empty.className = 'sw-select-empty';
    empty.textContent = 'No options available';
    menu.append(empty);
    return;
  }
  options.forEach((opt, index) => {
    const item = document.createElement('button');
    item.type = 'button';
    item.className = 'sw-select-option';
    item.setAttribute('role', 'option');
    item.dataset.index = String(index);
    const isSelected = index === select.selectedIndex;
    item.setAttribute('aria-selected', String(isSelected));
    if (isSelected) item.classList.add('is-selected');
    if (opt.disabled) item.disabled = true;

    const text = document.createElement('span');
    text.className = 'sw-select-option-label';
    text.textContent = opt.textContent?.trim() || opt.value;
    item.append(text);

    if (isSelected) {
      const check = document.createElement('span');
      check.className = 'sw-select-check';
      check.innerHTML = CHECK_SVG;
      item.append(check);
    }

    item.addEventListener('mousedown', event => {
      // Prevent trigger blur before click executes.
      event.preventDefault();
    });
    item.addEventListener('click', () => {
      if (opt.disabled) return;
      const changed = select.selectedIndex !== index;
      select.selectedIndex = index;
      syncState(state);
      closeActive({ focusTrigger: true });
      if (changed) {
        select.dispatchEvent(new Event('input', { bubbles: true }));
        select.dispatchEvent(new Event('change', { bubbles: true }));
      }
    });
    menu.append(item);
  });
}

function openState(state) {
  if (state.select.disabled) return;
  if (activeState === state) {
    closeActive({ focusTrigger: true });
    return;
  }
  closeActive();
  buildMenuOptions(state);
  document.body.append(state.menu);
  activeState = state;
  state.wrapper.classList.add('is-open');
  state.trigger.setAttribute('aria-expanded', 'true');
  positionMenu(state);
  const selected = state.menu.querySelector('.sw-select-option.is-selected') ?? state.menu.querySelector('.sw-select-option:not(:disabled)');
  selected?.scrollIntoView({ block: 'nearest' });
  selected?.focus({ preventScroll: true });
}

function enhanceSelect(select) {
  if (!(select instanceof HTMLSelectElement)) return;
  if (enhanced.has(select)) {
    syncState(enhanced.get(select));
    return;
  }
  if (select.multiple || select.size > 1 || select.dataset.nativeSelect === 'true') return;

  const wrapper = document.createElement('span');
  wrapper.className = 'sw-select';
  if (select.classList.contains('ds-switch')) wrapper.classList.add('is-compact');

  const trigger = document.createElement('button');
  trigger.type = 'button';
  trigger.className = 'sw-select-trigger';
  trigger.setAttribute('aria-haspopup', 'listbox');
  trigger.setAttribute('aria-expanded', 'false');

  const labelEl = document.createElement('span');
  labelEl.className = 'sw-select-label';
  const chevron = document.createElement('span');
  chevron.className = 'sw-select-chevron';
  chevron.innerHTML = CHEVRON_SVG;
  trigger.append(labelEl, chevron);

  const menu = document.createElement('div');
  menu.className = 'sw-select-menu';
  menu.setAttribute('role', 'listbox');

  const parent = select.parentNode;
  if (!parent) return;
  parent.insertBefore(wrapper, select);
  wrapper.append(select, trigger);
  select.classList.add('sw-select-native');
  select.tabIndex = -1;

  const state = { select, wrapper, trigger, labelEl, menu };
  enhanced.set(select, state);
  syncState(state);

  trigger.addEventListener('click', event => {
    event.preventDefault();
    event.stopPropagation();
    openState(state);
  });

  trigger.addEventListener('keydown', event => {
    if (['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(event.key)) {
      event.preventDefault();
      openState(state);
    }
  });

  menu.addEventListener('keydown', event => {
    const items = [...menu.querySelectorAll('.sw-select-option:not(:disabled)')];
    const currentIndex = items.indexOf(document.activeElement);
    if (event.key === 'Escape') {
      event.preventDefault();
      closeActive({ focusTrigger: true });
    } else if (event.key === 'ArrowDown') {
      event.preventDefault();
      items[Math.min(items.length - 1, currentIndex + 1)]?.focus({ preventScroll: true });
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      items[Math.max(0, currentIndex - 1)]?.focus({ preventScroll: true });
    } else if (event.key === 'Home') {
      event.preventDefault();
      items[0]?.focus({ preventScroll: true });
    } else if (event.key === 'End') {
      event.preventDefault();
      items[items.length - 1]?.focus({ preventScroll: true });
    } else if (event.key === 'Tab') {
      closeActive();
    }
  });

  select.addEventListener('change', () => syncState(state));
  select.addEventListener('focus', () => {
    if (!select.disabled) trigger.focus({ preventScroll: true });
  });

  const observer = new MutationObserver(() => syncState(state));
  observer.observe(select, { childList: true, subtree: true, attributes: true, attributeFilter: ['disabled', 'selected', 'aria-label'] });
}

function scan(root = document) {
  for (const select of root.querySelectorAll('select')) enhanceSelect(select);
}

// Intercept programmatic select.value / select.selectedIndex writes so custom label always stays accurate.
const valueDescriptor = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value');
if (valueDescriptor?.set && valueDescriptor?.get) {
  Object.defineProperty(HTMLSelectElement.prototype, 'value', {
    configurable: true,
    enumerable: true,
    get() { return valueDescriptor.get.call(this); },
    set(next) {
      valueDescriptor.set.call(this, next);
      const state = enhanced.get(this);
      if (state) syncState(state);
    },
  });
}

document.addEventListener('pointerdown', event => {
  if (!activeState) return;
  if (activeState.wrapper.contains(event.target) || activeState.menu.contains(event.target)) return;
  closeActive();
});

window.addEventListener('resize', () => {
  if (activeState) positionMenu(activeState);
});

window.addEventListener('scroll', event => {
  if (!activeState) return;
  if (activeState.menu.contains(event.target)) return;
  positionMenu(activeState);
}, true);

export function initCustomSelects() {
  scan(document);
  const domObserver = new MutationObserver(mutations => {
    for (const m of mutations) {
      for (const node of m.addedNodes) {
        if (!(node instanceof Element)) continue;
        if (node.tagName === 'SELECT') enhanceSelect(node);
        else if (node.querySelector('select')) scan(node);
      }
    }
  });
  domObserver.observe(document.body, { childList: true, subtree: true });
}

initCustomSelects();

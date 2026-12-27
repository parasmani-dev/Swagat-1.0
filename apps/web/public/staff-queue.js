const queue = document.querySelector('#cases');
const status = document.querySelector('#queue-status');
const refresh = document.querySelector('#refresh');
const isTriage = document.body.dataset.desk === 'triage';
const queueUrl = isTriage ? '/triage/cases' : '/staff/cases';
const action = isTriage ? 'accept' : 'assign';

if (!isTriage) {
  const registration = document.querySelector('#registration');
  const setup = document.querySelector('#pin-setup');
  fetch('/patient-mode').then(response => response.json()).then(mode => {
    const care = mode.profile === 'care';
    registration.hidden = !mode.patientPin || care;
    setup.hidden = !mode.patientPin || care;
    document.querySelector('#care-pin-help').hidden = !mode.patientPin || !care;
    document.querySelector('#id-recovery').hidden = !mode.patientPin;
  }).catch(() => { registration.hidden = true; });
  function connectForm(form, result, path) {
    form.addEventListener('submit', async event => {
      event.preventDefault();
      const button = form.querySelector('button');
      button.disabled = true;
      result.textContent = '';
      try {
        const response = await fetch(path, {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify(Object.fromEntries(new FormData(form))),
        });
        const data = await response.json();
        if (!response.ok) throw new Error(data.message);
        result.textContent = 'Patient ID ' + data.patientId;
        if (path !== '/staff/recover-id') {
          result.textContent += '. Within 10 minutes, call from the verified number, press star, then enter the ID and hash. Choose and repeat a six-digit PIN, ending each entry with hash.';
        }
        form.reset();
      } catch (error) {
        result.textContent = error.message;
      } finally {
        button.disabled = false;
      }
    });
  }
  connectForm(document.querySelector('#register'), document.querySelector('#registration-result'), '/staff/register');
  connectForm(document.querySelector('#recover'), document.querySelector('#pin-result'), '/staff/pin-setup');
  connectForm(document.querySelector('#recover-id'), document.querySelector('#id-result'), '/staff/recover-id');
}

async function loadCases(message = '') {
  refresh.disabled = true;
  try {
    const response = await fetch(queueUrl);
    if (!response.ok) throw new Error('Queue unavailable.');
    const cases = await response.json();
    const cards = cases.slice().reverse().map(item => {
      const card = document.createElement('article');
      card.className = 'card';
      const summary = document.createElement('h2');
      summary.textContent = item.summary;
      const details = document.createElement('p');
      details.textContent = item.status + ' · ' + item.priority + ' · Call ' + item.callId;
      if (item.departmentId) details.textContent += ' · Department ' + item.departmentId;
      if (item.status === 'ACCEPTED') details.textContent += ' · Staff accepted the case. Telephone connection unverified.';
      if (item.assigneeId) details.textContent += ' · Assigned to ' + item.assigneeId;
      if (item.transferStatus === 'NO_ANSWER') details.textContent += ' · Transfer: No answer';
      card.append(summary, details);
      if (item.status === (isTriage ? 'ASSIGNED' : 'OPEN')) {
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = isTriage ? 'Accept case' : 'Assign to primary triage nurse';
        button.addEventListener('click', () => changeCase(item.caseId, button));
        card.append(button);
      }
      return card;
    });
    queue.replaceChildren(...cards);
    const count = cases.length === 1 ? '1 case' : cases.length + ' cases';
    status.textContent = message ? message + ' ' + count : count;
  } catch {
    status.textContent = 'Could not refresh cases. Try again.';
  } finally {
    refresh.disabled = false;
  }
}

async function changeCase(caseId, button) {
  if (refresh.disabled) return;
  refresh.disabled = true;
  button.disabled = true;
  try {
    const response = await fetch(queueUrl + '/' + encodeURIComponent(caseId) + '/' + action, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    });
    if (!response.ok) {
      const result = await response.json();
      await loadCases(result.message ?? 'Could not ' + action + ' the case.');
      return;
    }
    await loadCases(isTriage ? 'Case accepted.' : 'Case assigned.');
  } catch {
    status.textContent = 'Could not confirm the update. Refresh the queue.';
  } finally {
    refresh.disabled = false;
    button.disabled = false;
  }
}

refresh.addEventListener('click', () => loadCases());
loadCases();

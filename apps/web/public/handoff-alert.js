export function createHandoffAlert(state, heading) {
  let audio, dismissed = new Set(), visible = '';
  const notice = document.createElement('section');
  notice.className = 'handoff-alert';
  notice.hidden = true;
  const message = document.createElement('strong');
  message.setAttribute('role','alert');
  const sound = document.createElement('button');
  sound.textContent = 'Enable alert sound';
  sound.type = 'button';
  const dismiss = document.createElement('button');
  dismiss.textContent = 'Dismiss';
  notice.append(message,sound,dismiss);
  function beep() {
    if (audio?.state !== 'running') return;
    const tone = audio.createOscillator(), gain = audio.createGain();
    tone.frequency.value = 740;
    gain.gain.setValueAtTime(0.12,audio.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001,audio.currentTime+0.4);
    tone.connect(gain).connect(audio.destination);
    tone.start(); tone.stop(audio.currentTime+0.4);
  }
  async function enable() {
    try {
      audio ??= new AudioContext();
      await audio.resume();
      sound.hidden = audio.state === 'running';
    } catch { sound.textContent = 'Sound unavailable'; }
  }
  document.addEventListener('click',enable,{once:true});
  sound.onclick = async () => { await enable(); beep(); };
  document.body.append(notice);
  let active = [];
  dismiss.onclick = () => { active.forEach(id=>dismissed.add(id)); notice.hidden=true; };
  return rows => {
    const pending = rows.filter(row=>row.status===state);
    const ids = new Set(pending.map(row=>row.caseId));
    dismissed = new Set([...dismissed].filter(id=>ids.has(id)));
    const fresh = pending.filter(row=>!dismissed.has(row.caseId));
    active = fresh.map(row=>row.caseId).sort();
    const signature = JSON.stringify(active);
    notice.hidden = !active.length;
    if (signature !== visible && active.length) {
      message.textContent = heading+' · '+active.length+' pending · '+fresh.map(row=>row.priority).join(', ');
      beep();
    }
    visible = signature;
  };
}

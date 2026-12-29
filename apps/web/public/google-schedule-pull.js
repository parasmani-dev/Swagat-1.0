import { accountRequest } from './account-auth.js?v=auto-logout';
import { watchScheduleAvailability } from './schedule-availability-watch.js';

export async function installGoogleSchedulePull() {
  const download = document.getElementById('download');
  const input = document.getElementById('csv');
  const validate = document.getElementById('validate');
  const sync = document.getElementById('sync');
  if (!download || !input || !validate || !sync) return;
  try {
    const config = await accountRequest('/frontend-config');
    if (config.googleScheduleAutoSyncMisconfigured) {
      const notice = document.createElement('p');
      notice.setAttribute('role', 'status');
      notice.textContent = 'Google Sheets auto-sync is disabled. Check the missing or invalid settings in the Render startup logs.';
      download.before(notice);
    }
    if (!config.googleSchedulePull) return;
  } catch { return; }

  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = 'Pull from Google Sheets';
  const status = document.createElement('p');
  status.setAttribute('role', 'status');
  download.after(button, status);

  button.onclick = async () => {
    for (const control of [button, input, validate, sync]) control.disabled = true;
    status.textContent = 'Pulling the configured tab…';
    input.value = '';
    try {
      const result = await accountRequest('/v1/staff/schedule/google-sheet', { method: 'POST', body: {} });
      // Use the same file-input path as a supervisor's CSV upload.
      const transfer = new DataTransfer();
      transfer.items.add(new File([result.csv], 'google-sheets-allocations.csv', { type: 'text/csv' }));
      input.files = transfer.files;
      await input.onchange?.();
      const normalized = result.normalizedStatuses
        ? ' “Unavailable” was converted to “blocked” on ' + result.normalizedStatuses + ' row(s).' : '';
      status.textContent = 'Pulled ' + result.rows + ' slots.' + normalized + ' Validate and review the change count before syncing.';
    } catch (error) {
      await input.onchange?.();
      document.getElementById('preview').textContent = 'No schedule loaded. Pull again or choose a CSV.';
      status.textContent = error.message;
    } finally {
      for (const control of [button, input, validate]) control.disabled = false;
    }
  };
}

void installGoogleSchedulePull();
const autoStatus=document.createElement('p');
autoStatus.setAttribute('role','status');
document.querySelector('#preview')?.before(autoStatus);
void watchScheduleAvailability({
  onChange(){
    const refresh=document.getElementById('refresh');
    if(!refresh||refresh.disabled)return false;
    return refresh.onclick?.();
  },
  onStatus({revision,error}){
    const message=error
      ? 'Auto-sync could not apply the latest sheet. No pending edits were saved ('+error+'). Correct the sheet or check Render settings.'
      : revision==='0'?'Waiting for the first Google Sheets read.':'Google Sheets auto-sync is active.';
    if(autoStatus.textContent!==message)autoStatus.textContent=message;
  },
});

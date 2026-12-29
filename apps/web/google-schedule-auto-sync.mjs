export function createGoogleScheduleAutoSync({pull,allocations,sourceId,intervalMs}){
  let timer, running, stopped=true, lastError=null;
  async function poll(){
    const expectedRevision=await allocations.googleSheetRevision(sourceId);
    const {csv}=await pull();
    return allocations.syncGoogleSheetEdits({sourceId,expectedRevision,csv});
  }
  function tick(){
    if(stopped)return;
    running=poll().then(()=>{lastError=null;}).catch(error=>{
      lastError=error.code??'SHEET_SYNC_FAILED';
      console.warn('Google Sheets auto-sync paused for this pull:',lastError);
    }).finally(()=>{
      if(!stopped)timer=setTimeout(tick,intervalMs).unref();
    });
  }
  return {
    revision:()=>allocations.googleSheetRevision(sourceId),
    error:()=>lastError,
    start(){if(stopped){stopped=false;tick();}},
    async stop(){stopped=true;clearTimeout(timer);await running;},
  };
}

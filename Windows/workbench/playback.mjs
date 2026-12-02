export const playbackRates = Object.freeze([0.5, 0.75, 1, 1.25, 1.5, 2]);
export function installPlaybackIPC({handle,library,preferences,savePreferences}) {
  handle('library:playbackMark',async(id,operation,time)=>{
    if(!Number.isInteger(id)||id<0||id>0xffffffff)throw new Error('Invalid recording ID');
    if(!['add','remove'].includes(operation)||!Number.isFinite(time)||time<0)throw new Error('Invalid mark');
    return library.mutate(records=>{
      const record=records.find(item=>item.id===id);if(!record)throw new Error('Recording not found');
      if(operation==='remove')record.marks=(record.marks||[]).filter(mark=>mark!==time);
      else {
        const merged=[];
        for(const mark of [...(record.marks||[]),time].sort((a,b)=>a-b))if(!merged.length||mark-merged.at(-1)>=2)merged.push(mark);
        record.marks=merged;
      }
      return {id:record.id,marks:[...record.marks]};
    });
  });
  let pending=Promise.resolve();
  handle('settings:playbackRate',rate=>{
    if(!playbackRates.includes(rate))throw new Error('Invalid playback rate');
    const next=pending.then(()=>savePreferences({playRate:rate}));pending=next.catch(()=>{});
    return next.then(()=>preferences().playRate);
  });
}

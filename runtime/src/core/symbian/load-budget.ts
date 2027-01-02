export const MAX_FRAME_STEPS=16_000_000;
export const MAX_UI_START_STEPS=256_000_000;
const chunk=2*MAX_FRAME_STEPS;
const stepsPerByte=1024;

/** A decoder can consume a single compressed file over multiple cooperative
 * yields. Charge only the bytes used for each tranche, never the entire read
 * up front. Preserve the small-resource policy (512 new bytes per yield)
 * within the UI ceiling. One last tranche requires full byte funding. */
export function resourceContinuation(steps:number,bytesRead:number,charged:number){
  if(bytesRead-charged<512)return;
  const funded=MAX_FRAME_STEPS+bytesRead*stepsPerByte;
  const ceiling=Math.min(MAX_UI_START_STEPS+chunk,Math.max(MAX_UI_START_STEPS,funded));
  const next=Math.min(ceiling,steps+chunk);
  if(next<=steps)return;
  const spent=Math.ceil((next-MAX_FRAME_STEPS)/stepsPerByte);
  return {steps:next,charged:Math.min(bytesRead,Math.max(charged+512,spent))};
}

/** Preserve a card filename or name a new, timestamped capture or backup. */
export function downloadBlob(blob:Blob,name:string,extension?:string){
  const link=document.createElement('a');
  const safe=(s:string)=>s.replace(/[\\/:*?"<>|\x00-\x1f]/g,'_');
  const title=safe(name);
  link.download=extension
    ? (title.trim().slice(0,60)||'Retro')+'-'+new Date().toISOString().replaceAll(':','-')+'.'+safe(extension)
    : title||'Retro';
  const url=link.href=URL.createObjectURL(blob);
  try{link.click();}
  finally{window.setTimeout(()=>URL.revokeObjectURL(url),extension?10000:30000);}
}

// LCDUI and the Java/MRP renderers round the physical width before choosing
// an integer scale. Symbian rounds the ratio itself in the session API.
export function measureLcdScale(canvas:HTMLCanvasElement,logicalWidth:number,
    {roundPixels=false,fallbackToParent=false}:{roundPixels?:boolean;fallbackToParent?:boolean}={}){
  let width=canvas.getBoundingClientRect().width;
  if(!width&&fallbackToParent)width=canvas.parentElement?.getBoundingClientRect().width||logicalWidth;
  const pixels=width*(window.devicePixelRatio||1);
  return (roundPixels?Math.round(pixels):pixels)/logicalWidth;
}

// Browser zoom and moving between monitors may change the DPR without
// resizing the CSS box. Re-arm the query at each new resolution.
export function observeDisplayDpr(update:(ratio:number)=>void){
  let resolution:MediaQueryList|undefined;
  function sync(){
    resolution?.removeEventListener('change',sync);
    const ratio=window.devicePixelRatio||1;
    resolution=window.matchMedia?.('(resolution: '+ratio+'dppx)');
    resolution?.addEventListener('change',sync);
    update(ratio);
  }
  sync();
  return ()=>resolution?.removeEventListener('change',sync);
}

/** Notify immediately, then on element size, viewport or DPR changes. */
export function observeLcdSize(canvas:HTMLCanvasElement,resize:()=>void,observeParent=false){
  const stopDpr=observeDisplayDpr(resize);
  const observer=new ResizeObserver(resize);
  observer.observe(canvas);
  if(observeParent&&canvas.parentElement)observer.observe(canvas.parentElement);
  window.addEventListener('resize',resize);
  return ()=>{
    stopDpr();
    observer.disconnect();
    window.removeEventListener('resize',resize);
  };
}

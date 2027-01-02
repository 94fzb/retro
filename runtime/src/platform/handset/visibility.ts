// SPDX-License-Identifier: MIT
/** A page in the back/forward cache can be away even while document.hidden is false. */
export function observePageVisibility(change:(hidden:boolean)=>void){
  let away=false;
  const update=()=>change(away||document.hidden);
  const hide=()=>{away=true;update();};
  const show=()=>{away=false;update();};
  document.addEventListener('visibilitychange',update);
  window.addEventListener('pagehide',hide);
  window.addEventListener('pageshow',show);
  update();
  return ()=>{
    document.removeEventListener('visibilitychange',update);
    window.removeEventListener('pagehide',hide);
    window.removeEventListener('pageshow',show);
  };
}

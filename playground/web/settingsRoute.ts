import type {Environment} from '../../web/shared/catalog';

// Keep one history entry per drawer visit, even when switching tabs.
export function showSettings(page:Environment,key:string){
  const hash='#'+page+'/'+key;
  if(location.hash===hash)return;
  const oldURL=location.href;
  if(location.hash.startsWith('#'+page+'/'))history.replaceState(history.state,'',hash);
  else history.pushState({retroDrawer:page},'',hash);
  window.dispatchEvent(new HashChangeEvent('hashchange',{oldURL,newURL:location.href}));
}

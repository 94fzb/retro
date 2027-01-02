// A generic LCDUI form also contains a hidden IME. Only a real, open
// editor should reclaim the keyboard after a workbench dialog closes.
export function restorePlayerFocus(trigger:HTMLElement|null,opener?:Element|null){
  if(!trigger?.isConnected||document.querySelector('dialog[open]'))return;
  const player=trigger.closest<HTMLElement>('.retro-player[data-state="running"]');
  const previous=opener instanceof HTMLElement&&opener.isConnected&&opener!==document.body?opener:trigger;
  const editor=player?.querySelector<HTMLElement>('.lcd-editor .lcd-ime:not(:disabled),form input:not(:disabled)');
  const screen=player?.querySelector<HTMLElement>('[data-player-focus]:not([hidden])');
  (editor??screen??player??previous).focus({preventScroll:true});
}

export function focusScreen(screen:HTMLCanvasElement|null){
  if(!screen||screen.closest('dialog:not([open])'))return;
  const front=document.querySelector('dialog[open]');
  if(front&&!front.contains(screen))return;
  const ime=screen.parentElement?.querySelector<HTMLElement>('.lcd-editor .lcd-ime:not(:disabled)');
  const target=ime??(screen.hidden?screen.closest<HTMLElement>('.retro-player'):screen);
  if(document.activeElement!==target)target?.focus({preventScroll:true});
}

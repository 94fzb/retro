// Shared logical-pixel model for high-level handset controls.
export type UIItem = { id:number; kind:'text'|'choice'|'string'|'gauge'|'image'|'spacer'|'date'|'custom';revision?:number;traversalRevision?:number;traversalRect?:number[]; label:string; text?:string; image?:number;alt?:string;appearance?:number;layout?:number;preferredSize?:[number,number];width?:number;height?:number;mode?:number;font?:{size:number;style:number;face:number}; maxSize?:number; constraints?:number; caret?:number; options?:string[]; images?:(number|null)[]; fonts?:({size:number;style:number;face:number}|null)[];fitPolicy?:number;flags?:boolean[]; type?:number; selected?:number;value?:number;maxValue?:number;interactive?:boolean; commands?:{id:number;label:string}[]; defaultCommand?:number };
export type UIScreen = { id:number; kind:'form'|'textbox'|'list'|'alert'; title:string; ticker?:string; selected:number; items:UIItem[]; page?:{rowHeight:number; indicator?:string} };
export type UIInput = {screenId:number;id:number;overflow?:boolean;focus?:boolean;visible?:boolean;visibleRect?:number[];pointer?:'pointerPressed'|'pointerReleased'|'pointerDragged';x?:number;y?:number;value?:string|number;index?:number;selected?:boolean;caret?:number;activate?:boolean;commandId?:number};
export interface LcdCommand {label:string; type?:number; priority?:number}
export type LcdPage={screen:UIScreen;commands:LcdCommand[]};

export const lcdLayout={title:28,softbar:26,ticker:19,inset:7,line:17} as const;
export const lcdColors={
  paper:'#171717',ink:'#ededed',accent:'#ff4343',barTop:'#282828',barBottom:'#101010',
  divider:'#525252',selection:'#91242a',selectionInk:'#ffffff',field:'#242424',focus:'#ff6363',
} as const;

export function lcdPageRows(height:number,rowHeight:number){
  return Math.max(1,Math.floor((height-lcdLayout.title-lcdLayout.softbar)/rowHeight));
}

// The centre third on a paged screen carries its page counter, not a command.
export function lcdSoftkeyAt(width:number,height:number,x:number,y:number,paged=false){
  if(x<0||x>=width||y<height-lcdLayout.softbar||y>=height)return;
  if(!paged)return x<width/2?'left':'right';
  if(x<width/3)return 'left';
  if(x>=width*2/3)return 'right';
}

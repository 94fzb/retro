import type {UIItem} from './ui';

// Appearance is a MIDP hint. A plain item with a Command is still actionable.
export function controlFor(item:UIItem, popupList:boolean) {
  switch(item.kind){
    case 'text': return (item.constraints??0)&131072?'readonly':'field';
    case 'date': return 'field';
    case 'choice':
      if(item.type===4 && !popupList)return 'popup';
      if(item.type===2)return 'checkbox';
      return item.type===3?'implicit':'radio';
    case 'string': case 'image':
      if(item.appearance===2)return 'button';
      if(item.appearance===1 || item.defaultCommand!=null || item.commands?.length)return 'link';
      return 'plain';
    default: return item.kind;
  }
}

export function drawChoiceMark(ctx:CanvasRenderingContext2D, x:number, y:number, multiple:boolean, checked:boolean, color:string){
  ctx.save();ctx.strokeStyle=color;ctx.fillStyle=color;ctx.lineWidth=1;
  if(multiple){
    ctx.strokeRect(x+.5,y+.5,10,10);
    if(checked){
      ctx.lineWidth=2;ctx.beginPath();ctx.moveTo(x+2,y+5);ctx.lineTo(x+4.5,y+8);ctx.lineTo(x+9,y+2);ctx.stroke();
    }
  }else{
    ctx.beginPath();ctx.arc(x+5.5,y+5.5,5,0,Math.PI*2);ctx.stroke();
    if(checked){ctx.beginPath();ctx.arc(x+5.5,y+5.5,2.5,0,Math.PI*2);ctx.fill();}
  }
  ctx.restore();
}

export function drawGauge(ctx:CanvasRenderingContext2D,item:UIItem,x:number,y:number,width:number,track:string,fill:string){
  const max=item.maxValue??0,value=item.value??0;
  ctx.fillStyle=track;ctx.fillRect(x,y,width,6);
  ctx.fillStyle=fill;
  if(max>0){
    const pixels=Math.round(width*value/max);
    ctx.fillRect(x,y,pixels,6);
    if(item.interactive)ctx.fillRect(x+Math.max(0,Math.min(width-3,pixels-1)),y-2,3,10);
  }else if(value>=2){
    for(let i=1;i<width;i+=8)ctx.fillRect(x+i,y+1,Math.min(4,width-i),4);
  }
}

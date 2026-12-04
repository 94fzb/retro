import { useEffect, useRef, useState } from 'react';
import type {UIItem, UIScreen, UIInput} from '../../src/platform/ui';
import {TextInput} from './TextInput';
type ImageSource=(id:number)=>Promise<HTMLCanvasElement|ImageBitmap|undefined>;
function ChoiceImage({id,scale,source,alt,revision}:{id:number;scale:number;source?:ImageSource;alt?:string;revision?:number}){
  const canvas=useRef<HTMLCanvasElement>(null);const [failed,setFailed]=useState(false);
  useEffect(()=>{let cancelled=false;void source?.(id).then(image=>{if(cancelled)return;if(!image){setFailed(true);return;}if(!canvas.current)return;setFailed(false);const c=canvas.current;c.width=image.width;c.height=image.height;c.style.width=image.width*scale+'px';c.style.height=image.height*scale+'px';c.getContext('2d')?.drawImage(image,0,0);}).catch(()=>{if(!cancelled)setFailed(true);});return()=>{cancelled=true;};},[id,scale,source,revision]);
  return <>{failed&&alt&&<span>{alt}</span>}<canvas ref={canvas} width={0} height={0} role={alt?'img':undefined} aria-label={alt} aria-hidden={alt?undefined:true} style={{verticalAlign:'middle',maxWidth:'100%',imageRendering:'pixelated',marginRight:4}}/></>;
}
function CustomControl({item,scale,source,disabled,update,commands,style}:{item:UIItem;scale:number;source?:ImageSource;disabled:boolean;update:(input:Omit<UIInput,'id'|'screenId'>)=>void;commands:React.ReactNode;style:React.CSSProperties}) {
  const content=useRef<HTMLDivElement>(null),sender=useRef(update),region=useRef<HTMLSpanElement>(null);
  sender.current=update;
  useEffect(()=>{
    const element=content.current,root=element?.closest('.midp-screen');if(!element||!root)return;
    let previous='';const report=()=>{
      const r=element.getBoundingClientRect(),v=root.getBoundingClientRect(),x=Math.max(r.left,v.left),y=Math.max(r.top,v.top),w=Math.max(0,Math.min(r.right,v.right)-x),h=Math.max(0,Math.min(r.bottom,v.bottom)-y);
      const value={visible:w>0&&h>0,visibleRect:[Math.max(0,Math.floor((x-r.left)/scale)),Math.max(0,Math.floor((y-r.top)/scale)),Math.ceil(w/scale),Math.ceil(h/scale)]},signature=JSON.stringify(value);
      if(signature!==previous){previous=signature;sender.current(value);}
    };
    const observer=new IntersectionObserver(report,{root});observer.observe(element);const resize=new ResizeObserver(report);resize.observe(element);resize.observe(root);root.addEventListener('scroll',report);report();
    return()=>{observer.disconnect();resize.disconnect();root.removeEventListener('scroll',report);};
  },[item.id,item.width,item.height,scale]);
  useEffect(()=>{region.current?.scrollIntoView({block:'nearest',inline:'nearest'});},[item.traversalRevision,scale]);
  const pointer=(event:React.PointerEvent<HTMLDivElement>,name:'pointerPressed'|'pointerReleased'|'pointerDragged')=>{
    if(disabled)return;const element=event.currentTarget;
    if(name==='pointerPressed'){if(event.button!==0)return;element.setPointerCapture(event.pointerId);element.focus({preventScroll:true});}
    else if(!element.hasPointerCapture(event.pointerId))return;
    event.preventDefault();const rect=element.getBoundingClientRect();update({pointer:name,x:Math.floor((event.clientX-rect.left)/scale),y:Math.floor((event.clientY-rect.top)/scale)});
    if(name==='pointerReleased')element.releasePointerCapture(event.pointerId);
  };
  const rect=item.traversalRect;
  return <div data-midp-item={item.id} className="midp-string" style={style}>{item.label&&<b>{item.label}<br/></b>}<div ref={content} tabIndex={disabled?-1:0} role="group" aria-label={item.label||'自绘控件'} aria-disabled={disabled} style={{position:'relative',width:(item.width||0)*scale,height:(item.height||0)*scale,touchAction:'none',outlineOffset:2}} onPointerDown={e=>pointer(e,'pointerPressed')} onPointerMove={e=>pointer(e,'pointerDragged')} onPointerUp={e=>pointer(e,'pointerReleased')} onPointerCancel={e=>pointer(e,'pointerReleased')}>
    {item.image&&<ChoiceImage id={item.image} revision={item.revision} scale={scale} source={source}/>}{rect&&<span ref={region} aria-hidden="true" style={{position:'absolute',pointerEvents:'none',left:rect[0]*scale,top:rect[1]*scale,width:Math.max(1,rect[2])*scale,height:Math.max(1,rect[3])*scale}}/>}
  </div>{commands}</div>;
}
function TextEditor({item,multiline,edit,commands,style}:{item:UIItem;multiline:boolean;style?:React.CSSProperties;commands?:React.ReactNode;edit:(value:string,caret:number)=>void}) {
  const constraints=item.constraints||0,kind=constraints&65535;
  const inputMode=kind===1?'email':kind===2?'numeric':kind===3?'tel':kind===4?'url':kind===5?'decimal':'text';
  return <div data-midp-item={item.id} tabIndex={-1} className="midp-text" style={style}><TextInput value={item.text||''} label={item.label||(multiline?'内容':'输入')} maxLength={item.maxSize} caret={item.caret} multiline={multiline} password={!!(constraints&65536)} readOnly={!!(constraints&131072)} inputMode={inputMode} onEdit={edit}/>{commands}</div>;
}
export function HighLevelScreen({screen,scale,disabled,send,imageSource,handsetWindow=false}:{handsetWindow?:boolean;screen:UIScreen;scale:number;disabled:boolean;send:(input:UIInput)=>void;imageSource?:ImageSource}) {
  const root=useRef<HTMLDivElement>(null);
  const overflow=useRef<boolean|undefined>(undefined);
  useEffect(()=>{if(screen.kind!=='alert'||disabled)return;const element=root.current;if(!element)return;const measure=()=>{const value=element.scrollHeight>element.clientHeight+1;if(value!==overflow.current){overflow.current=value;send({screenId:screen.id,id:screen.id,overflow:value});}};measure();const observer=new ResizeObserver(measure);observer.observe(element);if(element.lastElementChild)observer.observe(element.lastElementChild);return()=>observer.disconnect();},[screen,disabled,send]);
  const focusId=screen.kind==='form'?screen.items[screen.selected]?.id:undefined;
  useEffect(()=>{if(focusId==null||disabled)return;const item=root.current?.querySelector<HTMLElement>(`[data-midp-item="${focusId}"]`);item?.scrollIntoView({block:'nearest'});(item?.querySelector<HTMLElement>('input,textarea,select,button,[tabindex="0"]')||item)?.focus({preventScroll:true});},[screen.id,focusId,disabled]);
  const listIndex=screen.kind==='list'?screen.selected:-1;
  useEffect(()=>{
    if(!handsetWindow||listIndex<0)return;
    const node=root.current, row=node?.querySelector<HTMLElement>('.midp-choice button.selected');
    if(node&&row){const top=row.getBoundingClientRect().top-node.getBoundingClientRect().top;if(top<0)node.scrollTop+=top;else if(top+row.offsetHeight>node.clientHeight)node.scrollTop+=top+row.offsetHeight-node.clientHeight;}
  },[screen.id,listIndex,handsetWindow]);
  return <div ref={root} className="midp-screen" style={{fontSize:14*scale}} aria-label="Java 软件表单">
    <div className="midp-title native-screen-title">{screen.title}</div>
    {screen.ticker&&<div className="midp-ticker">{screen.ticker}</div>}
    <fieldset disabled={disabled} className="midp-items" onFocusCapture={event=>{if(disabled||screen.kind!=='form')return;const id=Number((event.target as HTMLElement).closest('[data-midp-item]')?.getAttribute('data-midp-item'));if(id&&id!==focusId)send({screenId:screen.id,id,focus:true});}}>{screen.items.map(item=>{
      const update=(input:Omit<UIInput,'id'|'screenId'>)=>send({screenId:screen.id,id:item.id,...input});
      const font=item.font,fontStyle:React.CSSProperties=font?{fontSize:(font.size===8?12:font.size===16?20:16)*scale,fontFamily:font.face===32?'monospace':undefined,fontWeight:font.style&1?'bold':'normal',fontStyle:font.style&2?'italic':'normal',textDecoration:font.style&4?'underline':undefined}:{};
      const itemStyle:React.CSSProperties={...fontStyle,boxSizing:'border-box',maxWidth:'100%',width:item.preferredSize&&item.preferredSize[0]>=0?item.preferredSize[0]*scale:undefined,textAlign:(item.layout||0)&3?(['left','right','center'] as const)[((item.layout||0)&3)-1]:undefined,minHeight:item.preferredSize&&item.preferredSize[1]>=0?item.preferredSize[1]*scale:undefined};
      const action=item.defaultCommand==null?undefined:item.commands?.find(c=>c.id===item.defaultCommand);
      const commands=(handsetWindow&&screen.kind==='list'?[]:item.commands||[]).filter(c=>(!handsetWindow||c.label.trim())&&(!(handsetWindow||item.appearance)||c!==action)).map(c=><button key={c.id} onClick={()=>update({activate:true,commandId:c.id})}>{c.label}</button>);
      if(item.kind==='custom')return <CustomControl key={item.id} item={item} scale={scale} source={imageSource} disabled={disabled} update={update} commands={commands} style={itemStyle}/>;
      if(item.kind==='spacer')return <div key={item.id} aria-hidden="true" style={{width:(item.width||0)*scale,height:(item.height||0)*scale,maxWidth:'100%'}}/>;
      if(item.kind==='date')return <label key={item.id} data-midp-item={item.id} className="midp-text" style={itemStyle}><span>{item.label||'日期 / 时间'}</span><input aria-label={item.label||'日期 / 时间'} type={item.mode===1?'date':item.mode===2?'time':'datetime-local'} step={item.mode===1?undefined:60} value={item.text||''} onChange={e=>update({value:e.target.value})}/>{commands}</label>;
      if(item.kind==='image'){const picture=item.image?<ChoiceImage id={item.image} scale={scale} source={imageSource} alt={item.alt||item.label||'图片'}/>:<span>{item.alt}</span>;return <div key={item.id} data-midp-item={item.id} tabIndex={-1} className="midp-string" style={itemStyle}>{item.label&&<b>{item.label}<br/></b>}{action&&item.appearance?<button style={{font:'inherit',color:item.appearance===1?'#000080':undefined,textDecoration:item.appearance===1?'underline':undefined}} onClick={()=>update({activate:true,commandId:action.id})}>{picture}</button>:picture}{commands}</div>;}
      if(item.kind==='text')return <TextEditor key={item.id} item={item} multiline={screen.kind==='textbox'} edit={(value,caret)=>update({value,caret})} commands={commands} style={itemStyle}/>;
      if(item.kind==='gauge')return <label key={item.id} data-midp-item={item.id} tabIndex={-1} className="midp-string" style={itemStyle}>{item.label}{item.interactive?<input aria-label={item.label||'数值'} type="range" min={0} max={item.maxValue} value={item.value} onChange={e=>update({value:Number(e.target.value)})}/>:<progress aria-label={item.label||'进度'} max={item.maxValue===-1?1:item.maxValue} value={item.maxValue===-1?((item.value??0)<2?0:undefined):item.value}/>}<span>{item.text}</span>{commands}</label>;
      if(item.kind==='choice'){
        const content=(text:string,index:number)=>{const font=item.fonts?.[index],image=item.images?.[index];return <span style={{whiteSpace:item.fitPolicy===2?'nowrap':'normal',fontSize:font?(font.size===8?12:font.size===16?20:16)*scale:undefined,fontWeight:font?.style&&font.style&1?'bold':undefined,fontStyle:font?.style&&font.style&2?'italic':undefined,textDecoration:font?.style&&font.style&4?'underline':undefined}}>{image&&<ChoiceImage id={image} scale={scale} source={imageSource}/>}{text}</span>;};
        return <fieldset key={item.id} data-midp-item={item.id} tabIndex={-1} className="midp-choice" style={itemStyle}>{item.label&&<legend>{item.label}</legend>}{item.type===4?<><select aria-label={item.label||'选择'} value={item.selected} onChange={e=>update({index:Number(e.target.value),selected:true})}>{item.options?.map((text,i)=><option key={i} value={i}>{text}</option>)}</select>{item.images?.[item.selected??-1]&&<ChoiceImage id={item.images[item.selected!]!} scale={scale} source={imageSource}/>}</>:item.options?.map((text,index)=>item.type===3?<button key={index} className={item.selected===index?'selected':''} onClick={()=>update({index,selected:true,activate:true})}>{content(text,index)}</button>:<label key={index}><input type={item.type===2?'checkbox':'radio'} name={'choice-'+item.id} checked={!!item.flags?.[index]} onChange={e=>update({index,selected:e.target.checked})}/>{content(text,index)}</label>)}{commands}</fieldset>;
      }
      return <div key={item.id} data-midp-item={item.id} tabIndex={-1} className="midp-string" style={itemStyle}>{item.label&&<b>{item.label}<br/></b>}{action&&item.appearance?<button style={{...fontStyle,color:item.appearance===1?'#000080':undefined,textDecoration:item.appearance===1?'underline':fontStyle.textDecoration}} onClick={()=>update({activate:true,commandId:action.id})}>{item.text}</button>:item.text}{commands}</div>;
    })}</fieldset>
  </div>;
}

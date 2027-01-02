import type {HttpResult} from '../http-bridge';
import type {SessionSnapshot} from './session-metrics';

type Field=readonly [string,string];

/** Permission is a setting. Only a completed guest request can establish
 * the outcome. Rendering this status never probes the host or the network. */
export function playerHttpStatus(allowed:boolean,event?:HttpResult & {count:number}){
  if(!allowed)return {summary:'离线运行'};
  if(!event)return {summary:'运行中'};
  const prefix='第 '+event.count+' 次请求 · ';
  if('status' in event)return {
    summary:'目标返回 HTTP '+event.status,
    detail:prefix+'HTTP '+event.status+' · 收到 '+event.bytes+' 字节',
  };
  if(event.error==='unreachable')return {
    summary:'目标地址不可达',
    detail:prefix+'目标地址不可达，域名解析未得到可连接的地址。',
  };
  if(event.error==='blocked')return {
    summary:'HTTP 请求被代理拦截',
    detail:prefix+'代理拦截了请求（403），请检查访问来源和目标地址是否允许。',
  };
  return {summary:'HTTP 请求失败',detail:prefix+'请求失败，请检查代理和目标服务是否可用。'};
}

/** Only include diagnostic text. Fields and events are part of the copyable report. */
export interface PlayerDebugData {
  platform:string;
  title:string;
  status:string;
  source:string;
  size?:readonly [number,number];
  file?:Pick<File,'size'>;
  fields?:readonly Field[];
  events?:readonly string[];
  session?:Readonly<SessionSnapshot>;
}

export interface PlayerDebugReport {
  details:readonly Field[];
  records:readonly string[];
  text:string;
}

const clock=new Intl.DateTimeFormat('zh-CN',{hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'});
const short=(line:string)=>line.length>1024?line.slice(0,1024)+'…':line;

export function appendPlayerStatus(history:readonly string[],status:string,at=new Date()){
  return [...history.slice(-23),clock.format(at)+'  '+short(status)];
}

/** Never extract DOM content, screenshots, editor values, file names or save data. */
export function playerDebugReport({platform,title,status,source,size,file,fields=[],events=[],session}:PlayerDebugData,
  history:readonly string[]=[]):PlayerDebugReport{
  const details:Field[]=[['来源',source]];
  if(size)details.push(['逻辑屏幕',size.join(' × ')]);
  if(file)details.push(['文件大小',file.size.toLocaleString('zh-CN')+' 字节']);
  details.push(...fields);
  if(session){
    const ms=(value:number)=>Math.round(value).toLocaleString('zh-CN')+' ms';
    const stages=[['文件就绪',session.loadedMs],['内核就绪',session.readyMs],
      ['首帧',session.firstFrameMs],['输入就绪',session.interactiveMs]] as const;
    for(const [label,value] of stages)if(value!==undefined)details.push([label,ms(value)]);
    details.push(['前台耗时',ms(session.activeMs)],['暂停与等待',ms(session.inactiveMs)]);
    if(session.firstFrameMs!==undefined){
      details.push(['画面更新',session.frames+' 帧'+(session.fps===undefined?'':' · '+session.fps+' FPS')]);
    }
    if(session.instructions!==undefined)details.push(['指令采样',session.instructions.toLocaleString('zh-CN')+' 条']);
    if(session.batterySource)details.push(['电量来源',session.batterySource==='browser'?'浏览器':'模拟电池']);
    if(session.cardAccess)details.push(['文件权限',({
      private:'仅私有盘',shared:'本次可访问共享卡','on-demand':'按需访问共享卡',
    })[session.cardAccess]]);
    if(session.audioOutput)details.push(['音频输出',({
      unavailable:'不可用',muted:'已静音',waiting:'等待浏览器开启',running:'音频上下文已开启',paused:'已暂停',
    })[session.audioOutput]]);
    const mib=(value:number)=>(value/1048576).toFixed(2)+' MiB';
    if(session.cardMountBytes!==undefined)details.push(['挂载时卡镜像分配',mib(session.cardMountBytes)]);
    if(session.allocatedBytes!==undefined)details.push(['累计分配',mib(session.allocatedBytes)]);
    for(const [name,usage] of [['模拟 RAM',session.ram],['主线程堆',session.heap],['应用堆',session.appHeap]] as const){
      if(usage)details.push([name,mib(usage.used)+' · 峰值 '+mib(usage.peak)]);
    }
    if(session.outcome)details.push(['会话结果',({cancelled:'取消启动',stopped:'手动停止',failed:'运行失败',exited:'正常退出'})[session.outcome]]);
  }
  const records=[...history.slice(-24),...events.slice(-12).map(short)];
  const text=[platform+' · '+title,'状态　'+short(status),
    ...details.map(([label,value])=>label+'　'+value),'运行记录',...records].join('\n');
  return {details,records,text};
}

export async function copyPlayerDebug(report:PlayerDebugReport,container?:HTMLElement){
  if(navigator.clipboard?.writeText)return navigator.clipboard.writeText(report.text);
  // Plain HTTP LAN previews have no Clipboard API. Select inside the active
  // modal, since everything outside a native dialog is inert.
  const area=document.createElement('textarea');
  area.value=report.text;
  area.style.cssText='position:fixed;opacity:0;pointer-events:none';
  const previous=document.activeElement;
  (container??document.body).append(area);
  try{
    area.select();
    if(!document.execCommand('copy'))throw new Error('复制失败');
  }finally{
    area.remove();
    if(previous instanceof HTMLElement)previous.focus({preventScroll:true});
  }
}

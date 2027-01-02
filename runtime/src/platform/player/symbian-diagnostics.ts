import {symbianDetailFields} from '../symbian-details';
import {selectApplication} from '../../core/package-info';
import type {LaunchReport,SymbianInfo,SymbianMemory} from '../../symbian';
import type {playerHttpStatus} from './diagnostics';

export const symbianStages:Record<string,string>={
  'thread-heap':'设置线程堆',
  'process-init':'初始化进程',
  application:'创建应用对象',
  document:'创建文档对象',
  'app-ui':'创建 AppUi 对象',
  constructed:'执行界面构造函数',
  command:'处理启动参数',
  view:'激活视图',
  scheduler:'进入事件循环',
};
const amount=new Intl.NumberFormat('zh-CN',{maximumFractionDigits:2});
export function memorySize(bytes:number){
  if(bytes<1024)return bytes+' B';
  return bytes<1048576?amount.format(bytes/1024)+' KiB':amount.format(bytes/1048576)+' MiB';
}
export function symbianStopReason(report:LaunchReport){
  return report.reason??(report.exitCode!==undefined?'程序退出，返回值 '+report.exitCode:
    report.blocked?'尚未实现 '+report.blocked.library+' #'+report.blocked.ordinal:'测试已停止，未收到停止原因。');
}

export function symbianDiagnostics(session:{
  pkg?:{info:SymbianInfo;exe:string};online:boolean;networkStatus:ReturnType<typeof playerHttpStatus>;
  memory?:SymbianMemory;report?:LaunchReport;
}){
  const {pkg,report,networkStatus,memory}=session,info=pkg?.info,exe=pkg?.exe;
  const fields:[string,string][]=[];
  if(info){
    const hex=(uid:number)=>'0x'+(uid>>>0).toString(16).padStart(8,'0').toUpperCase();
    const application=selectApplication(info,exe);
    fields.push(['安装包',info.name],['版本',info.version],['包 UID',hex(info.uid)],['包内文件',info.fileCount+' 个']);
    if(application?.name)fields.push(['注册名称',application.name]);
    if(application?.uid!==undefined)fields.push(['应用 UID',hex(application.uid)]);
    if(info.vendor)fields.push(['发布者',info.vendor]);
    fields.push(...symbianDetailFields(info,exe));
  }
  fields.push(['联网设置',session.online?'允许使用 HTTP 代理':'离线']);
  if(session.online)fields.push(['最近请求',networkStatus.detail?networkStatus.summary:'暂无结果']);
  const events:string[]=[];
  if(exe)events.push('启动程序 '+exe);
  if(memory)events.push('模拟 RAM '+memorySize(memory.ram.used)+' / '+memorySize(memory.ram.capacity),
    '主线程堆 '+memorySize(memory.heap.used)+' / '+memorySize(memory.heap.capacity));
  if(report){
    events.push(...report.milestones.map(stage=>symbianStages[stage]??stage),
      'ARM 指令 '+report.instructions+' · 系统调用 '+report.calls,symbianStopReason(report));
    if(report.memory)events.push('模拟 RAM 峰值 '+memorySize(report.memory.ram.peak));
    if(report.savedFiles!==undefined)events.push('已保存 '+report.savedFiles+' 个文件');
  }
  if(networkStatus.detail)events.push(networkStatus.detail);
  return {fields,events};
}

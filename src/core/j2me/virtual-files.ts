export const FILE_ROOT='/MemoryCard',FILE_LIMIT=8*1024*1024,DISK_LIMIT=32*1024*1024,ENTRY_LIMIT=512;
export const fileName=(path: string)=>path.slice(path.lastIndexOf('/')+1);
export const parentPath=(path: string)=>path.slice(0,path.lastIndexOf('/'));
export function validFileName(name: string){return typeof name==='string'&&name.length>0&&name.length<=255&&!/[\x00-\x1f\x7f\\/:*?"<>|]/.test(name)&&name!=='.'&&name!=='..';}
import type {PhoneFile, PhoneFiles} from '../../platform/j2me';
type StoredFile = Omit<PhoneFile, 'data'> & {data?: Uint8Array | number[]};
export function validateFiles(files: Record<string, StoredFile> = {}): PhoneFiles{
  if(!files||typeof files!=='object'||Array.isArray(files)||Object.keys(files).length>ENTRY_LIMIT)throw new Error('手机文件目录无效');
  const result: PhoneFiles={};let used=0;
  for(const [path,node]of Object.entries(files)){
    if(path.length>1024||!path.startsWith(FILE_ROOT+'/')&&path!==FILE_ROOT||!path.slice(1).split('/').every(validFileName)||!node||typeof node.directory!=='boolean')throw new Error('手机文件路径无效');
    if(!Number.isSafeInteger(node.modified)||node.modified<0||(['hidden','readable','writable'] as const).some(k=>typeof node[k]!=='boolean'))throw new Error('手机文件属性无效');
    let data;if(!node.directory){
      if(!(node.data instanceof Uint8Array)&&(!Array.isArray(node.data)||!node.data.every(n=>Number.isInteger(n)&&n>=0&&n<=255)))throw new Error('手机文件内容无效');
      if(node.data.length>FILE_LIMIT)throw new Error('单个手机文件超过 8 MiB');used+=node.data.length;data=new Uint8Array(node.data);
    }
    result[path]={directory:node.directory,modified:node.modified,hidden:node.hidden,readable:node.readable,writable:node.writable,...data?{data}:{}};
  }
  result[FILE_ROOT]??={directory:true,modified:0,hidden:false,readable:true,writable:true};
  if(!result[FILE_ROOT].directory||Object.keys(result).length>ENTRY_LIMIT||used>DISK_LIMIT)throw new Error('手机文件容量超限');
  for(const path of Object.keys(result))if(path!==FILE_ROOT&&!result[parentPath(path)]?.directory)throw new Error('手机文件缺少父目录');
  return result;
}
export function importFiles(current: PhoneFiles, imports: {name: string; data: Uint8Array}[]){
  const next=validateFiles(current);
  for(const {name,data}of imports){
    if(!validFileName(name))throw new Error('文件名无效：'+name);
    const path=FILE_ROOT+'/'+name;if(next[path])throw new Error('同名手机文件已存在：'+name);
    next[path]={directory:false,modified:Date.now(),hidden:false,readable:true,writable:true,data};
  }
  return validateFiles(next);
}

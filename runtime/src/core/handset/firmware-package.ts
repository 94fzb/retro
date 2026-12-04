import {readArchive} from '../j2me/jar';
import {sha256Digest} from '../sha256';

const limit=64*1024*1024;
export interface FirmwareManifest {
  format:1;
  model:string;
  version:string;
  bytes:number;
  sha256:string;
  files:string[];
}

export function parseFirmwareManifest(value:unknown,model:string):FirmwareManifest {
  const data=value as Partial<FirmwareManifest>|null;
  if(!data || data.format!==1 || data.model!==model || typeof data.version!=='string' ||
    !data.version.trim() || data.version.length>80 || typeof data.bytes!=='number' ||
    !Number.isInteger(data.bytes) || data.bytes<=0 || data.bytes>limit ||
    typeof data.sha256!=='string' || !/^[0-9a-f]{64}$/.test(data.sha256) ||
    !Array.isArray(data.files) || !data.files.length || data.files.length>8 ||
    !data.files.every(name=>typeof name==='string' && /^[a-zA-Z0-9_(). -]{1,160}$/.test(name) && name!=='.' && name!=='..') ||
    new Set(data.files).size!==data.files.length)throw Error('机型镜像清单无效');
  return data as FirmwareManifest;
}

export async function readFirmwarePackage(bytes:ArrayBuffer, manifest:FirmwareManifest):Promise<File[]> {
  if(bytes.byteLength!==manifest.bytes || bytes.byteLength>limit)throw Error('镜像包下载长度不符');
  const digest=new Uint8Array(await sha256Digest(bytes));
  const hex=Array.from(digest,n=>n.toString(16).padStart(2,'0')).join('');
  if(hex!==manifest.sha256)throw Error('镜像包 SHA-256 校验失败');
  const parts=await readArchive(bytes,{packed:limit,part:limit,count:8});
  if(parts.size!==manifest.files.length)throw Error('镜像包文件数与清单不符');
  return manifest.files.map(name=>{
    const data=parts.get(name);
    if(!data?.length)throw Error('镜像包缺少 '+name);
    return new File([data],name);
  });
}

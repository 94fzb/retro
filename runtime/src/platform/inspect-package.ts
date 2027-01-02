import {readJar} from '../core/j2me/jar';
import {readMrp} from '../core/mrp/package';
import {inspectRom,MAX_NES_BYTES} from '../core/nes/rom';
import {getPackageInfo,type PackageInfo} from '../core/package-info';
import type {SymbianInfo} from '../core/symbian/package-info';

type Platform=PackageInfo['platform'];
const formats={jar:'j2me',mrp:'mrp',nes:'nes',sis:'s60',sisx:'s60'} as const;
export function packagePlatform(name:string):Platform|undefined{
  const extension=/\.(jar|mrp|nes|sisx?)$/i.exec(name.split(/[?#]/,1)[0])?.[1]?.toLowerCase();
  return extension?formats[extension as keyof typeof formats]:undefined;
}

export interface InspectPackageOptions {
  platform?:Platform;signal?:AbortSignal;selectedOptions?:readonly number[];
}

/** Read package-provided metadata only. SIS inspection always uses the existing
 * cancellable Worker. The other formats retain their usual parser limits. */
export function inspectPackage(file:File,options:InspectPackageOptions & {platform:'s60'}):Promise<SymbianInfo>;
export function inspectPackage(file:File,options?:InspectPackageOptions):Promise<PackageInfo>;
export async function inspectPackage(file:File,options:InspectPackageOptions={}):Promise<PackageInfo>{
  const {platform=packagePlatform(file.name),signal=new AbortController().signal,selectedOptions}=options;
  signal.throwIfAborted();
  if(platform==='s60'){
    const {inspectSymbian}=await import('../symbian');
    return inspectSymbian(file,signal,selectedOptions);
  }
  if(platform!=='j2me'&&platform!=='mrp'&&platform!=='nes')throw Error('无法识别安装包格式');
  if(file.size>(platform==='nes'?MAX_NES_BYTES:16*1024*1024))throw Error('安装包超过 16 MiB');
  const bytes=new Uint8Array(await file.arrayBuffer());
  signal.throwIfAborted();
  const pkg=platform==='j2me'?await readJar(bytes):platform==='mrp'?await readMrp(bytes):inspectRom(bytes);
  signal.throwIfAborted();
  return getPackageInfo(pkg);
}

import type {readJar} from './j2me/jar';
import type {readMrp} from './mrp/package';
import {resolveMrpEntry} from './mrp/entry';
import type {inspectRom} from './nes/rom';
import type {SymbianInfo} from './symbian/package-info';
import {getPackageIcon} from './package-icon';

/** A package and its launchable applications need not share a name or identity. */
export interface PackageApplication {
  entry?:string;
  name?:string;
  icon?:Blob;
  /** Application UID from a matching S60 registration. */
  uid?:number;
}
export interface PackageInfo {
  platform:'j2me'|'mrp'|'nes'|'s60';
  name?:string;
  version?:string;
  vendor?:string;
  description?:string;
  icon?:Blob;
  fileCount?:number;
  /** MRP AppID or SIS package UID. Neither is a save key. */
  appId?:number;
  uid?:number;
  mapper?:number;
  battery?:boolean;
  mainEntry?:string;
  applications:readonly PackageApplication[];
  warnings:readonly string[];
}

type Jar=Awaited<ReturnType<typeof readJar>>;
type Parsed=Jar|Awaited<ReturnType<typeof readMrp>>|Pick<ReturnType<typeof inspectRom>,'mapper'|'battery'>|SymbianInfo;
const text=(value?:string)=>value?.replace(/[\0-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g,'').trim()||undefined;

function javaInfo(pkg:Jar):PackageInfo{
  const {files,properties,midlets}=pkg;
  // Many MIDlets reference a shared logo. Resolve each path at most once.
  const icons=new Map<string,Blob|undefined>();
  let remaining=2*1024*1024;
  function image(path?:string){
    if(!path)return;
    if(!icons.has(path)){
      const bytes=files.get(path.trim().replace(/^\//,''));
      const icon=bytes&&bytes.length<=remaining?getPackageIcon(undefined,bytes):undefined;
      if(icon)remaining-=icon.size;
      icons.set(path,icon);
    }
    return icons.get(path);
  }
  const suiteIcon=image(properties['midlet-icon']);
  const applications=midlets.map(({name,entry,icon})=>({entry,name:text(name),icon:image(icon)??suiteIcon}));
  return {platform:'j2me',name:text(properties['midlet-name'])??applications[0]?.name,
    vendor:text(properties['midlet-vendor']),version:text(properties['midlet-version']),
    description:text(properties['midlet-description']),fileCount:files.size,
    icon:suiteIcon??applications[0]?.icon,mainEntry:applications[0]?.entry,applications,warnings:[]};
}

/** No reparse, I/O, artwork download or application launch. */
export function getPackageInfo(pkg:Parsed):PackageInfo{
  if('executables' in pkg)return pkg;
  if('properties' in pkg)return javaInfo(pkg);
  if('mapper' in pkg)return {platform:'nes',mapper:pkg.mapper,battery:pkg.battery,applications:[],warnings:[]};
  const name=text(pkg.name),icon=getPackageIcon(pkg);
  const {mainEntry}=resolveMrpEntry(pkg.files);
  return {platform:'mrp',name,icon,description:text(pkg.description),vendor:text(pkg.vendor),
    appId:pkg.appId,version:String(pkg.version),fileCount:pkg.files.size,
    mainEntry,applications:[{name,icon,entry:mainEntry}],warnings:pkg.warnings};
}

/** An explicit selection never inherits another application's artwork. */
export function selectApplication(info:PackageInfo,entry=info.mainEntry){
  return entry!==undefined ? info.applications.find(app=>app.entry===entry)
    :info.applications.length===1?info.applications[0]:undefined;
}

/** Original package artwork only. No site lookup, resampling or platform logo. */
export function getPackageThumbnail(info:PackageInfo,entry=info.mainEntry):Blob|null{
  if(info.platform==='s60'&&!entry)return null;
  return selectApplication(info,entry)?.icon??(entry===info.mainEntry?info.icon:undefined)??null;
}

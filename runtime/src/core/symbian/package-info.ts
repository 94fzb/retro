import type {PackageInfo} from '../package-info';
import type {SisOption,SisPackage} from './sis';
import {SymbianDrives} from './drives';
import {getSymbianApplication,type SymbianApplication} from './application';
import {e32BuildInfo} from './e32';

type InstallerDetails=Pick<SisPackage,'languages'|'createdAt'|'dependencies'|'signatures'|'displayConditions'>;

export interface SymbianInfo extends PackageInfo,InstallerDetails {
  platform:'s60';
  name:string;
  version:string;
  vendor:string;
  uid:number;
  language?:number;
  fileCount:number;
  options:readonly SisOption[];
  executables:string[];
  applications:readonly (SymbianApplication&{entry:string;cpu?:string;builtAt?:string})[];
  /** Localized resource files are a clue, separate from installer language. */
  resourceLanguages?:readonly number[];
  outerPackage?:(InstallerDetails&Pick<SisPackage,'uid'|'name'|'version'>);
  warnings:string[];
}

/** Inspect the selected SIS installation only. All executables stay selectable,
 * including helpers, but only applications receive registration metadata. */
export function symbianPackageInfo(pkg:SisPackage):SymbianInfo{
  const {name,version,vendor,uid,language,files}=pkg;
  const drives=new SymbianDrives(pkg);
  const {executables,warnings,mainExecutable}=drives;
  const mainEntry=mainExecutable??(executables.length===1?executables[0]:undefined);
  const applications:SymbianInfo['applications'][number][]=[];
  // Bound resolution work even if several EXEs reference the same vector.
  let remaining=2*1024*1024, attempts=0;
  for(const entry of executables){
    const app=getSymbianApplication(drives,entry,attempts<32&&remaining>0);
    if(!app.uid&&entry!==mainEntry)continue;
    attempts++;
    if(app.icon){
      if(app.icon.size>remaining)delete app.icon;
      else remaining-=app.icon.size;
    }
    applications.push({entry,...app,...e32BuildInfo(drives.read(entry,0,124))});
  }
  const icon=applications.find(app=>app.entry===mainEntry)?.icon;
  const {languages,createdAt,signatures,dependencies,displayConditions}=pkg;
  const resources=new Set<number>();
  for(const file of files){
    if(file.operation!==1||file.condition==='skip')continue;
    const suffix=/[\\/]resource[\\/]apps[\\/][^\\/]+\.r(\d{2,3}|zh|en|tc)$/i.exec(file.path)?.[1].toLowerCase();
    if(suffix)resources.add(suffix==='zh'?31:suffix==='tc'?29:suffix==='en'?1:Number(suffix));
  }
  const outer=pkg.outerPackage;
  const outerPackage=outer&&{uid:outer.uid,name:outer.name,version:outer.version,createdAt:outer.createdAt,
    languages:outer.languages,signatures:outer.signatures,dependencies:outer.dependencies,displayConditions:outer.displayConditions};
  const cleanName=/^[?？\ufffd\s]+$/.test(name)?applications.find(app=>app.entry===mainEntry)?.name||name:name;
  return {platform:'s60',name:cleanName,version,vendor,uid,language,icon,fileCount:files.length,
    languages,resourceLanguages:[...resources],createdAt,signatures,dependencies,displayConditions,outerPackage,
    executables,mainEntry,applications,warnings,options:pkg.options??[]};
}

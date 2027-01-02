import type {SymbianDrives} from './drives';
import {decodeSymbianIcon} from './icon-image';
import {readResource} from './resources';
import {Reader} from './setting-resources';

export interface SymbianApplication {
  /** UID3 of the registered EXE, which can differ from the SIS package UID. */
  uid?:number;
  name?:string;
  icon?:Blob;
}

// Registration paths are guest paths on the selected application's drive.
// Do not follow references to private files, saves, other drives or the ROM.
function resourcePath(drive:string,value:string){
  const path=value.replaceAll('/','\\').toLowerCase();
  const local=path.startsWith(drive.toLowerCase())||path.startsWith('!:')?path.slice(2):path;
  if(local.startsWith('\\resource\\apps\\')||/^\\system\\apps\\[^\\]+\\[^\\]+$/.test(local))return drive+local;
}

function installed(drives:SymbianDrives,path:string,limit:number){
  const file=drives.stat(path);
  if(file.readOnly&&file.size&&file.size<=limit)return drives.read(path);
}

function artwork(drives:SymbianDrives,path:string){
  const limit=1024*1024;
  if(path.endsWith('.mbm'))return decodeSymbianIcon(undefined,installed(drives,path,limit));
  if(!path.endsWith('.mif'))return;
  const mif=installed(drives,path,limit);
  if(mif)return decodeSymbianIcon(mif,installed(drives,path.slice(0,-4)+'.mbm',limit));
}

/** Select one unambiguous record. Do not let SIS file order break a tie. */
function localized(paths:string[],language:number){
  const locale=language===31?'.rzh':language===29||language===30?'.rtc':'.ren';
  for(const extension of ['.r'+String(language).padStart(2,'0'),locale,'.rsc','.r01','.ren']){
    const matches=paths.filter(name=>name.endsWith(extension));
    if(matches.length)return matches.length===1?matches[0]:undefined;
  }
  if(paths.length===1)return paths[0];
}

// APP_REGISTRATION_INFO links to LOCALISABLE_APP_INFO, which embeds one
// CAPTION_AND_ICON_INFO for the app before any view-specific entries.
function appInfo(drives:SymbianDrives,registration:string,drive:string){
  const reg=new Reader(readResource(drives.read(registration)!,1));
  reg.link();reg.link();reg.text();reg.link(); // reserved, app_file, attributes
  const path=resourcePath(drive,reg.text()),link=reg.link();
  if(!path||!link)return;
  const base=path.replace(/\.r(sc|\d{2,3})$/,'');
  const folder=base.slice(0,base.lastIndexOf('\\')+1);
  const files=drives.list(folder).map(name=>folder+name.toLowerCase()).filter(name=>
    name.startsWith(base)&&/^\.r(sc|zh|en|tc|\d{2,3})$/.test(name.slice(base.length)));
  const selected=localized(files,drives.language);
  if(!selected)return;
  const bytes=installed(drives,selected,0xffff+2*4096);
  if(!bytes)return;
  return new Reader(readResource(bytes,link));
}

function caption(info:Reader){
  info.link();info.link(); // reserved fields in each structure
  const label=info.text().replace(/[\0-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g,'').trim();
  return /^[?？\ufffd\s]+$/.test(label)?'':label;
}

/** Inspect only the selected installation branch. An unreadable optional
 * resource must not stop an app from being listed or alter the launch order. */
export function getSymbianApplication(drives:SymbianDrives,exe?:string,withIcon=true):SymbianApplication{
  const result:SymbianApplication={};
  const selected=exe??drives.mainExecutable??(drives.executables.length===1?drives.executables[0]:undefined);
  if(!selected)return result;
  try{
    const app=drives.applicationRegistration(selected);
    if(!app)return result;
    const drive=app.exe.slice(0,2);
    if(app.uid){
      result.uid=app.uid;
      const registration=localized(app.files,drives.language);
      if(!registration)return result;
      const info=appInfo(drives,registration,drive);
      if(info){
        const short=caption(info);
        if(short)result.name=short;
        const long=caption(info);
        if(long)result.name=long;
        if(!withIcon)return result;
        const count=info.word();
        const path=resourcePath(drive,info.text());
        // Some applications name their own scalable AIF explicitly but
        // leave the legacy bitmap count at zero. Never guess a missing link.
        const stem=app.exe.split('\\').at(-1)!.slice(0,-4).toLowerCase();
        if(count<0||(!count&&path!==drive+'\\resource\\apps\\'+stem+'_aif.mif'))return result;
        const icon=path&&artwork(drives,path);
        if(icon)result.icon=icon;
        return result;
      }
    }
    // Some language packs omit the localisable record. Only try the EXE's
    // own conventional app-icon names, never arbitrary bitmap collections.
    if(!withIcon||(!app.uid&&drives.executables.length!==1&&app.exe!==drives.mainExecutable))return result;
    const base=drive+'\\resource\\apps\\'+app.exe.split('\\').at(-1)!.slice(0,-4);
    for(const suffix of ['_aif.mif','_icon.mif','.mif','_aif.mbm','_icon.mbm','Icon.mbm']){
      const icon=artwork(drives,base+suffix);
      if(icon){result.icon=icon;break;}
    }
  }catch{ /* Ignore damaged resource links or invalid guest paths. */ }
  return result;
}

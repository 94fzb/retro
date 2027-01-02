import type {SymbianDrives} from './drives';
import {linkS60} from './linker';
import {hasHandler,hasService,ordinals} from './services';

export interface LibraryAudit {
  library:string;
  /** Full import names, including any UID and version decorations. */
  identities:string[];
  /** At least one implemented ordinal in this DLL, even if the EXE needs others. */
  known:boolean;
  handled:number[];
  /** Identified data symbols. Classification alone does not imply support. */
  metadata:number[];
  missing:number[];
}

export interface AuditTotals {
  libraries:number;
  unknownLibraries:number;
  /** Distinct (library, ordinal) pairs across the three categories. */
  imports:number;
  handled:number;
  metadata:number;
  missing:number;
}

export interface S60Audit {
  exe:string;
  bundled:string[];
  linked:number;
  libraries:LibraryAudit[];
  totals:AuditTotals;
}

// Confirmed RTTI and vtable entries in SymbianSource EABI export tables.
// Keep unclassified imports in missing. Adjustment thunks are callable.
const metadata=new Map([
  // kernelhwsrv: euseru.def, drtaeabiu.def. #206/#207 on DRTAEABI are
  // XLeaveException symbols referenced by unwind.ts and Process.handleLeave.
  ['euser.dll',ordinals('1359 1871-1950 2001-2002 2132')],
  ['gdi.dll',ordinals('262 274')], // TZoomFactor typeinfo and vtable
  ['commsdat.dll',ordinals('156')], // COMMSDATU.DEF, typeinfo for CMDBRecordSetBase
  ['drtaeabi.dll',ordinals('123 127-128 206-207')],
  // classicui: EIKCOREU.DEF, AVKONU.def, CONEU.DEF.
  ['eikcore.dll',ordinals('357 362 366')],
  ['avkon.dll',ordinals('3432 3436 3447 3456 3497 3563 3566-3567 3607 3621 3623-3624 3632 3652 3670 3763 3795 3797')],
  ['cone.dll',ordinals('361 366 370 376 680')],
  ['bafl.dll',ordinals('435 448')], // CEnvironmentChangeNotifier
  ['hwrmlightclient.dll',ordinals('5-6')],
  // Bluetooth SDP agent and accessory remote-control core API.
  ['sdpagent.dll',ordinals('15-16')],
  ['sdpdatabase.dll',ordinals('161 164')],
  ['remconcoreapi.dll',ordinals('140-143')],
]);

// Dispatch uses the lower-case DLL name. Keep the exact identities for
// diagnostics, but count a service only once even across multiple versions.
class Imports {
  private readonly groups=new Map<string,{identities:Set<string>;ordinals:Set<number>}>();

  group(library:string){
    let group=this.groups.get(library);
    if(!group){
      group={identities:new Set(),ordinals:new Set()};
      this.groups.set(library,group);
    }
    return group;
  }

  report(){
    const libraries:LibraryAudit[]=[];
    const totals:AuditTotals={libraries:this.groups.size,unknownLibraries:0,imports:0,handled:0,metadata:0,missing:0};
    for(const library of [...this.groups.keys()].sort()){
      const group=this.groups.get(library)!;
      const row:LibraryAudit={library,identities:[...group.identities].sort(),known:hasService(library),
        handled:[],metadata:[],missing:[]};
      if(!row.known)totals.unknownLibraries++;
      for(const n of [...group.ordinals].sort((a,b)=>a-b)){
        if(metadata.get(library)?.has(n))row.metadata.push(n);
        else if(hasHandler(library,n))row.handled.push(n);
        else row.missing.push(n);
      }
      totals.imports+=group.ordinals.size;
      totals.handled+=row.handled.length;
      totals.metadata+=row.metadata.length;
      totals.missing+=row.missing.length;
      libraries.push(row);
    }
    return {libraries,totals};
  }
}

/** Resolve the selected EXE and its static imports without instantiating WASM
 * or executing guest code. A handler may only support some argument values. */
export function auditS60(drives:SymbianDrives,exe:string):S60Audit{
  const {calls,modules,linked}=linkS60(undefined,drives,exe);
  const imports=new Imports();
  for(const {library,identity,ordinal} of calls){
    const group=imports.group(library);
    group.identities.add(identity);
    group.ordinals.add(ordinal);
  }
  const bundled=[...modules.keys()].filter(path=>path!==exe).sort();
  return {exe,bundled,linked,...imports.report()};
}

/** Union of external requirements. Package DLLs are private to each EXE. */
export function summarizeAudits(audits:readonly S60Audit[]){
  const imports=new Imports();
  for(const {libraries} of audits){
    for(const row of libraries){
      const group=imports.group(row.library);
      for(const name of row.identities)group.identities.add(name);
      for(const list of [row.handled,row.metadata,row.missing]){
        for(const n of list)group.ordinals.add(n);
      }
    }
  }
  return {packages:audits.length,...imports.report()};
}

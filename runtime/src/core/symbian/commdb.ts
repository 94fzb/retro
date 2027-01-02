import type {ArmCpu} from '../handset/arm';
import type {Descriptors} from './descriptors';
import type {S60Link} from './linker';
import {CommsDat} from './commsdat';

// SymbianSource commsconfig/commsdatabaseshim/commdbshim: eabi/COMMDBU.DEF,
// SCDB/{CDBDATA.CPP,CDBTABLE.CPP,CommDbConnPref.cpp}, INC/CDBCOLS.H.
const enum Err {NotFound=-1,NoMemory=-4,Argument=-6,BadHandle=-8,InUse=-14,NotReady=-18,AccessDenied=-21}
interface Database {open:boolean}
type Field=number|string|boolean;
type Row=ReadonlyMap<string,Field>;
interface View {owner:Database,row?:Row,cursor:-1|0|1}
type ApObject={kind:'handler'|'utils',owner:Database}|{kind:'select',owner:Database,match:boolean};
const apDestructors={handler:83,utils:164,select:189};
const preferenceGetters=new Map([[148,162],[149,163],[151,164],[152,165],[171,160]]);

// One read-only Internet endpoint. Generic queries see the LAN profile.
// Packet-data-only clients get the same virtual route through a matching
// outgoing service. Both refer to the same ESock IAP and network ID.
function profile(name:string,fields:Record<string,Field>={}){
  const row=new Map<string,Field>([['id',1],['name',name],['hidden',false],['readonly',true]]);
  for(const [key,value] of Object.entries(fields))row.set(key.toLowerCase(),value);
  return row;
}
const packet=0x02,lan=0x04,pan=0x20,wlan=0x40,doNotPrompt=3;
const packetIap=profile('Internet',{IAPService:1,IAPServiceType:'OutgoingGPRS',IAPBearer:1,IAPBearerType:'ModemBearer',
  IAPNetwork:1,IAPNetworkWeighting:0,IAPAppSid:0,Location:0});
const tables=new Map<string,Row>([
  ['iap',profile('Internet',{IAPService:1,IAPServiceType:'LANService',IAPBearer:1,IAPBearerType:'LANBearer',
    IAPNetwork:1,IAPNetworkWeighting:0,IAPAppSid:0,Location:0})],
  ['network',profile('Internet')],
  ['lanservice',profile('Internet',{IfNetworks:'ip',IpAddrFromServer:true,IpDNSAddrFromServer:true,
    LanServiceExtensionTableName:'',LanServiceExtensionTableRecordId:0})],
  ['lanbearer',profile('LAN',{IfName:'ethint',Agent:'nullagt',BearerTechnology:lan})],
  ['outgoinggprs',profile('Internet',{APN:'internet',IfNetworks:'ip',IpGateway:'0.0.0.0',
    IpAddrFromServer:true,IpDNSAddrFromServer:true})],
  ['modembearer',profile('Packet Data',{BearerTechnology:packet})],
  ['connectionpreferences',profile('Internet',{Ranking:1,Direction:1,BearerSet:lan,DialogPref:doNotPrompt,IAP:1})],
  ['wapaccesspoint',profile('Internet',{CurrentBearer:'WAPIPBearer',StartPage:''})],
  ['wapipbearer',profile('Internet',{AccessPointId:1,IAP:1,GatewayAddress:'0.0.0.0',ProxyPortNumber:0,Security:false})],
]);
// ApEngineConsts.h has a separate bearer namespace from CommDB. Our stored
// WAP profile maps to the LAN IAP. There are no saved WLANs, VPNs or SSIDs.
const enum ApBearer {All=8,Wlan=32,Lan=64}
const wap=tables.get('wapaccesspoint')!,ipBearer=tables.get('wapipbearer')!;
const apName=String(wap.get('name'));

export class CommDb {
  private readonly data:CommsDat;
  private readonly databases=new Map<number,Database>();
  private readonly views=new Map<number,View>();
  private readonly apObjects=new Map<number,ApObject>();
  private readonly preferences=new Map<number,Map<number,number>>();
  private iapNameRead=false;
  // ipcm_plat/commsdat_wlan_api/inc/{wlancdbcols.h,wlancontainer.h}. Only
  // the user power-saving flag is writable, scoped to this guest process.
  private readonly settings=profile('WLAN',{ReadOnly:false,WlanDeviceSettingsType:1,WlanPowerMode:true});
  private edit?:{view:View,powerMode?:boolean};

  constructor(private readonly cpu:ArmCpu,private readonly des:Descriptors,
    private readonly allocate:(n:number)=>number,private readonly free:(p:number)=>void,
    private readonly virtual:S60Link['virtual'],private readonly push:(p:number,base:boolean)=>void,
    private readonly leave:(reason:number,name:string)=>never,private readonly provisioned=false,
    private readonly available=provisioned){
    this.data=new CommsDat(cpu,allocate,free,virtual,ptr=>push(ptr,true),leave,provisioned?tables.get('iap'):undefined);
  }

  // Only the single configured, enumerated IAP can use the system's
  // DoNotPrompt policy. A one-row list by itself is not consent to select it.
  isDefaultAccessPoint(label:string){
    const pref=tables.get('connectionpreferences')!,iap=tables.get('iap')!;
    return this.provisioned&&this.iapNameRead&&pref.get('dialogpref')===doNotPrompt&&
      pref.get('iap')===iap.get('id')&&label.trim()===iap.get('name');
  }

  private create(parent?:Database|ApObject,row?:Row){
    if(this.databases.size+this.views.size+this.apObjects.size>=256)this.leave(Err.NoMemory,'CommDB');
    const ap=parent&&'kind' in parent?parent:undefined;
    // CApSelect::Name returns a borrowed const TDesC& owned by the selector.
    const name=ap?.kind==='select'&&ap.match?apName:'';
    const ptr=this.allocate(12+(name?4+name.length*2:0));
    if(!ptr)this.leave(Err.NoMemory,'CommDB');
    try{
      // Each CBase carries the two destructor entries in its own allocation.
      this.cpu.u32(ptr,ptr+4);
      const library=ap?'apengine.dll':'commdb.dll';
      const d0=ap?apDestructors[ap.kind]:parent?82:81;
      this.cpu.u32(ptr+4,this.virtual(library,ap?d0+1:parent?190:192));
      this.cpu.u32(ptr+8,this.virtual(library,d0));
      if(parent){
        if('kind' in parent){
          if(name){
            this.cpu.u32(ptr+12,name.length);
            for(let i=0;i<name.length;i++)this.cpu.u16(ptr+16+i*2,name.charCodeAt(i));
          }
          this.apObjects.set(ptr,parent);
        }else this.views.set(ptr,{owner:parent,row,cursor:-1});
        this.push(ptr,true);
      }else this.databases.set(ptr,{open:true});
      return ptr;
    }catch(error){
      this.views.delete(ptr);
      this.apObjects.delete(ptr);
      this.free(ptr);
      throw error;
    }
  }

  private destroy(ptr:number,kind:'db'|'view'|ApObject['kind'],deleting:boolean){
    if(kind!=='db'&&kind!=='view'){
      if(this.apObjects.get(ptr)?.kind!==kind)return;
      this.apObjects.delete(ptr);
    }else if(kind==='view'){
      if(this.edit?.view===this.views.get(ptr))this.edit=undefined;
      if(!this.views.delete(ptr))return;
    }else{
      const db=this.databases.get(ptr);
      if(!db)return;
      db.open=false;
      if(this.edit?.view.owner===db)this.edit=undefined;
      this.databases.delete(ptr);
    }
    if(deleting)this.free(ptr);
    return ptr;
  }

  // ipconnmgmt 3f72f707: apengine/apeng/EABI/ApEngine_EKA2U.def,
  // src/{APSelect,APUtils}.cpp and ipcm_pub/access_point_engine_api.
  // NewLC borrows the database and pushes a separate CBase for each view.
  private apEngine(n:number){
    const {cpu}=this,a=cpu.reg(0),b=cpu.reg(1),ap=this.apObjects.get(a);
    if(n===83||n===84||n===85)return this.destroy(a,'handler',n===83);
    if(n>=164&&n<=166)return this.destroy(a,'utils',n===164);
    if(n>=189&&n<=191)return this.destroy(a,'select',n===189);
    if(n===79||n===159||n===180||n===181||n===182||n===236){
      const owner=this.databases.get(a);
      const name=n===79?'CApDataHandler::NewLC':n===159?'CApUtils::NewLC':'CApSelect::NewLC';
      if(!owner)this.leave(Err.BadHandle,name);
      if(n===79||n===159)return this.create({kind:n===79?'handler':'utils',owner});
      // NewLC(db, ISP filter, bearer mask, sort [, IP family, VPN filter, Easy WLAN]).
      // A single stored row needs neither sorting nor an Easy WLAN placeholder.
      const bearer=cpu.reg(2),ip=n===180?1:cpu.argument(4),vpn=n===182||n===236?cpu.argument(5):2;
      if((b|0)>=64)this.leave(-312,name); // KErrInvalidIspRequest
      if(!(bearer&255))this.leave(-311,name); // KErrInvalidBearerType
      // No ISP filter means all. The combined Internet/WAP profile lacks
      // the start page required by Mandatory WAP and MMS filters.
      const isp=!(b&3)||!!(b&0x14);
      const match=this.provisioned&&isp&&!(b&0x28)&&!!(bearer&(ApBearer.All|ApBearer.Lan))&&ip!==2&&vpn!==0;
      return this.create({kind:'select',owner,match});
    }
    if(ap?.kind==='select'&&ap.owner.open){
      // MoveToFirst/MoveLast return TBool. At either end unsuccessful
      // MoveNext/MovePrev leave the current record selected.
      if(n===171||n===179||n===183)return Number(ap.match);
      if(n===184||n===185)return 0;
      if(!ap.match)return;
      if(n===167)return ApBearer.Lan;
      if(n===176)return Number(wap.get('id'));
      if(n===177)return a+12;
      if(n===212)return Number(wap.get('readonly'));
    }
    if(n===144||n===146||n===147||n===151||n===154||n===155){
      if(ap?.kind!=='utils'||!ap.owner.open)this.leave(Err.BadHandle,'CApUtils');
      const fromIap=n===144||n===155;
      const found=this.provisioned&&b===ipBearer.get(fromIap?'iap':'accesspointid');
      if(n===144||n===151)return Number(found);
      // DoBearerTypeL treats a missing WAP record as a WLAN-only ID.
      if(n===146)return found?ApBearer.Lan:ApBearer.Wlan;
      if(!found)this.leave(Err.NotFound,'CApUtils');
      if(n===147)return Number(wap.get('readonly'));
      return Number(ipBearer.get(fromIap?'accesspointid':'iap'));
    }
    if(n===75){
      const name='CApDataHandler::GetPreferredIfDbIapTypeL';
      if(ap?.kind!=='handler'||!ap.owner.open)this.leave(Err.BadHandle,name);
      // This reads the stored outgoing preference, not live connectivity.
      // Match the ConnectionPreferences table even when ESock is offline.
      if(!this.provisioned||cpu.reg(1)!==1||cpu.reg(2)!==1)this.leave(Err.NotFound,name);
      const bearers=cpu.reg(3),prompt=cpu.argument(4),iap=cpu.argument(5);
      for(const out of [bearers,prompt,iap])cpu.range(out,4);
      cpu.u32(bearers,lan);
      cpu.u32(prompt,doNotPrompt);
      cpu.u32(iap,1);
      return 0;
    }
  }

  call(library:string,n:number):number|undefined{
    if(library==='commsdat.dll')return this.data.call(n);
    if(library==='apengine.dll')return this.apEngine(n);
    if(library!=='commdb.dll')return;
    const {cpu}=this,a=cpu.reg(0),b=cpu.reg(1),c=cpu.reg(2);
    switch(n){
      case 27:case 153:case 155:return this.create(); // Legacy database type and default flag ignored by the shim.
      case 131:case 154:{
        // CDBDATA.CPP DoOpenL reports ECommDbOpened for the existing
        // configuration database, even if there is no active bearer.
        const out=n===131?b:a;
        cpu.range(out,4);
        const db=this.create();
        cpu.u32(out,2);
        return db;
      }
      case 81:case 83:case 184:case 192:case 205:case 208:return this.destroy(a,'db',n===81||n===83);
      case 82:case 190:case 210:return this.destroy(a,'view',n===82);
      case 31:case 33:case 34:case 35:case 36:case 108:case 125:{
        const db=this.databases.get(a);
        if(!db)this.leave(Err.BadHandle,'OpenTableLC');
        if(n===108){
          // CSD, packet data (including legacy CDMA), LAN, virtual, PAN, WLAN.
          if(!(b&0x7f)||c>2)this.leave(Err.Argument,'OpenIAPTableViewMatchingBearerSetLC');
          // A profile can be stored when no matching bearer is available.
          if(!this.available)this.leave(Err.NotReady,'OpenIAPTableViewMatchingBearerSetLC');
          // No incoming cellular connection or actual modem is provided.
          if(b&(lan|pan|wlan))return this.create(db,tables.get('iap'));
          return this.create(db,(b&packet)&&c!==2?packetIap:undefined);
        }
        if(n!==125&&!this.des.source(b,2).length)this.leave(Err.Argument,'OpenTableLC');
        if(n!==31&&!this.des.source(c,2).length)this.leave(Err.Argument,'OpenViewLC');
        if(n===125)return this.create(db); // No proxy configured.
        const table=this.des.read16(b).toLowerCase();
        // Some clients recursively retry an empty IAP enumeration when offline.
        if(!this.provisioned&&table==='iap')this.leave(Err.NotReady,'OpenTableLC');
        let row=this.provisioned?tables.get(table):undefined;
        if(this.provisioned&&table==='wlandevicetable'&&!this.settings.get('hidden'))row=this.settings;
        if(row&&n!==31){
          const actual=row.get(this.des.read16(c).toLowerCase()),d=cpu.reg(3);
          const expected=n===33?!!d:n===34?this.des.read16(d):n===35?this.des.read8(d):d;
          if(actual!==expected)row=undefined;
        }
        return this.create(db,row);
      }
      case 18:case 19:case 20:{
        const view=this.views.get(a);
        if(!view?.owner.open)return Err.BadHandle;
        if(this.edit?.view===view)return Err.InUse;
        if(!view.row)return Err.NotFound;
        // Each view owns its cursor: before the row, on it, or past the end.
        if(n===18)view.cursor=0;
        else if(n===19)view.cursor=view.cursor===-1?0:1;
        else view.cursor=view.cursor===1?0:-1;
        return view.cursor===0?0:Err.NotFound;
      }
      case 38:case 40:case 42:case 44:case 45:case 50:{
        const view=this.views.get(a);
        if(!view?.owner.open)this.leave(Err.BadHandle,'CCommsDbTableView::ReadL');
        if(this.edit?.view===view)this.leave(Err.InUse,'CCommsDbTableView::ReadL');
        const value=view.cursor===0?view.row?.get(this.des.read16(b).toLowerCase()):undefined;
        if(value!==undefined&&n===40)cpu.u32(c,typeof value==='string'?value.length:1);
        // Older WLAN clients also read TBool fields as TUint32.
        else if((n===38||n===50)&&(typeof value==='boolean'||typeof value==='number'))cpu.u32(c,Number(value));
        else if(n===44&&typeof value==='string')this.des.write8(c,value);
        else if(n===45&&typeof value==='string'){
          this.des.write16(c,value);
          if((view.row===tables.get('iap')||view.row===packetIap)&&value===view.row?.get('name'))this.iapNameRead=true;
        }
        else if(n===42&&typeof value==='string'){
          // ReadLongTextLC returns an owned HBufC, not a CBase with a vtable.
          const ptr=this.allocate(4+value.length*2);
          if(!ptr)this.leave(Err.NoMemory,'ReadLongTextLC');
          this.cpu.u32(ptr,value.length);
          for(let i=0;i<value.length;i++)this.cpu.u16(ptr+4+i*2,value.charCodeAt(i));
          this.push(ptr,false);
          return ptr;
        }
        else this.leave(Err.NotFound,'CCommsDbTableView::ReadL');
        return 0;
      }
      case 22:{ // InsertRecord. No guest-created APNs or bearer profiles.
        const view=this.views.get(a);
        if(!view?.owner.open)return Err.BadHandle;
        if(this.edit)return Err.InUse;
        return Err.AccessDenied; // Leave the caller's output ID unchanged.
      }
      case 3:case 37:case 69:{
        const view=this.views.get(a);
        if(!view?.owner.open)return Err.BadHandle;
        if(n===69){ // UpdateRecord
          if(!view.row||view.cursor!==0)return Err.NotFound;
          if(view.row!==this.settings||view.row.get('readonly'))return Err.AccessDenied;
          if(this.edit)return Err.InUse;
          this.edit={view};
        }else if(this.edit?.view===view){
          if(n===37){ // PutRecordChanges
            if(this.edit.powerMode!==undefined)this.settings.set('wlanpowermode',this.edit.powerMode);
            this.settings.set('hidden',!!b);
            this.settings.set('readonly',!!c);
          }
          this.edit=undefined;
        }else if(n===37)return Err.NotReady;
        return 0;
      }
      case 71:case 73:case 76:case 79:{
        // The sole mutable column is the WLAN power-saving flag. Failed
        // profile inserts must not implicitly open the current row for writes.
        const method=n===71?'WriteBoolL':n===73?'WriteLongTextL':n===76?'WriteTextL':'WriteUintL';
        const view=this.views.get(a),name='CCommsDbTableView::'+method;
        if(!view?.owner.open)this.leave(Err.BadHandle,name);
        if(this.edit?.view!==view)this.leave(Err.NotReady,name);
        if(n!==71)this.leave(Err.AccessDenied,name);
        if(this.des.read16(b).toLowerCase()!=='wlanpowermode')this.leave(Err.NotFound,name);
        this.edit.powerMode=!!cpu.u32(c);
        return 0;
      }
      case 169:case 206:
        cpu.range(a,4);
        if(this.preferences.size>=256&&!this.preferences.has(a))this.leave(Err.NoMemory,'TCommDbConnPref');
        this.preferences.set(a,new Map());
        return a;
    }
    const pref=this.preferences.get(a);
    if(!pref)return;
    const setter=preferenceGetters.get(n);
    if(setter!==undefined)return pref.get(setter)??0;
    if(n===160||n===162||n===163||n===164||n===165){
      pref.set(n,b);
      return 0;
    }
    if(n===146){
      const other=this.preferences.get(b);
      if(!other)return;
      let differences=0;
      for(const [key,value] of pref){
        const compared=other.get(key);
        if(value&&compared&&value!==compared)differences--;
      }
      return differences;
    }
  }
}

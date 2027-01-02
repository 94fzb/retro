export interface GameActions {
  primaryLabel:string;
  secondary?:{key:string;label:string};
}
export type KeyProfile = 'java' | 'mrp' | 'nes' | 'firmware' | 's60';

type SoftwareProfile = Exclude<KeyProfile,'firmware'|'s60'>;
const codes: Record<SoftwareProfile,Record<string,number>> = {
  java:{ArrowUp:-1,ArrowDown:-2,ArrowLeft:-3,ArrowRight:-4,Enter:-5,SoftLeft:-6,SoftRight:-7,Call:-10,'*':42,'#':35},
  mrp:{ArrowUp:12,ArrowDown:13,ArrowLeft:14,ArrowRight:15,Enter:20,SoftLeft:17,SoftRight:18,Call:19,'*':10,'#':11},
  nes:{ArrowUp:4,ArrowDown:5,ArrowLeft:6,ArrowRight:7,A:0,B:1,Start:3,Select:2},
};

export function playerKeyCode(platform:SoftwareProfile,key:string):number|undefined {
  return codes[platform][key] ?? (/^\d$/.test(key)?platform==='java'?key.charCodeAt(0):Number(key):undefined);
}

const bounceTalesSha256='c8265a2f10b3c69c7c4c835f86c40f98f44a776a2911b04b88d47b1594d8f18d';

export function gameActionsForJar(sha256?:string):GameActions|undefined {
  if(sha256?.toLowerCase()===bounceTalesSha256){
    return {primaryLabel:'跳跃',secondary:{key:'*',label:'变身'}};
  }
}

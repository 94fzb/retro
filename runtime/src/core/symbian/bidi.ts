// TChar::TBdCategory (kernel/eka/include/e32cmn.h). Common S60 scripts
// and directional controls. This classifies characters, not paragraph layout.
const enum Bd {L,LRE,LRO,R,AL,RLE,RLO,PDF,EN,ES,ET,AN,CS,NSM,BN,B,S,WS,ON}
export function bdCategory(code:number):number{
  switch(code){
    case 0x202a:return Bd.LRE;
    case 0x202b:return Bd.RLE;
    case 0x202c:return Bd.PDF;
    case 0x202d:return Bd.LRO;
    case 0x202e:return Bd.RLO;
    case 0x200e:return Bd.L;
    case 0x200f:return Bd.R;
    case 0x061c:return Bd.AL;
    case 10:case 13:case 28:case 29:case 30:case 0x85:case 0x2029:return Bd.B;
    case 9:case 11:case 31:return Bd.S;
    case 12:return Bd.WS;
  }
  if(code>0x10ffff)return Bd.ON;
  const ch=String.fromCodePoint(code);
  if(/[0-9０-９\u06f0-\u06f9]/u.test(ch))return Bd.EN;
  if(/[\u0660-\u0669\u066b\u066c]/u.test(ch))return Bd.AN;
  if(/[+\-−＋－]/u.test(ch))return Bd.ES;
  if(/[#%‰٪\p{Sc}]/u.test(ch))return Bd.ET;
  if(/[,./:\u00a0\u060c\u202f，．／：]/u.test(ch))return Bd.CS;
  if(/\p{Z}/u.test(ch))return Bd.WS;
  if(/[\p{Cc}\p{Cf}]/u.test(ch))return Bd.BN;
  if(/[\p{Mn}\p{Me}]/u.test(ch))return Bd.NSM;
  if(/\p{Script=Hebrew}/u.test(ch))return Bd.R;
  if(/[\p{Script=Arabic}\p{Script=Syriac}\p{Script=Thaana}]/u.test(ch))return Bd.AL;
  return /[\p{L}\p{N}\p{Mc}\p{Co}]/u.test(ch)?Bd.L:Bd.ON;
}

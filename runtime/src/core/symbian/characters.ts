// TChar::TCategory from kernel/eka/include/e32cmn.h. The category values
// are Symbian constants; Unicode property tests use the host Unicode data.
const groups:[number,string][]=[
  [0,'Lu Ll Lt'],[0x10,'Lo'],[0x20,'Lm'],[0x30,'Mn Mc Me'],[0x40,'Nd Nl No'],
  [0x50,'Pc Pd Ps Pe Pi Pf Po'],[0x60,'Sm Sc Sk So'],[0x70,'Zs Zl Zp'],
  [0x80,'Cc Cf'],[0xf0,'Cs Co Cn'],
];
const categories=groups.flatMap(([base,names])=>names.split(' ').map((name,i)=>
  ({value:base+i,test:new RegExp('\\p{'+name+'}','u')})));

function category(ch:string){
  return categories.find(item=>item.test.test(ch))?.value??0xf2;
}

// Simple casing returns exactly one TChar. Full Unicode casing can expand
// sharp s into two code points and dotted I into a base plus a mark.
export function mappedChar(code:number,mode:'lower'|'upper'|'title'){
  if(code>0x10ffff)return code;
  const ch=String.fromCodePoint(code);
  if(mode==='lower')return ch.toLowerCase().codePointAt(0)!;
  if(mode==='title'){
    for(const start of [0x1c4,0x1c7,0x1ca,0x1f1])if(code>=start&&code<start+3)return start+1;
  }
  const upper=ch.toUpperCase();
  return upper.length===ch.length?upper.codePointAt(0)!:code;
}

const numeral=new Map<string,number>();
for(const [i,ch] of Array.from('零一二三四五六七八九十').entries())numeral.set(ch,i);
for(const [i,ch] of Array.from('〇壹贰叁肆伍陆柒捌玖拾').entries())numeral.set(ch,i);
for(const [i,ch] of Array.from('ⅠⅡⅢⅣⅤⅥⅦⅧⅨⅩⅪⅫⅬⅭⅮⅯ').entries()){
  const value=i<12?i+1:[50,100,500,1000][i-12];
  numeral.set(ch,value);numeral.set(ch.toLowerCase(),value);
}
numeral.set('百',100);numeral.set('千',1000);numeral.set('万',10000);

// Nd runs have a multiple of ten code points, even when several sets
// abut. Handle common numeric symbols as well as decimal digits.
function numericValue(code:number,ch:string){
  if(code<128)return code>=48&&code<=57?code-48:-1;
  if(/\p{Nd}/u.test(ch)){
    let start=code;
    while(start&&/\p{Nd}/u.test(String.fromCodePoint(start-1)))start--;
    return (code-start)%10;
  }
  const text=ch.normalize('NFKC');
  if(/^[0-9]+$/.test(text))return Number(text);
  if(text.includes('\u2044')&&/\p{No}/u.test(ch))return -2;
  return numeral.get(ch)??-1;
}

export function foldedChar(code:number,flags=15){
  if(code>0x10ffff)return code;
  let ch=String.fromCodePoint(code);
  if((flags&32)&&code>=0xff00&&code<=0xffef)ch=ch.normalize('NFKC');
  if((flags&16)&&code>=0x3041&&code<=0x3096)ch=String.fromCodePoint(code+0x60);
  if((flags&8)&&/\p{Zs}/u.test(ch))return 32;
  if((flags&4)&&/\p{Nd}/u.test(ch))return 48+numericValue(ch.codePointAt(0)!,ch);
  if(flags&2){
    const decomposed=ch.normalize('NFD');
    if(/^.\p{M}+$/u.test(decomposed))ch=decomposed;
  }
  const result=ch.codePointAt(0)!;
  return flags&1?mappedChar(result,'lower'):result;
}

// IsDigit/IsHexDigit deliberately test only ASCII, even on Unicode builds.
// EKA's IsGraph/IsPrint include a subset of its private-use glyphs.
export function characterCall(n:number,code:number){
  const ch=code<=0x10ffff?String.fromCodePoint(code):'';
  switch(n){
    case 1607:return Number(category(ch)<=0xef);
    case 1608:return Number(/[a-fA-F0-9]/.test(ch));
    case 1609:return Number(/\p{Bidi_Mirrored}/u.test(ch));
    case 1610:return category(ch);
    case 1612:return mappedChar(code,'lower');
    case 1613:return mappedChar(code,'title');
    case 1614:return mappedChar(code,'upper');
    case 1615:return Number(/[\p{L}0-9]/u.test(ch));
    case 1617:return Number(/\p{P}/u.test(ch));
    case 1618:return numericValue(code,ch);
    case 1621:return Number(/\p{L}/u.test(ch));
    case 1622:return Number(code>=48&&code<=57);
    case 1623:case 1625:{
      const type=category(ch);
      const printable=type===0xf1&&(code<=0xf6d8||code===0xf6db||(code>=0xf6de&&code<0xf700)||code>=0x10000);
      return Number(type<=(n===1623?0x6f:0x70)||printable);
    }
    case 1624:return Number(/\p{Ll}/u.test(ch));
    case 1626:return Number(code>=9&&code<=13||/\p{Z}/u.test(ch));
    case 1627:return Number(/\p{Lt}/u.test(ch));
    case 1628:return Number(/\p{Lu}/u.test(ch));
    case 1630:return Number(/\p{Cc}/u.test(ch));
  }
}

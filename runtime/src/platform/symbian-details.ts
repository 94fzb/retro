import type {SymbianInfo} from '../core/symbian/package-info';

// Symbian TLanguage codes, unrelated to Windows LCIDs. Preserve unknown
// values since later language packs extend the original enumeration.
const languages:Record<number,string>={
  1:'英文',2:'法文',3:'德文',4:'西班牙文',5:'意大利文',6:'瑞典文',7:'丹麦文',8:'挪威文',9:'芬兰文',
  10:'美式英文',11:'瑞士法文',12:'瑞士德文',13:'葡萄牙文',14:'土耳其文',15:'冰岛文',16:'俄文',
  17:'匈牙利文',18:'荷兰文',19:'比利时荷兰文',20:'澳大利亚英文',21:'比利时法文',22:'奥地利德文',
  23:'新西兰英文',24:'国际法文',25:'捷克文',26:'斯洛伐克文',27:'波兰文',28:'斯洛文尼亚文',
  29:'繁体中文（台湾）',30:'繁体中文（香港）',31:'简体中文',32:'日文',33:'泰文',34:'南非荷兰文',
  35:'阿尔巴尼亚文',36:'阿姆哈拉文',37:'阿拉伯文',38:'亚美尼亚文',39:'他加禄文',40:'白俄罗斯文',
  41:'孟加拉文',42:'保加利亚文',43:'缅甸文',44:'加泰罗尼亚文',45:'克罗地亚文',46:'加拿大英文',
  47:'国际英文',48:'南非英文',49:'爱沙尼亚文',50:'波斯文',51:'加拿大法文',52:'苏格兰盖尔文',
  53:'格鲁吉亚文',54:'希腊文',55:'塞浦路斯希腊文',56:'古吉拉特文',57:'希伯来文',58:'印地文',
  59:'印尼文',60:'爱尔兰文',61:'瑞士意大利文',62:'卡纳达文',63:'哈萨克文',64:'高棉文',65:'韩文',
  66:'老挝文',67:'拉脱维亚文',68:'立陶宛文',69:'马其顿文',70:'马来文',71:'马拉雅拉姆文',
  72:'马拉地文',73:'摩尔多瓦文',74:'蒙古文',75:'新挪威文',76:'巴西葡萄牙文',77:'旁遮普文',
  78:'罗马尼亚文',79:'塞尔维亚文',80:'僧伽罗文',81:'索马里文',82:'国际西班牙文',83:'拉美西班牙文',
  84:'斯瓦希里文',85:'芬兰瑞典文',87:'泰米尔文',88:'泰卢固文',89:'藏文',90:'提格里尼亚文',
  91:'塞浦路斯土耳其文',92:'土库曼文',93:'乌克兰文',94:'乌尔都文',96:'越南文',97:'威尔士文',98:'祖鲁文',
};
export function symbianLanguageName(id:number){return languages[id]??'语言 '+id;}

const platforms:Record<number,string>={
  0x101f7961:'S60 第三版',0x102032be:'S60 第三版 FP1',0x102752ae:'S60 第三版 FP2',
  0x1028315f:'S60 第五版',0x20022e6d:'Symbian^3',
};
const hex=(uid:number)=>'0x'+uid.toString(16).toUpperCase().padStart(8,'0');
const clean=(value?:string)=>value?.replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g,'').trim().slice(0,120);
const date=(iso:string)=>iso.slice(0,10);
function names(ids:readonly number[]){
  return [...new Set(ids)].sort((a,b)=>Number(b>=29&&b<=31)-Number(a>=29&&a<=31)||a-b)
    .map(symbianLanguageName).join('、');
}

/** Descriptive evidence from the selected package. The controller can
 * describe an installer translation, not necessarily the running UI.
 * Platform declarations are not compatibility or trust decisions. */
export function symbianDetailFields(info:SymbianInfo,entry=info.mainEntry):[string,string][]{
  const rows:[string,string][]=[];
  const app=info.applications.find(item=>item.entry===entry);
  const outer=info.outerPackage;
  if(outer)rows.push(['外层包',(clean(outer.name)||'SIS')+' · '+hex(outer.uid)]);
  const ids=info.languages??(info.language===undefined?[]:[info.language]);
  if(ids.length)rows.push(['安装语言',names(ids)]);
  if(info.resourceLanguages?.length)rows.push(['资源语言',names(info.resourceLanguages)]);
  if(info.createdAt)rows.push(['打包日期',date(info.createdAt)]);
  if(app?.builtAt)rows.push(['程序构建',date(app.builtAt)]);
  if(app?.cpu)rows.push(['处理器',app.cpu]);
  function signature(pkg:Pick<SymbianInfo,'signatures'>,label:string){
    const chains=pkg.signatures;
    const count=chains?.reduce((n,s)=>n+s.signatureCount,0);
    rows.push([label,!chains?'未能读取':!chains.length?'未签名':count?count+' 个签名（未验签）':'签名字段异常']);
    const cert=chains?.[0]?.certificates[0];
    if(cert?.subject)rows.push(['证书主体',clean(cert.subject)!]);
    if(cert?.issuer)rows.push(['签发者',clean(cert.issuer)!]);
    if(cert?.notBefore&&cert.notAfter)rows.push(['证书期限',date(cert.notBefore)+' 至 '+date(cert.notAfter)]);
  }
  if(outer)signature(outer,'外层签名');
  signature(info,outer?'内层签名':'签名');
  const targets:string[]=[],requires:string[]=[];
  for(const dep of info.dependencies??[]){
    const name=clean(dep.name);
    if(dep.kind==='platform'){
      targets.push(platforms[dep.uid]||name?.replace(/ ID$/i,'')||hex(dep.uid));
    }else{
      const version=dep.from&&dep.from!=='0.0.0'?' ≥ '+dep.from:'';
      requires.push((dep.uid===0x20022ee8?'PyS60（Python runtime）':name||hex(dep.uid))+version+(dep.to?' ≤ '+dep.to:''));
    }
  }
  if(requires.length)rows.push(['依赖提示','需先安装 '+requires.join('、')+'。当前应用间不共享 DLL。']);
  if(targets.length)rows.push(['适配声明',[...new Set(targets)].join('、')]);
  const conditions=info.displayConditions?.map(c=>(c.axis==='width'?'宽':'高')+c.operator+c.value);
  rows.push(['屏幕条件',conditions?.length?[...new Set(conditions)].join('、')+'（安装分支）':'未声明']);
  return rows;
}

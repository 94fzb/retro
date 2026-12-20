// SPDX-License-Identifier: MIT
// 32-bit public mr_table, T_* function pointers only. Reference and limits in
// docs/mrp-sdk-compatibility.md. Keep this inventory independent of the VM.
import {readFile} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
import ts from 'typescript';

const runs = [
  [0x000, '内存与字符串', 'mr_malloc mr_free mr_realloc memcpy memmove strcpy strncpy strcat strncat memcmp strcmp strncmp strcoll memchr memset strlen strstr sprintf atoi strtoul rand'],
  [0x064, '引擎', '_mr_c_function_new mr_printf mr_mem_get mr_mem_free'],
  [0x074, '显示与设备', 'mr_drawBitmap mr_getCharBitmap g_mr_timerStart g_mr_timerStop mr_getTime mr_getDatetime mr_getUserInfo mr_sleep mr_plat mr_platEx'],
  [0x09c, '文件', 'mr_ferrno mr_open mr_close mr_info mr_write mr_read mr_seek mr_getLen mr_remove mr_rename mr_mkDir mr_rmDir mr_findStart mr_findGetNext mr_findStop'],
  [0x0d8, '声音与系统', 'mr_exit mr_startShake mr_stopShake mr_playSound mr_stopSound mr_sendSms mr_call mr_getNetworkID mr_connectWAP'],
  [0x0fc, '界面', 'mr_menuCreate mr_menuSetItem mr_menuShow'],
  [0x10c, '界面', 'mr_menuRelease mr_menuRefresh mr_dialogCreate mr_dialogRelease mr_dialogRefresh mr_textCreate mr_textRelease mr_textRefresh mr_editCreate mr_editRelease mr_editGetText mr_winCreate mr_winRelease mr_getScreenInfo'],
  [0x144, '通信', 'mr_initNetwork mr_closeNetwork mr_getHostByName mr_socket mr_connect mr_closeSocket mr_recv mr_recvfrom mr_send mr_sendto'],
  [0x1c4, '数据', 'mr_md5_init mr_md5_append mr_md5_finish _mr_load_sms_cfg _mr_save_sms_cfg'],
  [0x1d8, '绘制与资源', '_DispUpEx _DrawPoint _DrawBitmap _DrawBitmapEx DrawRect _DrawText _BitmapCheck _mr_readFile mr_wstrlen mr_registerAPP _DrawTextEx _mr_EffSetCon'],
  [0x208, '工具', '_mr_TestCom _mr_TestCom1 c2u _mr_div _mr_mod'],
  [0x244, '绘制与资源', 'mr_platDrawChar'],
] as const;
const functions = runs.flatMap(([base, group, names]) =>
  names.split(' ').map((name, i) => ({offset:base+i*4, group, name})));
const hex = (n:number) => '0x'+n.toString(16).padStart(3, '0');

// These limitations require review. Static analysis checks dispatch only.
const limits = new Map<number,string>();
function limit(offsets:number[], note:string) {
  for(const offset of offsets) limits.set(offset,note);
}
limit([0x30], '字节序比较');
limit([0x44,0x68], '常用格式符');
limit([0x6c,0x70], '仅引擎生命周期');
limit([0x78,0x1ec,0x200,0x244], '固定字格');
limit([0x8c], '虚拟设备信息');
limit([0x94,0x98,0x208,0x20c], '部分子命令');
limit([0x9c], '虚拟文件系统错误码');
limit([0xdc,0xe0], '需用户开启和设备支持');
limit([0xe4,0xe8], '受宿主音频格式限制');
limit([0xf4], '虚拟网络状态');
limit([0x114,0x118,0x11c,0x120,0x124,0x128], '单窗口');
limit([0x138,0x13c], '仅句柄');
limit([0xf8], '用户确认后只读预览网页文字');
limit([0x144,0x148,0x14c,0x150,0x158], 'HTTP 桥和配置的 UDP 服务');
limit([0x154,0x15c,0x164], 'HTTP 桥');
limit([0x160,0x168], '限站点配置的 UDP 服务，一次收发一包');
limit([0x1d8], '整帧刷新');
limit([0x1e4], '仅复制和透明复制');
limit([0x1f4], '读取与存在性查询');
limit([0x1fc], '仅本实例只读资源');

function cases(vm:ts.ClassDeclaration, method:string, parameter:string) {
  const fn = vm.members.find((m):m is ts.MethodDeclaration =>
    ts.isMethodDeclaration(m) && ts.isIdentifier(m.name) && m.name.text===method);
  const statement = fn?.body?.statements.find((s):s is ts.SwitchStatement =>
    ts.isSwitchStatement(s) && ts.isIdentifier(s.expression) && s.expression.text===parameter);
  if(!statement) throw Error('找不到 MRP 分发函数 '+method);
  const entries = new Map<number, readonly ts.Statement[]>();
  let body:readonly ts.Statement[] = [];
  for(const clause of [...statement.caseBlock.clauses].reverse()) {
    if(ts.isDefaultClause(clause)) { body=[]; continue; }
    if(!ts.isNumericLiteral(clause.expression)) throw Error('需要审核动态分支 '+method);
    if(clause.statements.length) body=clause.statements;
    const code=Number(clause.expression.text);
    if(!body.length || entries.has(code)) throw Error('重复或空分支 '+hex(code));
    entries.set(code,body);
  }
  return entries;
}

function fixedResult(body:readonly ts.Statement[]):boolean {
  if(body.length===1 && ts.isBlock(body[0])) return fixedResult(body[0].statements);
  const work=body.filter(s=>!(ts.isExpressionStatement(s) && ts.isCallExpression(s.expression) &&
    ts.isPropertyAccessExpression(s.expression.expression) && s.expression.expression.name.text==='log' &&
    s.expression.arguments.every(ts.isStringLiteralLike)));
  if(work.length!==1) return false;
  const [s]=work;
  if(ts.isThrowStatement(s)) return true;
  if(!ts.isReturnStatement(s)) return false;
  const value=s.expression;
  return !value || ts.isNumericLiteral(value) ||
    (ts.isPrefixUnaryExpression(value) && ts.isNumericLiteral(value.operand));
}

export function inspectSdk(source:string) {
  const file=ts.createSourceFile('vm.ts',source,ts.ScriptTarget.Latest);
  const vm=file.statements.find((s):s is ts.ClassDeclaration=>ts.isClassDeclaration(s)&&s.name?.text==='MrpVM');
  if(!vm)throw Error('找不到 MrpVM');
  const api=cases(vm,'api','offset');
  const rows=functions.map(entry=>{
    const body=api.get(entry.offset);
    const note=limits.get(entry.offset);
    const status=!body?'未接入':fixedResult(body)?'固定返回':note?'部分接入':'已接入';
    return {...entry,status,note};
  });
  const extra=[...api.keys()].filter(n=>!functions.some(f=>f.offset===n));
  const plat=[...cases(vm,'platformStatus','code').keys()].sort((a,b)=>a-b);
  const extended=new Set<number>();
  function visit(node:ts.Node) {
    if(ts.isBinaryExpression(node) && ts.isIdentifier(node.left) && node.left.text==='p' &&
        [ts.SyntaxKind.EqualsEqualsEqualsToken,ts.SyntaxKind.ExclamationEqualsEqualsToken].includes(node.operatorToken.kind) &&
        ts.isNumericLiteral(node.right))extended.add(Number(node.right.text));
    ts.forEachChild(node,visit);
  }
  api.get(0x98)?.forEach(visit);
  return {rows,extra,plat,platEx:[...extended].sort((a,b)=>a-b)};
}

export const vmSource=()=>readFile(new URL('../src/core/mrp/vm.ts',import.meta.url),'utf8');

if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const {rows,extra,plat,platEx}=inspectSdk(await vmSource());
  const pending=rows.filter(row=>row.status==='未接入'||row.status==='固定返回');
  const limited=rows.filter(row=>row.status==='部分接入');
  console.log('MRP 主表函数',rows.length,'有处理逻辑',rows.length-pending.length,'其中已标注限制',limited.length);
  console.log('mr_plat',plat.join(', '),'\nmr_platEx',platEx.join(', '));
  for(const row of process.argv.includes('--list')?rows:pending)
    console.log(hex(row.offset),row.group,row.name,row.status,row.note??'');
  if(extra.length)throw Error('需要审核主表外的分支 '+extra.map(hex).join(', '));
}

// Optional, exact display-only replacements for a game's authored solid fills.
// Rules live inside the game-hash-bound pack, never in the emulator's game code.
const equal = (a: any,b: any) => Array.isArray(a) && Array.isArray(b) && a.length===b.length && a.every((v,i)=>v===b[i]);
export function fillMatches(rule: {match:{color:number;tx:number;ty:number;args:number[];clip:number[]}}, command: any) {
  const m=rule.match;
  return command.op==='fillRect' && (command.alpha??255)===255 && command.color===m.color &&
    command.tx===m.tx && command.ty===m.ty && equal(command.args,m.args) && equal(command.clip,m.clip);
}
export function validateFillRules(rules: any, entries: any) {
  if (rules===undefined) return [];
  if (!Array.isArray(rules)||rules.length>16) throw new Error('高清填色替换信息无效');
  return rules.map(rule=>{
    const m=rule?.match, a=m?.args;
    const entry=entries.find((e: any)=>e.sourceSha256===rule.sourceSha256 &&
      equal(e.region,rule.region) && (e.sourceEncoding??'png')===(rule.sourceEncoding??'png'));
    if (!entry || !m || !Number.isInteger(m.color) || m.color<0 || m.color>0xffffff ||
        ![m.tx,m.ty].every(n=>Number.isInteger(n)&&Math.abs(n)<=4096) ||
        !Array.isArray(a)||a.length!==4||!a.every(Number.isInteger)||a[2]<=0||a[3]<=0||
        !Array.isArray(m.clip)||m.clip.length!==4||!m.clip.every(Number.isInteger)||m.clip[2]<0||m.clip[3]<0||
        rule.region[2]!==a[2]||rule.region[3]!==a[3]) throw new Error('高清填色替换信息无效');
    if(rule.scroll && (!Number.isFinite(rule.scroll.yPerFrame)||Math.abs(rule.scroll.yPerFrame)>16||
        typeof rule.scroll.mirror!=='boolean'))throw new Error('高清填色滚动信息无效');
    return rule;
  });
}

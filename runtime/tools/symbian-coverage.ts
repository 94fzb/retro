import {summarizeAudits,type S60Audit} from '../src/core/symbian/coverage';

// One unit per decision plus one per affected DLL. Fixed limits keep the
// search deterministic, including when an unusually large batch is supplied.
const MAX_WORK=1_000_000,MAX_DEPTH=64,SCALE=1024;
type Candidate={id:number;weight:number;refs:{left:number}[]};

/** Minimize the union of external DLLs, not the number of missing ordinals.
 * Removing more packages cannot grow the union, so it suffices to exclude
 * exactly floor(n/10). One DLL disappears only if ALL its users are excluded. */
function chooseExclusions(samples:{id:number;audit:S60Audit}[]){
  const count=Math.floor(samples.length/10);
  if(!count)return {excluded:[],exact:true};
  const pool:Candidate[]=samples.map(({id})=>({id,weight:0,refs:[]}));
  const users=new Map<string,Candidate[]>();
  for(const [i,{audit}] of samples.entries()){
    for(const {library,handled,missing} of audit.libraries){
      if(!handled.length&&!missing.length)continue;
      let owners=users.get(library);
      if(!owners)users.set(library,owners=[]);
      owners.push(pool[i]);
    }
  }
  // Round each user's fraction UP. The sum of the chosen weights therefore
  // bounds the removable DLLs from above, even with overlapping user sets.
  for(const owners of users.values()){
    if(owners.length>count)continue;
    const ref={left:owners.length};
    for(const owner of owners){
      owner.weight+=Math.ceil(SCALE/owners.length);
      owner.refs.push(ref);
    }
  }
  pool.sort((a,b)=>b.weight-a.weight||a.id-b.id);
  const prefix=[0];
  for(const p of pool)prefix.push(prefix[prefix.length-1]+p.weight);

  // The first complete choice is also the deterministic fallback. Keep the
  // first optimum in weight order, breaking equal weights by input position.
  let excluded=pool.slice(0,count).map(p=>p.id);
  let best=-1,budget=MAX_WORK;
  const path:number[]=[];
  function search(start:number,need:number,weight:number,removed:number):boolean{
    if(!need){
      if(removed>best){best=removed;excluded=path.slice();}
      return true;
    }
    for(let i=start;i<=pool.length-need;i++){
      if(weight+prefix[i+need]-prefix[i]<(best+1)*SCALE)break;
      const p=pool[i];
      budget-=1+p.refs.length;
      if(budget<0)return false;
      path.push(p.id);
      let total=removed;
      for(const ref of p.refs)if(--ref.left===0)total++;
      const complete=search(i+1,need-1,weight+p.weight,total);
      for(const ref of p.refs)ref.left++;
      path.pop();
      if(!complete)return false;
    }
    return true;
  }
  const exact=pool[count].weight===0 || (count<=MAX_DEPTH&&search(0,count,0,0));
  return {excluded:excluded.sort((a,b)=>a-b),exact};
}

/** Static requirements only. Failed audits are listed separately and never
 * counted as working programs or zero-cost packages. IDs are 1-based CLI
 * input positions, even when an earlier input failed to parse. */
export function auditCoverage(inputs:readonly (S60Audit|undefined)[]){
  const samples:{id:number;audit:S60Audit}[]=[],failed:number[]=[];
  for(const [i,audit] of inputs.entries()){
    if(audit)samples.push({id:i+1,audit});
    else failed.push(i+1);
  }
  if(!samples.length)return null;
  const {excluded,exact}=chooseExclusions(samples);
  const skip=new Set(excluded);
  const selected=samples.filter(s=>!skip.has(s.id)).map(s=>s.audit);
  const {libraries,totals}=summarizeAudits(selected);
  const fresh:string[]=[],partial:string[]=[],covered:string[]=[];
  for(const row of libraries){
    if(!row.handled.length&&!row.missing.length)continue; // Known data symbols only.
    if(!row.known)fresh.push(row.library);
    else if(row.missing.length)partial.push(row.library);
    else covered.push(row.library);
  }
  return {
    targetPercent:90,samples:samples.length,failed,selected:selected.length,excluded,exact,
    totals:{libraries:fresh.length+partial.length+covered.length,newLibraries:fresh.length,
      partialLibraries:partial.length,coveredLibraries:covered.length,missing:totals.missing},
    libraries:{new:fresh,partial,covered},
  };
}

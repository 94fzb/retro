// SPDX-License-Identifier: MIT
// Independent MD5 implementation of RFC 1321 for legacy ARM application checksums.
// Guest state: two little-endian bit-count words, four digest words, 64-byte buffer.
const rotations=[[7,12,17,22],[5,9,14,20],[4,11,16,23],[6,10,15,21]];
const constants=Uint32Array.from({length:64},(_,i)=>Math.floor(Math.abs(Math.sin(i+1))*0x100000000));
export function md5Init(cpu: import('./arm').ArmCpu,state: number){
  cpu.fill(state,0,88);[0x67452301,0xefcdab89,0x98badcfe,0x10325476].forEach((n,i)=>cpu.u32(state+8+i*4,n));
}
function block(cpu: import('./arm').ArmCpu,state: number){
  const initial=Array.from({length:4},(_,i)=>cpu.u32(state+8+i*4)),words=Array.from({length:16},(_,i)=>cpu.u32(state+24+i*4));
  let [a,b,c,d]=initial;
  for(let i=0;i<64;i++){
    let f,k;
    if(i<16){f=(b&c)|(~b&d);k=i;}
    else if(i<32){f=(d&b)|(~d&c);k=(5*i+1)%16;}
    else if(i<48){f=b^c^d;k=(3*i+5)%16;}
    else{f=c^(b|~d);k=(7*i)%16;}
    const n=(a+f+constants[i]+words[k])>>>0,shift=rotations[i>>4][i&3];
    [a,b,c,d]=[d,(b+((n<<shift)|(n>>>(32-shift))))>>>0,b,c];
  }
  [a,b,c,d].forEach((n,i)=>cpu.u32(state+8+i*4,(initial[i]+n)>>>0));
}
export function md5Append(cpu: import('./arm').ArmCpu,state: number,input: Uint8Array<ArrayBuffer>){
  cpu.range(state,88);const data=input.slice(),low=cpu.u32(state),high=cpu.u32(state+4);let used=(low>>>3)&63;
  for(let at=0;at<data.length;){const count=Math.min(64-used,data.length-at);cpu.write(state+24+used,data.subarray(at,at+count));used+=count;at+=count;if(used===64){block(cpu,state);used=0;}}
  const bits=low+data.length*8;cpu.u32(state,bits>>>0);cpu.u32(state+4,(high+Math.floor(bits/0x100000000))>>>0);
}
export function md5Finish(cpu: import('./arm').ArmCpu,state: number,digest: number){
  cpu.range(state,88);cpu.range(digest,16);const length=cpu.read(state,8).slice(),used=(cpu.u32(state)>>>3)&63,padding=used<56?56-used:120-used;
  const tail=new Uint8Array(padding+8);tail[0]=128;tail.set(length,padding);md5Append(cpu,state,tail);cpu.write(digest,cpu.read(state+8,16).slice());
}

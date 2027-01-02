import type {ArmCpu} from '../handset/arm';

// InsertIsq with repeats selects the upper bound. The comparator borrows
// record addresses from the array, so reallocation during a call is unsafe.
export async function recordSearch(cpu:ArmCpu,array:number,record:number,after:boolean,
                                   compare:(left:number,right:number)=>Promise<number>){
  const count=cpu.u32(array),data=cpu.u32(array+4),size=cpu.u32(array+8);
  if(!size||size>640||count>cpu.u32(array+16))throw Error('S60 数组状态无效');
  if(count)cpu.range(data,size*count);
  let left=0,right=count,found=false;
  while(left<right){
    const index=(left+right)>>>1;
    const cmp=await compare(record,data+index*size)|0;
    if(cpu.u32(array)!==count||cpu.u32(array+4)!==data||cpu.u32(array+8)!==size)
      throw Error('S60 比较期间数组发生改变');
    if(!cmp){
      found=true;
      if(!after)return {index,found};
    }
    if(cmp<0)right=index;
    else left=index+1;
  }
  return {index:left,found};
}

// kernel/eka/common/array.cpp. RPointerArrayBase stores the value itself
// (unlike RArrayBase's record address). Insertion with repeats uses the
// first position after the equal run, searches stop at any equal item.
export async function pointerSearch(cpu:ArmCpu,array:number,value:number,unsigned:boolean,after:boolean,
                                   compare?:(left:number,right:number)=>Promise<number>){
  const count=cpu.u32(array),base=cpu.u32(array+4);
  if(count>cpu.u32(array+8))throw Error('S60 数组状态无效');
  if(count)cpu.range(base,count*4);
  let left=0,right=count,found=false;
  while(left<right){
    const mid=(left+right)>>>1,other=cpu.u32(base+4*mid);
    const order=compare?(await compare(value,other)|0):unsigned?value-other:(value|0)-(other|0);
    if(!order){
      found=true;
      if(!after)return {index:mid,found};
    }
    if(order<0)right=mid;
    else left=mid+1;
  }
  return {index:left,found};
}

// RArrayBase::HeapSort(TInt (*)(const TAny*,const TAny*)). Comparators
// execute in the guest and consume the same instruction budget as callers.
export async function heapSort(cpu:ArmCpu,array:number,compare:number,
                               invoke:(addr:number,...args:number[])=>Promise<number>,pointers=false){
  const count=cpu.u32(array),base=cpu.u32(array+4),size=pointers?4:cpu.u32(array+8);
  if(!size||size>640||count>cpu.u32(array+(pointers?8:16)))throw Error('S60 排序数组无效');
  return sortRecords(cpu,base,count,size,compare,invoke,pointers);
}

// ESTLIB qsort always passes pointers to the records, even when size==4.
export async function sortRecords(cpu:ArmCpu,base:number,count:number,size:number,compare:number,
                                  invoke:(addr:number,...args:number[])=>Promise<number>,pointers=false){
  if(count<2)return 0;
  if(!size||size>65536||size*count>64*1024*1024)throw Error('S60 排序数组无效');
  if(count>65536)throw Error('S60 排序数组过长');
  const data=cpu.read(base,size*count),scratch=new Uint8Array(size);
  const value=(i:number)=>pointers?cpu.u32(base+size*i):base+size*i;
  const smaller=async(i:number,j:number)=>(await invoke(compare,value(i),value(j))|0)<0;
  function swap(i:number,j:number){
    const a=i*size,b=j*size;
    scratch.set(data.subarray(a,a+size));
    data.copyWithin(a,b,b+size);
    data.set(scratch,b);
  }
  async function sift(i:number,end:number){
    for(;;){
      let child=2*i+1;
      if(child>=end)return;
      if(child+1<end&&await smaller(child,child+1))child++;
      if(!await smaller(i,child))return;
      swap(i,child);i=child;
    }
  }
  for(let i=(count>>1)-1;i>=0;i--)await sift(i,count);
  for(let end=count-1;end>0;end--){
    swap(0,end);
    await sift(0,end);
  }
  cpu.markWritten(base,data.length);
  return 0;
}

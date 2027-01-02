import type {ArmCpu} from '../handset/arm';

// e32std.h intrusive queues. A singly linked list ends at null. A doubly
// linked list has a circular sentinel embedded in the queue itself.
export function queueCall(cpu:ArmCpu,n:number){
  const a=cpu.reg(0),b=cpu.reg(1);
  switch(n){
    case 151:case 154:case 155:case 156:case 157:
    case 170:case 174:case 175:case 176:case 177:
      // EABI complete-object and base-object constructors have the same layout.
      if(n!==151&&n!==170){
        const offset=n&1?0:b;
        if(offset%4)throw Error('S60 队列偏移未对齐');
        cpu.u32(a+8,offset);
      }
      cpu.u32(a,n<170?a:0);
      cpu.u32(a+4,a);
      return a;
    case 1521:return Number(cpu.u32(a)===a);
    case 1522:return Number(!cpu.u32(a));
    case 172:{
      const node=b+(cpu.u32(a+8)|0);
      cpu.u32(node,0);cpu.u32(cpu.u32(a+4),node);cpu.u32(a+4,node);
      return 0;
    }
    case 171:{
      const node=b+(cpu.u32(a+8)|0);
      let before=a;
      for(let i=0;i<65536;i++){
        const next=cpu.u32(before);
        if(!next)throw Error('S60 单向队列缺少元素');
        if(next===node){
          cpu.u32(before,cpu.u32(next));
          if(cpu.u32(a+4)===node)cpu.u32(a+4,before);
          return 0;
        }
        before=next;
      }
      throw Error('S60 单向队列遍历超过预算');
    }
    case 149:case 152:case 401:{
      const node=n===401?a:b+(cpu.u32(a+8)|0);
      const next=n===401?b:n===149?cpu.u32(a):a,prev=cpu.u32(next+4);
      cpu.u32(node,next);cpu.u32(node+4,prev);
      cpu.u32(prev,node);cpu.u32(next+4,node);
      return 0;
    }
    case 158:{
      const next=cpu.u32(a),prev=cpu.u32(a+4);
      if(next){
        cpu.u32(prev,next);cpu.u32(next+4,prev);
        cpu.u32(a,0);
      }
      return 0;
    }
    case 398:case 399:case 413:case 414:
      cpu.u32(a,cpu.u32(b+8));cpu.u32(a+4,b);cpu.u32(a+8,cpu.u32(b));return a;
    case 392:case 397:case 409:
      cpu.u32(a+8,cpu.u32(cpu.u32(a+4)+(n===397?4:0)));return 0;
    case 394:case 395:case 396:case 412:{
      const node=cpu.u32(a+8);
      if(!node||node===cpu.u32(a+4))return 0;
      if(n!==394)cpu.u32(a+8,cpu.u32(node+(n===395?4:0)));
      return node-(cpu.u32(a)|0);
    }
  }
}

// OpenGL ES 1.0 column-major matrices, post-multiplied on the current stack.
const identity=()=>[1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1];
export function transform(m:number[],x:number,y:number,z:number,w:number){
  return [0,1,2,3].map(i=>m[i]*x+m[i+4]*y+m[i+8]*z+m[i+12]*w);
}
export class MatrixStacks {
  private mode=0;
  private readonly stacks=[[identity()],[identity()],[identity()]];
  get model(){return this.stacks[0].at(-1)!;}
  get projection(){return this.stacks[1].at(-1)!;}
  get texture(){return this.stacks[2].at(-1)!;}
  update(n:number,arg:number,fixed:(i:number)=>number,float:(i:number)=>number){
    const stack=this.stacks[this.mode],old=stack.at(-1)!;
    let next=identity();
    switch(n){
      case 90:
        if(arg<0x1700||arg>0x1702)return 0x500;
        this.mode=arg-0x1700;return 0;
      case 82:stack[stack.length-1]=next;return 0;
      case 105:if(stack.length<2)return 0x504;stack.pop();return 0;
      case 106:if(stack.length>=16)return 0x503;stack.push(old);return 0;
      case 92:next=Array.from({length:16},(_,i)=>fixed(i));break;
      case 114:next[0]=fixed(0);next[5]=fixed(1);next[10]=fixed(2);break;
      case 130:next[12]=fixed(0);next[13]=fixed(1);next[14]=fixed(2);break;
      case 65:case 99:{
        const [l,r,b,t,z,f]=[0,1,2,3,4,5].map(n===65?float:fixed);
        if(l===r||b===t||z===f||n===65&&(z<=0||f<=0))return 0x501;
        if(n===65)next=[2*z/(r-l),0,0,0,0,2*z/(t-b),0,0,(r+l)/(r-l),(t+b)/(t-b),-(f+z)/(f-z),-1,0,0,-2*f*z/(f-z),0];
        else next=[2/(r-l),0,0,0,0,2/(t-b),0,0,0,0,-2/(f-z),0,-(r+l)/(r-l),-(t+b)/(t-b),-(f+z)/(f-z),1];
        break;
      }
      default:return;
    }
    stack[stack.length-1]=next.map((_,i)=>{
      const j=i&12,k=i&3;
      return old[k]*next[j]+old[k+4]*next[j+1]+old[k+8]*next[j+2]+old[k+12]*next[j+3];
    });
    return 0;
  }
}

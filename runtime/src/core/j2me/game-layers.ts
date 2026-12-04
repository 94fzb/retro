import type {NativeMethod} from './vm.js';
import type {VM} from './vm.js';
import {transforms} from '../../platform/drawing.js';

/** MIDP game layers share the existing image/Graphics rendering path. */
export function installGameLayers(vm: VM){
  const U='javax/microedition/lcdui/',L=U+'game/Layer',S=U+'game/Sprite',T=U+'game/TiledLayer',M=U+'game/LayerManager',G=U+'Graphics';
  const N=(c: string, n: string, d: string, f: NativeMethod)=>vm.native(c,n,d,f),call=(c: string,n: string,d: string,s: any,a: any[]=[])=>vm.findMethod(c,n,d).fn(s,a);
  vm.nativeClass(L);vm.nativeClass(S,L);vm.nativeClass(T,L);vm.nativeClass(M);vm.abstract(L,'paint',`(L${G};)V`);
  const invalid=()=>vm.raise('java/lang/IllegalArgumentException'),bounds=()=>vm.raise('java/lang/IndexOutOfBoundsException');
  const base=(s: any,w: number,h: number)=>Object.assign(s,{x:0,y:0,width:w,height:h,visible:true});
  N(L,'setPosition','(II)V',(s,[x,y])=>{s.x=x;s.y=y;});N(L,'move','(II)V',(s,[x,y])=>{s.x+=x;s.y+=y;});
  for(const [n,key]of [['X','x'],['Y','y'],['Width','width'],['Height','height']] as const)N(L,'get'+n,'()I',s=>s[key]);
  N(L,'setVisible','(Z)V',(s,[v])=>{s.visible=!!v;});N(L,'isVisible','()Z',s=>s.visible?1:0);
  const point=(s: any,x: number,y: number,pixel=false)=>{const [a,b,c,d,e,f]=transforms[s.transform](s.fw-(pixel?1:0),s.fh-(pixel?1:0));return [a*x+c*y+e,b*x+d*y+f];};
  const size=(s: any)=>{s.width=s.transform>=4?s.fh:s.fw;s.height=s.transform>=4?s.fw:s.fh;};
  const setImage=(s: any,image: any,w: number,h: number,initial=false)=>{
    vm.nonnull(image);if(w<=0||h<=0||image.width%w||image.height%h)invalid();
    const count=image.width/w*(image.height/h),changed=s.fw!==w||s.fh!==h,oldCount=s.rawCount;
    Object.assign(s,{image,fw:w,fh:h,columns:image.width/w,rawCount:count});
    if(initial||count<oldCount){s.sequence=Array.from({length:count},(_,i)=>i);s.customSequence=false;s.frame=0;}
    else if(!s.customSequence)s.sequence=Array.from({length:count},(_,i)=>i);
    if(changed)s.collision=[0,0,w,h];size(s);
  };
  for(const desc of [`(L${U}Image;)V`,`(L${U}Image;II)V`])N(S,'<init>',desc,(s,[image,w=image?.width,h=image?.height])=>{
    base(s,w,h);Object.assign(s,{refX:0,refY:0,transform:0});setImage(s,image,w,h,true);
  });
  N(S,'<init>',`(L${S};)V`,(s,[other])=>{vm.nonnull(other);for(const key of ['x','y','width','height','visible','refX','refY','transform','image','fw','fh','columns','rawCount','frame','customSequence'])s[key]=other[key];s.sequence=[...other.sequence];s.collision=[...other.collision];});
  N(S,'setImage',`(L${U}Image;II)V`,(s,[image,w,h])=>{const [rx,ry]=point(s,s.refX,s.refY,true),x=s.x+rx,y=s.y+ry;setImage(s,image,w,h);const [nx,ny]=point(s,s.refX,s.refY,true);s.x=x-nx;s.y=y-ny;});
  N(S,'defineReferencePixel','(II)V',(s,[x,y])=>{s.refX=x;s.refY=y;});
  N(S,'setRefPixelPosition','(II)V',(s,[x,y])=>{const p=point(s,s.refX,s.refY,true);s.x=x-p[0];s.y=y-p[1];});
  for(const [name,i]of [['X',0],['Y',1]] as const)N(S,'getRefPixel'+name,'()I',s=>[s.x,s.y][i]+point(s,s.refX,s.refY,true)[i]);
  N(S,'setTransform','(I)V',(s,[value])=>{if(value<0||value>7)invalid();const old=point(s,s.refX,s.refY,true);s.transform=value;size(s);const next=point(s,s.refX,s.refY,true);s.x+=old[0]-next[0];s.y+=old[1]-next[1];});
  N(S,'getFrame','()I',s=>s.frame);N(S,'getRawFrameCount','()I',s=>s.rawCount);N(S,'getFrameSequenceLength','()I',s=>s.sequence.length);
  N(S,'setFrame','(I)V',(s,[frame])=>{if(frame<0||frame>=s.sequence.length)bounds();s.frame=frame;});
  N(S,'nextFrame','()V',s=>{s.frame=(s.frame+1)%s.sequence.length;});N(S,'prevFrame','()V',s=>{s.frame=(s.frame+s.sequence.length-1)%s.sequence.length;});
  N(S,'setFrameSequence','([I)V',(s,[sequence])=>{const seq=sequence?.data;if(seq&&!seq.length)invalid();if(seq?.some((i: number)=>i<0||i>=s.rawCount))vm.raise('java/lang/ArrayIndexOutOfBoundsException');s.sequence=seq?[...seq]:Array.from({length:s.rawCount},(_,i)=>i);s.customSequence=!!seq;s.frame=0;});
  N(S,'defineCollisionRectangle','(IIII)V',(s,[x,y,w,h])=>{if(w<0||h<0)invalid();s.collision=[x,y,w,h];});
  N(S,'paint',`(L${G};)V`,(s,[graphics])=>{vm.nonnull(graphics);if(!s.visible)return;const frame=s.sequence[s.frame];return call(G,'drawRegion',`(L${U}Image;IIIIIIII)V`,graphics,[s.image,frame%s.columns*s.fw,Math.floor(frame/s.columns)*s.fh,s.fw,s.fh,s.transform,s.x,s.y,20]);});
  const tiles=(s: any,image: any,w: number,h: number)=>{vm.nonnull(image);if(w<=0||h<=0||image.width%w||image.height%h)invalid();s.image=image;s.cw=w;s.ch=h;s.tileColumns=image.width/w;s.tileCount=s.tileColumns*(image.height/h);s.width=s.cols*w;s.height=s.rows*h;};
  N(T,'<init>',`(IIL${U}Image;II)V`,(s,[cols,rows,image,w,h])=>{if(cols<=0||rows<=0)invalid();vm.allocate(cols*rows*4);base(s,0,0);Object.assign(s,{cols,rows,cells:new Array(cols*rows).fill(0),animated:[]});tiles(s,image,w,h);});
  const cell=(s: any,col: number,row: number)=>{if(col<0||row<0||col>=s.cols||row>=s.rows)bounds();return row*s.cols+col;};
  const tile=(s: any,index: number,animated=true)=>{if(index>s.tileCount||index<0&&(!animated||-index>s.animated.length))bounds();return index;};
  const resolved=(s: any,index: number)=>index<0?s.animated[-index-1]:index;
  N(T,'createAnimatedTile','(I)I',(s,[index])=>{tile(s,index,false);s.animated.push(index);return -s.animated.length;});
  N(T,'setAnimatedTile','(II)V',(s,[index,value])=>{if(index>=0)bounds();tile(s,index);tile(s,value,false);s.animated[-index-1]=value;});
  N(T,'getAnimatedTile','(I)I',(s,[index])=>{if(index>=0)bounds();tile(s,index);return resolved(s,index);});
  N(T,'getCell','(II)I',(s,[col,row])=>s.cells[cell(s,col,row)]);
  N(T,'setCell','(III)V',(s,[col,row,value])=>{const i=cell(s,col,row);s.cells[i]=tile(s,value);});
  N(T,'fillCells','(IIIII)V',(s,[col,row,cols,rows,value])=>{if(cols<0||rows<0)invalid();if(col<0||row<0||col+cols>s.cols||row+rows>s.rows)bounds();tile(s,value);for(let y=row;y<row+rows;y++)for(let x=col;x<col+cols;x++)s.cells[y*s.cols+x]=value;});
  for(const [name,key]of [['CellWidth','cw'],['CellHeight','ch'],['Columns','cols'],['Rows','rows']] as const)N(T,'get'+name,'()I',s=>s[key]);
  N(T,'setStaticTileSet',`(L${U}Image;II)V`,(s,[image,w,h])=>{const old=s.tileCount;tiles(s,image,w,h);if(s.tileCount<old){s.cells.fill(0);s.animated.fill(0);}});
  N(T,'paint',`(L${G};)V`,(s,[graphics])=>{
    vm.nonnull(graphics);if(!s.visible)return;
    const gx=graphics.clip[0]-graphics.tx,gy=graphics.clip[1]-graphics.ty;
    const left=Math.max(0,Math.floor((gx-s.x)/s.cw)),right=Math.min(s.cols,Math.ceil((gx+graphics.clip[2]-s.x)/s.cw));
    const top=Math.max(0,Math.floor((gy-s.y)/s.ch)),bottom=Math.min(s.rows,Math.ceil((gy+graphics.clip[3]-s.y)/s.ch));
    for(let y=top;y<bottom;y++)for(let x=left;x<right;x++){const index=resolved(s,s.cells[y*s.cols+x]);if(index)call(G,'drawRegion',`(L${U}Image;IIIIIIII)V`,graphics,[s.image,(index-1)%s.tileColumns*s.cw,Math.floor((index-1)/s.tileColumns)*s.ch,s.cw,s.ch,0,s.x+x*s.cw,s.y+y*s.ch,20]);}
  });
  const rect=(s: any)=>{if(s.fw){const [x,y,w,h]=s.collision,p=point(s,x,y),q=point(s,x+w,y+h);return [s.x+Math.min(p[0],q[0]),s.y+Math.min(p[1],q[1]),Math.abs(p[0]-q[0]),Math.abs(p[1]-q[1])];}return [s.x,s.y,s.width,s.height];};
  const overlap=(a: any,b: any)=>{const x=Math.max(a[0],b[0]),y=Math.max(a[1],b[1]);return [x,y,Math.max(0,Math.min(a[0]+a[2],b[0]+b[2])-x),Math.max(0,Math.min(a[1]+a[3],b[1]+b[3])-y)];};
  const pixelReader=(s: any,pixel: boolean | number)=>{
    const image=s.image,data=pixel?image.surface.getContext('2d').getImageData(0,0,image.width,image.height).data:null;
    const opaque=(x: number,y: number)=>!pixel||data[(y*image.width+x)*4+3]===255;
    return (x: number,y: number)=>{x-=s.x;y-=s.y;if(x<0||y<0||x>=s.width||y>=s.height)return false;
      if(s.fw){const [a,b,c,d,e,f]=transforms[s.transform](s.fw-1,s.fh-1),dx=x-e,dy=y-f,sx=a*dx+b*dy,sy=c*dx+d*dy,frame=s.sequence[s.frame];return opaque(frame%s.columns*s.fw+sx,Math.floor(frame/s.columns)*s.fh+sy);}
      if(s.cw){const index=resolved(s,s.cells[Math.floor(y/s.ch)*s.cols+Math.floor(x/s.cw)]);return index!==0&&opaque((index-1)%s.tileColumns*s.cw+x%s.cw,Math.floor((index-1)/s.tileColumns)*s.ch+y%s.ch);}
      return opaque(x,y);
    };
  };
  const collide=(s: any,other: any,pixel: boolean)=>{if(!s.visible||!other.visible)return 0;let r=overlap(rect(s),rect(other));if(!r[2]||!r[3])return 0;
    if(!pixel&&!other.cw)return 1;
    if(pixel){r=overlap(r,[s.x,s.y,s.width,s.height]);r=overlap(r,[other.x,other.y,other.width,other.height]);}
    const a=pixelReader(s,pixel),b=pixelReader(other,pixel);
    for(let y=r[1];y<r[1]+r[3];y++)for(let x=r[0];x<r[0]+r[2];x++)if((pixel?a(x,y):true)&&b(x,y))return 1;return 0;
  };
  for(const other of [S,T])N(S,'collidesWith',`(L${other};Z)Z`,(s,[v,pixel])=>collide(s,vm.nonnull(v),!!pixel));
  N(S,'collidesWith',`(L${U}Image;IIZ)Z`,(s,[image,x,y,pixel])=>{vm.nonnull(image);return collide(s,{image,x,y,width:image.width,height:image.height,visible:true},!!pixel);});
  N(M,'<init>','()V',s=>{s.layers=[];s.window=[0,0,2147483647,2147483647];});
  N(M,'getSize','()I',s=>s.layers.length);N(M,'getLayerAt',`(I)L${L};`,(s,[i])=>{if(i<0||i>=s.layers.length)bounds();return s.layers[i];});
  N(M,'remove',`(L${L};)V`,(s,[layer])=>{vm.nonnull(layer);s.layers=s.layers.filter((x: number)=>x!==layer);});
  N(M,'append',`(L${L};)V`,(s,[layer])=>{vm.nonnull(layer);s.layers=s.layers.filter((x: number)=>x!==layer);s.layers.push(layer);});
  N(M,'insert',`(L${L};I)V`,(s,[layer,index])=>{vm.nonnull(layer);if(index<0||index>s.layers.length-(s.layers.includes(layer)?1:0))bounds();s.layers=s.layers.filter((x: number)=>x!==layer);s.layers.splice(index,0,layer);});
  N(M,'setViewWindow','(IIII)V',(s,[x,y,w,h])=>{if(w<0||h<0)invalid();s.window=[x,y,w,h];});
  N(M,'paint',`(L${G};II)V`,(s,[g,x,y])=>(function*(){vm.nonnull(g);const state={tx:g.tx,ty:g.ty,clip:[...g.clip]},[vx,vy,w,h]=s.window;
    try{call(G,'clipRect','(IIII)V',g,[x,y,w,h]);g.tx+=x-vx;g.ty+=y-vy;for(const layer of [...s.layers].reverse())if(layer.visible)yield {self:layer,name:'paint',desc:`(L${G};)V`,args:[g]};}
    finally{Object.assign(g,state);}
  })());
}

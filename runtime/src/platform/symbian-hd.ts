import {clipDrawing} from '../core/handset/drawing-replay';
import type {ImageDraw,ImagePresenter,ImageSource} from '../core/symbian/image-layer';
import {identifyRgba,type HdTexturePack} from './hd-image-pack';
import {hdTexture} from './handset/texture';

type Match={draw:ImageDraw;texture:NonNullable<ReturnType<typeof hdTexture>>;x:number;y:number};

/** Presentation only. Never pass decoded artwork into guest memory. A draw
 * may outlive the bitmap handle, or be cropped again by an off-screen blit. */
export class SymbianHd implements ImagePresenter {
  private readonly keys=new WeakMap<ImageSource,string|null>();
  private enabled=false;
  private disposed=false;
  private unavailable=false;
  private ready=false;
  private matched=false;
  private pending?:Promise<void>;
  private matches:Match[]=[];
  private message='';

  constructor(private readonly pack:HdTexturePack,private readonly invalidate:()=>void,
              private readonly notify:(message:string)=>void){}

  private report(message:string){
    if(!this.enabled||this.disposed||this.message===message)return;
    this.message=message;
    this.notify(message);
  }

  private fallback(){
    this.unavailable=true;
    this.matches=[];
    this.report('此版本没有可用的高清素材，使用原始像素。');
  }

  setEnabled(value:boolean){
    if(this.disposed||this.enabled===value)return;
    this.enabled=value;
    this.matches=[];
    this.message='';
    this.invalidate();
    if(!value)return;
    if(this.unavailable)return this.fallback();
    if(this.ready)return this.report(this.matched?'已启用高清素材。':'高清素材已加载，等待匹配位图。');
    this.report('正在读取高清素材…');
    if(!this.pending)this.start([]);
  }

  private async prepare(sources:ImageSource[]){
    if(!this.ready){
      if(!await this.pack.preload())throw Error('HD unavailable');
      this.ready=true;
      this.report('高清素材已加载，等待匹配位图。');
    }
    if(!sources.length||this.disposed)return;
    const keys=await Promise.all(sources.map(({rgba,width,height})=>identifyRgba(this.pack,rgba,width,height)));
    if(!this.enabled||this.disposed||this.unavailable)return;
    const hits=new Set(keys.filter((key):key is string=>!!key));
    if(hits.size&&!await this.pack.load(hits))throw Error('HD decode failed');
    if(!this.disposed)sources.forEach((image,i)=>this.keys.set(image,keys[i]));
  }

  private start(sources:ImageSource[]){
    // Only one batch retains guest snapshots. Invalidate even on a miss:
    // another static screen may have appeared while the batch was loading.
    this.pending=this.prepare(sources).catch(()=>this.fallback()).finally(()=>{
      this.pending=undefined;
      if(this.enabled&&!this.disposed)this.invalidate();
    });
  }

  async idle(){await this.pending;}

  active(draws:readonly ImageDraw[]){
    this.matches=[];
    if(!this.enabled||!this.ready||this.unavailable||this.disposed)return false;
    const next=new Set<ImageSource>();
    for(const draw of draws){
      const {source,region}=draw;
      const key=this.keys.get(source);
      if(!key){
        if(key===undefined&&!this.pending)next.add(source);
        continue;
      }
      const whole=[0,0,source.width,source.height];
      let texture=hdTexture(this.pack,key,region??whole);
      const local=texture&&!texture.atlas&&region;
      if(!texture&&region)texture=hdTexture(this.pack,key,whole);
      if(texture)this.matches.push({draw,texture,x:local?region[0]:0,y:local?region[1]:0});
    }
    if(next.size)this.start([...next]);
    return this.matches.length>0;
  }

  render(ctx:OffscreenCanvasRenderingContext2D){
    const matches=this.matches;
    this.matches=[];
    if(!matches.length)return;
    try{
      for(const {draw,texture,x,y} of matches){
        const [sx,sy,sw,sh]=draw.src,[dx,dy,dw,dh]=draw.rect,k=texture.factor;
        ctx.save();
        try{
          clipDrawing(ctx,draw);
          ctx.drawImage(texture.source,(sx-x)*k,(sy-y)*k,sw*k,sh*k,dx,dy,dw,dh);
        }finally{ctx.restore();}
      }
    }catch{
      // A browser can discard a decoded bitmap. The current snapshot may
      // contain earlier draws. Invalidate after AppUi commits its frame key.
      this.fallback();
      queueMicrotask(()=>{if(this.enabled&&!this.disposed)this.invalidate();});
      return;
    }
    this.matched=true;
    this.report('已启用高清素材。');
  }

  dispose(){
    if(this.disposed)return;
    this.disposed=true;
    this.matches=[];
    this.pack.dispose();
  }
}

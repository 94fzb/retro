// A framebuffer is evidence only when the producer has presented a complete
// surface. Individual sprites and dirty rectangles are not size changes.
export class FrameSizeProbe {
  private matches=0;
  private candidate='';
  private reduced=false;
  private done=false;

  constructor(readonly width:number,readonly height:number,
    private readonly supported:(width:number,height:number)=>boolean) {}

  reset(){this.matches=0;return undefined;}

  accepts(width:number,height:number){
    return !this.done && (this.reduced ? width===this.width && height===this.height :
      this.supported(width,height));
  }

  present(width:number,height:number,confirmed=false){
    if(!this.accepts(width,height)){this.reset();return;}
    const key=width+'x'+height;
    if(key!==this.candidate){this.candidate=key;this.reset();}
    if(!this.reduced && !confirmed && ++this.matches<3)return;
    // Allow one return to the original size without oscillating between scenes.
    this.done=this.reduced;
    this.reduced=true;
    return {width,height};
  }
}

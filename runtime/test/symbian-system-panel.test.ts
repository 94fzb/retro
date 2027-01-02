import assert from 'node:assert/strict';
import test,{type TestContext} from 'node:test';
import {Editor,EditorDisplay} from '../src/core/symbian/editor-display';
import {SettingDisplay} from '../src/core/symbian/setting-display';
import {SystemPanel} from '../src/core/symbian/system-panel';

function frame(width:number,height:number){
  const rgba=new Uint8Array(width*height*4).fill(73);
  return {width,height,rgba,pixel:(x:number,y:number)=>rgba[4*(y*width+x)]};
}

function fixture(t:TestContext){
  const previous=Object.getOwnPropertyDescriptor(globalThis,'OffscreenCanvas');
  const labels:{text:string;scale:number;font:string}[]=[];
  const reads:number[][]=[];
  class Canvas {
    canvas=this;
    lang='';
    font='';
    scale=1;
    private background=0;
    private mark?:number[];
    constructor(readonly width:number,readonly height:number){}
    getContext(){return this;}
    setTransform(...args:number[]){
      this.scale=args[0];
      assert.deepEqual(args,[this.scale,0,0,this.scale,0,0]);
    }
    measureText(text:string){return {width:Array.from(text).length*8};}
    createLinearGradient(){return {addColorStop(){}};}
    beginPath(){}
    arc(){}
    stroke(){}
    fill(){}
    fillRect(){this.background=42;}
    clearRect(){this.background=0;this.mark=undefined;}
    fillText(text:string,x:number,y:number){
      assert.equal(this.lang,'zh-CN');
      labels.push({text,scale:this.scale,font:this.font});
      this.mark=[Math.round(x*this.scale),Math.round(y*this.scale)];
    }
    getImageData(x:number,y:number,w:number,h:number){
      assert.ok(x===0&&y===0&&w<=this.width&&h<=this.height);
      reads.push([w,h]);
      const data=new Uint8ClampedArray(w*h*4).fill(this.background);
      if(this.mark){
        const [left,top]=this.mark;
        // Distinct adjacent physical samples detect a stretched 1x glyph.
        if(left>=0&&left+1<w&&top>=0&&top<h){
          const p=(top*w+left)*4;
          data[p+3]=255;
          data[p+7]=128;
        }
      }
      return {data};
    }
  }
  Object.defineProperty(globalThis,'OffscreenCanvas',{configurable:true,value:Canvas});
  t.after(()=>{
    if(previous)Object.defineProperty(globalThis,'OffscreenCanvas',previous);
    else Reflect.deleteProperty(globalThis,'OffscreenCanvas');
  });
  return {labels,reads};
}

test('editor rasterizes at LCD resolution but clips the caret and popup mask in logical coordinates',t=>{
  const {labels,reads}=fixture(t);
  const display=new EditorDisplay(),editor=new Editor(false);
  const rect={left:3,top:5,right:29,bottom:23};
  editor.setText('字');
  display.draw(frame(240,320),rect,editor,true);
  const lcd=frame(480,640),mask=new Uint8Array(240*320);
  mask[12*240+4]=1;
  display.draw(lcd,rect,editor,true,mask);
  assert.deepEqual(reads,[[26,18],[52,36]]);
  assert.deepEqual(labels.map(x=>x.scale),[1,2]);
  assert.match(labels[1].font,/14px/);
  assert.deepEqual([lcd.pixel(10,28),lcd.pixel(11,28)],[0,127]);
  for(const x of [8,9])for(const y of [24,25])assert.equal(lcd.pixel(x,y),73);
  assert.equal(lcd.pixel(10,25),255);
  assert.deepEqual([25,26,27,28].map(x=>lcd.pixel(x,14)),[255,0,0,255]);
  assert.deepEqual([13,41,42].map(y=>lcd.pixel(26,y)),[255,0,255]);
  assert.deepEqual([5,6,57,58].map(x=>lcd.pixel(x,10)),[73,255,255,73]);

  const secret=new Editor(true),small=frame(12,8),overlay=new Uint8Array(12*8);
  secret.setText('1234');
  overlay[2*12+7]=1;
  display.draw(small,{left:-3,top:-1,right:10,bottom:9},secret,true,overlay);
  assert.deepEqual(reads.at(-1),[10,8]);
  assert.equal(labels.at(-1)?.text,'••••');
  assert.equal(labels.at(-1)?.scale,1);
  assert.deepEqual([small.pixel(7,1),small.pixel(7,2),small.pixel(7,3),small.pixel(10,3)],[0,73,0,73]);
});

test('a static system panel redraws on scale changes without losing scroll position',t=>{
  const {labels,reads}=fixture(t);
  const panel=new SystemPanel();
  panel.show({title:'消息',content:Array.from({length:12},(_,i)=>String(i)).join('\n'),note:'离线'});
  panel.input([{key:'ArrowDown',down:true}]);
  for(const scale of [1,2,3,1]){
    labels.length=0;
    const output=panel.frame(scale)!;
    const w=240*scale,h=320*scale;
    assert.deepEqual([output.width,output.height,output.rgba.length],[w,h,w*h*4]);
    assert.deepEqual(reads.at(-1),[w,h]);
    assert.ok(labels.every(label=>label.scale===scale));
    assert.deepEqual(labels.slice(0,2).map(label=>label.text),['消息','1']);
    assert.equal(panel.frame(scale),undefined);
  }
  panel.input([{key:'SoftRight',down:true}]);
  assert.equal(panel.frame(2),undefined);
});

test('busy text flashes on guest time, never captures keys and cancels even before its first frame',t=>{
  const {labels}=fixture(t);
  const panel=new SystemPanel();
  panel.showBusy('等待',0);
  panel.cancelBusy();
  assert.equal(panel.overlay(1000000),false);
  panel.showBusy('检索曲目',100);
  assert.equal(panel.active,false);
  assert.equal(panel.overlay(1000099),false);
  assert.equal(panel.overlay(1000100),'busy');
  assert.equal(panel.overlay(1500100),false);
  const lcd=frame(480,640);
  panel.decorate(lcd,2000100);
  assert.equal(lcd.pixel(48,560),42);
  assert.equal(lcd.pixel(47,560),73);
  panel.unavailable(2000200);
  assert.equal(panel.overlay(2000200),true);
  panel.dismissNotice();
  assert.equal(panel.overlay(2000200),'busy');
  panel.showBusy('读取中',2000200,0);
  panel.decorate(lcd,2000201);
  assert.deepEqual(labels.map(x=>x.text),['检索曲目','读取中']);
  panel.cancelBusy();
  panel.decorate(lcd,3000201);
  assert.equal(panel.overlay(3000201),false);
  assert.equal(labels.length,2);
});

test('InfoPrint stays inside the guest LCD and does not change later service notices',t=>{
  const {labels}=fixture(t);
  const panel=new SystemPanel(true);
  panel.infoPrint('应用\u0000提示',10);
  panel.decorate(frame(240,320),11);
  assert.equal(labels.at(-1)?.text,'应用提示');
  assert.equal(panel.active,false);
  panel.dismissNotice();
  assert.equal(panel.overlay(12),false);
  panel.unavailable(20);
  panel.decorate(frame(240,320),21);
  assert.equal(labels.at(-1)?.text,'当前服务暂时不可用');
});

test('offline notice uses physical row stride, caches one scale and respects expiry',t=>{
  const {labels,reads}=fixture(t);
  const panel=new SystemPanel();
  panel.unavailable(100);
  for(const scale of [1,2,2,1]){
    const lcd=frame(240*scale,320*scale);
    assert.equal(panel.decorate(lcd,101),lcd);
    const x=14*scale,y=225*scale,w=212*scale,h=36*scale;
    assert.deepEqual(reads.at(-1),[w,h]);
    assert.deepEqual([x-1,x,x+w-1,x+w].map(i=>lcd.pixel(i,y)),[73,42,42,73]);
    assert.deepEqual([y-1,y,y+h-1,y+h].map(i=>lcd.pixel(x,i)),[73,42,42,73]);
  }
  const small=frame(12,8),expired=frame(480,640);
  panel.decorate(small,101);
  panel.decorate(expired,3500100);
  assert.equal(small.pixel(0,0),73);
  assert.equal(expired.pixel(28,450),73);
  assert.deepEqual(labels.map(label=>label.scale),[1,2,1]);
  assert.equal(labels.at(-1)?.text,'离线运行，无法连接网络');
  const connected=new SystemPanel(true);
  connected.unavailable(100);
  connected.decorate(frame(240,320),101);
  assert.equal(labels.at(-1)?.text,'当前服务暂时不可用');
});

test('settings cache and popup are rerasterized for the physical screen size',t=>{
  const {labels,reads}=fixture(t);
  const display=new SettingDisplay();
  const model={title:'设置',rows:[{label:'是否开启',value:'关闭'}],selected:0,
    buttons:['选项','返回'],popup:{labels:['开启','关闭'],selected:1}};
  for(const scale of [1,2]){
    labels.length=0;
    const w=240*scale,h=320*scale,lcd=frame(w,h);
    display.draw(lcd,model);
    assert.ok(labels.some(label=>label.text==='开启'));
    assert.ok(labels.every(label=>label.scale===scale));
    const copy=frame(w,h);
    display.draw(copy,model);
    assert.deepEqual(copy.rgba,lcd.rgba);
  }
  assert.deepEqual(reads,[[240,320],[480,640]]);
});

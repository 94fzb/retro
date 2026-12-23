import {expect,test} from '@playwright/test';
import {fileURLToPath} from 'node:url';
import type {LcdUiCanvas} from '../../src/platform/lcdui-canvas';
import type {UIScreen} from '../../src/platform/ui';

test.use({channel:'chrome'});
test.beforeEach(async({page})=>{
  await page.route('http://lcd.test/**',route=>{
    const name=new URL(route.request().url()).pathname.slice(1);
    if(!name)return route.fulfill({contentType:'text/html',body:'<html lang="zh-CN"><canvas width="176" height="208"></canvas></html>'});
    return route.fulfill({path:fileURLToPath(new URL('../../dist/'+name,import.meta.url))});
  });
  await page.goto('http://lcd.test/');
});

test('plain Form text preserves the browser glyphs and scrolls on the handset',async({page})=>{
  const result=await page.evaluate(async()=>{
    const url='/runtime.js';
    const {LcdUiCanvas:Display}=await import(url) as {LcdUiCanvas:typeof LcdUiCanvas};
    document.documentElement.lang='en';
    const canvas=document.querySelector('canvas')!,ctx=canvas.getContext('2d')!;
    const lcd=new Display(canvas,{command(){},input(){},edit(){},image(){},key(){}});
    const text='QQ门户账户者逝魂',lines=[text,'',...Array<string>(16).fill('说明'), '客服电话'];
    const font={face:0,size:8,style:0};
    const referenceCanvas=canvas.cloneNode() as HTMLCanvasElement;
    document.body.append(referenceCanvas);
    const ref=referenceCanvas.getContext('2d')!;
    ref.fillStyle='#171717';ref.fillRect(0,0,176,208);
    const draw=ctx.fillText.bind(ctx);
    let last=false;
    ctx.fillText=(s,x,y)=>{
      if(s===text){
        ref.fillStyle='#ededed';ref.font='12px "Noto Sans CJK SC", "PingFang SC", "Microsoft YaHei", "Source Han Sans SC", sans-serif';ref.textBaseline='top';ref.fillText(text,x,y);
      }
      if(s==='客服电话'&&y>=28&&y+15<=182)last=true;
      draw(s,x,y);
    };
    lcd.update({id:1,kind:'form',title:'关于',selected:0,items:[{id:2,kind:'string',label:'',font,text:lines.join('\n')}]},[]);
    // Compare the first line, including the ink above its top baseline, against the browser itself.
    const actual=ctx.getImageData(0,28,164,23).data, expected=ref.getImageData(0,28,164,23).data;
    const matches=actual.every((v,i)=>v===expected[i]);
    for(let i=0;i<25;i++){lcd.key(-2,true);lcd.key(-2,false);}
    lcd.dispose();return {matches,last};
  });
  expect(result).toEqual({matches:true,last:true});
});

test('a touch-selected checkbox keeps its option when Java acknowledges Form focus',async({page})=>{
  const events=await page.evaluate(async()=>{
    const url='/runtime.js';
    const {LcdUiCanvas:Display}=await import(url) as {LcdUiCanvas:typeof LcdUiCanvas};
    const keys:boolean[]=[];
    const lcd=new Display(document.querySelector('canvas')!,{command(){},edit(){},input(){},image(){},key:(_,down)=>keys.push(down)});
    const screen:UIScreen={id:1,kind:'form',title:'设置',selected:0,items:[
      {id:2,kind:'string',label:'',text:'连接'},
      {id:3,kind:'choice',label:'',type:2,selected:-1,options:['声音','振动'],flags:[false,false]},
      {id:4,kind:'text',label:'用户名',text:'Retro'}]};
    lcd.update(screen,[]);lcd.tap(24,95);
    lcd.update({...screen,selected:1},[]);
    lcd.key(-2,true);lcd.key(-2,false);lcd.dispose();return keys;
  });
  expect(events).toEqual([true,false]);
});

test('MIDP and MRP select SC glyphs even on an English canvas',async({page})=>{
  const {midpFont,mrpFont}=await import('../../src/core/handset/font');
  const fonts=[midpFont().css,midpFont({face:32}).css,mrpFont()];
  const matches=await page.evaluate(fonts=>{
    const ctx=new OffscreenCanvas(320,32).getContext('2d')!;
    ctx.lang='en';
    function draw(font:string){
      ctx.clearRect(0,0,320,32);
      ctx.font=font;
      ctx.fillText('者门逝魂门户热门账户所羅門',0,22);
      return ctx.getImageData(0,0,320,32).data;
    }
    const sc=draw('16px "Noto Sans CJK SC"'),jp=draw('16px "Noto Sans CJK JP"');
    if(sc.every((v,i)=>v===jp[i]))return null;
    return fonts.map(font=>draw(font).every((v,i)=>v===sc[i]));
  },fonts);
  test.skip(matches===null,'No distinct Noto SC and JP reference glyphs');
  expect(matches).toEqual([true,true,true]);
});

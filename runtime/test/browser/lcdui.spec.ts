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
    const canvas=document.querySelector('canvas')!,ctx=canvas.getContext('2d')!;
    const lcd=new Display(canvas,{command(){},input(){},edit(){},image(){},key(){}});
    const text='手机QQ浏览器Mini',lines=[text,'',...Array<string>(16).fill('说明'), '客服电话'];
    const font={face:0,size:8,style:0};
    const referenceCanvas=canvas.cloneNode() as HTMLCanvasElement;
    document.body.append(referenceCanvas);
    const ref=referenceCanvas.getContext('2d')!;
    ref.fillStyle='#171717';ref.fillRect(0,0,176,208);
    const draw=ctx.fillText.bind(ctx);
    let last=false;
    ctx.fillText=(s,x,y)=>{
      if(s===text){
        ref.fillStyle='#ededed';ref.font='12px sans-serif';ref.textBaseline='top';ref.fillText(text,x,y);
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

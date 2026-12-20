// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {test} from 'node:test';
import {RAM_BASE} from '../src/core/mrp/cpu';
import {MrpDisplayList} from '../src/core/mrp/text-display';
import {MrpVM} from '../src/core/mrp/vm';
import {createMrScript} from '../src/core/mrp/script-host';
import {openScriptCatalogue} from '../src/core/mrp/script-menu';
import {binaryString, type ScriptContext} from '../src/core/mrp/script';
import {encodeMrpFilename} from '../src/core/mrp/files';
import type {LcdPage} from '../src/core/handset/lcd-ui';

const wasm = readFile(new URL('../src/core/mrp/arm.wasm', import.meta.url));

async function setup() {
  const frames: Uint8ClampedArray[] = [];
  const pages: (LcdPage | undefined)[] = [];
  const labels: string[] = [];
  const vm = await MrpVM.create(await wasm, {
    text: (label: string) => {
      labels.push(label);
      return {width: 1, height: 1, rgba: Uint8Array.of(255, 255, 255, 255)};
    },
    frame: ({rgba,system}: {rgba: Uint8ClampedArray;system?:LcdPage}) => {
      frames.push(rgba);
      pages.push(system);
    }
  });
  vm.width = 128;
  vm.height = 160;
  vm.statePointer = RAM_BASE;
  vm.framebuffer = RAM_BASE + 4096;
  vm.cpu.u16(vm.framebuffer, 0xf800);
  vm.displayList = new MrpDisplayList(vm.cpu, vm.framebuffer, vm.width, vm.height);
  vm.script = createMrScript(vm);
  const seen: number[][] = [];
  vm.script.globals.set('dealevent', (...args: number[]) => {seen.push(args);});
  const api = (offset: number, ...args: number[]) => {
    for (let i = 0; i < 4; i++) vm.cpu.reg(i, args[i] ?? 0);
    return vm.api(offset);
  };
  const ptr = RAM_BASE + 100;
  vm.cpu.write(ptr, Uint8Array.of(0x4e, 0x2d, 0x65, 0x87, 0, 0));
  return {vm, frames, pages, labels, api, ptr, seen};
}

test('system windows publish the same LCD screen, controls and softkeys as handset forms', async()=>{
  const {vm,pages,api,ptr,frames}=await setup();
  const menu=await api(0xfc,ptr,6);
  await api(0x100,menu,ptr,5);
  await api(0x104,menu);
  const first=pages.at(-1)!;
  assert.equal(first.screen.kind,'list');
  assert.equal(first.screen.title,'中文');
  assert.deepEqual(first.commands,[{label:'选择',type:4},{label:'返回',type:2}]);
  await vm.event(1,12);
  const selected=pages.at(-1)!;
  assert.equal(selected.screen.page?.indicator,'6/6');
  assert.equal(selected.screen.selected,3);
  assert.equal(selected.screen.items[0].selected,3);
  assert.equal(selected.screen.items[0].options?.[3],'中文');
  assert.equal(first.screen.selected,0);
  const article=vm.openDialog('text','文章','1\n2\n3\n4\n5',1);
  await vm.event(1,13);
  const secondPage=pages.at(-1)!;
  assert.equal(secondPage.screen.kind,'alert');
  assert.equal(secondPage.screen.page?.indicator,'2/2');
  assert.deepEqual(secondPage.screen.items.map(item=>item.text),['5']);
  const modal=await api(0x114,ptr,ptr,2);
  const cancel=pages.at(-1)!;
  assert.equal(cancel.screen.kind,'alert');
  assert.deepEqual(cancel.commands.map(c=>c.label),['','取消']);
  await api(0x118,modal);
  assert.deepEqual(pages.at(-1),secondPage);
  await api(0x124,article);
  assert.deepEqual(pages.at(-1),selected);
  await api(0x10c,menu);
  assert.equal(pages.at(-1),undefined);
  assert.deepEqual([...frames.at(-1)!.slice(0,4)],[255,0,0,255]);
});

test('model-aware hosts receive a single LCD page without rasterizing the guest underneath',async()=>{
  const {vm,labels,api,ptr}=await setup();
  vm.host.lcdPages=true;
  const received:{system?:LcdPage;rgba?:Uint8ClampedArray}[]=[];
  vm.host.frame=(frame:typeof received[number])=>received.push(frame);
  const modal=await api(0x114,ptr,ptr,1);
  assert.equal(received.length,1);
  assert.equal(received[0].system?.screen.title,'中文');
  assert.equal(received[0].rgba,undefined);
  assert.deepEqual(labels,[]);
  await api(0x118,modal);
  assert.equal(received.length,2);
  assert.equal(received[1].system,undefined);
  assert.equal(received[1].rgba?.length,128*160*4);
  assert.deepEqual([...received[1].rgba!.slice(0,4)],[255,0,0,255]);
});

test('SDK menu validates indices and handles, refreshes, and restores the application LCD', async () => {
  const {vm, api, ptr, frames, labels} = await setup();
  for (const n of [0, 257, 0xffff]) assert.equal(await api(0xfc, ptr, n), -1);
  const menu = await api(0xfc, ptr, 2);
  assert.ok(menu > 0);
  assert.equal(await api(0x100, menu, ptr, -1), -1);
  assert.equal(await api(0x100, menu, ptr, 2), -1);
  assert.equal(await api(0x100, menu, ptr, 0), 0);
  assert.equal(frames.length, 0);
  assert.equal(await api(0x104, menu), 0);
  assert.deepEqual(labels.slice(0, 2), ['中文', '中文']);
  assert.equal(vm.cpu.u16(vm.framebuffer), 0xf800);
  assert.equal(await api(0x110, menu), 0);
  assert.equal(frames.length, 2);
  assert.equal(await api(0x10c, menu), 0);
  assert.deepEqual(Array.from(frames.at(-1)!.slice(0, 4)), [255, 0, 0, 255]);
  for (const offset of [0x100, 0x104, 0x10c, 0x110]) assert.equal(await api(offset, menu), -1);
});

test('a key beginning on the guest cannot confirm a new modal, and a removed modal cannot leak a touch',async()=>{
  const {vm,api,seen}=await setup();
  await vm.key(20,true);
  const modal=await api(0x114,0,0,1);
  await vm.key(20,false);
  assert.deepEqual(seen,[[0,20,0,0],[1,20,0,0]]);
  await vm.event(2,4,156);
  await api(0x118,modal);
  await vm.event(12,8,156);
  await vm.event(3,8,156);
  assert.equal(seen.length,2);
});

test('nested windows preserve text pages and restore the menu without overwriting the guest LCD',async()=>{
  const {vm,api,ptr,seen,labels,frames}=await setup();
  const menu=await api(0xfc,ptr,2);
  await api(0x104,menu);
  await vm.event(1,13);
  const a=vm.openDialog('text','article',Array.from({length:10},(_,i)=>String(i)).join('\n'),1);
  await vm.event(1,13);
  assert(labels.includes('2/3'));
  const b=await api(0x114,ptr,ptr,2);
  assert(b>a);
  const count=frames.length;
  assert.equal(await api(0x11c,a,ptr,ptr,1),-1);
  assert.equal(await api(0x128,b,ptr,ptr),-1);
  assert.equal(await api(0x124,b),-1);
  assert.equal(frames.length,count);
  await vm.event(1,17);
  assert.equal(seen.length,0);
  await vm.event(1,18);
  assert.deepEqual(seen,[[6,1,0,0]]);
  labels.length=0;
  assert.equal(await api(0x118,b),0);
  assert(labels.includes('2/3'));
  assert(labels.includes('4'));
  assert(!labels.includes('0'));
  await api(0x124,a);
  await vm.event(1,20);
  assert.deepEqual(seen.at(-1),[4,1,0,0]);
  await api(0x10c,menu);
  assert.deepEqual([...frames.at(-1)!.slice(0,4)],[255,0,0,255]);
});

test('background refresh never takes focus, cross-window gestures do not confirm a new dialog',async()=>{
  const {vm,api,ptr,seen,frames,labels}=await setup();
  const article=vm.openDialog('text','original','body',2);
  await vm.event(2,125,156);
  await vm.key(17,true);
  const overlay=await api(0x114,ptr,ptr,1);
  await vm.event(3,125,156);
  await vm.key(17,false);
  assert.equal(seen.length,0);
  const count=frames.length;
  assert.equal(await api(0x128,article,ptr,ptr),0);
  assert.equal(frames.length,count);
  await vm.key(17,true);
  await api(0x11c,overlay,0,0,1);
  await vm.key(17,false);
  assert.equal(seen.length,0);
  const other=await api(0x114,ptr,ptr,0);
  assert.equal(await api(0x118,overlay),0);
  assert.equal(await api(0x118,overlay),-1);
  await vm.event(1,18);
  assert.equal(seen.length,0);
  labels.length=0;
  await api(0x118,other);
  assert.deepEqual(labels,['中文','中文','取消']);
  await vm.event(2,125,156);
  await vm.event(3,125,156);
  assert.deepEqual(seen,[[6,1,0,0]]);
});

test('extensible windows forward keys and touch to the guest and restore covered system controls',async()=>{
  const {vm,api,ptr,frames,seen}=await setup();
  const article=await api(0x120,ptr,ptr,1);
  const win=await api(0x138);
  assert(win>0);
  assert.deepEqual([...frames.at(-1)!.slice(0,4)],[255,0,0,255]);
  assert.equal(await api(0x13c,article),-1);
  assert.equal(await api(0x124,win),-1);
  await vm.key(20,true);await vm.key(20,false);
  await vm.event(2,125,156);await vm.event(3,125,156);
  assert.deepEqual(seen,[[0,20,0,0],[1,20,0,0],[2,125,156,0],[3,125,156,0]]);
  const menu=await api(0xfc,ptr,1);
  await api(0x104,menu);
  await vm.event(1,20);
  assert.deepEqual(seen.at(-1),[4,0,0,0]);
  await api(0x10c,menu);
  assert.equal(await api(0x13c,win),0);
  assert.equal(await api(0x13c,win),-1);
  await vm.event(1,20);
  assert.deepEqual(seen.at(-1),[6,0,0,0]);
});

test('window handles are bounded and releasing a buried layer does not redraw',async()=>{
  const {vm,api,frames}=await setup();
  const dialogs=[],windows=[];
  for(let i=0;i<16;i++){
    dialogs.push(await api(0x114,0,0,1));
    windows.push(await api(0x138));
  }
  assert.equal(new Set([...dialogs,...windows]).size,32);
  assert.equal(await api(0x114,1,1,1),-1);
  assert.equal(await api(0x120,1,1,1),-1);
  assert.equal(await api(0x138),-1);
  const count=frames.length;
  assert.equal(await api(0x118,dialogs[0]),0);
  assert.equal(await api(0x13c,windows[0]),0);
  assert.equal(frames.length,count);
  const next=await api(0x114,0,0,1);
  assert(next>windows.at(-1)!);
  assert.equal(await api(0x118,dialogs[0]),-1);
  vm.stop();
  assert.equal(await api(0x118,next),-1);
  assert.equal(await api(0x138),-1);
});

test('menu selection is zero-based, consumes keys, wraps, and survives stacked windows', async () => {
  const {vm, api, seen} = await setup();
  const parent = await api(0xfc, 0, 9);
  await api(0x104, parent);
  await vm.event(0, 12);
  await vm.event(1, 12);
  await vm.event(0, 20);
  assert.equal(seen.length, 0);
  await vm.event(1, 20);
  const child = await api(0xfc, 0, 1);
  await api(0x104, child);
  await vm.event(1, 18);
  await api(0x10c, child);
  const prompt = await api(0x114, 0, 0, 1);
  await vm.event(1, 17);
  await api(0x118, prompt);
  await vm.event(1, 17);
  await vm.event(1, 13);
  await vm.event(1, 5);
  assert.deepEqual(seen, [[4,8,0,0],[5,0,0,0],[6,0,0,0],[4,8,0,0],[4,0,0,0]]);
});

test('menu and dialog touch interactions require a matching release, and a drag only scrolls', async () => {
  const {vm, api, seen} = await setup();
  const menu = await api(0xfc, 0, 10);
  await api(0x104, menu);
  await vm.event(2, 30, 85);
  await vm.event(12, 30, 37);
  await vm.event(3, 30, 37);
  assert.equal(seen.length, 0);
  await vm.event(2, 30, 37);
  await vm.event(3, 30, 37);
  await vm.event(2, 110, 150);
  await vm.event(3, 110, 150);
  await api(0x114, 0, 0, 1);
  await vm.event(2, 8, 150);
  await vm.event(3, 110, 150);
  await vm.event(2, 8, 150);
  await vm.event(3, 8, 150);
  assert.deepEqual(seen, [[4,2,0,0],[5,0,0,0],[6,0,0,0]]);
});

test('scripts share menu handles, UCS-2 labels, index checks and event ordering with ARM', async () => {
  const {vm, seen, labels, api} = await setup();
  const script = vm.script, gui = script.globals.get('gui');
  const call = async (name: string, ...args: unknown[]) =>
    (await script.call(gui.get(name), args, {left: 2000, depth: 0}))[0];
  const [title] = await script.event('charToUnicode', [binaryString(encodeMrpFilename('目录'))]);
  assert.equal(title, '\x76\xee\x5f\x55');
  assert.equal(await call('m_create', title, 1.5), -1);
  const id = await call('m_create', title, 2);
  assert.equal(await call('m_setitem', id, title, NaN), -1);
  assert.equal(await call('m_setitem', id, title, 2), -1);
  assert.equal(await call('m_setitem', id, title + '\0\0', 1), 0);
  await assert.rejects(call('m_setitem', id, 'x', 0), /菜单标签/);
  await assert.rejects(script.call(gui.get('m_show'), [id], {left: 100, depth: 0}), /预算/);
  assert.equal(vm.menus.active, false);
  assert.equal(await call('m_show', id), 0);
  assert.deepEqual(labels.slice(0, 2), ['目录', '目录']);
  await vm.key(13, true);
  await vm.key(13, false);
  await vm.key(20, true);
  await vm.key(20, false);
  assert.deepEqual(seen, [[4,1,0,0]]);
  assert.equal(await api(0x110, id), 0);
  assert.equal(await call('m_release', id), 0);
  assert.equal(await call('m_refresh', id), -1);
});

async function catalogueSetup() {
  const {vm, labels} = await setup();
  vm.package = {files: new Map([['list.mr', new Uint8Array()]]), name: '示例', duplicates: new Set()};
  vm.script = createMrScript(vm);
  const g = vm.script.globals, ugui = g.get('ugui'), gui = g.get('gui');
  const item = new Map<string, unknown>([
    ['t', 'app'], ['v', 12], ['ic', 0], ['e', 'sample'], ['p', 'book'],
    ['n', 'Example'], ['s', 'Package text']
  ]);
  const list = new Map([[1, item]]);
  g.set('list', list);
  g.set('listver', 1);
  const calls: string[] = [];
  g.set('menuSetItem', () => {calls.push('update');});
  ugui.set('Menu', async function(this: ScriptContext, data: Map<string, any>) {
    const [menu] = await this.call(ugui.get('MenuEx'), [data.get('n')]);
    await this.call(menu.get('add'), [menu, data.get('d').get(1)]);
    const [title] = await this.call(g.get('charToUnicode'), [menu.get('title')]);
    const [id] = await this.call(gui.get('m_create'), [title, menu.get('count')]);
    this.put(menu, 'wnd', id);
    await this.call(menu.get('update'), [menu]);
    await this.call(gui.get('m_show'), [id]);
    return menu;
  });
  g.set('menuEvent', (menu: Map<string, any>) =>
    function(this: ScriptContext, event: number, index: number) {
      calls.push('select ' + event + '/' + index);
      return this.call(ugui.get('MenuAction'), [menu.get('items').get(index + 1)]);
    });
  return {vm, labels, calls, g, list, item, ugui};
}

test('a data-only menu uses the script constructor and dispatcher, and can return from details', async () => {
  const {vm, labels, calls} = await catalogueSetup();
  await openScriptCatalogue(vm);
  assert.equal(labels[0], '离线目录 示例');
  await vm.event(2, 10, 35);
  await vm.event(3, 10, 35);
  assert.deepEqual(calls, ['update', 'select 4/0']);
  assert.ok(labels.includes('Example'));
  assert.ok(labels.includes('book  v'));
  await vm.event(1, 18);
  assert.equal(vm.stopped, false);
  assert.equal(vm.menus.active, true);
  await vm.event(1, 18);
  assert.equal(vm.stopped, true);
});

test('automatic catalogue opening leaves independent programs, custom actions and malformed lists alone', async () => {
  const {vm, g, calls, item, list, ugui} = await catalogueSetup();
  g.set('dealevent', () => 0);
  await openScriptCatalogue(vm);
  g.delete('dealevent');
  vm.timerDue = 10;
  await openScriptCatalogue(vm);
  vm.timerDue = null;
  vm.scriptTimers = new Map([[1, {due: 0, callback: 'dispatch'}]]);
  await openScriptCatalogue(vm);
  vm.scriptTimers.clear();
  ugui.set('MenuAction', () => 0);
  await openScriptCatalogue(vm);
  ugui.delete('MenuAction');
  item.set('d', () => 0);
  await openScriptCatalogue(vm);
  item.delete('d');
  list.set(3, item);
  await openScriptCatalogue(vm);
  assert.deepEqual(calls, []);
  assert.equal(vm.menus.active, false);
  assert.equal(g.has('dealevent'), false);
});

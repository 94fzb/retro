// SPDX-License-Identifier: MIT
import {encodeMrpFilename} from './files.js';
import {binaryBytes, binaryString, type ScriptContext} from './script.js';
import type {MrpVM} from './vm.js';

type Table = Map<string, unknown>;
const gbk = new TextDecoder('gbk');
const wide = new TextDecoder('utf-16be');

function label(ctx: ScriptContext, value: unknown) {
  if (typeof value !== 'string' || value.length > 514 || value.length % 2)
    throw Error('MRP 菜单标签无效');
  ctx.spend(4 + value.length);
  return wide.decode(binaryBytes(value)).split('\0', 1)[0];
}

// MR strings are byte strings. Both the ARM and script APIs use zero-based
// menu indices and UCS-2BE labels, including on little-endian handsets.
export function scriptMenus(vm: MrpVM) {
  const gui = new Map<string, unknown>([
    ['m_create', function(this: ScriptContext, title: string, count: number) {
      return vm.host.text ? vm.menus.create(label(this, title), count) : -1;
    }],
    ['m_setitem', function(this: ScriptContext, id: number, text: string, index: number) {
      return vm.menus.setItem(id, label(this, text), index);
    }],
    ['m_show', function(this: ScriptContext, id: number) {
      this.spend(1000);
      return vm.menus.show(vm, id);
    }],
    ['m_refresh', function(this: ScriptContext, id: number) {
      this.spend(1000);
      return vm.menus.refresh(vm, id);
    }],
    ['m_release', function(this: ScriptContext, id: number) {
      this.spend(1000);
      return vm.menus.release(vm, id);
    }],
  ]);

  // Older dynamic menus supply their own ugui.Menu, pagination, labels and
  // event handler. They capture the handset's MenuEx and ShowApplist at load.
  const ugui = new Map<string, unknown>();
  if (!vm.package?.files?.has('list.mr')) return {gui, ugui, MR_FAILED: -1};
  ugui.set('MenuEx', function(this: ScriptContext, title: string) {
    const items = new Map<number, Table>();
    const menu: Table = new Map();
    this.put(menu, 'title', title);
    this.put(menu, 'items', items);
    this.put(menu, 'count', 0);
    this.put(menu, 'add', function(this: ScriptContext, self: Table, item: Table) {
      if (self !== menu || !(item instanceof Map) || items.size >= 256) throw Error('MRP 菜单项目无效');
      this.put(items, items.size + 1, item);
      this.put(menu, 'count', items.size);
      return [];
    });
    this.put(menu, 'update', function(this: ScriptContext, self: Table) {
      if (self !== menu) throw Error('MRP 菜单对象无效');
      return this.call(vm.script.globals.get('menuSetItem'), [menu]);
    });
    return menu;
  });
  return {gui, ugui, MR_FAILED: -1, ShowApplist: function(this: ScriptContext) {
    this.spend(1000);
    return showCatalogue(this, vm, ugui);
  }};
}

function validList(list: unknown): list is Map<number, Table> {
  if (!(list instanceof Map) || list.size < 1 || list.size > 256) return false;
  const field = (s: unknown, limit: number) => typeof s === 'string' && s.length <= limit && !s.includes('\0');
  for (let i = 1; i <= list.size; i++) {
    const entry = list.get(i);
    if (!(entry instanceof Map) || entry.get('t') !== 'app' || entry.has('d') ||
        !field(entry.get('n'), 256) || !entry.get('n') || !field(entry.get('s'), 4096) ||
        !field(entry.get('p'), 128) || !field(entry.get('e'), 128) ||
        !Number.isInteger(entry.get('v')) || !Number.isInteger(entry.get('ic'))) return false;
  }
  return true;
}

// A data-only catalogue has no event loop of its own. Leave regular applications
// and menus with a custom action or a pending timer in control of their UI.
function catalogue(vm: MrpVM, ugui: Table) {
  const g = vm.script.globals, list = g.get('list');
  if (!vm.host.text || vm.stopped || vm.helper || vm.menus.active || vm.scriptTimers?.size ||
      vm.package.duplicates.size || g.get('ugui') !== ugui ||
      vm.timerDue !== null || g.get('dealevent') != null || g.get('dealtimer') != null ||
      !Number.isInteger(g.get('listver')) || !(ugui instanceof Map) || ugui.get('MenuAction') != null ||
      !ugui.get('Menu') || !g.get('menuEvent') || !g.get('menuSetItem') || !validList(list)) return;
  return list;
}

export async function openScriptCatalogue(vm: MrpVM) {
  if (!vm.package.files.has('list.mr')) return;
  const g = vm.script.globals;
  if (catalogue(vm, g.get('ugui'))) await vm.script.event('ShowApplist');
}

async function showCatalogue(ctx: ScriptContext, vm: MrpVM, ugui: Table) {
  const list = catalogue(vm, ugui);
  if (!list) return -1;
  const g = vm.script.globals;
  const title = binaryString(encodeMrpFilename('离线目录 ' + vm.package.name));
  const data: Table = new Map();
  ctx.put(data, 'n', title);
  ctx.put(data, 'd', list);
  const [menu] = await ctx.call(ugui.get('Menu'), [data]);
  if (!(menu instanceof Map) || !vm.menus.active) throw Error('MRP 目录菜单创建失败');
  const [dispatch] = await ctx.call(g.get('menuEvent'), [menu]);
  let details = -1;
  // Only display metadata from the package. No external installs, downloads,
  // launches or guest-supplied actions are provided by the catalogue host.
  const entries = new Set(list.values());
  ctx.put(ugui, 'MenuAction', function(this: ScriptContext, entry: Table) {
    if (!entries.has(entry) || details !== -1) return -1;
    const text = (key: string, limit: number) => {
      const s = entry.get(key);
      if (typeof s !== 'string' || s.length > limit) throw Error('MRP 目录文字无效');
      this.spend(10 + s.length);
      return gbk.decode(binaryBytes(s));
    };
    this.spend(1000);
    const version = entry.get('v');
    if (!Number.isInteger(version)) throw Error('MRP 目录版本无效');
    const body = text('p', 128) + '  v' + version + '\n' + text('s', 4096);
    details = vm.openDialog('text', text('n', 256), body, 1);
    return details;
  });
  ctx.put(g, 'dealevent', function(this: ScriptContext, event: number, index: number, extra: number) {
    if (details !== -1) {
      if (event === 6) { vm.closeDialog('text', details); details = -1; }
    } else if (event === 4) {
      return this.call(dispatch, [event, index, extra]);
    } else if (event === 5) {
      vm.menus.release(vm, menu.get('wnd'));
      vm.stop();
      vm.host.exited?.({reason: 'script_exit', status: 0});
    }
    return [];
  });
  vm.log('MRP 离线目录，共 ' + list.size + ' 项，仅浏览包内说明');
  return 0;
}

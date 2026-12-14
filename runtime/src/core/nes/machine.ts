import { NES } from 'jsnes';

import {inspectRom,validateBattery,NES_ENGINE,NES_RATE,NES_WIDTH,NES_HEIGHT} from './rom.js';
export {inspectRom,validateBattery} from './rom.js';

// JSNES initializes these PPU registers/caches to null before the first draw.
const nullablePpu = new Map([
  ['state.ppu.curNt','number'], ['state.ppu.vramAddress','number'], ['state.ppu.vramTmpAddress','number'],
  ['state.ppu.validTileData','boolean'], ['state.ppu.scanlineAlreadyRendered','boolean'],
]);

function validateShape(value: any, reference: any, path = 'state') {
  // The 32 scanline cache slots are empty until that tile is rendered.
  if (value === null && path.startsWith('state.ppu.scantile.') && /^state\.ppu\.scantile\.\d+$/.test(path)) return;
  const nullableType = nullablePpu.get(path);
  if (nullableType) {
    if (value === null || (typeof value === nullableType && (nullableType !== 'number' || Number.isFinite(value)))) return;
    throw new Error('即时存档字段不正确：'+path);
  }
  if (Array.isArray(reference)) {
    if (!Array.isArray(value) || value.length !== reference.length) throw new Error('即时存档数组不完整：'+path);
    for (let i=0;i<reference.length;i++) validateShape(value[i],reference[i],path+'.'+i);
  } else if (reference && typeof reference === 'object') {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('即时存档结构不正确：'+path);
    for (const key of Object.keys(reference)) validateShape(value[key],reference[key],path+'.'+key);
  } else if (reference !== null && (typeof value !== typeof reference || (typeof value === 'number' && !Number.isFinite(value)))) {
    throw new Error('即时存档字段不正确：'+path);
  }
}

/** Owns the emulated machine only; the Worker owns timing and the page owns storage. */
type NesHardware = NES & {
  mmap: {prgRam?: Uint8Array};
  cpu: {mem: Uint8Array};
  ppu: {buffer: Uint32Array<ArrayBuffer>};
};
export class NesRollbackError extends Error {}

export class NesMachine {
  declare info: { mapper: number; battery: boolean; width: number; height: number; };
  declare samples: any[];
  declare nes: NesHardware;
  declare pixels: Uint32Array<ArrayBuffer>;
  declare ram: () => Uint8Array;
  declare lastBattery: unknown[];

  constructor(bytes: Uint8Array<ArrayBuffer>, battery?: Uint8Array | number[] | null) {
    this.info = inspectRom(bytes);
    this.samples = [];
    this.nes = new NES({sampleRate:NES_RATE, onFrame:pixels=>{this.pixels=pixels.slice();}, onAudioSample:(l,r)=>this.samples.push(l,r)}) as NesHardware;
    try { this.nes.loadROM(bytes); } catch (error) { throw new Error(`NES 加载失败（Mapper ${this.info.mapper}）：${(error instanceof Error ? error.message : String(error))}`); }
    this.ram = () => this.nes.mmap.prgRam || this.nes.cpu.mem.subarray(0x6000,0x8000);
    if (battery != null) this.ram().set(validateBattery(battery,this.ram().length));
    this.lastBattery = Array.from(this.ram());
  }
  input(key: number, pressed: boolean) {
    const player = key >= 8 ? 2 : 1, button = key % 8;
    if (Number.isInteger(key) && key >= 0 && key < 16) this.nes[pressed?'buttonDown':'buttonUp'](player,button as Parameters<NES['buttonDown']>[1]);
  }
  release() { for (let key=0;key<16;key++) this.input(key,false); }
  step() {
    this.samples.length=0;this.nes.frame();
    return {rgba:this.frame(), samples:new Float32Array(this.samples), battery:this.batteryChange()};
  }
  frame(pixels=this.pixels) {
    const rgba = new Uint8ClampedArray(NES_WIDTH*NES_HEIGHT*4);
    for(let i=0;i<pixels.length;i++) {
      const pixel=pixels[i],p=i*4;rgba[p]=pixel&255;rgba[p+1]=(pixel>>>8)&255;rgba[p+2]=(pixel>>>16)&255;rgba[p+3]=255;
    }
    return rgba;
  }
  batteryChange() {
    if(!this.info.battery)return null;
    const ram=this.ram();
    if(ram.every((v: any,i: number)=>v===this.lastBattery[i]))return null;
    this.lastBattery=Array.from(ram);return this.lastBattery;
  }
  snapshot() { return {engine:NES_ENGINE,state:JSON.parse(JSON.stringify(this.nes.toJSON()))}; }
  restore(snapshot: any) {
    if(snapshot?.engine!==NES_ENGINE)throw new Error('即时存档的 NES 内核版本不匹配');
    const previous=this.snapshot().state;validateShape(snapshot.state,previous);
    try { this.nes.fromJSON(structuredClone(snapshot.state));this.release(); }
    catch(error){
      try { this.nes.fromJSON(previous); }
      catch(cause){throw new NesRollbackError('无法恢复读档前的 NES 运行状态',{cause});}
      throw error;
    }
  }
}

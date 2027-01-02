// Adapted from JSNES 2.1.0 (Apache-2.0). Retro owns the clock, host IO
// and frame output. The snapshot layout stays compatible with 2.1.0.
import CPU from '../../vendor/jsnes/cpu.js';
import PPU from '../../vendor/jsnes/ppu/index.js';
import PAPU from '../../vendor/jsnes/papu/index.js';
import ROM from '../../vendor/jsnes/rom.js';
import Controller from '../../vendor/jsnes/controller.js';
import type {NesTileTrace} from './tiles';
import {NES_RATE} from './rom';

// The host can deliver both edges between frames. Keep one bit per tap
// until the cartridge polls that button, with a two-frame expiry for games
// that stop polling during loading. These host events aren't saved in ROM state.
class NesPad extends Controller {
  private pressed = 0;
  private unread = 0;
  private latched = 0;

  override buttonDown(button:number) {
    super.buttonDown(button);
    if (button >= 4) {
      // An immediate reversal supersedes a tap on the opposite direction.
      const opposite = 1 << (button ^ 1);
      this.pressed &= ~opposite;
      this.unread &= ~opposite;
    }
    this.pressed |= 1 << button;
  }

  override clock() {
    super.clock();
    this.latched = this.pressed | this.unread;
    this.unread = this.pressed;
    this.pressed = 0;
  }

  read(button:number) {
    const bit = 1 << button;
    this.unread &= ~bit;
    return this.latched & bit ? 0x41 : this.state[button];
  }

  release() {
    this.pressed = this.unread = this.latched = 0;
    for (let button=0;button<8;button++) this.buttonUp(button);
  }
}

export class NesHardware {
  readonly opts: {sampleRate: number; onAudioSample: (l: number,r: number) => void; onBatteryRamWrite: () => void};
  readonly controllers = {1:new NesPad(), 2:new NesPad()};
  readonly rom = new ROM(this);
  cpu!: CPU;
  ppu!: PPU;
  papu!: PAPU;
  mmap!: ReturnType<ROM['createMapper']>;

  constructor(bytes: Uint8Array, onAudioSample: (l:number,r:number) => void) {
    this.opts = {sampleRate:NES_RATE, onAudioSample, onBatteryRamWrite:()=>{}};
    this.rom.load(bytes);
    this.reset();
    this.mmap.loadROM();
    this.ppu.setMirroring(this.rom.getMirroringType());
  }

  private reset() {
    this.cpu = new CPU(this);
    this.ppu = new PPU(this);
    this.papu = new PAPU(this);
    this.mmap = this.rom.createMapper();
  }

  frame(trace?: NesTileTrace) {
    const {cpu, ppu, papu, controllers} = this;
    controllers[1].clock();
    controllers[2].clock();
    trace?.begin();
    ppu.trace = trace;
    ppu.startFrame();
    // CPU bus accesses already advance the PPU. Only stalled DMA cycles
    // need explicit dots. Keep DMA batches intact across VBlank so audio
    // and snapshot boundaries match the original worker.
    do {
      if (cpu.cyclesToHalt > 0) {
        const elapsed = Math.min(8, cpu.cyclesToHalt);
        for (let i = 0; i < elapsed; i++) ppu.advanceDots(3);
        papu.clockFrameCounter(elapsed);
        cpu.cyclesToHalt -= elapsed;
        cpu._cpuCycleBase += elapsed;
      } else {
        const cycles = cpu.emulate();
        papu.clockFrameCounter(cycles, cpu.apuCatchupCycles);
        cpu.apuCatchupCycles = 0;
      }
    } while (!ppu.frameEnded);
    ppu.frameEnded = false;
    ppu.trace = undefined;
    return trace?.output;
  }

  toJSON() {
    const {cpu, mmap, ppu, papu, controllers} = this;
    return {cpu:cpu.toJSON(), mmap:mmap.toJSON(), ppu:ppu.toJSON(), papu:papu.toJSON(),
      controllers:{1:controllers[1].toJSON(), 2:controllers[2].toJSON()}};
  }

  fromJSON(state: ReturnType<NesHardware['toJSON']>) {
    this.reset();
    this.cpu.fromJSON(state.cpu);
    this.mmap.fromJSON(state.mmap);
    this.ppu.fromJSON(state.ppu);
    this.papu.fromJSON(state.papu);
    for (const player of [1,2] as const) {
      if (state.controllers?.[player]) this.controllers[player].fromJSON(state.controllers[player]);
    }
  }
}

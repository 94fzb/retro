// Adapted from JSNES 2.1.0 (Apache-2.0). Retro owns the clock, host IO
// and frame output. The snapshot layout stays compatible with 2.1.0.
import CPU from '../../vendor/jsnes/cpu.js';
import PPU from '../../vendor/jsnes/ppu/index.js';
import PAPU from '../../vendor/jsnes/papu/index.js';
import ROM from '../../vendor/jsnes/rom.js';
import Controller from '../../vendor/jsnes/controller.js';
import type {NesTileTrace} from './tiles';
import {NES_RATE} from './rom';

export class NesHardware {
  readonly opts: {sampleRate: number; onAudioSample: (l: number,r: number) => void; onBatteryRamWrite: () => void};
  readonly controllers = {1:new Controller(), 2:new Controller()};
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

// SPDX-License-Identifier: MIT
export type SimProfile = Readonly<{
  operatorName: string;
  imsi: string;
  mncLength: number;
  iccid: string;
}>;

export interface HandsetSim {
  readonly profile: SimProfile;
  readonly operatorName: string;
  reset(): number[];
  exchange(bytes: number[] | Uint8Array): number[];
}

export interface HandsetSd {
  readonly remaining: number;
  readonly writing: boolean;
  command(index: number, argument: number, blocks?: number): number[] | null;
  transfer(width: number, value?: number): number | undefined;
}

export interface BatteryState {
  readonly level: number; // Fraction of a full charge, 0..1.
  readonly charging: boolean;
  readonly source: 'browser' | 'simulated';
}

export const simulatedBattery: BatteryState = Object.freeze({level: 1, charging: false, source: 'simulated'});

export interface HandsetBattery {
  read(): BatteryState;
}

export interface LcdFrame {
  readonly width: number;
  readonly height: number;
  readonly pixels: Uint8ClampedArray<ArrayBuffer>; // Row-major RGBA, in display orientation.
}

export type PresentLcdFrame = (frame: LcdFrame) => void;

export interface HandsetAudio {
  unlock(): Promise<void>;
  tone(frequencies: number[], guestMs: number): void;
  playEncoded(bytes: Uint8Array): Promise<void>;
  silence(): void;
  close(): void;
}

export interface HandsetDevices {
  sim: HandsetSim;
  sd: HandsetSd;
  battery: HandsetBattery;
  audio: HandsetAudio;
  close(): Promise<void>;
}

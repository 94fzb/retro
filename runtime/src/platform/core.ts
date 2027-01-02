/** J2ME, MRP and NES adapters implement this contract; capabilities remain explicit. */
export interface RuntimeCore {
  readonly id: string;
  readonly capabilities: { persistentData: boolean; snapshots: boolean; pointer: boolean };
  load(bytes: Uint8Array, options: { width: number; height: number; midlet?: string }): Promise<void>;
  start(): void;
  pause(): void;
  resume(): void;
  input(key: number, pressed: boolean): void;
  stop(): void;
  dispose(): void;
}

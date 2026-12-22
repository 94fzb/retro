export type InitialImageMode = DisplayPreferences['imageMode'] | 'xbrz' | undefined;

export interface DisplayPreferences {
  imageMode: 'original' | 'xbr' | 'hd';
  protectSmall: boolean;
  sharp: boolean;
}

const displayStorageKey = 'retro-runtime:display:v1';

/** Preserve enhancement for existing hosts and both saved preference formats. */
export function normalizeImageMode(value: unknown, fallback: DisplayPreferences['imageMode'] = 'original'): DisplayPreferences['imageMode'] {
  return value === 'hd' ? 'hd' : value === 'xbr' || value === 'xbrz' ? 'xbr' : value === 'original' ? 'original' : fallback;
}

/** Read the old Java-only key when migrating to shared runtime preferences. */
export function loadDisplayPreferences(initialImageMode: InitialImageMode): DisplayPreferences {
  const defaults: DisplayPreferences = { imageMode: normalizeImageMode(initialImageMode), protectSmall: true, sharp: true };
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(displayStorageKey) || 'null');
    if (!saved || typeof saved !== 'object' || Array.isArray(saved)) return defaults;
    const value = saved as Record<string, unknown>;
    const imageMode = normalizeImageMode(value.imageMode, defaults.imageMode);
    return {
      imageMode,
      protectSmall: typeof value.protectSmall === 'boolean' ? value.protectSmall : defaults.protectSmall,
      sharp: value.imageMode !== imageMode || (typeof value.sharp === 'boolean' ? value.sharp : defaults.sharp),
    };
  } catch {
    // Disabled storage or older/corrupted data must not prevent opening software.
    return defaults;
  }
}

export interface RuntimePreferences {
  display: DisplayPreferences;
  audio: { volume: number; muted: boolean };
  screen: { resolution: string };
  j2me: { profile: 'auto' | 'generic' | 'nokia'; gameKeyVibration?: boolean };
  mrp: { vibration?: boolean };
  nes: { player: number };
}
const storageKey = 'retro-runtime:preferences:v1';
export const handsetSizes = ['128x160','176x208','176x220','240x320','320x240','240x400','320x480','360x640'];
export const phoneResolutions = {j2me: handsetSizes, mrp: handsetSizes};

function readResolution(saved: Record<string, unknown>) {
  const current = record(saved.screen).resolution;
  if (typeof current === 'string' && (current === 'auto' || handsetSizes.includes(current))) return current;
  // Older settings stored one size per platform. An implicit 240x320 was
  // the old default, and conflicting manual choices have no timestamp.
  const manual = new Set<string>();
  for (const legacy of [record(saved.j2me), record(saved.mrp)]) {
    const {resolution, autoResolution} = legacy;
    if (typeof resolution !== 'string' || !handsetSizes.includes(resolution)) continue;
    if (autoResolution === false || (autoResolution === undefined && resolution !== '240x320')) manual.add(resolution);
  }
  return manual.size === 1 ? [...manual][0] : 'auto';
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}
function readPreferences(value: unknown, imageMode: InitialImageMode): RuntimePreferences {
  // Keep existing Java display choices when upgrading to shared preferences.
  const defaults: RuntimePreferences = {
    display: loadDisplayPreferences(imageMode || 'original'), audio: { volume: 70, muted: false },
    screen: { resolution: 'auto' }, j2me: { profile: 'auto', gameKeyVibration: true }, mrp: {}, nes: { player: 1 },
  };
  try {
    const saved = record(value);
    const display = record(saved.display), audio = record(saved.audio);
    const j2me = record(saved.j2me), mrp = record(saved.mrp), nes = record(saved.nes);
    const mode = normalizeImageMode(display.imageMode, defaults.display.imageMode);
    return {
      display: {
        imageMode: mode,
        sharp: (display.imageMode !== undefined && display.imageMode !== mode) || (typeof display.sharp === 'boolean' ? display.sharp : defaults.display.sharp),
        protectSmall: typeof display.protectSmall === 'boolean' ? display.protectSmall : defaults.display.protectSmall,
      },
      audio: {
        volume: typeof audio.volume === 'number' && Number.isFinite(audio.volume) && audio.volume >= 0 && audio.volume <= 100 ? audio.volume : 70,
        muted: typeof audio.muted === 'boolean' ? audio.muted : false,
      },
      screen: { resolution: readResolution(saved) },
      j2me: {
        profile: j2me.profile === 'generic' || j2me.profile === 'nokia' ? j2me.profile : 'auto',
        gameKeyVibration: j2me.gameKeyVibration !== false,
      },
      mrp: mrp.vibration === true ? {vibration:true} : {},
      nes: { player: nes.player === 2 ? 2 : 1 },
    };
  } catch { return defaults; }
}


export type SettingsSection = 'display' | 'running' | 'saves';
export interface RuntimeSettingsStore {
  getSnapshot(): RuntimePreferences;
  readonly stored: boolean;
  update<K extends keyof RuntimePreferences>(group: K, patch: Partial<RuntimePreferences[K]>): void;
  subscribe(notify: () => void): () => void;
  open(section?: SettingsSection): void;
  subscribeOpen(present: (section: SettingsSection) => void): () => void;
}

/** A host can supply its own panel and keep the same commands and browser preferences. */
export function createRuntimeSettings(options: {
  imageMode?: InitialImageMode;
  onOpen?: (settings: RuntimeSettingsStore, section: SettingsSection) => void;
} = {}): RuntimeSettingsStore {
  let saved: unknown;
  let stored = true;
  try { saved = JSON.parse(localStorage.getItem(storageKey) || 'null'); }
  catch { stored = false; }
  let state = readPreferences(saved, options.imageMode);
  // Persist migrations once, without saving host defaults on a first visit.
  try {
    if (stored && (saved || localStorage.getItem(displayStorageKey)) && JSON.stringify(saved) !== JSON.stringify(state)) {
      localStorage.setItem(storageKey, JSON.stringify(state));
    }
  } catch { stored = false; }
  const changes = new Set<() => void>();
  const panels = new Set<(section: SettingsSection) => void>();
  const store: RuntimeSettingsStore = {
    getSnapshot: () => state,
    get stored() { return stored; },
    update(group, patch) {
      state = readPreferences({...state, [group]: {...state[group], ...patch}}, options.imageMode);
      try { localStorage.setItem(storageKey, JSON.stringify(state)); stored = true; }
      catch { stored = false; }
      changes.forEach(notify => notify());
    },
    subscribe(notify) { changes.add(notify); return () => { changes.delete(notify); }; },
    open(section = 'display') {
      if (options.onOpen) options.onOpen(store, section);
      else panels.forEach(present => present(section));
    },
    subscribeOpen(present) { panels.add(present); return () => { panels.delete(present); }; },
  };
  return store;
}

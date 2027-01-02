import type {HttpBridgeOption} from '../http-bridge';
import {hasBrowserBattery} from './battery';
import {browserAudioContext} from './speaker';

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

type ImageTarget = 'java' | 'mrp' | 'nes' | 's60';

/** Resolve the shared preference without rewriting it when switching players.
 * MRP hosts provide the capability when attaching a pack. A miss within an
 * attached pack must still preserve the original sprite. */
export function effectiveImageMode(target:'nes'|'s60', display:DisplayPreferences): 'original'|'hd';
export function effectiveImageMode(target:ImageTarget, display:DisplayPreferences, mrpHdAvailable?:boolean): DisplayPreferences['imageMode'];
export function effectiveImageMode(target:ImageTarget, {imageMode,sharp}:DisplayPreferences, mrpHdAvailable=false){
  if(target==='nes')return imageMode==='hd'?'hd':'original';
  if(target==='s60')return sharp&&imageMode==='hd'?'hd':'original';
  if(target==='mrp'){
    if(!sharp)return 'original';
    if(imageMode==='hd'&&!mrpHdAvailable)return 'xbr';
  }
  return imageMode;
}

/** A local file may only be matched by hash after the user selects HD for
 * that file. A shared display preference must never opt a new file in. */
export function createArtworkChoice(){
  let selected:File|undefined;
  return {
    allows(file:File){return selected===file;},
    clear(){selected=undefined;},
    forFile(file:File){
      return {
        enabled:selected===file,
        onChange(enabled:boolean){selected=enabled?file:undefined;},
      };
    },
  };
}

export function selectImageMode(settings:RuntimeSettingsStore,mode:DisplayPreferences['imageMode'],target:ImageTarget){
  settings.update('display',mode==='original'||target==='nes'?{imageMode:mode}:{imageMode:mode,sharp:true});
}

export function setSharpDrawing(settings:RuntimeSettingsStore,sharp:boolean){
  settings.update('display',sharp?{sharp}:{sharp,imageMode:'original'});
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

export type HttpPlatform='java'|'mrp'|'s60';
export interface HandsetHttpPolicy {
  httpBridge:HttpBridgeOption;
  /** An explicitly supplied bridge defaults to enabled until the user opts out. */
  onlineByDefault?:boolean;
}

export interface HandsetAppPolicy extends Partial<HandsetHttpPolicy> {
  /** Allow this host to offer the shared app vibration preference. */
  appVibration?:boolean;
  /** Opt in for Java ME. S60 and firmware retain their existing defaults. */
  browserBattery?:boolean;
  /** A host may suppress browser audio independently of the volume control. */
  browserAudio?:boolean;
  /** Offering the card never grants S60 access without a one-run choice. */
  sharedCard?:boolean;
}

/** Transient launch choices. Never read these from RuntimePreferences. */
export interface HandsetRunOptions {
  sharedCard?:boolean;
  privateFiles?:boolean;
  fastForward?:boolean;
}

function hasCardStorage(){
  // A sandboxed or storage-disabled document can throw even on property access.
  try{return typeof globalThis.indexedDB?.open==='function';}catch{return false;}
}

/** Only browser-facing application requests need a shared choice. Private
 * saves and simulated devices need no prompt. Never persist a bridge, card
 * mount or access to other files as part of these preferences. */
export function handsetAppAccess(platform:HttpPlatform|'nes'|'firmware',
    preferences:Partial<Pick<RuntimePreferences,'network'|'device'|'audio'>>,policy?:HandsetAppPolicy,run?:HandsetRunOptions){
  function access(supported:boolean,provided:boolean,allowed:boolean){
    const available=supported&&provided;
    return {supported,available,allowed,enabled:available&&allowed};
  }
  const bridge=policy?.httpBridge??null;
  const http=access(platform==='java'||platform==='mrp'||platform==='s60',!!bridge,
    (preferences.network?.http??policy?.onlineByDefault??true)===true);
  const vibration=access(platform==='java'||platform==='mrp'||platform==='s60',
    policy?.appVibration===true&&typeof globalThis.navigator?.vibrate==='function',
    preferences.device?.vibration===true);
  // NES battery RAM is save storage. No documented MRP battery service yet.
  const phone=platform==='java'||platform==='s60'||platform==='firmware';
  const battery=access(phone,phone&&(policy?.browserBattery??platform!=='java')===true&&hasBrowserBattery(),true);
  // Java opens the FAT card lazily via JSR-75. A private filesystem and a
  // package selected from the card both confer no access to the shared volume.
  const sharedCard=access(phone,phone&&policy?.sharedCard!==false&&!run?.privateFiles&&hasCardStorage(),
    platform==='s60'?run?.sharedCard===true:platform==='java'||platform==='firmware');
  const {volume,muted}=preferences.audio??{volume:70,muted:false};
  const output=access(true,policy?.browserAudio!==false&&!!browserAudioContext(),!muted&&volume>0&&!run?.fastForward);
  // Keep the requested level while muted so that unmuting restores it. This
  // describes output policy, not whether the browser has unlocked playback.
  const audio={...output,volume,muted:!output.enabled};
  return {http,vibration,battery,sharedCard,audio,httpBridge:http.enabled?bridge:null};
}

/** Keep the original shape for hosts that only integrate HTTP. */
export function handsetHttpAccess(platform:HttpPlatform|'nes'|'firmware',preferences:Pick<RuntimePreferences,'network'>,
  policy?:HandsetHttpPolicy){
  const {http,httpBridge}=handsetAppAccess(platform,preferences,policy);
  return {available:http.available,online:http.enabled,httpBridge};
}

export interface RuntimePreferences {
  display: DisplayPreferences;
  audio: { volume: number; muted: boolean };
  network?: { http: boolean };
  device?: { vibration: boolean };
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
    const http=record(saved.network).http;
    // Neither key feedback nor the legacy per-MRP opt-in grants other apps access.
    const vibration=record(saved.device).vibration;
    const j2me = record(saved.j2me), mrp = record(saved.mrp), nes = record(saved.nes);
    const mode = normalizeImageMode(display.imageMode, defaults.display.imageMode);
    return {
      ...(typeof http==='boolean'?{network:{http}}:{}),
      ...(typeof vibration==='boolean'?{device:{vibration}}:{}),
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

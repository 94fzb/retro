import {baseServices} from './services-base';
import {uiServices} from './services-ui';

// Inventory of external ordinals with at least one handler. Virtual slots
// generated inside the emulator are not exports. Offline errors count as a
// response, not as working hardware, protocol or compatibility guarantees.
export const services:Record<string,string>={
  ...baseServices,...uiServices,
  'libgles_cm.dll':'1-3 6-15 17-18 22-25 27 29-31 33-34 39 41 47 52-53 55-57 64-65 67-68 70-71 79 82 88-90 92 97 99 105-106 114-116 120 123 125 127 130-132',
  'aknicon.dll':'10-11 13 17 19-23',
  'bitmaptransforms.dll':'1-15 26',
  'ptiengine.dll':'6 19 22 36 56 61-63 65 81 104 147 149 159-162 197 227 245 252',
  'cntmodel.dll':'1-9 11 13-17 60-67 79-88 110 117 119-122 124 126-131 147 151 169 191-193 197-198 219-220 222-223 234-236 414 438 589-590',
  'mediaclientaudio.dll':'12 14-15 17 19 28 35-38 40 42 159',
  'mediaclientaudiostream.dll':'2-5 7 14-17',
  'midiclient.dll':'1 3 28 31-34 36 39 47-48 70-71 75-76 90',
  'mmfcontrollerframework.dll':'100-107 117 120-121 126-129 156-161 183',
  'mmfserverbaseclasses.dll':'1-2 42-47 52-53 88-93 110-112',
  'hwrmlightclient.dll':'1-4 7-9',
  'hwrmvibraclient.dll':'1-4',
  'esock.dll':[
    '4 6 9 12 15-16 18 24 41-46 49-53 57 59-63 65 81-83 114-115 118-122 125-127 134-135 138-139',
    '195-198 200 203-204 209-219 221 224-225 230-232 236 239 242-243 257-264 279-281 298 558',
  ].join(' '),
  'insock.dll':'1 3 9-10 13-16 44 48 84 88-91 94',
  'commdb.dll':[
    '3 18-20 22 27 31 33-38 40 42 44-45 50 69 71 73 76 79 81-83 108 125 131 146 148-149 151-155',
    '160 162-165 169 171 184 190 192 205-206 208 210',
  ].join(' '),
  'apengine.dll':'75 79 83-85 144 146-147 151 154-155 159 164-167 171 176-177 179-185 189-191 212 236',
  'commsdat.dll':'30 39 41 44-46 52-53 55 92 94 96-98 125 127-128 229-230',
  'centralrepository.dll':'1 3 5-14 16 32-34',
  'connmon.dll':'5 7 9-10 14 18',
  'etel.dll':'29-31 97-99 103-104 108-109 113-114 116-117 165-168 170 245-247 253 255-257 260-262',
  'etel3rdparty.dll':'1-4 9-18 21-24 27-30 32-33 36-37 44-45 53-56 60-62 64-65 67-70 75-76 79 152-155',
  'sendui.dll':'2-5 7 10-11 14-16 39-42 45 49-54 72-73',
  'http.dll':[
    '4-8 10-13 15-16 33-37 40-42 46 48 54-59 119-123 128-131 183-187 189-190',
    '140-144 193-203 205 217-222 225 228 297 299 301 303-304 306',
  ].join(' '),
  'inetprotutil.dll':'13 22-23 37-38 42-44 218-223 225-227 238-241 279 281-292 360',
  'xmlframework.dll':'31-34 40-43 49-51 56 59-61',
  'hash.dll':'25-37',
  'imut.dll':'24-28',
  'lbs.dll':'7-8 10-11 13 15 28 47-49 80 140 152 180 214 219 223 225-226 237-238 241 257-258 262 276',
  'msgs.dll':'18 27 34 249-254 338 343 346-348 625 630-631 827 829-830 832',
  'alarmclient.dll':'1 5-7 28',
  'swinstcli.dll':'1-26 29-33 36-37',
  'favouritesengine.dll':'21 23 28 40-42 44-46 48-50 63 69 74-78 97 100-102 104-105',
  'ecam.dll':'2',
  'ecom.dll':'1 4 13-14',
  'bluetooth.dll':'13 15 17 44 46 231 233 235 237 287 289',
  'btextnotifiers.dll':'13-15 17 19-27',
  'sdpdatabase.dll':'1-6 31-42 94-102 118-124 136 140-142 146-148 151-155 157 183',
  'sdpagent.dll':'1-14',
  'remconinterfacebase.dll':'2-3 5-13 16 18 21-25 29-33 35',
  'remconcoreapi.dll':'1-139 144',
};

// These are trusted dispatch inventories, never strings supplied by a package.
export function ordinals(text:string){
  const values=new Set<number>();
  for(const range of text.trim().split(/\s+/)){
    const [start,end=start]=range.split('-').map(Number);
    if(!/^\d+(-\d+)?$/.test(range)||start<1||end<start||end>65535)
      throw Error('S60 服务序号范围无效 '+range);
    for(let n=start;n<=end;n++)values.add(n);
  }
  return values;
}
const handlers=new Map(Object.entries(services).map(([library,text])=>[library,ordinals(text)]));
export function hasHandler(library:string,ordinal:number){
  return handlers.get(library)?.has(ordinal)??false;
}
export function hasService(library:string){return handlers.has(library);}

import {readJavaScreen} from '../../core/j2me/jar.js';
import {readMrp} from '../../core/mrp/package.js';
import {mrpScreen} from '../../core/mrp/screen.js';
import type {MrpFrame} from '../mrp.js';
import {phoneResolutions,type RuntimePreferences} from './settings.js';

type Platform=keyof typeof phoneResolutions;
export type HandsetScreen={
  width:number; height:number; resolution:string; source:string;
  detected?:string; allowResize:boolean;
};

// The package defines logical coordinates. Browser zoom and the handset shell
// only scale the selected LCD. A manual choice lasts until auto is re-enabled.
export async function resolveHandsetScreen(
  platform:Platform,bytes:Uint8Array,settings:Pick<RuntimePreferences,'j2me'|'mrp'>,
  {fallback='240x320',jad=''}:{fallback?:string;jad?:string}={},
):Promise<HandsetScreen>{
  const preference=settings[platform];
  const manual=preference.autoResolution===false;
  const choice=manual?preference.resolution:fallback;
  if(!phoneResolutions[platform].includes(choice))throw new Error('不支持此手机分辨率');
  const size=platform==='j2me'?await readJavaScreen(bytes,jad):
    manual?undefined:mrpScreen(await readMrp(bytes,{verifyCrc:false}));
  const detected=size?size.width+'x'+size.height:undefined;
  const resolution=manual?choice:detected??choice;
  const [width,height]=resolution.split('x').map(Number);
  return {
    width,height,resolution,detected,
    source:manual?'手动':size?('key' in size?size.key:size.source):'默认',
    allowResize:platform==='mrp'&&!manual&&!size,
  };
}

// A pitch probe may only switch to a supported, strictly smaller frame and
// back to the launch size. Never accept a truncated bitmap or an empty frame.
export function validateMrpFrame(screen:HandsetScreen,frame:MrpFrame){
  const {width,height,rgba,system}=frame;
  const original=width===screen.width&&height===screen.height;
  const smaller=screen.allowResize&&Number.isInteger(width)&&Number.isInteger(height)&&
    width<screen.width&&height<screen.height&&phoneResolutions.mrp.includes(width+'x'+height);
  const valid=rgba===undefined?!!system:rgba instanceof Uint8ClampedArray&&rgba.length===width*height*4;
  if((!original&&!smaller)||!valid)throw new Error('MRP 画面尺寸无效');
}

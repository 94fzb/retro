import type {Platform} from './software';

export type CardLaunch={platform:Platform;file:File;cardDirectory:string};
export type SoftwareLaunch={platform:Platform;file?:File;cardDirectory?:undefined}|CardLaunch;
export type Launch=SoftwareLaunch|{platform:'firmware';files:File[]};

export const softwareLimit=32*1024*1024;
const extensions={jar:'java',mrp:'mrp',nes:'nes'} as const;
export function softwarePlatform(name:string):Platform|undefined{
  const ext=name.match(/\.(jar|mrp|nes)$/i)?.[1].toLowerCase() as keyof typeof extensions|undefined;
  return ext&&extensions[ext];
}

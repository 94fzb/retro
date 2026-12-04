/// <reference lib="webworker" />
import { upscaleImage } from './image-filter.js';
const worker = self as unknown as DedicatedWorkerGlobalScope;
worker.onmessage=({data})=>{
  try{const result=upscaleImage(data);worker.postMessage(result,[result.rgba.buffer]);}
  catch(error){worker.postMessage({error:(error instanceof Error ? error.message : String(error))});}
};

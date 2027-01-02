import wasmUrl from '../../core/mrp/arm.wasm?url';

/** The same native ARM build backs MRP and E32. A Vite library can inline
 * Wasm. Decode locally to support a self-only connect-src policy. */
export async function loadArmWasm(){
  if(wasmUrl.startsWith('data:application/wasm;base64,')){
    return Uint8Array.from(atob(wasmUrl.slice(wasmUrl.indexOf(',')+1)),c=>c.charCodeAt(0));
  }
  const response=await fetch(wasmUrl);
  if(!response.ok)throw Error('ARM 内核加载失败：'+response.status);
  return response.arrayBuffer();
}

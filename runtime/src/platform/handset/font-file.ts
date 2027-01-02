/** A guest that parses its own font tables needs bytes, not a host font
 * name or a rasterized canvas. Only the bundled asset is ever exposed. */
export async function loadHandsetFont(){
  const {default:url}=await import('../../vendor/LiberationSans-Regular.ttf?url');
  if(url.startsWith('data:')){
    const encoded=url.indexOf(';base64,');
    if(encoded<0)throw Error('字体数据编码无效');
    return Uint8Array.from(atob(url.slice(encoded+8)),c=>c.charCodeAt(0));
  }
  const response=await fetch(url,{mode:'same-origin',redirect:'error'});
  if(!response.ok)throw Error('系统字体加载失败：'+response.status);
  return new Uint8Array(await response.arrayBuffer());
}

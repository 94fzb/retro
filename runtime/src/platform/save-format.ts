export function record(value:unknown):value is Record<string,unknown> {
  return !!value && typeof value==='object' && !Array.isArray(value);
}

function checkHash(hash:string){
  if(typeof hash!=='string'||!/^[0-9a-f]{64}$/.test(hash))throw new Error('软件 SHA-256 无效');
}

export function formatV1<const Format extends string, const Field extends string, Data>(
  format:Format, field:Field, validate:(value:unknown)=>Data,
){
  return {
    create(sha256:string,name:string,data:Data){
      checkHash(sha256);
      if(!record(data))throw new Error('存档内容无效');
      const payload = {[field]:validate(data)} as Record<Field,Data>;
      return {format,version:1 as const,sha256,name,...payload};
    },
    read(sha256:string,backup:unknown):Data {
      checkHash(sha256);
      if(!record(backup)||backup.format!==format)throw new Error('存档格式与当前平台不匹配');
      if(backup.version!==1)throw new Error('不支持的存档版本');
      if(backup.sha256!==sha256)throw new Error('存档不属于当前软件版本');
      if(!Object.hasOwn(backup,field)||!record(backup[field]))throw new Error('存档内容无效');
      return validate(backup[field]);
    },
  };
}

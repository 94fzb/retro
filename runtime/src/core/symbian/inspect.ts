import {readE32Image,type E32Image} from './e32';
import {readSis, type SisFile, type SisPackage} from './sis';

type Source=Pick<SisFile,'path'|'conditional'|'condition'>;
const inspectionBudget=128*1024*1024;

/** Retain the original DLL identity, including UID and version decorations.
 * Imports describe static dependencies, not runtime coverage or launch success. */
export function collectImports(images: Pick<E32Image,'imports'>[]) {
  const libraries = new Map<string, Set<number>>();
  for (const image of images) {
    for (const {name,ordinals} of image.imports) {
      const key = name.toLowerCase();
      const used = libraries.get(key) ?? new Set<number>();
      for (const ordinal of ordinals) used.add(ordinal);
      libraries.set(key,used);
    }
  }
  return [...libraries.keys()].sort().map(name => ({
    name, ordinals: [...libraries.get(name)!].sort((a,b) => a-b),
  }));
}

/** Inventory only. A SIS can contain several EXEs, DLLs, language choices
 * and optional files. Do not select the first executable as the main app. */
export async function inspectSisPackage({uid,name,vendor,version,files,warnings}: SisPackage) {
  const images: (E32Image & Source)[] = [];
  const failures: (Source & {reason:string})[] = [];
  let remaining=inspectionBudget,importsLeft=524288;
  for (const file of files) {
    if (!/\.(exe|dll)$/i.test(file.path)) continue;
    const {path,conditional,bytes}=file;
    const source:Source=conditional?{path,conditional,condition:file.condition}:{path};
    try {
      // Charge each file before inflating it, including aliases and failed attempts.
      const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
      const size=bytes.length>=156 && view.getUint32(28,true)
        ? view.getUint32(124,true)+view.getUint32(100,true) : bytes.length;
      if(Math.max(bytes.length,size)>remaining || importsLeft<=0)throw Error('E32 批量检查超过预算');
      remaining-=Math.max(bytes.length,size);
      const image=readE32Image(bytes);
      for(const dep of image.imports)importsLeft-=dep.ordinals.length;
      if(importsLeft<0)throw Error('E32 导入项总数超过预算');
      images.push({...image,...source});
    } catch (error) {
      failures.push({...source,reason:error instanceof Error ? error.message : String(error)});
    }
  }
  return {
    uid,name,vendor,version,fileCount:files.length,warnings,images,failures,
    imports:collectImports(images),
  };
}

export async function inspectSis(bytes:Uint8Array) {
  return inspectSisPackage(await readSis(bytes));
}

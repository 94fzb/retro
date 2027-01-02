// SPDX-License-Identifier: MIT
import {readdirSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {crc32} from '../src/core/handset/crc32';
import type {MrpResource} from '../src/core/mrp/resources';

// The source tree mirrors the Mythroad volume. Reject ambiguous FAT names,
// symlinks and files that could become executable web content on the host.
export function collectMrpResources(root:string){
  const result:{spec:MrpResource;source:Buffer}[]=[];
  const names=new Set<string>();
  let total=0;
  function visit(folder:string){
    for(const entry of readdirSync(join(root,folder),{withFileTypes:true}).sort((a,b)=>a.name.localeCompare(b.name))){
      const path=folder+entry.name;
      const key=path.replace(/[A-Z]/g,c=>c.toLowerCase());
      if(entry.name.startsWith('.')||/[\\:?#%\x00-\x1f]/.test(path)||entry.name.length>255||
         path.length>1024||names.has(key)||names.size>=512)throw Error('Invalid MRP path '+path);
      names.add(key);
      if(entry.isDirectory()){visit(path+'/');continue;}
      if(!entry.isFile()||!/[.](uc2|mrp|pak|dat|bin|ext)$/i.test(path))throw Error('Invalid MRP resource '+path);
      const source=readFileSync(join(root,path));
      total+=source.length;
      if(!source.length||source.length>8*1024*1024||total>32*1024*1024)throw Error('Invalid MRP resource size '+path);
      const sha=createHash('sha256').update(source).digest('hex');
      result.push({spec:{path,size:source.length,crc:crc32(source),sha},source});
    }
  }
  visit('');
  return result;
}

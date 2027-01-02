import test from 'node:test';
import assert from 'node:assert/strict';
import {collectImports,inspectSisPackage} from '../src/core/symbian/inspect';

test('aggregate import ordinals by exact case-insensitive DLL identity, retaining versions',()=>{
  const result=collectImports([
    {imports:[{name:'EUSER{000A0000}[10000000].DLL',ordinals:[42,3,42],offsets:[]}]},
    {imports:[{name:'euser{000a0000}[10000000].dll',ordinals:[2,42],offsets:[]},
      {name:'euser{000b0000}[10000000].dll',ordinals:[7],offsets:[]}]},
  ]);
  assert.deepEqual(result,[
    {name:'euser{000a0000}[10000000].dll',ordinals:[2,3,42]},
    {name:'euser{000b0000}[10000000].dll',ordinals:[7]},
  ]);
});

test('report malformed EXEs and DLLs separately without losing package metadata',async()=>{
  const paths=['!:\\sys\\bin\\app.EXE','!:\\resource\\strings.rsc','!:\\sys\\bin\\app.Dll'];
  const result=await inspectSisPackage({uid:123,name:'test',version:'1.0.0',vendor:'Example',warnings:[],
    files:paths.map((path,index)=>({path,index,operation:1,bytes:new Uint8Array(8)}))});
  assert.equal(result.fileCount,3);
  assert.equal(result.name,'test');
  assert.deepEqual(result.failures.map(f=>f.path),[paths[0],paths[2]]);
  assert.deepEqual(result.images,[]);
});

// Verify the declarations staged for the JAR as seen by a browser host.
// Run from runtime with node --import tsx tools/check-runtime-types.ts [types directory].
import {resolve,sep} from 'node:path';
import {fileURLToPath} from 'node:url';
import ts from 'typescript';
import {entries} from './runtime-entries';

const root=resolve(process.argv[2]??'target/classes/META-INF/retro-runtime/types');
const options:ts.CompilerOptions={
  target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext,moduleResolution:ts.ModuleResolutionKind.Bundler,
  strict:true,noEmit:true,noUncheckedSideEffectImports:true,skipLibCheck:false,
  types:[],lib:['lib.es2022.d.ts','lib.dom.d.ts','lib.dom.iterable.d.ts'],
};
const manifestPath=fileURLToPath(new URL('../package.json',import.meta.url));

// Separate programs keep React's ambient declarations out of core hosts.
for(const ui of [false,true]){
  const files=entries.filter(entry=>entry.ui===ui).map(entry=>resolve(root,entry.declarations));
  const host=ts.createCompilerHost(options);
  host.resolveModuleNameLiterals=(names,from)=>names.map(({text})=>{
    if(resolve(from).startsWith(root+sep)&&!text.startsWith('.')){
      if(!ui||!/^react(?:\/|$)/.test(text))return {resolvedModule:undefined};
      return ts.resolveModuleName(text,manifestPath,options,host);
    }
    return ts.resolveModuleName(text,from,options,host);
  });
  const program=ts.createProgram(files,options,host);
  const errors=ts.getPreEmitDiagnostics(program);
  // Triple-slash references can bypass the module resolver.
  if(!ui)for(const file of program.getSourceFiles()){
    if(!program.isSourceFileDefaultLibrary(file)&&!resolve(file.fileName).startsWith(root+sep)){
      throw Error('Core declaration depends on a file outside the JAR: '+file.fileName);
    }
  }
  if(errors.length){
    console.error(ts.formatDiagnostics(errors,host));
    process.exitCode=1;
  }else{
    console.log('Verified '+files.length+(ui?' optional React':' framework-independent')+' declaration entries.');
  }
}

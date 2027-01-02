// Emit the JAR's browser declarations with the same checks as the runtime build.
import {resolve} from 'node:path';
import ts from 'typescript';

const config=ts.getParsedCommandLineOfConfigFile(resolve('tsconfig.json'),{
  declaration:true,emitDeclarationOnly:true,noEmit:false,outDir:resolve('target/types'),
},{...ts.sys,onUnRecoverableConfigFileDiagnostic(error){throw Error(ts.flattenDiagnosticMessageText(error.messageText,'\n'));}});
if(!config)throw Error('Cannot read runtime tsconfig.json');
const host=ts.createCompilerHost(config.options);
const program=ts.createProgram(config.fileNames,config.options,host);

// Vite combines component styles into public CSS entries. A declaration
// consumer has neither private CSS files nor a Vite wildcard module for them.
// Keep value imports, type imports and non-CSS side effects observable.
const styles:ts.TransformerFactory<ts.SourceFile|ts.Bundle>=({factory})=>file=>{
  if(ts.isBundle(file))return file;
  return factory.updateSourceFile(file,file.statements.filter(statement=>
    !(ts.isImportDeclaration(statement)&&!statement.importClause&&ts.isStringLiteral(statement.moduleSpecifier)&&
      /^\.\.?\/.+\.css$/.test(statement.moduleSpecifier.text))));
};

const errors=[...config.errors,...ts.getPreEmitDiagnostics(program)];
if(!errors.length)errors.push(...program.emit(undefined,undefined,undefined,true,{afterDeclarations:[styles]}).diagnostics);
if(errors.length){
  console.error(ts.formatDiagnostics(errors,host));
  process.exitCode=1;
}

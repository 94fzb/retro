import manifest from '../package.json' with {type:'json'};

// New browser entries must be usable without React unless explicitly listed.
const optionalUi=new Set(['./lcdui','./nokia5310','./player']);
export const entries=Object.entries(manifest.exports).flatMap(([name,entry])=>
  typeof entry==='string'?[]:[{
    ui:optionalUi.has(name),script:entry.default.replace(/^\.\/dist\//,''),
    declarations:entry.types.replace(/^\.\/src\//,'').replace(/\.tsx?$/,'.d.ts'),
  }]);
export const styles=Object.values(manifest.exports).flatMap(entry=>
  typeof entry==='string'&&entry.endsWith('.css')?[entry.replace(/^\.\/dist\//,'')]:[]);

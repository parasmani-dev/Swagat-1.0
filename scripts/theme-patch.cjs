// Read-only check that every legacy entry point loads the shared design layer.
const fs=require('node:fs'),path=require('node:path');
for(const name of ['pin.html','hospital.html','triage.html','index.html','supervisor.html']){
 const text=fs.readFileSync(path.resolve('apps/web/public',name),'utf8');
 for(const asset of ['/design-system.css','/workspace-shell.js'])if(text.split(asset).length!==2)throw Error(name+' must include '+asset+' exactly once');
}
console.log('All workspace entry points use the shared design system.');

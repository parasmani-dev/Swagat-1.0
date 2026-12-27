import {readdir,readFile,stat} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {resolve} from 'node:path';
import {execFileSync} from 'node:child_process';
const root=fileURLToPath(new URL('../apps/web/public/',import.meta.url));
let scripts=0,pages=0,assets=0;
for(const entry of await readdir(root,{withFileTypes:true})){
 if(!entry.isFile())continue;
 const path=resolve(root,entry.name);
 if(entry.name.endsWith('.js')){execFileSync(process.execPath,['--check',path],{stdio:'pipe'});scripts++;}
 if(entry.name.endsWith('.html')){
  const html=await readFile(path,'utf8');
  if(!/lang="en"/.test(html)||!html.includes('name="viewport"')||!html.includes('<title>'))throw Error(entry.name+' needs document metadata.');
  for(const match of html.matchAll(/(?:src|href)="(\/[^"#?]+)(?:[?#][^"]*)?"/g)){
   if(!/\.[a-z0-9]+$/i.test(match[1]))continue;
   await stat(resolve(root,'.'+match[1])).catch(()=>{throw Error(entry.name+' references missing asset '+match[1]);});assets++;
  }pages++;
 }
}
for(const font of ['radio-canada-big','source-serif-4','geist-mono'])await stat(resolve(root,'fonts/'+font+'-latin-wght-normal.woff2'));
console.log(`Frontend ready: ${pages} HTML pages, ${scripts} browser scripts, ${assets} local asset references checked. No bundle step or voice credentials required.`);

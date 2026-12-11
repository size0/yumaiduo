import {readdir,readFile} from 'node:fs/promises';

// Only files owned by this project are served. No dependency on the old plugin directory.
export async function originalWebAssets() {
  const assets={},base=new URL('./public/web/',import.meta.url);
  for(const [route,file,type]of [['connect','connect.html','text/html'],['connect.js','connect.js','text/javascript'],['connect.css','connect.css','text/css']])assets['/agent-console/'+route]={body:await readFile(new URL('./public/agent-console/'+file,import.meta.url),'utf8'),type};
  for(const entry of await readdir(base,{withFileTypes:true})) {
    if(!entry.isFile()||!/^[-\w]+\.(?:html|js|css|json)$/.test(entry.name))continue;
    const extension=entry.name.split('.').pop();
    assets['/agent-console/web/'+entry.name]={body:await readFile(new URL(entry.name,base),'utf8'),type:({html:'text/html',js:'text/javascript',css:'text/css',json:'application/json'})[extension]};
  }
  for(const [route,file] of Object.entries({shops:'shops',assistant:'index',replies:'index',qa:'qa',rules:'rules',quotes:'quotes',orders:'orders',operations:'operations',features:'config',config:'config'}))assets['/agent-console/web/'+route]=assets['/agent-console/web/'+file+'.html'];
  return assets;
}

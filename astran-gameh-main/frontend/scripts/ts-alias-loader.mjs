import {register} from 'node:module';
register('data:text/javascript,'+encodeURIComponent(`import {existsSync} from 'node:fs';
export async function resolve(s,c,n){ if(s.startsWith('@/')){const b='file://${process.cwd()}/'+s.slice(2);
for(const e of ['.ts','.tsx','/index.ts','']){const u=new URL(b+e);if(existsSync(u)&&(e||u.pathname.includes('.')))return n(u.href,c);}}
if(s.startsWith('.')&&!/\\.\\w+$/.test(s)){try{return await n(s+'.ts',c)}catch{}}
return n(s,c)}`));

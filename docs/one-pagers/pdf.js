const {chromium}=require('playwright');const fs=require('fs');const d=__dirname+'/out';
(async()=>{const b=await chromium.launch();const pg=await b.newPage();
for(const f of fs.readdirSync(d).filter(f=>f.endsWith('.html')&&f!=='index.html')){
await pg.goto('file://'+d+'/'+f);await pg.pdf({path:d+'/'+f.replace('.html','.pdf'),format:'Letter',printBackground:true,preferCSSPageSize:true});
const pages=(fs.readFileSync(d+'/'+f.replace('.html','.pdf')).toString('latin1').match(/\/Type\s*\/Page[^s]/g)||[]).length;if(pages!==1)console.log(f,'pages:',pages);}
await b.close();console.log('done')})();

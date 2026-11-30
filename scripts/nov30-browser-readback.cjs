const {chromium}=require('playwright-core');
const {spawn}=require('node:child_process');
const fs=require('node:fs'),path=require('node:path');
const assert=require('node:assert/strict');
(async()=>{
 const live=process.argv[2]==='live';const deps=process.argv[3];
 const evidence=process.env.RUNNER_TEMP;
 const expected=process.argv[4];const servers=[];const output={};
 const browser=await chromium.launch({executablePath:'/usr/bin/google-chrome',headless:true});
 try{
  for(const [app,port,routes] of [['admin',58131,['/delivery-operations/','/cash/','/kitchen-providers/']],['merchant',58132,['/','/menu/']]]){
   const targets=require('./nov30-release-hashes.json'); if(!targets[app])continue;
   const origin=live?'https://'+app+'.sharmeats.online':'http://127.0.0.1:'+port;
   if(!live){
    const server=spawn('python3',['-m','http.server',String(port),'--bind','127.0.0.1','--directory',path.join(deps,'apps',app+'-web','out')],{stdio:'ignore'});servers.push(server);
    let last;for(let i=0;i<30;i++){try{await fetch(origin+'/version.json');last=null;break}catch(e){last=e;await new Promise(r=>setTimeout(r,150))}}
    if(last)throw last;
   }
   const manifest=await (await fetch(origin+'/version.json?verify='+Date.now())).json();
   assert.equal(manifest.commit,expected);assert.equal(manifest.dirty,false);
   const context=await browser.newContext({viewport:{width:390,height:844}}),page=await context.newPage();
   const errors=[];page.on('pageerror',e=>errors.push(e.message)); const checks=[];
   for(const route of routes){
    await page.goto(origin+route,{waitUntil:'domcontentloaded'});await page.waitForURL(u=>/\/login\/?$/.test(u.pathname),{timeout:20000});
    await page.locator('input[type="email"]').waitFor({timeout:10000});
    checks.push({route,signedOutPath:new URL(page.url()).pathname});
   }
   assert.deepEqual(errors,[]);output[app]={manifest,checks,pageErrors:errors};await context.close();
  }
  fs.writeFileSync(path.join(evidence,(live?'live':'local')+'-web-browser.json'),JSON.stringify(output,null,2));
  console.log('Verified',live?'live':'local','manifests and protected routes on a 390 px viewport.');
 } finally{await browser.close();servers.forEach(s=>s.kill());}
})().catch(e=>{console.error(e.message);process.exitCode=1});

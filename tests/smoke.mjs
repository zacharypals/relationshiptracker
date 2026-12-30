// End-to-end smoke test: real built app in headless Chrome, talking to the real Worker code (fake D1/R2/Google).
// Run:  node tests/smoke.mjs   (after node build.js)
import http from 'node:http'; import fs from 'node:fs'; import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { makeD1, installFakeGoogle } from '../worker/test/d1shim.mjs';
import worker from '../worker/src/index.js';
const here = path.dirname(fileURLToPath(import.meta.url)), root = path.join(here, '..');
const { chromium } = await import(pathToFileURL(['/opt/npm-tools/node_modules/playwright/index.mjs', path.join(root, 'node_modules/playwright/index.mjs')].find(fs.existsSync)).href);
installFakeGoogle();
// The Worker asks the US Census geocoder; answer that in-process (fictional address, real-looking coordinates).
const censusSeen = []; const prevFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const url = typeof input === 'string' ? input : input.url;
  if (!url.startsWith('https://geocoding.geo.census.gov/')) return prevFetch(input, init);
  censusSeen.push(new URL(url).searchParams.get('address'));
  return Response.json({ result: { addressMatches: [{ matchedAddress: 'X', coordinates: { x: -118.4488, y: 34.1867 } }] } });
};
const ORIGIN = 'http://localhost:8123';
class R2 { constructor(){this.m=new Map();} async put(k,b){this.m.set(k,new Uint8Array(b));} async get(k){const v=this.m.get(k);return v?{body:v,arrayBuffer:async()=>v.slice().buffer}:null;} async list({prefix=''}={}){return{objects:[...this.m.keys()].filter(k=>k.startsWith(prefix)).map(key=>({key,uploaded:new Date()})),truncated:false};} async delete(k){for(const x of [].concat(k))this.m.delete(x);} }
const env = { DB: makeD1(path.join(root,'worker/migrations')), PHOTOS: new R2(), ALLOWED_ORIGIN: ORIGIN, REDIRECT_URI: ORIGIN+'/oauth.html', GOOGLE_CLIENT_ID:'cid', GOOGLE_CLIENT_SECRET:'s', ALLOWED_EMAILS:'christine@example.com', TOKEN_ENC_KEY: Buffer.alloc(32,7).toString('base64') };
const ex = await worker.fetch(new Request('https://api.test/auth/exchange',{method:'POST',headers:{Origin:ORIGIN,'Content-Type':'application/json'},body:JSON.stringify({code:'code:christine@example.com',redirect_uri:ORIGIN+'/oauth.html'})}),env).then(r=>r.json());
const mime={'.html':'text/html','.js':'text/javascript','.css':'text/css','.json':'application/json','.png':'image/png'};
const srv = http.createServer((q,s)=>{ let p=q.url.split('?')[0]; if(p==='/')p='/index.html'; const f=path.join(root,p); if(!f.startsWith(root)||!fs.existsSync(f)){s.writeHead(404);return s.end();} s.writeHead(200,{'content-type':mime[path.extname(f)]||'text/plain'}); s.end(fs.readFileSync(f)); }).listen(8123);
const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args:['--no-sandbox'] });
const ctx = await browser.newContext({ viewport:{width:390,height:800}, serviceWorkers:'block', permissions:[], colorScheme: process.env.DARK ? 'dark' : 'light' });
const page = await ctx.newPage();
const errors=[]; page.on('pageerror',e=>errors.push('pageerror: '+e.message)); page.on('console',m=>{ if(m.type()==='error') errors.push('console: '+m.text()); });
await page.route('https://rolodex-api.plannertracker.workers.dev/**', async (route)=>{
  const r=route.request(); const u=new URL(r.url());
  const res=await worker.fetch(new Request('https://api.test'+u.pathname+u.search,{method:r.method(),headers:{...r.headers(),origin:ORIGIN},body:r.postDataBuffer()||undefined}),env);
  const buf=Buffer.from(await res.arrayBuffer()); const h=Object.fromEntries(res.headers.entries());
  route.fulfill({status:res.status,headers:{...h,'access-control-allow-origin':ORIGIN,'access-control-allow-headers':'*','access-control-allow-methods':'*'},body:buf});
});
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
let tileHits = 0, tileRef = null;
await page.route('https://tile.openstreetmap.org/**', (route) => { tileHits++; tileRef = route.request().headers()['referer'] || ''; route.fulfill({ status: 200, contentType: 'image/png', body: PNG }); });
await page.addInitScript((t)=>{ if(!localStorage.getItem('rolo_session')){ localStorage.setItem('rolo_session',t.session_token); localStorage.setItem('rolo_profile',JSON.stringify({name:t.name||t.email,email:t.email})); } }, ex);
const step=async(n,fn)=>{ try{ await fn(); console.log('ok  ',n);}catch(e){ console.log('FAIL',n,'-',e.message.split('\n')[0]); await page.screenshot({path:`/tmp/fail-${n.replace(/\W+/g,'_')}.png`}); } };
await page.goto(ORIGIN+'/');
await step('boots to People tab', async()=>{ await page.getByRole('button',{name:/People/}).first().waitFor({timeout:8000}); });
await page.screenshot({path:'/tmp/s1-people.png'});
await step('add a person', async()=>{
  await page.getByText('+ Add',{exact:true}).click(); await page.waitForTimeout(400); await page.screenshot({path:'/tmp/s1b-edit.png'});
  await page.getByLabel('First name').fill('Ada');
  await page.getByText('Save',{exact:true}).first().click();
  await page.getByText('Ada').first().waitFor({timeout:5000});
});
await page.screenshot({path:'/tmp/s2-person.png'});
await step('persists after reload (synced)', async()=>{ await page.waitForTimeout(2500); await page.reload(); await page.getByText('Ada').first().waitFor({timeout:8000}); });
for (const t of ['Study','Groups','More']) await step('tab '+t, async()=>{ await page.getByRole('button',{name:new RegExp(t)}).first().click(); await page.waitForTimeout(300); await page.screenshot({path:`/tmp/s-${t}.png`}); });
await step('appearance: header buttons cycle mode; palette sheet picks style; saved per device', async()=>{
  const attr=(n)=>page.evaluate((n)=>document.documentElement.getAttribute(n),n);
  await page.getByRole('button',{name:/^Appearance:/}).click();   // auto -> light
  if (await attr('data-theme')!=='light') throw new Error('expected light, got '+await attr('data-theme'));
  await page.getByRole('button',{name:/^Appearance:/}).click();   // light -> dark
  if (await attr('data-theme')!=='dark') throw new Error('dark not applied');
  await page.screenshot({path:'/tmp/s-theme-dark.png'});
  await page.getByRole('button',{name:/^Appearance:/}).click();   // dark -> auto
  if (await attr('data-theme')!=='auto') throw new Error('auto not applied');
  await page.getByRole('button',{name:/^Appearance:/}).click();   // -> light
  for (const [lbl,key] of [['Warm paper','paper'],['Terracotta','terra'],['Espresso light','espresso']]) {
    await page.getByRole('button',{name:'Choose a color style'}).click();
    await page.getByRole('button',{name:lbl}).click();
    if (await attr('data-preset')!==key) throw new Error('preset '+key+' not applied');
    await page.screenshot({path:'/tmp/s-theme-'+key+'.png'});
    await page.getByRole('button',{name:'Close'}).click();
  }
  await page.getByRole('button',{name:/^Appearance:/}).click();   // light -> dark
  await page.reload(); await page.waitForTimeout(500);
  if (await attr('data-theme')!=='dark') throw new Error('theme not remembered after reload');
  await page.getByRole('button',{name:/^Appearance:/}).click();   // dark -> auto
});
await step('map: address becomes a pin; near-here lists distance', async()=>{
  await page.getByRole('button',{name:/People/}).first().click();
  await page.getByText('Ada').first().click();
  await page.getByText('Edit',{exact:true}).first().click();
  await page.getByLabel('Address').fill('1 Fictional Way, Van Nuys, CA 91401');
  await page.getByText('Save',{exact:true}).first().click();
  await page.getByText('Home',{exact:true}).first().waitFor({timeout:5000});
  await page.getByRole('button',{name:/Map/}).first().click();
  await page.locator('.map-pin').first().waitFor({timeout:8000});
  if (!censusSeen.length) throw new Error('geocoder not asked');
  if (!tileHits) throw new Error('no tiles requested');
  if (!/^http/.test(tileRef)) throw new Error('tile request had no Referer: ' + tileRef);
  await page.getByPlaceholder(/Or an address/).fill('2 Other St, Burbank, CA');
  await page.getByText('Go',{exact:true}).click();
  await page.locator('.rows .badge').first().waitFor({timeout:5000});
  await page.locator('.map-pin').first().click();
  await page.locator('.map-sel').waitFor({timeout:3000});
  await page.screenshot({path:'/tmp/s-map.png'});
});
await step('study: setup screen, then a flipping card', async()=>{
  await page.evaluate(() => {
    const k = 'rolo_people', m = JSON.parse(localStorage.getItem(k) || '{}');
    m.p_study1 = { id: 'p_study1', createdAt: new Date().toISOString(), name: { first: 'Cardy', last: 'Fictional', full: 'Cardy Fictional' }, headline: 'Fictional baker', photos: [{ id: 'ph_fake1', isPrimary: true, addedAt: new Date().toISOString() }], howMet: { how: 'At a test', where: 'Nowhere' }, groupIds: [] };
    localStorage.setItem(k, JSON.stringify(m));
  });
  await page.reload(); await page.getByRole('button',{name:/Study/}).first().waitFor({timeout:8000});
  await page.getByRole('button',{name:/Study/}).first().click();
  await page.getByText('1. Who').waitFor({timeout:5000});
  await page.screenshot({path:'/tmp/s-study-setup.png'});
  await page.getByRole('button',{name:/^Begin study session/}).click();
  await page.getByTestId('flashcard').waitFor({timeout:3000});
  if (!(await page.getByRole('button',{name:'Easy'}).isDisabled())) throw new Error('rating should be off until flipped');
  await page.screenshot({path:'/tmp/s-study-front.png'});
  await page.getByTestId('flashcard').click(); await page.waitForTimeout(700);
  if (await page.getByRole('button',{name:'Easy'}).isDisabled()) throw new Error('rating should be on after flip');
  await page.screenshot({path:'/tmp/s-study-back.png'});
  await page.getByRole('button',{name:'Easy'}).click();
  await page.getByTestId('flashcard').waitFor({timeout:3000}).catch(()=>{});
});
await step('profile: before-you-see-them section and Study button', async()=>{
  await page.evaluate(() => {
    const k = 'rolo_people', m = JSON.parse(localStorage.getItem(k) || '{}');
    m.p_study1.workingOn = [{ id: 'w1', text: 'A fictional showcase' }]; localStorage.setItem(k, JSON.stringify(m));
  });
  await page.reload();
  await page.getByRole('button',{name:/People/}).first().click(); await page.getByRole('button',{name:/People/}).first().click();
  await page.getByText('Cardy').first().click();
  await page.getByText('Before you see them',{exact:true}).first().waitFor({timeout:5000});
  await page.getByText('A fictional showcase').first().waitFor({timeout:3000});
  await page.screenshot({path:'/tmp/s-brief.png'});
  await page.getByRole('button',{name:'Study',exact:true}).first().click();
  await page.getByTestId('flashcard').waitFor({timeout:4000});
  await page.getByText('End',{exact:true}).first().click();
  await page.getByText('Before you see them',{exact:true}).first().waitFor({timeout:3000});   // End returns to the profile
});
await step('study setup: choose specific people', async()=>{
  await page.getByRole('button',{name:/Study/}).last().click();
  await page.getByText('Choose people…').waitFor({timeout:4000});
  await page.getByText('Choose people…').click();
  await page.getByLabel('Cardy Fictional').check().catch(async()=>{ await page.getByText('Cardy Fictional').first().click(); });
  await page.getByRole('button',{name:/^Done/}).click();
  await page.getByText(/1 chosen/).waitFor({timeout:3000});
  await page.screenshot({path:'/tmp/s-choose.png'});
  await page.getByRole('button',{name:/^Begin study session/}).click();
  await page.getByTestId('flashcard').waitFor({timeout:3000});
  await page.getByText('End',{exact:true}).first().click();
});
await step('import review: edit a headline, then save', async()=>{
  await page.getByRole('button',{name:/More/}).first().click();
  await page.getByText(/^Import people/).first().click();
  await page.locator('textarea').first().fill(JSON.stringify({"schema": "relationship-app-import", "version": 1, "sourceLabel": "Test import (fictional)", "people": [{"ref": "tmp-1", "action": "create", "match": {"names": ["Test Person One"]}, "fields": {"name": {"first": "Test", "last": "Person One"}, "headline": "Fictional person for tests", "interests": ["chess"]}, "source": {"note": "test"}}, {"ref": "tmp-2", "action": "create", "match": {"names": ["Sample Two"]}, "fields": {"name": {"first": "Sample", "last": "Two"}, "headline": "Another fictional person"}, "source": {"note": "test"}}], "skipped": [{"name": "Nobody", "reason": "fictional"}]}));
  await page.getByRole('button',{name:'Review',exact:true}).last().click();
  await page.getByText('Edit',{exact:true}).first().click();
  await page.getByLabel('Headline').fill('Edited headline XYZ');
  await page.getByText('Close',{exact:true}).first().click();
  await page.getByText('Edited headline XYZ').first().waitFor({timeout:3000});
  await page.screenshot({path:'/tmp/s-import.png'});
  await page.getByRole('button',{name:/^Save \d+/}).click();
  await page.getByRole('button',{name:/People/}).first().click();
  await page.getByRole('button',{name:/People/}).first().click();   // second tap returns to the list
  await page.getByText('Sample').first().waitFor({timeout:5000});
});
await step('assistant proposal appears, can be reviewed and approved', async()=>{
  const W=(m,u,b,h={})=>worker.fetch(new Request('https://api.test'+u,{method:m,headers:{Origin:ORIGIN,'Content-Type':'application/json',...h},body:b?JSON.stringify(b):undefined}),env).then(r=>r.json());
  const k=await W('POST','/api/assistant-keys',{label:'Claude'},{Authorization:'Bearer '+ex.session_token});
  const r=await W('POST','/mcp/'+k.key,{jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'propose_changes',arguments:{import:{schema:'relationship-app-import',version:1,sourceLabel:'From assistant (fictional)',people:[{ref:'tmp-1',action:'create',fields:{name:{first:'Proposed',last:'Pat'},headline:'Sent by an assistant'},source:{note:'t'}}]}}}});
  if(r.result.isError) throw new Error('propose failed');
  await page.reload();
  await page.getByRole('button',{name:/More/}).first().click();
  await page.getByText(/Import people \(1 waiting\)/).click();
  await page.getByText('Waiting for your approval').waitFor({timeout:8000});
  await page.screenshot({path:'/tmp/s-waiting.png'});
  await page.getByRole('button',{name:'Review',exact:true}).first().click();
  await page.getByText('Sent by an assistant').first().waitFor({timeout:3000});
  await page.getByRole('button',{name:/^Save \d+/}).click();
  await page.getByRole('button',{name:/People/}).first().click();
  await page.getByText('Proposed').first().waitFor({timeout:5000});
});
await step('assistant proposal with a photo: preview on the review card, saved as the main photo, bytes stored', async()=>{
  const W=(m,u,b,h={})=>worker.fetch(new Request('https://api.test'+u,{method:m,headers:{Origin:ORIGIN,'Content-Type':'application/json',...h},body:b?JSON.stringify(b):undefined}),env).then(r=>r.json());
  const k=await W('POST','/api/assistant-keys',{label:'Claude photo'},{Authorization:'Bearer '+ex.session_token});
  const before=env.PHOTOS.m.size;
  const r=await W('POST','/mcp/'+k.key,{jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'propose_changes',arguments:{import:{schema:'relationship-app-import',version:1,sourceLabel:'Photo from assistant (fictional)',people:[{ref:'tmp-1',action:'create',fields:{name:{first:'Photoed',last:'Pat'},headline:'Has a photo from an assistant',photo:{data:PNG.toString('base64'),caption:'Test photo'}},source:{note:'t'}}]}}}});
  if(r.result.isError) throw new Error('propose failed: '+JSON.stringify(r.result));
  await page.reload();
  await page.getByRole('button',{name:/More/}).first().click();
  await page.getByText(/Import people \(1 waiting\)/).click();
  await page.getByRole('button',{name:'Review',exact:true}).first().click();
  await page.locator('.crop img').waitFor({timeout:4000});
  await page.getByText('Add this photo').waitFor({timeout:2000});
  await page.screenshot({path:'/tmp/s-import-photo.png'});
  await page.getByRole('button',{name:/^Save \d+/}).click();
  for(let i=0;i<40 && env.PHOTOS.m.size < before+2;i++) await page.waitForTimeout(150);   // full + thumb uploaded through the normal photo queue
  if(env.PHOTOS.m.size !== before+2) throw new Error('photo bytes were not stored (R2 objects: '+(env.PHOTOS.m.size-before)+')');
  await page.getByRole('button',{name:/People/}).first().click();
  await page.getByText('Photoed').first().click();
  await page.locator('img').first().waitFor({timeout:4000});
  await page.screenshot({path:'/tmp/s-photo-profile.png'});
});
await step('photo by web address: waits in the inbox, shows its site, can be cropped, saved square', async()=>{
  // a noisy 900x1200 picture, so it is too big to ride inside the proposal
  const big = Buffer.from(await page.evaluate(()=>{const c=document.createElement('canvas');c.width=900;c.height=1200;const x=c.getContext('2d');for(let i=0;i<900;i+=3)for(let j=0;j<1200;j+=3){x.fillStyle=`hsl(${Math.random()*360},60%,50%)`;x.fillRect(i,j,3,3);}return c.toDataURL('image/jpeg',0.9).split(',')[1];}),'base64');
  const prev=globalThis.fetch; globalThis.fetch=async(i,n)=>String(i)==='https://pictures.example.com/pat.jpg'?new Response(big):prev(i,n);
  const W=async(m,p,b,h={})=>(await worker.fetch(new Request('https://api.test'+p,{method:m,headers:{Origin:ORIGIN,'Content-Type':'application/json',...h},body:JSON.stringify(b)}),env)).json();
  const k=await W('POST','/api/assistant-keys',{label:'Link photo'},{Authorization:'Bearer '+ex.session_token});
  const r=await W('POST','/mcp/'+k.key,{jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'propose_changes',arguments:{import:{schema:'relationship-app-import',version:1,sourceLabel:'Linked photo (fictional)',people:[{ref:'tmp-1',action:'create',fields:{name:{first:'Linked',last:'Lee'},headline:'Photo by link',photo:{url:'https://pictures.example.com/pat.jpg'}}}]}}}});
  globalThis.fetch=prev; if(r.result.isError) throw new Error(JSON.stringify(r.result));
  await page.reload(); await page.getByRole('button',{name:/More/}).first().click(); await page.getByText('Import people').first().click();
  await page.getByRole('button',{name:'Review'}).first().click();
  await page.getByText('From pictures.example.com').waitFor({timeout:5000});
  await page.locator('.crop-frame').waitFor({timeout:4000});
  const before=await page.locator('.crop-frame').getAttribute('style');
  await page.locator('.crop input[type=range]').fill('2'); await page.locator('.crop-box').click({position:{x:40,y:40}});
  if(await page.locator('.crop-frame').getAttribute('style')===before) throw new Error('crop did not move');
  await page.screenshot({path:'/tmp/s-crop.png'});
  const had=new Set(env.PHOTOS.m.keys());
  await page.getByRole('button',{name:/^Save/}).last().click();
  for(let i=0;i<40 && [...env.PHOTOS.m.keys()].filter(k=>k.startsWith('u/')&&!had.has(k)).length<2;i++) await page.waitForTimeout(150);
  const full=[...env.PHOTOS.m.keys()].find(k=>k.startsWith('u/')&&!had.has(k)&&!k.endsWith('-t.jpg'));
  const dim=await page.evaluate(async(b)=>{const i=new Image();i.src='data:image/jpeg;base64,'+b;await i.decode();return[i.naturalWidth,i.naturalHeight];},Buffer.from(env.PHOTOS.m.get(full)).toString('base64'));
  if(dim[0]!==450||dim[1]!==450) throw new Error('expected a 450px square, got '+dim);
});
await step('import review: Skip a person, Save turns into Discard, discarding removes the proposal', async()=>{
  const W=(m,u,b,h={})=>worker.fetch(new Request('https://api.test'+u,{method:m,headers:{Origin:ORIGIN,'Content-Type':'application/json',...h},body:b?JSON.stringify(b):undefined}),env).then(r=>r.json());
  const k=await W('POST','/api/assistant-keys',{label:'Claude discard'},{Authorization:'Bearer '+ex.session_token});
  const r=await W('POST','/mcp/'+k.key,{jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'propose_changes',arguments:{import:{schema:'relationship-app-import',version:1,sourceLabel:'To be discarded (fictional)',people:[{ref:'tmp-1',action:'create',match:{names:['Discard Dana']},fields:{name:{first:'Discard',last:'Dana'}}}]}}}});
  if(r.result.isError) throw new Error('propose failed: '+JSON.stringify(r.result));
  await page.reload();
  await page.getByRole('button',{name:/More/}).first().click();
  await page.getByText(/Import people \(1 waiting\)/).click();
  await page.getByRole('button',{name:'Review',exact:true}).first().click();
  await page.getByRole('button',{name:'Skip',exact:true}).click();
  await page.getByText('Include again').waitFor({timeout:2000});
  page.once('dialog',d=>d.accept());
  await page.getByRole('button',{name:'Discard this proposal'}).click();
  await page.getByText('Waiting for your approval').waitFor({state:'detached',timeout:3000});
});
await step('assistant key screen: make and list a key', async()=>{
  await page.getByRole('button',{name:/More/}).first().click();
  await page.getByRole('button',{name:/More/}).first().click();   // second tap returns to the tab's first screen
  await page.getByText('Make a key').click();
  await page.getByText('Your connector address').waitFor({timeout:4000});
  await page.screenshot({path:'/tmp/s-key.png'});
});
console.log(errors.length? 'ERRORS:\n'+[...new Set(errors)].join('\n') : 'no page errors');
await browser.close(); srv.close();

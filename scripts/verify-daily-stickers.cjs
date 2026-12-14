'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),assert=require('node:assert/strict'),crypto=require('node:crypto'),Module=require('node:module');
const root=path.resolve(__dirname,'..'),old=Module._load;
Module._load=function(id,parent,...args){if(parent?.filename.replace(/\\/g,'/').endsWith('/qq/daily-stickers.js')){if(id==='./vision')return{};if(id==='../ai/mcp')return{mcpManager:{toToolDefs:()=>[]}};}return old.call(this,id,parent,...args)};
const {DailyStickerCollector,stickerDay}=require(root+'/dist/main/main/qq/daily-stickers.js');Module._load=old;
const fixture=fs.mkdtempSync(path.join(os.tmpdir(),'furina-daily-stickers-'));
let now=Date.parse('2026-11-10T15:40:00Z'),adds=0,queries=0,judged=0,remembered=0,online=true,remote=[],fail=false,reject=false;
const image=url=>'data:image/png;base64,'+Buffer.from('PNG_TEST_ONLY_'+url).toString('base64');
const hash=url=>crypto.createHash('md5').update(Buffer.from('PNG_TEST_ONLY_'+url)).digest('hex');
const options=dir=>({directory:path.join(fixture,dir),enabled:true,now:()=>now,canRun:()=>online,
 loadImage:async url=>image(url),judge:async()=>{judged++;return{safeSticker:!reject,favorite:!reject,description:'喜欢的猫猫表情',tags:['开心']}},
 remember:async()=>{remembered++},call:async(action,params)=>{if(action==='fetch_custom_face_detail'){queries++;return remote.map(md5=>({md5}))}adds++;const md5=path.basename(params.file).split('.')[0];if(fail)throw Error('MUTATION_TIMEOUT');remote.push(md5);return{result:0}}});
const message=(url,sticker=true)=>({isSelf:false,media:[{id:'a',kind:'image',isSticker:sticker,url}]});
(async()=>{
 assert.equal(stickerDay(Date.parse('2026-11-10T16:00:00Z')),'2026-11-11');
 const c=new DailyStickerCollector(options('normal'));await c.tick();assert.equal(queries,0);
 c.observe(message('photo',false));await c.tick();assert.equal(queries,0);
 now+=61000;c.observe(message('cat-1'));await c.tick();assert.equal(c.status().completed,1);assert.equal(adds,1);
 now+=300001;c.observe(message('cat-1'));await c.tick();assert.equal(adds,1);assert.equal(judged,1);
 c.observe(message('cat-2'));await c.tick();assert.equal(c.status().completed,2);assert.equal(adds,2);assert.equal(remembered,2);
 const reloaded=new DailyStickerCollector(options('normal'));assert.equal(reloaded.status().completed,2);c.stop();
 reloaded.observe(message('cat-3'));now+=300001;await reloaded.tick();assert.equal(adds,2);
 now=Date.parse('2026-11-11T00:00:00+08:00');assert.equal(reloaded.status().completed,0);
 reloaded.observe(message('cat-3'));await reloaded.tick();assert.equal(reloaded.status().completed,1);assert.equal(adds,3);
 now+=300001;reject=true;reloaded.observe(message('screenshot'));await reloaded.tick();assert.equal(adds,3);assert.equal(reloaded.status().completed,1);reject=false;
 const count=adds;online=false;now+=300001;reloaded.observe(message('offline'));await reloaded.tick();assert.equal(adds,count);online=true;
 const ordinary=new DailyStickerCollector(options('ordinary'));ordinary.recordConfirmed('qqfav_'+hash('ordinary1'));ordinary.recordConfirmed('qqfav_'+hash('ordinary1'));assert.equal(ordinary.status().completed,1);ordinary.recordConfirmed('qqfav_'+hash('ordinary2'));ordinary.observe(message('not-needed'));await ordinary.tick();assert.equal(adds,count);
 // Unknown mutation must not be counted or retried. A restart only reconciles read-only.
 fail=true;const u=new DailyStickerCollector(options('unknown'));u.observe(message('ambiguous'));await u.tick();assert.equal(u.status().completed,0);const afterUnknown=adds;
 const saved=JSON.parse(fs.readFileSync(path.join(fixture,'unknown/daily-stickers/state.json')));assert.equal(saved.candidates[0].status,'uncertain');assert(!JSON.stringify(saved).includes('ambiguous'));
 const restarted=new DailyStickerCollector(options('unknown'));now+=300001;await restarted.tick();assert.equal(adds,afterUnknown);assert.equal(restarted.status().completed,0);
 // A late confirmation counts for the original attempt's day, not the new day.
 remote.push(hash('ambiguous'));now+=86400000;fail=false;await restarted.tick();assert.equal(adds,afterUnknown);assert.equal(restarted.status().completed,0);
 const progress=JSON.parse(fs.readFileSync(path.join(fixture,'unknown/daily-stickers/state.json')));assert(Object.values(progress.days).some(d=>d.ids.includes(hash('ambiguous'))));
 // Explicit failure allows another candidate instead of blocking forever.
 const failOptions=options('rejected');failOptions.call=async action=>action==='fetch_custom_face_detail'?[]:{result:1};
 const explicitFail=new DailyStickerCollector(failOptions);explicitFail.observe(message('not-saved'));await explicitFail.tick();assert.equal(explicitFail.status().completed,0);assert.equal(explicitFail.status().candidates,0);
 for(const x of [reloaded,ordinary,u,restarted,explicitFail])x.stop();
 console.log('PASS: two/day, Beijing midnight, persisted restart quota, duplicates, real-sticker filtering, visual preference rejection, ordinary collection credit, offline pause, unknown mutation no-resubmit, previous-day reconciliation, explicit failure. Real QQ mutations: 0.');
})().catch(e=>{console.error(e);process.exitCode=1}).finally(()=>{const resolved=path.resolve(fixture);assert.equal(path.dirname(resolved),path.resolve(os.tmpdir()));assert(path.basename(resolved).startsWith('furina-daily-stickers-'));fs.rmSync(resolved,{recursive:true})});

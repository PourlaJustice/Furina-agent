'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),http=require('node:http'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'..');
const { chromium }=require('playwright');
const { ControlService }=require(root+'/dist/main/main/control-service.js');
const fixture=fs.mkdtempSync(path.join(os.tmpdir(),'furina-control-ui-')),user=path.join(fixture,'user');fs.mkdirSync(user,{recursive:true});
function write(name,data){const f=path.join(fixture,name);fs.mkdirSync(path.dirname(f),{recursive:true});fs.writeFileSync(f,JSON.stringify(data));}
write('qq-bot.json',{enabled:true,mode:'agent',wsUrl:'ws://127.0.0.1:3001/',token:'TEST_QQ_SECRET',allowedGroups:['234567893','234567894','234567895','123456780','234567897','234567896'],
 conversation:{version:2,allowUnmentioned:true,participationScoreThreshold:.8,proactiveCooldownSeconds:120,proactiveMaxPerFiveMinutes:2,peakHoursMentionOnly:{enabled:true,windows:[{start:'09:00',end:'12:00'},{start:'14:00',end:'18:00'}]},memberMemory:{enabled:true}},
 media:{stickers:{enabled:true,autoCollect:true},voice:{enabled:true,mode:'auto'}}});
write('mcp-servers.json',{servers:['qwen-vision','qweather','netease-music','filesystem','sqlite','playwright'].map(name=>({name,enabled:true,transport:'stdio',env:name==='qwen-vision'?{QWEN_MODEL:'qwen3.8-flash',DASHSCOPE_API_KEY:'TEST_VISION_SECRET'}:{}}))});
write('qq-imagegen.json',{enabled:true,model:'qwen-image-2.0'});write('qq-network.json',{enabled:true,amapApiKey:'TEST_MAP_SECRET'});
write('user/chat-config.json',{model:'deepseek-flash',baseUrl:'https://api.deepseek.com',apiKey:'TEST_CHAT_SECRET'});
write('user/tts-config.json',{enabled:true,model:'speech-2.8-hd',voiceId:'furina',apiKey:'TEST_TTS_SECRET'});
write('user/tasks.json',{todos:[{id:'todo-1',text:'准备周末讨论资料',done:false}],reminders:[]});
write('user/qq-bot/runtime.json',{pid:process.pid,updatedAt:Date.now(),connected:true,wsConnected:true});
fs.mkdirSync(path.join(fixture,'knowledge-qq'));fs.writeFileSync(path.join(fixture,'knowledge-qq','群使用说明.md'),'这是用于界面验证的公开资料。');fs.writeFileSync(path.join(fixture,'qq-persona.md'),'你是群聊中的芙宁娜，自信活泼、温柔自然。');
let running=true;
const service=new ControlService(fixture,user,{qqRunning:()=>running,startQQ:()=>running=true,stopQQ:()=>running=false,
 mcpStatus:()=>({servers:['qwen-vision','qweather','netease-music','filesystem','sqlite','playwright'],tools:74}),reloadMcp:async()=>{},knowledgeStatus:()=>({files:[{name:'公开示例.md',chunkCount:60}],chunkCount:60,embedding:'本地嵌入就绪'}),taskAction:()=> '操作完成',openFolder:async()=>'',openQQGateway:async()=>{}});
const output=process.env.CONTROL_SCREENSHOT_DIR||path.join(root,'data/control-preview');fs.mkdirSync(output,{recursive:true});
const base=path.join(root,'dist/renderer');
const server=http.createServer((req,res)=>{const name=decodeURIComponent(new URL(req.url,'http://localhost').pathname);const f=path.resolve(base,'.'+name);if(!f.startsWith(base+path.sep)||!fs.existsSync(f)||!fs.statSync(f).isFile()){res.writeHead(404);res.end();return}res.setHeader('Content-Type',f.endsWith('.js')?'application/javascript':f.endsWith('.css')?'text/css':f.endsWith('.html')?'text/html':'application/octet-stream');res.end(fs.readFileSync(f));});
let browser;const errors=[];
(async()=>{
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 browser=await chromium.launch({headless:true,executablePath:path.join(root,'ms-playwright/chromium_headless_shell-1234/chrome-headless-shell-win64/chrome-headless-shell.exe')});
 const page=await browser.newPage({viewport:{width:1440,height:1020},deviceScaleFactor:1});
 page.on('pageerror',e=>errors.push(e.message));
 await page.exposeFunction('__controlState',()=>({ok:true,data:service.state()}));
 await page.exposeFunction('__controlAction',async(name,data)=>{try{return{ok:true,data:await service.action(name,data)}}catch(e){return{ok:false,error:e.message}}});
 await page.addInitScript(()=>{window.furinaControl={state:()=>window.__controlState(),action:(name,data)=>window.__controlAction(name,data)}});
 await page.goto(`http://127.0.0.1:${server.address().port}/control.html`);
 await page.getByRole('heading',{name:'控制台总览'}).waitFor();
 assert.equal(await page.locator('.feature').count(),9);assert.equal(await page.locator('input[type=password][value]:not([value=""])').count(),0);
 await page.screenshot({path:path.join(output,'control-overview.png'),fullPage:true});
 await page.locator('#feature-search').fill('生图');assert.equal(await page.locator('.feature:visible').count(),1);
 await page.locator('nav [data-page=qq]').click();
 await page.locator('[data-action=qq-stop]').click();await page.getByText('QQ Agent 已停止；SnowLuma登录状态保留。',{exact:true}).waitFor();assert.equal(service.state().qq.running,false);
 await page.locator('[data-action=qq-start]').click();await page.getByText('QQ Agent 已启动，正在连接；请观察连接状态。',{exact:true}).waitFor();assert.equal(service.state().qq.running,true);
 const groups=page.locator('[name=allowedGroups]');await groups.fill((await groups.inputValue())+'\n123456789');
 await page.locator('#qq-form button[type=submit]').click();await page.getByText('QQ配置已保存并重新加载。',{exact:true}).waitFor();assert(service.state().qq.allowedGroups.includes('123456789'));
 await page.screenshot({path:path.join(output,'control-qq.png'),fullPage:true});
 await page.locator('nav [data-page=models]').click();await page.locator('[name=provider]').selectOption('qwen');assert.equal(await page.locator('#chat-form [name=model]').inputValue(),'qwen3.8-flash');
 await page.locator('#chat-form button[type=submit]').click();await page.getByText('更换模型服务地址时，请填写新服务的Key，防止旧Key被发送给其他服务。',{exact:true}).waitFor();
 await page.locator('#chat-form [name=apiKey]').fill('TEST_NEW_MODEL_KEY');await page.locator('#chat-form button[type=submit]').click();await page.getByText('已保存并应用。',{exact:true}).waitFor();
 await page.locator('nav [data-page=tools]').click();assert.equal(await page.locator('[data-server]').count(),6);
 await page.locator('nav [data-page=media]').click();await page.locator('#image-form [name=enabled]').uncheck();await page.locator('#image-form button[type=submit]').click();await page.getByText('已保存并应用。',{exact:true}).waitFor();assert.equal(service.state().image.enabled,false);
 await page.locator('nav [data-page=persona]').click();await page.locator('[name=persona]').fill('测试人设：温柔地聊天。');await page.locator('#persona-form button[type=submit]').click();await page.getByText('已保存并应用。',{exact:true}).waitFor();assert.equal(service.state().persona,'测试人设：温柔地聊天。');
 await page.locator('nav [data-page=knowledge]').click();await page.locator('[data-file]').click();await page.locator('#knowledge-form textarea').fill('更新后的公开资料。');await page.locator('#knowledge-form button[type=submit]').click();await page.getByText('已保存并应用。',{exact:true}).waitFor();assert.equal(fs.readFileSync(path.join(fixture,'knowledge-qq/群使用说明.md'),'utf8'),'更新后的公开资料。');
 await page.locator('nav [data-page=tasks]').click();await page.getByRole('heading',{name:'添加待办'}).waitFor();
 await page.locator('nav [data-page=logs]').click();await page.getByRole('heading',{name:'连接诊断'}).waitFor();
 await page.setViewportSize({width:900,height:760});await page.locator('nav [data-page=qq]').click();
 assert(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth));
 await page.screenshot({path:path.join(output,'control-compact.png'),fullPage:true});
 assert.deepEqual(errors,[]);
 console.log('PASS: rendered navigation, nine feature cards, search, QQ start/stop and white-list save, provider/key isolation, image toggle, persona and public knowledge editing, tasks/logs pages, compact layout. Fixture data only; real QQ sends: 0. Screenshots: '+output);
})().catch(e=>{console.error(e);process.exitCode=1}).finally(async()=>{await browser?.close();await new Promise(resolve=>server.close(resolve));const resolved=path.resolve(fixture);assert.equal(path.dirname(resolved),path.resolve(os.tmpdir()));assert(path.basename(resolved).startsWith('furina-control-ui-'));fs.rmSync(resolved,{recursive:true});});

'use strict';
const fs = require('node:fs'), path = require('node:path'), os = require('node:os'), assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..');
const { ControlService } = require(root + '/dist/main/main/control-service.js');
const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'furina-control-'));
const dataDir = path.join(fixture, 'user'); fs.mkdirSync(dataDir);
const write = (name, data) => fs.writeFileSync(path.join(fixture, name), JSON.stringify(data));
let running = true, starts = 0, stops = 0, reloads = 0, failStart = false;
const q = { enabled:true,mode:'agent',wsUrl:'ws://127.0.0.1:3001/',token:'TEST_QQ_SECRET',allowedGroups:['123456'],conversation:{version:2},
  groupOverrides:{'123456':{allowUnmentioned:false}},customPreserved:'keep-me' };
write('qq-bot.json',q); write('qq-network.json',{enabled:true,tavilyApiKey:'TEST_SEARCH_SECRET',amapApiKey:'TEST_MAP_SECRET'});
write('qq-imagegen.json',{enabled:true,model:'qwen-image-2.0',apiKey:'TEST_IMAGE_SECRET'});
write('mcp-servers.json',{servers:[{name:'qwen-vision',enabled:true,command:'node',args:['do-not-change'],env:{QWEN_MODEL:'qwen3.8-flash',DASHSCOPE_API_KEY:'TEST_VISION_SECRET'}}]});
fs.writeFileSync(path.join(dataDir,'chat-config.json'),JSON.stringify({ model:'deepseek-flash',apiKey:'TEST_CHAT_SECRET' }));
fs.writeFileSync(path.join(dataDir,'tts-config.json'),JSON.stringify({enabled:true,voiceId:'test-voice',apiKey:'TEST_TTS_SECRET'}));
fs.mkdirSync(path.join(fixture,'knowledge-qq')); fs.writeFileSync(path.join(fixture,'knowledge-qq','public.md'),'public original');
fs.writeFileSync(path.join(fixture,'qq-persona.md'),'persona original');
const service = new ControlService(fixture,dataDir,{qqRunning:()=>running,startQQ:()=>{starts++;if(failStart){failStart=false;throw Error('TEST_FAILURE')}running=true},stopQQ:()=>{stops++;running=false},
  mcpStatus:()=>({servers:['qwen-vision'],tools:3}),reloadMcp:async()=>{reloads++},knowledgeStatus:()=>({files:[],chunkCount:0}),taskAction:()=> 'task accepted',openFolder:async()=>''});
const act = (name,values,revision) => service.action(name,{values,revision});
function qqValues(s){const {enabled,mode,wsUrl,allowedGroups,allowUnmentioned,participationScoreThreshold,proactiveCooldownSeconds,proactiveMaxPerFiveMinutes,peakOnly,memoryEnabled,stickersEnabled,autoCollect,voiceEnabled,voiceMode}=s.qq;return {enabled,mode,wsUrl,allowedGroups,allowUnmentioned,participationScoreThreshold,proactiveCooldownSeconds,proactiveMaxPerFiveMinutes,peakOnly,memoryEnabled,stickersEnabled,autoCollect,voiceEnabled,voiceMode};}
(async()=>{
  const s=service.state(); const json=JSON.stringify(s); assert(!json.includes('TEST_')); assert(!s.qq.connected);
  const form=qqValues(s); form.allowedGroups.push('987654'); form.allowUnmentioned=true;
  await act('qq-save',form,s.revisions['qq-bot.json']);
  const saved=JSON.parse(fs.readFileSync(path.join(fixture,'qq-bot.json'))); assert.equal(saved.token,q.token); assert.equal(saved.customPreserved,'keep-me'); assert.deepEqual(saved.groupOverrides,q.groupOverrides); assert.equal(starts,1);assert.equal(stops,1);
  await assert.rejects(act('qq-save',form,s.revisions['qq-bot.json']),/其他窗口/);
  await assert.rejects(service.action('image-save',{values:{},evil:true}));
  await act('qq-stop'); assert(!service.state().qq.running); await act('qq-start'); assert(service.state().qq.running);
  const before=fs.readFileSync(path.join(fixture,'qq-bot.json'),'utf8'); failStart=true;
  const fresh=service.state(); const changed=qqValues(fresh);changed.mode='echo';
  await assert.rejects(act('qq-save',changed,fresh.revisions['qq-bot.json']),/恢复/); assert.equal(fs.readFileSync(path.join(fixture,'qq-bot.json'),'utf8'),before);
  const model={provider:'qwen',model:'qwen3.8-flash',baseUrl:'https://dashscope.aliyuncs.com/compatible-mode/v1'};
  await assert.rejects(act('chat-save',model,service.state().revisions.chat),/新服务/);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dataDir,'chat-config.json'))).apiKey,'TEST_CHAT_SECRET');
  await act('chat-save',{...model,apiKey:'TEST_NEW_KEY'},service.state().revisions.chat);
  assert(!JSON.stringify(service.state()).includes('TEST_NEW_KEY'));
  const m=service.state(); await act('mcp-save',{name:'qwen-vision',enabled:false},m.revisions['mcp-servers.json']); assert.equal(reloads,1);
  const server=JSON.parse(fs.readFileSync(path.join(fixture,'mcp-servers.json'))).servers[0]; assert.equal(server.env.DASHSCOPE_API_KEY,'TEST_VISION_SECRET');assert.deepEqual(server.args,['do-not-change']);
  await assert.rejects(act('mcp-save',{name:'qwen-vision',enabled:true,command:'arbitrary'},service.state().revisions['mcp-servers.json']));
  await assert.rejects(act('knowledge-read',{name:'../qq-bot.json'}));
  const doc=await act('knowledge-read',{name:'public.md'}); await act('knowledge-save',{name:'public.md',content:'updated public'},doc.revision);assert.equal(fs.readFileSync(path.join(fixture,'knowledge-qq/public.md'),'utf8'),'updated public');
  await assert.rejects(act('knowledge-save',{name:'public.md',content:'overwrite stale'},doc.revision),/其他窗口/);
  assert.equal((await act('task-add',{text:'test'})).message,'task accepted');
  await assert.rejects(act('arbitrary-shell',{command:'no'}));
  // Main-process IPC must reject another renderer and any subframe.
  const Module = require('node:module'), oldLoad = Module._load; const handlers = {}; let win;
  class FakeWindow { constructor(){win=this;this.webContents={mainFrame:{},setWindowOpenHandler(){},on(){}}}isDestroyed(){return false}on(){}loadFile(){}loadURL(){} }
  Module._load=function(id,parent,...args){
    if(id==='electron')return{app:{getAppPath:()=>fixture,getPath:()=>dataDir},BrowserWindow:FakeWindow,ipcMain:{handle:(name,fn)=>handlers[name]=fn},shell:{openPath:async()=>'',openExternal:async()=>{}}};
    if(parent?.filename.replace(/\\/g,'/').endsWith('/main/control-center.js')){
      if(id==='./qq')return{isQQBotRunning:()=>running,startQQBot:()=>{},stopQQBot:()=>{}};
      if(id==='./ai/mcp')return{mcpManager:{status:()=>({servers:[],tools:0}),reload:async()=>{}}};
      if(id==='./rag')return{getKnowledgeStatus:()=>({files:[],chunkCount:0})};
      if(id==='./tasks')return{};
    }
    return oldLoad.call(this,id,parent,...args);
  };
  try{
    const control=require(root+'/dist/main/main/control-center.js');control.registerControlCenter(root+'/dist');control.openControlCenter();
    const event={sender:win.webContents,senderFrame:win.webContents.mainFrame};
    assert(handlers['control:state'](event).ok);
    assert.throws(()=>handlers['control:state']({sender:{},senderFrame:{}}),/权限/);
    assert.throws(()=>handlers['control:state']({sender:win.webContents,senderFrame:{}}),/权限/);
    await assert.rejects(handlers['control:action']({sender:{},senderFrame:{}},'qq-stop',{}),/权限/);
  }finally{Module._load=oldLoad;}
  console.log('PASS: secret redaction, strict actions, revision conflicts, QQ reload/rollback, default merging, provider-key isolation, MCP preservation, public-file boundary, stale-file protection, busy recovery. No real services modified.');
})().catch(e=>{console.error(e);process.exitCode=1}).finally(()=>{
  // Remove only this individually created fixture tree; resolve and verify its boundary first.
  const resolved=path.resolve(fixture), parent=path.resolve(os.tmpdir());
  assert.equal(path.dirname(resolved),parent); assert(path.basename(resolved).startsWith('furina-control-'));fs.rmSync(resolved,{recursive:true});
});

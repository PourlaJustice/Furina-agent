'use strict';
const assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const Module = require('node:module'), { EventEmitter } = require('node:events');
const root = path.resolve(__dirname, '..');
const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'furina-imagegen-test-'));
const oldLoad = Module._load, oldFetch = global.fetch;
let status = 200, calls = 0, httpsCalls = 0, posted, privateIP = false, failImage = false;
fs.writeFileSync(path.join(fixture, 'qq-imagegen.json'), JSON.stringify({ apiKey: 'TEST_ONLY' }));
Module._load = function(id, parent, ...args) {
  if (id === 'electron') return { app: { getAppPath: () => fixture } };
  if (id === 'node:dns/promises') return { lookup: async () => [{ address: privateIP ? '127.0.0.1' : '8.8.8.8', family: 4 }] };
  if (id === 'node:https') return { request: (url, options, callback) => {
    httpsCalls++; const req = new EventEmitter(); req.setTimeout = () => {};
    req.end = () => { const res = new EventEmitter(); res.statusCode = 200; res.headers = { 'content-type': 'image/png' }; res.destroy = () => {};
      callback(res); queueMicrotask(() => { res.emit('data', failImage ? Buffer.from('<html>not an image</html>') : Buffer.from([137,80,78,71,13,10,26,10,0,0,0,0])); res.emit('end'); }); };
    return req;
  } };
  if (parent?.filename.replace(/\\/g, '/').endsWith('/qq/media.js')) {
    if (id === './singing') return {};
    if (id === '../tts') return {};
    if (id === './song-audio') return {};
  }
  if (parent?.filename.replace(/\\/g, '/').endsWith('/qq/social-agent.js') && id === './tool-bridge')
    return { buildQQV2Tools: async () => { throw Error('NORMAL_CHAT_PIPELINE'); } };
  return oldLoad.call(this, id, parent, ...args);
};
global.fetch = async (url, options) => {
  calls++; posted = JSON.parse(options.body);
  assert.equal(options.redirect, 'error'); assert.equal(options.headers.Authorization, 'Bearer TEST_ONLY');
  assert(url.startsWith('https://dashscope.aliyuncs.com/'));
  return new Response(JSON.stringify({ output: { choices: [{ message: { content: [{ image: 'https://result.oss-cn-shanghai.aliyuncs.com/test.png' }] } }] } }), { status });
};
(async () => {
  const gen = require(root + '/dist/main/main/qq/image-generation.js');
  for (const text of ['帮我画一张蓝帽小猫', '请生成一张图片：海边落日', '画一幅水彩风景', '生图：猫咪', '生成一张猫咪的图片']) assert(gen.imagePrompt(text), text);
  for (const text of ['不要画图', '解释一下生图API', '今天吃什么', '画图功能怎么用', '画家是谁', '画饼充饥是什么意思']) assert.equal(gen.imagePrompt(text), undefined, text);
  assert.equal(gen.imagePrompt('画图'), '');
  const signal = AbortSignal.timeout(5000);
  const first = await gen.imageReply('帮我画一张小猫', 'group-a', 'member-a', signal);
  assert(first.generatedImage); assert.equal(posted.parameters.n, 1); assert.equal(posted.input.messages.length, 1);
  assert.equal(posted.input.messages[0].content[0].text, '小猫'); assert.equal(posted.parameters.watermark, true);
  const count = calls; const limited = await gen.imageReply('画一张猫', 'group-a', 'member-a', signal);
  assert(!limited.generatedImage); assert.equal(calls, count);
  status = 401;
  const failed = await gen.imageReply('画一张猫', 'group-b', 'member-b', signal);
  assert(!failed.generatedImage); assert(failed.text.includes('鉴权')); status = 200;
  const blank = await gen.imageReply('画图', 'group-c', 'member-c', signal); assert(!blank.generatedImage);
  await assert.rejects(gen.downloadGeneratedImage('https://localhost/test.png', signal));
  const before = httpsCalls; privateIP = true;
  await assert.rejects(gen.downloadGeneratedImage('https://a.oss-cn-shanghai.aliyuncs.com/test.png', signal));
  assert.equal(httpsCalls, before); privateIP = false; failImage = true;
  await assert.rejects(gen.downloadGeneratedImage('https://a.oss-cn-shanghai.aliyuncs.com/test.png', signal)); failImage = false;
  const { QQMedia } = require(root + '/dist/main/main/qq/media.js');
  const media = new QQMedia({ media: { stickers: { enabled: false, directory: 'stickers', source: 'local' } } });
  const parts = await media.prepare('group-a', { action: 'reply', text: first.text, voice: false, generatedImage: first.generatedImage }, '画猫', 'off', signal);
  assert.equal(parts[0][0].type, 'image'); assert(parts[0][0].data.file.startsWith('base64://')); assert.equal(parts[0][1].type, 'text');
  const { answerSocial } = require(root + '/dist/main/main/qq/social-agent.js');
  const context = { groupId: 'route-test', requesterQQ: 'member', sourceMessageId: 'msg', trigger: 'mention', signal,
    messages: [{ groupId: 'route-test', userId: 'member', messageId: 'msg', text: '帮我画一张蓝帽小猫' }] };
  const routed = await answerSocial({ mode: 'agent' }, context, {}, '');
  assert(routed.generatedImage); assert.equal(routed.voice, false);
  const billableBefore = calls;
  await assert.rejects(answerSocial({ mode: 'agent' }, { ...context, trigger: 'proactive' }, {}, ''), /NORMAL_CHAT_PIPELINE/);
  assert.equal(calls, billableBefore);
  console.log('PASS: prompt detection, no chat-history leakage, one image per call, cooldown, auth failure, private-host rejection, invalid image rejection, actual QQ image segment. Real QQ sends: 0.');
})().catch(e => { console.error(e); process.exitCode = 1; }).finally(() => { Module._load = oldLoad; global.fetch = oldFetch;
  // Delete only the specifically created fixture file and its empty directory.
  fs.unlinkSync(path.join(fixture, 'qq-imagegen.json')); fs.rmdirSync(fixture);
});

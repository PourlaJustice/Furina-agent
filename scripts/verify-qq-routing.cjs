'use strict';

const assert = require('node:assert/strict');
const { createCommands } = require('../dist/main/main/qq/commands');
const { featureReply } = require('../dist/main/main/qq/features');
const { routeReply } = require('../dist/main/main/qq/reply-router');

async function verify() {
  const message = { groupId: '10001', userId: '20002', messageId: '3', displayName: '小明',
    text: '我的角色卡', atQQs: ['30003'], media: [] };
  const updates = [];
  const memory = {
    describe: (group, user) => group + '/' + user,
    remember: (...args) => args,
    canRemember: () => false,
    card: (group, user) => 'card ' + group + '/' + user,
  };
  const resolve = createCommands({
    updateSettings: (group, patch) => updates.push([group, patch]),
    cancel() {}, memory,
  });

  for (const text of ['/qq-status', '/qq-stickers', '/qq-mode social', '/qq-voice auto', '/reset-group-context']) {
    assert.match(await resolve(text, message, false).run(), /仅机器人主人或本群管理员/);
  }
  assert.equal(updates.length, 0);
  assert.equal(resolve('/unregistered', message, true), undefined);
  assert.equal(await resolve('/my-memory', message, false).run(), '10001/20002');
  assert.deepEqual(await resolve('/remember 我喜欢 ice cream', message, false).run(),
    ['10001', '20002', '小明', '3', '我喜欢 ice cream']);
  await resolve('/qq-mode social', message, true).run();
  await resolve('/qq-voice off', message, true).run();
  await resolve('/qq-mode invalid', message, true).run();
  assert.deepEqual(updates, [['10001', { allowUnmentioned: true }], ['10001', { voiceMode: 'off' }]]);

  const controller = new AbortController();
  const context = { groupId: '10001', requesterQQ: '20002', sourceMessageId: '3', messages: [message],
    signal: controller.signal, trigger: 'mention' };
  const services = { config: { mode: 'agent', media: { stickers: { enabled: false } } }, memory };
  const card = await routeReply(context, message, '30003', undefined, services);
  assert.equal(card.textOnly, true);
  assert.equal(card.plan.text, 'card 10001/20002');
  const gallery = await routeReply(context, message, '30003', { kind: 'view', page: 2 }, services);
  assert.match(gallery.plan.text, /表情收藏预览/);
  const echo = await routeReply(context, message, '30003', undefined, { config: { mode: 'echo' } });
  assert.match(echo.plan.text, /连接正常/);

  const turn = { context, source: { ...message, text: '帮我画一张海报' },
    getTools: () => assert.fail('unexpected tool initialization'), analyze: () => assert.fail('unexpected model call') };
  assert.equal(await featureReply(turn, 'chat'), undefined);
  assert.equal(await featureReply({ ...turn, context: { ...context, chatTarget: { qq: '40004' } } }, 'agent'), undefined);
  controller.abort();
  await assert.rejects(featureReply(turn, 'agent'), { name: 'AbortError' });
  console.log('PASS: QQ command permissions, member scope, settings, routing precedence, mode gates and cancellation');
}

verify().catch(error => { console.error(error); process.exitCode = 1; });

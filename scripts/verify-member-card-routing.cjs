const assert = require('node:assert/strict');
const { memberCardRequest, resolveMemberHint } = require('../dist/main/main/qq/member-card.js');
const bot = '123456789', user = '888888888';
const message = (text, atQQs = [bot]) => ({ text, atQQs, userId: user });
for (const text of ['评价一下逃离后室这个游戏', '评价一下这段对话', '评价一下我写的这段对话',
  '介绍一下我的游戏', '你怎么看我的这段代码', '评价一下原神这次主线']) {
  const request = memberCardRequest(message(text), bot, true);
  assert.ok(!request?.target && !request?.error, text);
  if (request?.targetHint) {
    assert.equal(request.optionalMatch, true, text);
    assert.equal(resolveMemberHint(request.targetHint, [{ user_id: '123456', nickname: '小明' }]).unmatched, true);
  }
}
assert.equal(memberCardRequest(message('我的人设'), bot).target, user);
assert.equal(memberCardRequest(message('评价一下我'), bot).target, user);
assert.equal(memberCardRequest(message('你是什么样的人'), bot), undefined);
assert.equal(memberCardRequest(message('评价一下', [bot, '123456']), bot).target, '123456');
assert.equal(memberCardRequest(message('评价一下他们的对话', [bot, '123456', '234567']), bot), undefined);
const named = memberCardRequest(message('评价一下小明'), bot);
assert.equal(resolveMemberHint(named.targetHint, [{ user_id: '123456', nickname: '小明' }]).target, '123456');
assert.equal(resolveMemberHint('小明', [{ user_id: '123456', nickname: '小明' }, { user_id: '234567', nickname: '小明' }]).unmatched, false);
console.log('PASS content reviews do not select self/cards; self cards, real mentions and exact member names retained');

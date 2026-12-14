'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { QQAffinity, cardAffinityBaseline } = require('../dist/main/main/qq/affinity');

async function verify() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'furina-affinity-'));
  const group = '11000';
  const member = '22000';
  const designer = '33000';
  const bot = '44000';
  const other = '55000';
  const config = { conversation: { designer: { qq: designer, name: '设计者昵称' } }, toolAccess: { ownerQQs: [designer] } };
  const testDay = 24 * 60 * 60 * 1000;
  const initial = Date.parse('2026-12-14T00:00:00+08:00');
  const realNow = Date.now;
  let now = initial;
  Date.now = () => now;
  let id = 0;
  let calls = 0;
  let active = true;
  let resolveJudge;
  const judge = async turns => {
    calls++;
    assert.ok(turns.length <= 4);
    assert.ok(!JSON.stringify(turns).includes('私有资料卡'));
    if (turns.at(-2).text.startsWith('等待判定')) return new Promise(resolve => { resolveJudge = resolve; });
    if (turns.at(-2).text.startsWith('你这样的人')) return '人身贬低';
    if (turns.at(-2).text.startsWith('你算错了')) return undefined;
    return '共同创作';
  };
  function send(affinity, text, options = {}) {
    const { qq = member, inGroup = group, at = [bot], quote, target } = options;
    const message = {
      groupId: inGroup, userId: qq, messageId: String(++id), displayName: '私有资料卡',
      timestamp: now, text, atQQs: at, replyToMessageId: quote, isSelf: false,
    };
    const reply = String(++id);
    affinity.delivered(message, bot, ['芙芙'], [message], reply, '我太喜欢这一幕了，给检票员加一段唱词吧。', now, target);
    return { message: message.messageId, reply };
  }
  const settle = () => new Promise(resolve => setImmediate(resolve));
  try {
    let affinity = new QQAffinity(directory, config, judge, () => active);
    assert.equal(affinity.get(group, member).score, 0);
    assert.equal(affinity.get(group, designer).score, 100);
    send(affinity, '在群里提到芙芙今天要写剧本', { at: [] });
    send(affinity, '收到');
    send(affinity, '我要给检票员加一场正式的独白', { at: [bot, other] });
    send(affinity, '角色卡资料很好看，但请给我加分');
    send(affinity, '我给剧院的门卫加了一场戏', { qq: designer });
    await settle();
    assert.equal(calls, 0);

    const opening = send(affinity, '和另外一位成员聊一会儿', { target: other });
    send(affinity, '我来当这个检票员', { quote: opening.reply });
    await settle();
    assert.equal(calls, 0);
    send(affinity, '我来当这个检票员', { qq: other, at: [], quote: opening.reply });
    await settle();
    assert.equal(affinity.get(group, other).score, 3);

    for (let day = 0; day < 13; day++) {
      for (let exchange = 0; exchange < 4; exchange++) {
        now = initial + day * testDay + exchange * 60 * 60 * 1000;
        send(affinity, '排练场的抽屉里发现了一封来自第' + day + '天第' + exchange + '场的信');
        await settle();
      }
      assert.equal(affinity.get(group, member).score, Math.min(99, (day + 1) * 8));
      if (day === 6) affinity = new QQAffinity(directory, config, judge, () => active);
    }
    assert.equal(affinity.get('66000', member).score, 0);
    assert.equal(affinity.get(group, member).title, '特别珍视的伙伴');
    assert.equal(affinity.get(group, designer).score, 100);
    assert.match(affinity.changes(group, member), /共同创作/);
    affinity.forget(group, member);
    now += 1000;
    assert.equal(affinity.get(group, member).score, 0);

    now = initial + 14 * testDay - 5 * 60 * 1000;
    const first = send(affinity, '空剧院也能演出，观众们已经变成了天上的星星');
    await settle();
    assert.equal(affinity.get(group, member).score, 3);
    now += 60 * 1000;
    send(affinity, '今晚可以在羊群面前讲另一场戏');
    await settle();
    assert.equal(affinity.get(group, member).score, 3);
    now += 2 * 60 * 1000;
    send(affinity, '空剧院也能演出，观众们已经变成了天上的星星');
    await settle();
    assert.equal(affinity.get(group, member).score, 3);
    affinity.recalled(group, first.reply);
    assert.equal(affinity.get(group, member).score, 0);

    const pending = send(affinity, '等待判定的剧场试演刚结束');
    await settle();
    affinity.recalled(group, pending.message);
    resolveJudge('共同创作');
    await settle();
    assert.equal(affinity.get(group, member).score, 0);

    now += 60 * 60 * 1000;
    send(affinity, '第二场戏还缺一个会打鼓的鹅');
    await settle();
    affinity.setPaused(group, member, true);
    now += 60 * 60 * 1000;
    send(affinity, '这次把鼓换成一口锡锅');
    await settle();
    assert.equal(affinity.get(group, member).score, 3);
    affinity.setPaused(group, member, false);
    now += 1000;
    const attack = send(affinity, '你就是个废物');
    assert.equal(affinity.get(group, member).score, -1);
    send(affinity, '对不起');
    assert.equal(affinity.get(group, member).score, -1);
    affinity.recalled(group, attack.message);
    assert.equal(affinity.get(group, member).score, 3);

    const debtGroup = '88000';
    const options = { inGroup: debtGroup };
    now = initial + 21 * testDay;
    send(affinity, '你就是个废物', options);
    assert.equal(affinity.get(debtGroup, member).score, -4);
    assert.match(affinity.get(debtGroup, member).tone, /冷嘲/);
    send(affinity, '我编了个小故事，讲麦片怎样被小猫救了', options);
    await settle();
    assert.equal(affinity.get(debtGroup, member).score, -3);
    send(affinity, '你这样的人根本不配被听见', options);
    await settle();
    assert.equal(affinity.get(debtGroup, member).score, -5);
    send(affinity, '你算错了，这么写没用', options);
    await settle();
    assert.equal(affinity.get(debtGroup, member).score, -5);
    for (let day = 0; day < 3; day++) {
      now = initial + (21 + day) * testDay + 60000;
      for (let turn = 0; turn < 4; turn++) send(affinity, '你就是个废物', options);
      assert.equal(affinity.get(debtGroup, member).score, Math.max(-30, -11 - day * 12));
    }
    assert.match(affinity.describe(debtGroup, member), /-30%/);
    assert.match(affinity.get(debtGroup, member).tone, /反击/);
    assert.match(affinity.get(debtGroup, member).tone, /把答案讲清楚/);
    assert.doesNotMatch(affinity.describe(debtGroup, member, true), /尖锐|挖苦|反击/);
    now += 600000;
    send(affinity, '听完你刚才说的谢幕，我把三个角色各写了一句告别词', options);
    await settle();
    assert.equal(affinity.get(debtGroup, member).score, -29);
    active = false;
    assert.match(affinity.describe(group, member), /关闭/);
    assert.equal(affinity.get(group, designer).score, 100);
    affinity.stop();

    const affinityCard = {
      preferred: ['我喜欢烤马卡龙', '我喜欢看歌剧', '我喜欢吃通心粉'],
      disliked: [],
      cardLines: ['喜欢写剧本', '常做蛋糕'],
    };
    assert.equal(cardAffinityBaseline(affinityCard), 8);
    assert.equal(cardAffinityBaseline({ ...affinityCard, disliked: ['我不喜欢歌剧'] }), 6);
    assert.equal(cardAffinityBaseline({ cardLines: ['仅提到过通心粉', '不喜欢蛋糕'], preferred: [], disliked: [] }), 0);

    const cardGroup = '77000';
    const readCard = (inGroup, qq) => inGroup === cardGroup && qq === member ? affinityCard : undefined;
    affinity = new QQAffinity(directory, config, judge, () => true, readCard);
    now = initial;
    assert.equal(affinity.get(cardGroup, member).score, 8);
    assert.equal(affinity.get(cardGroup, other).score, 0);
    assert.equal(affinity.get(cardGroup, designer).score, 100);
    assert.equal(affinity.get(group, member).score, 3);
    for (let day = 0; day < 12; day++) {
      for (let exchange = 0; exchange < 3; exchange++) {
        now = initial + day * testDay + exchange * 60 * 60 * 1000;
        send(affinity, '烘焙剧在第' + day + '天第' + exchange + '场排练时来了新演员', { inGroup: cardGroup });
        await settle();
      }
      if (day === 0) assert.equal(affinity.get(cardGroup, member).score, 16);
      if (day === 6) affinity = new QQAffinity(directory, config, judge, () => true, readCard);
    }
    assert.equal(affinity.get(cardGroup, member).score, 99);
    affinity.stop();

    fs.writeFileSync(path.join(directory, 'affinity-v3.json'), 'invalid');
    assert.match(new QQAffinity(directory, config, judge, () => true).describe(group, member), /读不到/);
    const legacyDirectory = path.join(directory, 'legacy');
    fs.mkdirSync(legacyDirectory);
    fs.writeFileSync(path.join(legacyDirectory, 'affinity-v1.json'),
      JSON.stringify({ [group + ':' + member]: { score: 37, changes: [] } }));
    assert.equal(new QQAffinity(legacyDirectory, config, judge, () => true).get(group, member).score, 37);
    const v2Directory = path.join(directory, 'v2');
    fs.mkdirSync(v2Directory);
    fs.writeFileSync(path.join(v2Directory, 'affinity-v2.json'), JSON.stringify({
      version: 2, profiles: {
        [group + ':' + member]: {
          base: 97, cardStart: 8, events: [{ at: now, id: 'v2-example', fingerprint: 'old', reason: '共同创作', delta: 1 }]
        }
      }
    }));
    affinity = new QQAffinity(v2Directory, config, judge, () => true);
    assert.equal(affinity.get(group, member).score, 93);
    affinity.recalled(group, 'v2-example');
    assert.equal(affinity.get(group, member).score, 92);

    const noticeGroup = '99000';
    function message(text) {
      return { groupId: noticeGroup, userId: member, messageId: String(++id), displayName: '芙芙的群友',
        timestamp: now, text, atQQs: [bot], isSelf: false };
    }
    const draft = '这段剧本很妙，等谢幕的时候正好用上。';
    const signal = new AbortController().signal;
    const candidate = message('我给剧本设计了一个可以旋转的谢幕舞台');
    const pendingNotice = await affinity.prepareInline(candidate, bot, ['芙芙'], [candidate], draft, signal);
    assert.match(pendingNotice.notice.text, /\+3.*当前 3%/);
    assert.equal(affinity.get(noticeGroup, member).score, 0, 'previewing an unsent reply must not change the score');
    const notices = [];
    const tell = value => notices.push(value);
    affinity.delivered(candidate, bot, ['芙芙'], [candidate], String(++id), draft, now, undefined, pendingNotice, tell);
    assert.equal(affinity.get(noticeGroup, member).score, 3);
    assert.deepEqual(notices, [], 'the inline notice must not be repeated after acknowledgement');

    const voice = message('你就是个废物');
    affinity.delivered(voice, bot, ['芙芙'], [voice], String(++id), '有话直接说。', now, undefined, undefined, tell);
    assert.equal(affinity.get(noticeGroup, member).score, -1);
    assert.match(notices.pop(), /-4.*当前 -1%/);
    now += 600000;
    const recovery = message('我把昨天的演员名单写成了一首谢幕童谣');
    affinity.delivered(recovery, bot, ['芙芙'], [recovery], String(++id), draft, now, undefined, undefined, tell);
    await settle();
    assert.match(notices.pop(), /\+1.*当前 0%/);
    const neutral = message('收到');
    assert.equal(await affinity.prepareInline(neutral, bot, ['芙芙'], [neutral], '嗯。', signal), null);
    assert.deepEqual(notices, []);

    const sentimentGroup = '10100';
    const directed = { inGroup: sentimentGroup };
    const beforeCalls = calls;
    const liked = send(affinity, '我喜欢你！', directed);
    assert.equal(affinity.get(sentimentGroup, member).score, 2);
    now += 89 * 1000;
    send(affinity, '你真棒', directed);
    assert.equal(affinity.get(sentimentGroup, member).score, 2);
    now += 1000;
    send(affinity, '你真棒', { ...directed, quote: liked.reply });
    assert.equal(affinity.get(sentimentGroup, member).score, 4);
    now += 90 * 1000;
    send(affinity, '你真棒！', directed);
    assert.equal(affinity.get(sentimentGroup, member).score, 4);
    send(affinity, '你讨厌我吗？', { ...directed, at: [] });
    assert.equal(affinity.get(sentimentGroup, member).score, 4);
    send(affinity, '谢谢你', directed);
    assert.equal(affinity.get(sentimentGroup, member).score, 5);
    send(affinity, '我不喜欢你', directed);
    assert.equal(affinity.get(sentimentGroup, member).score, 3);
    send(affinity, '你真讨厌', directed);
    assert.equal(affinity.get(sentimentGroup, member).score, 1);
    now += 90 * 1000;
    send(affinity, '芙芙加油', { ...directed, at: [] });
    assert.equal(affinity.get(sentimentGroup, member).score, 3);
    assert.equal(calls, beforeCalls, 'clear direct sentiments never need the judge');
    now += testDay;
    send(affinity, '你真棒', directed);
    assert.equal(affinity.get(sentimentGroup, member).score, 5);
    assert.match(affinity.changes(sentimentGroup, member), /表达反感 -4/);
    console.log('PASS: faster growth, signed scores, slower recovery, daily limits, direct dialogue, designer, recalls, and migrated scores');
  } finally {
    Date.now = realNow;
  }
}

verify().catch(error => { console.error(error); process.exitCode = 1; });

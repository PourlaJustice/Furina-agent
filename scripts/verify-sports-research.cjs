'use strict';
// Deterministic transport and dispatch tests. No real QQ messages or paid model calls.
const assert = require('node:assert/strict');
const Module = require('node:module');
const root = require('node:path').resolve(__dirname, '..');
const original = Module._load;
let revision = 1, enabled = true, failSearch = false, queries = [], snapshots = 0, syntheses = [], requestCount = 0;
let verifyCasualGraph = false;
const scoreboardRequests = [];
const make = (text, opts = {}) => ({ groupId: 'test', userId: 'member', messageId: String(Math.random()),
  timestamp: Date.now(), text, displayName: 'test', isSelf: false, atQQs: [], media: [], ...opts });
const publicSearch = {
  networkSettings: () => ({ enabled }),
  queryAllowed: q => q.length > 0 && q.length <= 220 && !/api.?key|token|cookie|密码|[a-z]:[\\/]/i.test(q),
  safePublicURL: raw => /^https:\/\/[^/]+\.[^/]+\//.test(raw) ? raw : undefined,
  decodeXML: s => s.replace(/<[^>]*>/g, ' ').trim(),
  requestText: async (url, signal, init) => {
    if (failSearch) throw Error('FIXTURE_NETWORK_FAILURE');
    scoreboardRequests.push({ url, cache: init.cache });
    const date = new Date().toISOString();
    if (url.includes('summary?')) return JSON.stringify({ header: { id: '123', competitions: [] }, boxscore: { teams: [], players: [] } });
    return JSON.stringify({ events: [{ id: '123', name: 'NBA fixture updated=' + revision, date,
      status: { type: { completed: revision === 2, state: revision === 2 ? 'post' : 'pre' } },
      competitions: [{ competitors: [{ team: { displayName: 'NBA Test Team' }, score: String(revision) }] }] }] });
  },
  searchPublicWeb: async q => {
    queries.push(q);
    if (failSearch) throw Error('FIXTURE_NETWORK_FAILURE');
    const sport = /NBA/i.test(q) ? 'NBA' : /英超|Premier League/i.test(q) ? '英超 Premier League' : /CS2/i.test(q) ? 'CS2' : /LPL/i.test(q) ? 'LPL' : 'Worlds';
    return { status: 'ok', provider: 'fixture', checkedAt: new Date().toISOString(), results: [
      { title: sport + (/major/i.test(q) ? ' Major' : '') + ' official schedule', url: 'https://fixture.example.com/' + sport.split(' ')[0],
        snippet: sport + ' round result revision=' + revision,
        pageContent: sport + ' verified result revision=' + revision + (revision === 1 ? ' pending' : ' completed 3-1') },
      { title: '不相关的单字字典', url: 'https://dictionary.example.com/a', snippet: '字典释义' },
    ] };
  },
  needsCurrentSearch: () => false, isRestaurantRequest: () => false,
};
const plan = async (q, signal, evidence) => ({ event: /NBA/.test(q) ? 'NBA' : /英超/.test(q) ? '英超' : /CS2/.test(q) ? 'CS2' : /LPL/.test(q) ? 'LPL' : 'Worlds',
  questions: [q + (evidence ? ' player injuries' : ' schedule results'), q + (evidence ? ' team statistics' : ' picks bans statistics')] });
class FakeModel {
  async invoke(messages) {
    const body = messages.at(-1).content;
    let payload; try { payload = JSON.parse(body); } catch {}
    if (payload?.research) {
      syntheses.push(payload);
      return { content: 'fixture analysis ' + payload.research.sources[0].pageContent };
    }
    return { content: JSON.stringify(await plan(payload?.question || 'Worlds')) };
  }
}
Module._load = function(id, parent, ...args) {
  if (id === 'electron') return { app: { getAppPath: () => root, getPath: () => root } };
  if (id === '@langchain/openai') return { ChatOpenAI: FakeModel };
  if (id === '@langchain/langgraph/prebuilt') return { createReactAgent: ({ tools }) => {
    assert(verifyCasualGraph, 'Normal chat graph must not run for sports');
    assert(!tools.some(t => ['web_search', 'sports_research', 'lol_worlds_snapshot'].includes(t.name)));
    return { invoke: async ({ messages }) => {
      assert(messages[0].content.includes('从给定选项里直接选一个'));
      return { messages: [{ content: '我投夜之城一票。' }] };
    } };
  } };
  if (id.endsWith('/deepseek') || id === './deepseek') return { resolveChatConfig: () => ({ apiKey: 'TEST_ONLY', model: 'fixture', baseUrl: 'https://fixture.example.com' }) };
  if (id === './qq/public-search' || id === './public-search') return publicSearch;
  if (id === './lol-analysis') return { LOL_ANALYSIS_GUIDANCE: '', lolLeague: q => /Worlds|世界赛/.test(q) ? 'worlds' : /LPL/.test(q) ? 'lpl' : undefined,
    collectLolAnalysis: async () => { snapshots++; return []; } };
  if (id === 'node:dns/promises') return { lookup: async () => [{ address: '127.0.0.1', family: 4 }] };
  if (id === 'node:https') return { request: () => { requestCount++; throw Error('Private DNS must block request'); } };
  if (parent?.filename.replace(/\\/g, '/').endsWith('/qq/social-agent.js')) {
    if (id === './singing') return { singingReply: () => undefined };
    if (id === './tool-bridge') return { buildQQV2Tools: async () => ({ tools: ['web_search', 'sports_research', 'lol_worlds_snapshot'].map(name => ({
      name, invoke: async () => assert.fail('Casual chat invoked a research tool'),
    })), used: () => 0, song: () => undefined,
      network: () => ({ searches: [], restaurants: [], worlds: [] }) }) };
    if (id === './group-context') return { formatContext: () => '' };
    if (id === './media') return { parseReplyPlan: text => {
      assert(verifyCasualGraph, 'Normal chat parser must not truncate sports answer');
      return { action: 'reply', text, voice: false };
    } };
    if (id === './vision') return { groupVisionInput: () => ({ summary: '', blocks: [] }) };
    if (id === './dining-location') return {};
    if (id === './worlds-data') return {};
  }
  return original.call(this, id, parent, ...args);
};
const sports = require(root + '/dist/main/main/sports-research.js');
const signal = new AbortController().signal;
(async () => {
  for (const q of ['2026英雄联盟Worlds决赛分析', 'LPL季后赛赛果与预测', 'NBA今天赛程比分', '英超下一轮比赛预测', 'CS2 Major决赛分析', 'T1 vs KC预测']) assert(sports.isSportsQuestion(q), q);
  const firstQuestion = '2026英雄联盟Worlds半决赛最新比分和预测';
  const first = await sports.collectSportsResearch(firstQuestion, signal, plan);
  const requestsBefore = queries.length;
  revision = 2;
  const second = await sports.collectSportsResearch(firstQuestion, signal, plan);
  assert(queries.length > requestsBefore);
  assert(first.sources[0].pageContent.includes('revision=1'));
  assert(second.sources[0].pageContent.includes('revision=2'));
  assert(!sports.sportsEvidence(second).includes('revision=1'));
  assert.equal(second.rounds, 2); assert.equal(second.queries.length, 5);
  assert(second.sources.every(s => !s.url.includes('dictionary')));
  for (const q of ['NBA今天赛程比分', '英超下一轮比赛预测', 'CS2 Major决赛分析']) {
    const r = await sports.collectSportsResearch(q, signal, plan);
    assert(r.sources.length > 0); assert(!r.queries.some(q => /Worlds|Swiss/.test(q)));
  }
  const namedOnly = await sports.collectSportsResearch('T1 vs KC预测', signal, plan);
  const old = make('2026英雄联盟世界赛半决赛分析', { timestamp: Date.now() - 10000 });
  const follow = make('重新搜，决赛谁更强');
  assert(sports.resolveSportsQuestion(follow, [old, follow]).includes('世界赛'));
  assert.equal(sports.resolveSportsQuestion(make('NBA今天比分'), [old]), 'NBA今天比分');
  assert.equal(sports.resolveSportsQuestion(make('原神7.2剧情分析'), [old]), undefined);
  assert.equal(sports.resolveSportsQuestion(follow, [{ ...old, userId: 'other' }]), undefined);
  assert.equal(sports.resolveSportsQuestion(follow, [{ ...old, groupId: 'other' }]), undefined);
  assert.equal(sports.resolveSportsQuestion(follow, [{ ...old, isSelf: true }]), undefined);
  assert(sports.resolveDesktopSportsQuestion('重新搜决赛数据', [{ role: 'user', content: old.text }]).includes('世界赛'));
  const { classifySearchIntent } = require(root + '/dist/main/main/intent/index.js');
  const choices = [
    '一会回宿舍了干什么\n1.玩原神\n2.玩zzz搜打撤\n3.打两把lol\n4.玩会2077',
    '今晚玩LOL还是2077', '今天原神和LOL选哪个', '现在玩原神还是2077',
  ];
  for (const text of choices) {
    assert.equal(classifySearchIntent(text).kind, 'choice', text);
    assert.equal(sports.resolveSportsQuestion(make(text), [old]), undefined, text);
    assert.equal(sports.resolveDesktopSportsQuestion(text, [{ role: 'user', content: old.text }]), undefined, text);
  }
  assert.equal(classifySearchIntent('我刚刚LOL输了五把').kind, 'chat');
  assert.equal(classifySearchIntent('打两把lol').kind, 'chat');
  assert.equal(classifySearchIntent('现在2077在Steam上多少钱').kind, 'web');
  assert.equal(classifySearchIntent('什么是动态规划').kind, 'knowledge');
  assert.equal(classifySearchIntent('CPU vs GPU 有什么区别').kind, 'knowledge');
  assert.equal(classifySearchIntent('今天原神更新了什么').kind, 'genshin');
  assert.equal(classifySearchIntent('今晚LPL谁打谁').kind, 'sports');
  assert.equal(classifySearchIntent('T1 vs BLG').kind, 'sports');
  const mixed = '今晚玩原神还是LOL？顺便查一下今晚LPL赛程。';
  assert.deepEqual(classifySearchIntent(mixed), {
    kind: 'sports', advice: '今晚玩原神还是LOL', query: '顺便查一下今晚LPL赛程',
  });
  assert(!sports.sourceRelevant({ title: '字典', snippet: '字的释义' }, 'NBA今天比分', 'NBA'));
  for (const ip of ['127.0.0.1', '10.0.0.1', '192.168.1.1', '172.16.2.1', '169.254.169.254', '::1', 'fe80::1', '::ffff:127.0.0.1']) assert(!sports.publicAddress(ip), ip);
  assert(sports.publicAddress('8.8.8.8')); assert(sports.publicAddress('2606:4700::1111'));
  // Malicious search result pointing at a private address must never reach HTTPS.
  const searchOrig = publicSearch.searchPublicWeb;
  publicSearch.searchPublicWeb = async q => ({ status: 'ok', results: [{ title: 'NBA', url: 'https://private.example.com/a', snippet: 'NBA scores' }] });
  await sports.collectSportsResearch('NBA今天比分', signal, plan);
  assert.equal(requestCount, 0); publicSearch.searchPublicWeb = searchOrig;
  failSearch = true;
  const failed = await sports.collectSportsResearch('NBA今天比分', signal, plan);
  assert.equal(failed.sources.length, 0); assert(failed.failures > 0); failSearch = false;
  enabled = false;
  const count = queries.length; assert.equal((await sports.collectSportsResearch(firstQuestion, signal, plan)).sources.length, 0); assert.equal(queries.length, count); enabled = true;
  // Exercise the actual QQ forced dispatch twice, not just the collector.
  const { answerSocial } = require(root + '/dist/main/main/qq/social-agent.js');
  const source = make(firstQuestion);
  const context = { groupId: source.groupId, requesterQQ: source.userId, sourceMessageId: source.messageId,
    trigger: 'mention', signal, messages: [source] };
  revision = 1; const reply1 = await answerSocial({ mode: 'agent' }, context, {}, '');
  revision = 2; const reply2 = await answerSocial({ mode: 'agent' }, context, {}, '');
  assert(reply1.text.includes('revision=1')); assert(reply2.text.includes('revision=2')); assert(!reply2.text.includes('revision=1'));
  assert(reply2.text.includes('本次查询：')); assert(reply2.text.includes('本次来源')); assert.equal(syntheses.length, 2);
  assert(syntheses[1].research.sources.length); assert(!syntheses[1].research.sources.some(s => s.title.includes('字典')));
  // Specialized adapter is optional; missing structured fields must still allow synthesis.
  assert.equal(syntheses[1].research.structuredDimensions.length, 0);
  const { researchReply } = require(root + '/dist/main/main/qq/research-reply.js');
  const beforeCasual = queries.length;
  const casual = make(choices[0]);
  assert.equal(await researchReply(casual, [old, casual], signal, async () => assert.fail('casual chat reached research')), undefined);
  verifyCasualGraph = true;
  const casualPlan = await answerSocial({ mode: 'agent', toolAccess: { maxCallsPerTurn: 4 } },
    { ...context, sourceMessageId: casual.messageId, messages: [old, casual] }, {}, '');
  verifyCasualGraph = false;
  assert.equal(casualPlan.text, '我投夜之城一票。');
  assert.equal(queries.length, beforeCasual);
  const mixedSource = make(mixed);
  const mixedPlan = await researchReply(mixedSource, [mixedSource], signal, async (_tokens, prompt, input) => {
    const data = JSON.parse(input);
    assert.equal(data.question, '顺便查一下今晚LPL赛程');
    assert.equal(data.adviceRequest, '今晚玩原神还是LOL');
    assert(data.research.sources.length <= 2);
    assert(prompt.includes('先简短回应个人选择'));
    return '我选原神。赛程以这次查到的资料为准。';
  });
  assert(mixedPlan.text.includes('我选原神'));
  assert(!queries.slice(beforeCasual).some(query => query.includes('玩原神')));
  assert(scoreboardRequests.length > 0); assert(scoreboardRequests.every(r => r.cache === 'no-store'));
  const { collectSportsScoreboard } = require(root + '/dist/main/main/sports-scoreboard.js');
  revision = 1; const board1 = await collectSportsScoreboard('NBA今天比分', signal);
  revision = 2; const board2 = await collectSportsScoreboard('NBA今天比分', signal);
  assert(board1[0].pageContent.includes('updated=1')); assert(board2[0].pageContent.includes('updated=2'));
  assert(!sports.sourceRelevant({ title: 'Windows 11帮助', snippet: '丰富的帮助资源', url: 'https://windows.example.com/help' }, firstQuestion + '经济资源', 'Worlds'));
  assert.deepEqual(await collectSportsScoreboard('1999 NBA常规赛分析', signal), []);
  assert(sports.fallbackSportsPlan('2026英雄联盟全球总决赛BP分析', true).questions.every(q => q.includes('League of Legends') && q.includes('Worlds')));
  assert(!sports.sourceRelevant({ title: 'League of Legends Worlds', snippet: '', url: 'https://lol.example.com/' }, 'VALORANT全球总决赛预测', 'VALORANT'));
  const majorQuestion = 'cs2的major比赛赛果如何';
  for (const item of [
    { title: 'Counter-Strike 2', snippet: 'CS2 game', url: 'https://www.counter-strike.net/cs2' },
    { title: 'Steam上的Counter-Strike 2', snippet: 'CS2 Major', url: 'https://store.steampowered.com/app/730/cs2/' },
    { title: 'CS2 免费在线玩', snippet: 'Major', url: 'https://play.example.com/cs2' },
    { title: 'CS2百科', snippet: '玩家数量', url: 'https://wiki.example.com/cs2' },
  ]) assert.equal(sports.sourceRelevant(item, majorQuestion, 'CS2 Major'), false, item.title);
  assert.equal(sports.sourceRelevant({ title: 'CS2 Major latest results', snippet: 'Match score 2-1', url: 'https://www.hltv.org/results' }, majorQuestion, 'CS2 Major'), true);
  const plannerFails = await sports.collectSportsResearch('CS2 Major决赛分析', signal, async () => { throw Error('PLANNER_UNAVAILABLE'); });
  assert(plannerFails.queries.some(q => /CS2.*schedule results/i.test(q))); assert(plannerFails.rounds >= 2);
  console.log('PASS: repeated updates, 5 competition queries, adaptive second pass, context isolation, private-address blocking, network failures, disabled search, actual QQ dispatch. Real QQ messages sent: 0.');
})().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => { Module._load = original; });

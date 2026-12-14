'use strict';
const assert = require('node:assert/strict');
const path = require('node:path');
const Module = require('node:module');
const root = path.resolve(__dirname, '..');
const original = Module._load;
let revision = 1, enabled = true, fail = false, queries = [], pageReads = 0, modelResearch;
const source = text => ({ groupId: '123456', userId: '999999', messageId: '1', text,
  timestamp: Date.now(), isSelf: false, atQQs: [], media: [], displayName: 'test' });
const official = () => ({ title: '原神 ' + (10 + revision) + '.0版本更新说明',
  url: 'https://ys.mihoyo.com/main/news/detail/123',
  snippet: '魔神任务开放通知', publishedAt: new Date().toISOString(), pageContent: '官方公告只有开放条件和章节标题' });
const web = {
  networkSettings: () => ({ enabled }),
  queryAllowed: q => q.length > 0 && q.length <= 260,
  safePublicURL: u => /^https:\/\//.test(u) ? u : undefined,
  decodeXML: s => s.replace(/<[^>]+>/g, '').trim(),
  requestText: async () => {
    if (fail) throw Error('FIXTURE_DOWN');
    return '<h3><a href="https://article.example.com/current">原神本轮主线剧情解析</a></h3>';
  },
  needsCurrentSearch: () => false, isRestaurantRequest: () => false,
  searchPublicWeb: async query => {
    queries.push(query);
    if (fail) throw Error('FIXTURE_DOWN');
    return { status: 'ok', results: [{ title: '原神主线剧情讨论', url: 'https://story.example.com/' + revision,
      snippet: '摘要 revision=' + revision }] };
  },
};
Module._load = function (id, parent, ...args) {
  if (id === 'electron') return { app: { getAppPath: () => root } };
  if (id === '@langchain/openai') return { ChatOpenAI: class {
    async invoke(messages) {
      const data = JSON.parse(messages.at(-1).content);
      modelResearch = data.research;
      assert.ok(messages[0].content.includes('标题和任务开放条件不能支撑剧情细节'));
      return { content: '依据本轮正文分析 revision=' + revision + ' [2]' };
    }
  } };
  if (id === '@langchain/langgraph/prebuilt') return { createReactAgent: () => { throw Error('GENSHIN_SHOULD_USE_LIVE_PATH'); } };
  if (id === '../deepseek') return { resolveChatConfig: () => ({ apiKey: 'TEST_ONLY', baseUrl: 'https://fixture.invalid', model: 'fixture' }) };
  if (parent?.filename.endsWith(path.join('qq', 'genshin-research.js'))) {
    if (id === '../desktop-web') return { collectDesktopWebEvidence: async q => {
      queries.push(q); if (fail) throw Error('FIXTURE_DOWN'); return [official()];
    } };
    if (id === '../sports-research') return { readPublicPage: async () => { pageReads++; return '剧情正文 revision=' + revision; } };
    if (id === './public-search') return web;
  }
  if (parent?.filename.endsWith(path.join('qq', 'social-agent.js'))) {
    if (id === './public-search') return web;
    if (id === './image-generation') return { imageReply: async () => undefined };
    if (id === './singing') return { singingReply: () => undefined };
    if (id === '../sports-research') return { resolveSportsQuestion: () => undefined };
    if (id === './vision' || id === './media' || id === './worlds-data') return {};
    if (id === './tool-bridge') return { buildQQV2Tools: async () => ({
      tools: [], used: () => 0, song: () => undefined, network: () => ({ searches: [], restaurants: [], worlds: [] }),
    }) };
  }
  return original.call(this, id, parent, ...args);
};
(async () => {
  const { resolveGenshinQuestion, collectGenshinResearch, genshinEvidence, parseGenshinSearchPage } = require(root + '/dist/main/main/qq/genshin-research.js');
  const links = parseGenshinSearchPage('<a href="javascript:alert(1)">原神剧情测试网页</a><a href="https://article.example.com/current">原神主线剧情解析</a><a href="https://article.example.com/current">原神重复文章</a>');
  assert.equal(links.length, 1);
  assert.equal(links[0].url, 'https://article.example.com/current');
  const signal = new AbortController().signal;
  const text = '过完原神主线了，在芙宁娜视角下评价一下这次主线';
  assert.equal(resolveGenshinQuestion(source(text), [source(text)]), text);
  const previous = source('原神最新版本主线怎么样');
  const followup = { ...source('这次剧情评价一下'), messageId: '2' };
  assert.ok(resolveGenshinQuestion(followup, [previous, followup]).includes(previous.text));
  assert.equal(resolveGenshinQuestion(followup, [{ ...previous, userId: '888888' }, followup]), undefined);
  assert.equal(resolveGenshinQuestion(followup, [{ ...previous, groupId: '222222' }, followup]), undefined);
  assert.equal(resolveGenshinQuestion(source('你喜欢原神吗'), []), undefined);
  const first = await collectGenshinResearch(text, signal);
  assert.ok(first.sources.some(s => s.pageContent?.includes('正文 revision=1')));
  assert.ok(queries.some(q => q.includes('11.0')));
  const evidence = JSON.parse(genshinEvidence(first));
  assert.equal(evidence.sources[0].kind, 'announcement');
  assert.ok(evidence.sources.some(s => s.kind === 'page'));
  const before = queries.length;
  revision++;
  const second = await collectGenshinResearch(text, signal);
  assert.ok(queries.length > before);
  assert.ok(queries.slice(before).some(q => q.includes('12.0')));
  assert.ok(second.sources.some(s => s.pageContent?.includes('正文 revision=2')));
  assert.ok(!genshinEvidence(second).includes('revision=1'));
  assert.ok(pageReads >= 2);
  const { answerSocial } = require(root + '/dist/main/main/qq/social-agent.js');
  const plan = await answerSocial({ mode: 'agent' }, {
    groupId: '123456', requesterQQ: '999999', sourceMessageId: '1', trigger: 'mention', signal, messages: [source(text)],
  }, {}, '');
  assert.ok(plan.text.includes('本次查询'));
  assert.ok(plan.text.includes('revision=2'));
  assert.ok(plan.text.includes('https://story.example.com/2'));
  assert.ok(modelResearch.sources.some(s => s.kind === 'page'));
  enabled = false;
  assert.equal((await collectGenshinResearch(text, signal)).sources.length, 0);
  enabled = true; fail = true;
  assert.equal((await collectGenshinResearch(text, signal)).sources.length, 0);
  const aborted = new AbortController(); aborted.abort();
  await assert.rejects(collectGenshinResearch(text, aborted.signal));
  console.log('PASS live Genshin QQ routing, repeated refresh, dynamic versions, story bodies, source kinds, context isolation, disabled search, failures and cancellation');
})().catch(e => { console.error(e); process.exitCode = 1; }).finally(() => { Module._load = original; });

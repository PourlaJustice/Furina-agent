'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const Module = require('node:module');
const root = path.resolve(__dirname, '..');
const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'furina-dining-'));
const originalLoad = Module._load;
const originalFetch = global.fetch;
const originalKey = process.env.AMAP_API_KEY;
const originalWebKey = process.env.AMAP_WEB_SERVICE_KEY;
let extractedRequest = { city: '临沂市', area: '', cuisine: '抓饭', budgetPerPerson: null };
delete process.env.AMAP_API_KEY;
delete process.env.AMAP_WEB_SERVICE_KEY;
fs.writeFileSync(path.join(fixture, 'qq-network.json'), JSON.stringify({ amapApiKey: 'TEST_ONLY' }));
Module._load = function (id, parent, ...rest) {
  if (id === 'electron') return { app: { getAppPath: () => fixture } };
  if (parent?.filename.endsWith(path.join('qq', 'social-agent.js'))) {
    if (id === '@langchain/openai') return { ChatOpenAI: class { async invoke() { return { content: JSON.stringify(extractedRequest) }; } } };
    if (id === '../deepseek') return { resolveChatConfig: () => ({ model: 'test', apiKey: 'TEST_ONLY', baseUrl: 'https://fixture.invalid' }) };
    if (id === './image-generation') return { imageReply: async () => undefined };
    if (id === './singing') return { singingReply: () => undefined };
    if (id === '../sports-research') return { resolveSportsQuestion: () => undefined };
    if (id === './media' || id === './vision' || id === './worlds-data') return {};
  }
  if (parent?.filename.endsWith(path.join('qq', 'tool-bridge.js'))) {
    if (id === '../ai/mcp') return { mcpManager: { init: async () => {}, toToolDefs: () => [] } };
    if (id === './qq-agent') return { buildQQBasicTools: () => [] };
    if (id === './vision') return { nativeQQVisionEnabled: () => false };
    if (id === '../sports-research') return {};
  }
  return originalLoad.call(this, id, parent, ...rest);
};

const requests = [];
let ambiguous = false, noLandmark = false, apiFailure = false, specificGeocodes, landmarkPois;
const restaurant = (id, overrides = {}) => ({
  id, name: '测试抓饭店' + id, address: '测试路1号', location: '118.35,35.10',
  typecode: '050000', pname: '山东省', cityname: '临沂市', adname: '兰山区', adcode: '371302',
  biz_ext: { rating: '4.5', cost: '30' }, ...overrides,
});
global.fetch = async raw => {
  const u = new URL(raw);
  assert.equal(u.hostname, 'restapi.amap.com');
  assert.equal(u.searchParams.get('key'), 'TEST_ONLY');
  requests.push(u);
  let data = { status: '1' };
  if (apiFailure) data = { status: '0', infocode: '10001' };
  else if (u.pathname === '/v3/geocode/geo') {
    data.geocodes = specificGeocodes && u.searchParams.get('address') !== u.searchParams.get('city') ? specificGeocodes : noLandmark
      ? [{ level: '区县', adcode: '371302', location: '118.35,35.10' }]
      : [{ level: '市', adcode: '371300', location: '118.35,35.10' }];
  } else if (u.pathname === '/v3/place/text' && !u.searchParams.has('types')) {
    data.pois = landmarkPois ?? (noLandmark ? [] : ambiguous
      ? [{ name: '人民广场', cityname: '临沂市', address: '甲路', location: '118.35,35.10' },
        { name: '人民广场', cityname: '其他市', address: '乙路', location: '119,36' }]
      : [{ id: 'CAMPUS', name: '山东大学(威海校区)', cityname: '威海市', location: '118.35,35.10' },
        { id: 'FACULTY', parent: 'CAMPUS', name: '山东大学威海校区海洋学院', cityname: '威海市', location: '118.35,35.10' }]);
  } else {
    data.pois = [restaurant('A'), restaurant('B', { biz_ext: {} }), restaurant('C', { location: '120,36' }),
      restaurant('D', { biz_ext: { cost: '80', rating: '4.9' } }), restaurant('E', { adcode: '370100' }),
      restaurant('A')];
  }
  return new Response(JSON.stringify(data), { headers: { 'Content-Type': 'application/json' } });
};

async function verify() {
  const { parseDiningRequest, inferDiningRequest, suppliedDiningPlace } = require(root + '/dist/main/main/qq/dining-location.js');
  const { searchRestaurants, renderRestaurantResult, isRestaurantRequest } = require(root + '/dist/main/main/qq/public-search.js');
  const { buildQQV2Tools } = require(root + '/dist/main/main/qq/tool-bridge.js');
  for (const [text, city, area] of [
    ['测试，西安吉祥地铁站附近有什么好吃的', '西安', '吉祥地铁站'],
    ['苏州市吴中区木渎镇灵岩村附近吃什么', '苏州市吴中区', '木渎镇灵岩村'],
    ['北京清华大学东南门周边吃什么', '北京', '清华大学东南门'],
    ['广州大学城北站D口附近吃什么', '广州', '大学城北站D口'],
    ['临沂市兰山区有没有抓饭', '临沂市兰山区', ''],
  ]) {
    const parsed = parseDiningRequest(text, JSON.stringify({ city, area, cuisine: '美食' }));
    assert.equal(parsed.city, city);
    assert.equal(parsed.area, area);
  }
  assert.throws(() => parseDiningRequest('西安吉祥地铁站附近', JSON.stringify({ city: '西安市', area: '吉祥村站' })), /DINING_PLACE_NOT_IN_REQUEST/);
  assert.equal(isRestaurantRequest('临沂市有没有好吃的抓饭'), true);
  assert.equal(isRestaurantRequest('威海山东大学附近吃什么'), true);
  assert.equal(isRestaurantRequest('西安造字台地铁站附近有哪些餐馆'), true);
  assert.equal(suppliedDiningPlace('造字台地铁站附近'), true);
  assert.equal(suppliedDiningPlace('谢谢'), false);
  assert.equal(inferDiningRequest('测试，西安吉祥地铁站附近有什么好吃的').area, '西安吉祥地铁站');
  assert.deepEqual(inferDiningRequest('苏州市吴中区木渎镇灵岩村附近吃什么'), {
    city: '苏州市吴中区', area: '木渎镇灵岩村', cuisine: '美食', budgetPerPerson: undefined,
  });
  assert.equal(inferDiningRequest('临沂市', true, { cuisine: '抓饭', budgetPerPerson: 50 }).cuisine, '抓饭');

  const signal = new AbortController().signal;
  const city = await searchRestaurants({ city: '临沂市', area: '', cuisine: '抓饭', budgetPerPerson: 50,
    preferredRestaurants: [{ poiId: 'B', name: '测试抓饭店B' }] }, signal);
  assert.equal(city.status, 'ok');
  assert.equal(city.centreKind, 'city');
  assert.equal(city.restaurants[0].id, 'B');
  assert.deepEqual(city.restaurants.map(p => p.id), ['B', 'A', 'C']);
  assert.equal(city.restaurants.some(p => p.distanceMeters !== undefined), false);
  const cityRequest = requests.at(-1);
  assert.equal(cityRequest.searchParams.get('citylimit'), 'true');
  assert.equal(cityRequest.searchParams.get('city'), '371300');
  const rendered = renderRestaurantResult(city);
  assert.ok(rendered.includes('临沂市'));
  assert.ok(rendered.includes('人均未提供'));
  assert.ok(!/https?:|5公里|直线距离/.test(rendered));

  const near = await searchRestaurants({ city: '', area: '威海山东大学', cuisine: '美食' }, signal);
  assert.equal(near.status, 'ok');
  assert.equal(near.centreKind, 'landmark');
  assert.equal(near.radiusMeters, 5000);
  assert.ok(near.restaurants.every(p => p.distanceMeters <= 5000));
  assert.ok(!near.restaurants.some(p => p.id === 'C'));
  assert.equal(requests.at(-1).pathname, '/v3/place/around');

  landmarkPois = [
    { id: 'EXIT_D', name: '大学城北地铁站D口', location: '118.35,35.10' },
    { id: 'EXIT_C', name: '大学城北地铁站C口', location: '118.35,35.10' },
  ];
  const exit = await searchRestaurants({ city: '', area: '大学城北站D口', cuisine: '美食' }, signal);
  assert.equal(exit.status, 'ok');
  assert.equal(exit.centreLabel, '大学城北地铁站D口');
  landmarkPois = undefined;
  specificGeocodes = [{ level: '村庄', formatted_address: '某市某镇某村', adcode: '371302', location: '118.35,35.10' }];
  const village = await searchRestaurants({ city: '某市', area: '某镇某村', cuisine: '美食' }, signal);
  assert.equal(village.status, 'ok');
  assert.equal(village.centreLabel, '某市某镇某村');
  specificGeocodes = undefined;

  ambiguous = true;
  const before = requests.length;
  const multiple = await searchRestaurants({ city: '', area: '人民广场', cuisine: '抓饭' }, signal);
  assert.equal(multiple.needsLocation, true);
  assert.equal(multiple.candidates.length, 2);
  assert.equal(requests.length, before + 2);
  ambiguous = false;
  noLandmark = true;
  const broad = await searchRestaurants({ city: '', area: '某区', cuisine: '美食' }, signal);
  assert.equal(broad.needsLocation, true);
  noLandmark = false;

  // Exercise the actual registered tool with another member's location, an old
  // own card, a current textual place and a separate member's place in context.
  const message = (id, userId, text, location) => ({
    groupId: '123456', userId, messageId: id, text, location, timestamp: Date.now(), isSelf: false,
    atQQs: [], media: [], displayName: '测试用户',
  });
  const location = { longitude: 118.35, latitude: 35.10, label: '卡片', source: 'qq-location' };
  const messages = [message('1', '888888', '上海', location), message('2', '999999', '', location),
    message('3', '999999', '临沂市有没有好吃的抓饭')];
  messages[2].timestamp = Date.now() + 90000;
  const config = { toolAccess: { ownerQQs: [], maxCallsPerTurn: 4 } };
  async function invoke(input, currentMessages = messages) {
    const built = await buildQQV2Tools(config, { groupId: '123456', requesterQQ: '999999',
      sourceMessageId: '3', messages: currentMessages, trigger: 'mention', signal }, { tools: () => [] });
    return JSON.parse(await built.tools.find(t => t.name === 'restaurant_search').invoke(input));
  }
  const toolResult = await invoke({ city: '临沂市', area: '', cuisine: '抓饭' });
  assert.equal(toolResult.centreKind, 'city');
  assert.equal(requests.at(-1).pathname, '/v3/place/text');
  const calls = requests.length;
  const denied = await invoke({ city: '上海', area: '', cuisine: '抓饭' });
  assert.equal(denied.needsLocation, true);
  assert.equal(requests.length, calls);
  const cardResult = await invoke({ city: '', area: '', cuisine: '美食' });
  assert.equal(cardResult.centreKind, 'shared-location');
  const noOwnCard = await invoke({ city: '', area: '', cuisine: '美食' }, [messages[0], messages[2]]);
  assert.equal(noOwnCard.needsLocation, true);

  const { answerSocial } = require(root + '/dist/main/main/qq/social-agent.js');
  const answer = await answerSocial({ ...config, mode: 'agent' }, { groupId: '123456', requesterQQ: '999999',
    sourceMessageId: '3', messages, trigger: 'mention', signal }, { tools: () => [] }, '');
  assert.equal(answer.action, 'reply');
  assert.ok(answer.text.startsWith('在临沂市找到这些抓饭相关餐馆'));
  assert.ok(answer.diningRecommendations.length > 0);
  assert.ok(!answer.text.includes('位置卡片'));
  extractedRequest = { city: '', area: '', cuisine: '美食' };
  const noPlace = await answerSocial({ ...config, mode: 'agent' }, { groupId: '123456', requesterQQ: '999999',
    sourceMessageId: '5', messages: [message('5', '999999', '附近有没有抓饭，人均50元')], trigger: 'mention', signal }, {}, '');
  assert.equal(noPlace.diningFollowup.cuisine, '抓饭');
  assert.equal(noPlace.diningFollowup.budgetPerPerson, 50);
  specificGeocodes = [{ level: '市', city: '临沂市', formatted_address: '山东省临沂市', adcode: '371300', location: '118.35,35.10' }];
  const resumed = await answerSocial({ ...config, mode: 'agent' }, { groupId: '123456', requesterQQ: '999999',
    sourceMessageId: '6', messages: [message('6', '999999', '临沂')], trigger: 'followup',
    signal, diningFollowup: noPlace.diningFollowup }, {}, '');
  assert.match(resumed.text, /抓饭相关餐馆/);
  assert.match(resumed.text, /人均上限50元/);
  assert.equal(resumed.diningFollowup, null);
  assert.equal(requests.at(-1).searchParams.get('city'), '371300');
  specificGeocodes = undefined;
  const cardResumed = await answerSocial({ ...config, mode: 'agent' }, { groupId: '123456', requesterQQ: '999999',
    sourceMessageId: '7', messages: [message('7', '999999', '', location)], trigger: 'followup',
    signal, diningFollowup: noPlace.diningFollowup }, {}, '');
  assert.ok(cardResumed.diningRecommendations.length);
  assert.equal(requests.at(-1).pathname, '/v3/place/around');
  extractedRequest = { city: '西安', area: '吉祥地铁站', cuisine: '美食' };
  const stationMessage = message('4', '999999', '测试，西安吉祥地铁站附近有什么好吃的');
  stationMessage.timestamp = Date.now() + 90000;
  // The mock returns a campus outside the supplied city. It must be rejected
  // as unresolved, instead of querying food at an unrelated place.
  const station = await answerSocial({ ...config, mode: 'agent' }, { groupId: '123456', requesterQQ: '999999',
    sourceMessageId: '4', messages: [stationMessage], trigger: 'mention', signal }, { tools: () => [] }, '');
  assert.ok(!station.text.includes('想查哪个城市'));

  apiFailure = true;
  const failure = await searchRestaurants({ city: '临沂市', area: '', cuisine: '抓饭' }, signal);
  assert.equal(failure.status, 'unavailable');
  assert.ok(failure.message.includes('鉴权'));
  const aborted = new AbortController();
  aborted.abort();
  await assert.rejects(searchRestaurants({ city: '临沂', area: '', cuisine: '抓饭' }, aborted.signal));
  console.log('PASS city and landmark lookup, food extraction, ambiguous places, 5km bounds, budget and adoption, missing fields, real tool argument validation, card fallback and errors');
}
verify().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => {
  Module._load = originalLoad;
  global.fetch = originalFetch;
  for (const [name, value] of [['AMAP_API_KEY', originalKey], ['AMAP_WEB_SERVICE_KEY', originalWebKey]]) {
    if (value === undefined) delete process.env[name]; else process.env[name] = value;
  }
  fs.rmSync(fixture, { recursive: true, force: true });
});

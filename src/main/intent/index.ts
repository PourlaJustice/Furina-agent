const sportsEntity = /英雄[联聯]盟|世界[赛賽]|全球[总總]决[赛賽]|足球|[篮籃]球|[欧歐]冠|英超|西甲|中超|世界杯|世界盃|[网網]球|羽毛球|乒乓球|王者[荣榮]耀|无畏契约|無畏契約|\b(?:LOL|LPL|LCK|LEC|LCS|LCP|MSI|Worlds|NBA|NHL|NFL|ATP|WTA|F1|DOTA2?|CS2|CSGO|VALORANT|Major)\b/i;
const eventEntity = /世界[赛賽]|全球[总總]决[赛賽]|[欧歐]冠|英超|西甲|中超|世界杯|世界盃|\b(?:LPL|LCK|LEC|LCS|LCP|MSI|Worlds|NBA|NHL|NFL|ATP|WTA|F1|Major)\b/i;
const competition = /[赛賽]程|[赛賽]果|[赛賽]事|比[赛賽]|比分|[对對][阵陣]|[战戰][绩績报報][表榜]?|抽[签籤]|[开開][赛賽]|[赛賽]季|[赛賽]制|小[组組][赛賽]|瑞士[轮輪]|淘汰[赛賽]|季后[赛賽]|季後[賽赛]|(?:半|[总總])?[决決][赛賽]|职业联赛|職業聯賽|[选選]手|[战戰][队隊]|[积積]分榜|(?:第[几幾一二三四五六七八九十\d]+[轮輪]|[八四][强強])|\b(?:schedule|scores?|bracket|standings|results?|playoffs?|finals?|tournament)\b/i;
const contestQuestion = /[赛賽]|结果|結果|分析|[预預][测測]|[赢贏]|打|[输輸]|[谁誰]|[进進]展|[动動][态態]|[状狀][态態]|[数數]据|[几幾][点點比]|[晋晉][级級]|[发發][挥揮]|[对對][比陣阵]|[冠亚][军軍]|亞軍|[选選]禁|英雄池|[补補]丁|最新|怎[么麼]|ranking|predict|stats?|schedule|scores?|results?/i;
const matchup = /(?:^|[^a-zA-Z\d])(?=[A-Z\d]{0,7}[A-Z])[A-Z\d]{2,8}\s*(?:[对對打]|[vV][sS]\.?\s*)\s*(?=[A-Z\d]{0,7}[A-Z])[A-Z\d]{2,8}(?=$|[^a-zA-Z\d])/;
const hardwareComparison = /(?:处理器|處理器|显卡|顯卡|\b(?:CPU|GPU|SSD|HDD|RTX|GTX|RAM|AMD|Intel|NVIDIA)\b|手机|手機)/i;
const topicWithoutSports = /人[设設]|角色卡|餐[厅廳]|天[气氣]|[气氣][温溫]|歌曲|音[乐樂]|[屏螢]幕|截[图圖]|文件|私人|聊天[记記][录錄]|[记記]住/;
const privateOrTool = /本[机機]|桌面文件|[数數]据[库庫]|資料庫|截[图圖]|天[气氣]|[气氣][温溫]/;
export const genshinEntity = /原神|genshin(?: impact)?/i;
const genshinSubject = /版本|更新|(主[线線]|[剧劇]情|魔神|任[务務]|故事|角色|卡池|活[动動]|前瞻|攻略|技能|天[赋賦]|配[队隊]|[圣聖][遗遺]物|[复復]刻)|\b\d{1,2}\.\d{1,2}\s*版/i;
const explicitLookup = /[联聯]网|聯網|上网查|上網查|[网網]上|搜(?:一?[下搜]|索|尋|寻)|[查搜](?:一[下查]|[询詢])|帮我查|幫我查|查查|[查找](?:[资資]料|官方|[网網]页|網頁|[新訊]闻)|(?:look up|search the web)\b/i;
const currentFacts = /新[闻聞]|[热熱]搜|最新|[实實][时時]|[赛賽]程|比分|[战戰]报|[对對][阵陣]|(?:今天|最近|[刚剛]刚|[现現]在|目前|[当當]前|本周|本週|今晚|明天).{0,20}(?:[发發]生|消息|[动動][态態]|[热熱][点點]|[进進]展|[发發]布|上线|上線|更新|打折|特价|特價|多少[钱錢]|[价價]格|[胜勝]率|[排榜]名|新游)|(?:版本|[补補]丁|更新).{0,20}(?:改了|改[动動]|出什么|有什[么麼]|[发發]生|上[线線]|[说說]明)|\b(?:latest|patch notes|what(?:'s| is) new)\b/i;
const knowledgeQuestion = /是什么|什[么麼]是|有哪些|有哪[些個]|是[谁誰]|[谁誰][发發]明|[谁誰][创創]作|哪[年国國里裡]|[为為]什[么麼]|如何|怎[么麼]|原理|含[义義]|定[义義]|解[释釋]|[讲講][讲講]|[历歷]史|[区區][别別]|[对對]比|[资資]料|介[绍紹]|起源|作用|^(?:what|who|when|where|why|how)\b/i;
const personalContext = /我的|我家|我叫|我上次|咱[们們]|我[们們]的群|群友|群成[员員]|你[记記]得|你是[谁誰]|你喜[欢歡]|你[觉覺]得我|你叫什[么麼]|私人|[简簡][历歷]|本[机機]|桌面|本地|[数數]据[库庫]|[对對][话話][记記][录錄]|聊天[记記][录錄]|文件|截[图圖]|QQ[号號]|[邮郵]箱|住址|[真眞][实實]姓名|^(?:打[开開]|[读讀]取|播放|下[载載]|[创創]建|[删刪]除|保存|[设設]置提醒|[帮幫]我算|[计計]算)|(?:播放|[暂暫]停|切[换換]).{0,15}(?:歌曲|音[乐樂]|播放器)/i;

function isPersonalChoice(text: string): boolean {
  const personalAction = /玩|打(?:[两兩一二三四五六七八九十\d]+[把局]|[会會]|排位|游戏|遊戲)|排位|[开開]黑|睡|洗漱|休息|回宿舍|回家/;
  const choice = /[还還]是|或者|[选選](?:一?个|一?個|哪|什)|哪[个個].{0,6}(?:好玩|合[适適])|(?:干|幹|玩)什[么麼]|要不要|[该該]不[该該]|[该該].{0,8}(?:玩|睡)|[纠糾][结結]|帮我选|幫我選/;
  return (choice.test(text) && (personalAction.test(text) || /帮我选|幫我選|原神|[绝絕]区零|\b(?:LOL|ZZZ|2077)\b/i.test(text))) ||
    (/回宿舍|回家|今晚|一[会會]儿?|等[会會]儿?/.test(text) && /[1１][.)、）]|①/.test(text));
}

function isPersonalPlay(text: string): boolean {
  return /打(?:[一二两兩三四五六七八九十几幾\d]+[把局]|[会會]儿?|排位|匹配)|[开開]黑|[输輸][了掉]?[一二两兩三四五六七八九十几幾\d]+[把局]|[连連](?:跪|[输輸])|[玩耍][会會]|(?:刚刚|剛剛|我|今晚|今天|等[会會]).{0,8}(?:玩|上号|上號)/.test(text);
}

export function hasSportsEntity(text: string): boolean {
  return sportsEntity.test(text) || !hardwareComparison.test(text) && matchup.test(text);
}

export function wantsSportsResearch(text: string): boolean {
  if (topicWithoutSports.test(text)) return false;
  if (!hardwareComparison.test(text) && matchup.test(text)) return true;
  if (!hasSportsEntity(text) && !competition.test(text)) return false;
  if (competition.test(text)) {
    return (hasSportsEntity(text) || /[赛賽]程|[赛賽]果|比分|[对對][阵陣]|[决決][赛賽]|抽[签籤]|比[赛賽].{0,12}(?:[赢贏]|[预預][测測]|结果)/.test(text))
      && (!isPersonalPlay(text) || eventEntity.test(text) || /[赛賽]程|[赛賽]果|比分|[对對][阵陣]|职业|職業/.test(text));
  }
  return eventEntity.test(text) && contestQuestion.test(text) && !isPersonalPlay(text);
}

export function wantsGenshinResearch(text: string): boolean {
  if (!genshinEntity.test(text) || !genshinSubject.test(text)) return false;
  if (/(?:你|我)(?:最)?喜[欢歡].{0,20}(?:角色|主[线線]|[剧劇]情)|(?:你|我)最[爱愛].{0,20}(?:角色|主[线線]|[剧劇]情)/.test(text) &&
      !explicitLookup.test(text) && !currentFacts.test(text)) return false;
  return true;
}

export function isPublicKnowledgeQuestion(text: string): boolean {
  return !privateOrTool.test(text) && !personalContext.test(text) && (
    knowledgeQuestion.test(text) || /(?:评价|評價|分析).{1,50}(?:[游遊][戏戲]|作品|技[术術]|[电電]影|[剧劇]情)|(?:推荐|推薦).{0,16}(?:[游遊][戏戲]|[书書]籍)/.test(text)
  );
}

export type SearchIntent = {
  kind: 'sports' | 'genshin' | 'web' | 'knowledge' | 'choice' | 'chat';
  query: string;
  advice?: string;
};

// Keep the list of options together. Detach only clauses that independently ask for public information.
export function classifySearchIntent(text: string): SearchIntent {
  const trimmed = text.trim();
  const parts = trimmed.split(/\s*(?:[。！？?!；;\n]+|[，,]\s*(?=(?:顺便|順便|另外|再帮我|再幫我|也帮我|也幫我|查一下|联网|聯網|搜一下))|(?=顺便|順便))\s*/u).filter(Boolean);
  const isChoice = isPersonalChoice(trimmed);
  const requests = parts.flatMap<{ kind: 'sports' | 'genshin' | 'web'; part: string }>(part => {
    if (privateOrTool.test(part)) return [];
    if (wantsSportsResearch(part)) return [{ kind: 'sports', part }];
    if (isPersonalChoice(part) && !explicitLookup.test(part) && !currentFacts.test(part)) return [];
    if (wantsGenshinResearch(part)) return [{ kind: 'genshin', part }];
    if (explicitLookup.test(part) || currentFacts.test(part)) return [{ kind: 'web', part }];
    return [];
  });
  const first = requests[0];
  if (first) {
    const otherParts = parts.filter(part => !requests.some(request => request.part === part));
    const advice = isChoice && otherParts.length ? otherParts.join('\n') : undefined;
    const kind = requests.every(request => request.kind === first.kind) ? first.kind : 'web';
    const query = parts.length === 1 ? trimmed : requests.map(request => request.part).join('。');
    return { kind, query, advice };
  }
  if (isChoice) return { kind: 'choice', query: trimmed };
  if (isPersonalPlay(trimmed) || /好累[啊呀]?|真开心|真開心|我好[烦煩]|心情不好|好[难難][过過]/.test(trimmed)) {
    return { kind: 'chat', query: trimmed };
  }
  return { kind: isPublicKnowledgeQuestion(trimmed) ? 'knowledge' : 'chat', query: trimmed };
}

export function wantsSportsFollowup(text: string): boolean {
  return text.length <= 80 && (/^(?:(?:请|請|[帮幫]我)?再?(?:分析|[预預][测測]|搜|查)(?:一下|下)?[呢吧？?\s]*|(?:[现現]在|后[来來]|後來|接下来|接下來)呢[？?\s]*)$/.test(text)
    || /^(?:那|所以|然后|然後|接着|接著|再|重新|[预預][测測]|分析|[那这這]场|[那这這]場|[结結]果|比分|[数數]据|[对對][阵陣]|英雄池|[选選]禁|[补補]丁|[四八][强強]|[决決][赛賽]|前瞻|[几幾]比[几幾]|[谁誰][赢贏])/.test(text)
      && /[结結]果|[对對][阵陣]|[赢贏]|[谁誰]打[谁誰]|搜|查|最新|[数數]据|英雄池|[选選]禁|[补補]丁|[四八][强強]|[决決][赛賽]|前瞻|[几幾]比[几幾]|比分|[预預][测測]/.test(text));
}

export const CHOICE_GUIDANCE = '帮对方从给定选项里直接选一个，用芙宁娜的语气说一个具体理由。日常保持一到三句，理由可以体现自己的偏好、对方明确说过的喜好或当下情境。只在确有必要时加一个简短备选，不给各选项写报告，不捏造对方的习惯或今天的游戏活动。';
export const MIXED_SEARCH_GUIDANCE = '先简短回应个人选择，再补充与决定直接相关、已经核实的动态。即使动态未能核实，也要基于明确假设给出个人建议。群聊通常写三到五句。';

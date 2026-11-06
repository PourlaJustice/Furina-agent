type Evidence = { messageId: string; quote: string };
type Fact = { kind: string; text: string; evidence: Evidence[] };
type Impression = { habit: string; evidence: Evidence[]; updatedAt: number };
export type CardProfile = { name: string; facts: Fact[]; impressions: Impression[] };
const titles: Record<string, string> = { music: '音乐话题搭子', games: '游戏话题常客', curious: '爱追问的探索者', encouraging: '鼓励型伙伴', concise: '简洁表达派', detailed: '细节交流派', food: '美食话题搭子', humor: '轻松玩笑派', tech: '技术创作同好' };
const portraits: Record<string, string> = {
  music: '常聊音乐、点歌一类的话题，音乐是容易接上话的入口。',
  games: '游戏是聊天里的常见话题，聊到这一块时比较容易打开话匣子。',
  curious: '交流时常会追问原因，希望把事情弄明白。',
  encouraging: '互动里说过不少加油和鼓励的话。',
  concise: '表达过偏好简短回复，交流时适合直接说重点。',
  detailed: '表达过想听详细解释，比起一句结论，更想知道具体过程。',
  food: '常把话题聊到吃饭和美食，可以从口味、想吃什么聊起。',
  humor: '发言里常有轻松的玩笑和笑声，聊天气氛比较活泼。',
  tech: '经常交流技术或创作相关内容，这是熟悉的话题入口。',
};
function clean(text: string, max = 100): string {
  return Array.from(text.replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' ').trim()).slice(0, max).join('');
}
function preference(text: string, dislike = false): string {
  return clean(text.replace(dislike ? /^我(?:不喜欢|不喜歡|讨厌|討厭|不爱|不愛)/ : /^我(?:很|最|特别|特別|比较|比較|也)?(?:喜欢|喜歡|爱好|愛好)/, ''), 60);
}
const subjects: { label: string; pattern: RegExp }[] = [
  { label: '原神', pattern: /原神/ }, { label: '崩铁', pattern: /崩铁|崩鐵|星穹铁道|星穹鐵道/ },
  { label: '绝区零', pattern: /绝区零|絕區零/ }, { label: 'LOL', pattern: /英雄联盟|英雄聯盟|\bLOL\b/i },
  { label: '火影', pattern: /火影/ }, { label: '肉鸽', pattern: /肉鸽|肉鴿|roguelike/i },
  { label: '算法', pattern: /算法|动态规划|動態規劃|动规|動規|图论|圖論|数据结构|資料結構|Codeforces|\bACM\b|\bICPC\b/i },
  { label: '健身', pattern: /健身|深蹲|举铁|舉鐵/ }, { label: '甜点', pattern: /甜点|甜點|蛋糕|马卡龙|馬卡龍/ },
];
// Pure rendering of an existing member profile. No model completion, extra claims or copied example identities.
export function formatMemberCard(profile: CardProfile): string {
  const name = clean(profile.name, 60), ordered = [...profile.impressions].sort((a,b) => b.updatedAt - a.updatedAt);
  const likes = profile.facts.filter(f => f.kind === 'like'), dislikes = profile.facts.filter(f => f.kind === 'dislike');
  const warm = likes.some(f => /^(?:你|您|芙宁娜|芙寧娜|芙芙)[呀啊哦啦呢嘛～~!！。]*$/.test(preference(f.text)));
  const tags: string[] = [];
  const snippets = [...profile.facts.filter(f => f.kind !== 'preferred_name' && f.kind !== 'reply_preference').map(f => ({ quote: f.text, messageId: f.evidence[0]?.messageId ?? f.text })), ...ordered.flatMap(i => i.evidence)];
  for (const subject of subjects) {
    const explicit = likes.some(f => subject.pattern.test(preference(f.text)));
    const matching = snippets.filter(s => subject.pattern.test(s.quote));
    const distinct = matching.filter((s,n,all) => all.findIndex(other => other.messageId === s.messageId || other.quote === s.quote) === n);
    if (explicit) tags.push(subject.label + '爱好者');
    else if (distinct.length >= 3 && !dislikes.some(f => subject.pattern.test(f.text))) tags.push(subject.label + '话题常客');
  }
  tags.push(...ordered.map(i => titles[i.habit]).filter(Boolean));
  if (warm) tags.push('直球表达');
  const otherLikes = likes.map(f => preference(f.text)).filter(t => t && !/^(?:你|您|芙宁娜|芙寧娜|芙芙)[呀啊哦啦呢嘛～~!！。]*$/.test(t));
  if (!tags.length && otherLikes.length) tags.push(...otherLikes.slice(0,2).map(t => '喜欢' + clean(t, 22)));
  const uniqueTags = [...new Set(tags)].slice(0,8);
  const summary = [ordered.slice(0,2).map(i => titles[i.habit]).filter(Boolean).join('、'), otherLikes.length ? '喜欢' + otherLikes.slice(0,2).join('、') : warm ? '有过直接表达好感的互动' : ''].filter(Boolean).join('，');
  const lines = ['【' + name + '的群聊角色卡】', '', summary ? summary + '。' : '相处印象还在慢慢积累，先记下已经聊过的部分。'];
  if (uniqueTags.length) lines.push('', '核心标签：', uniqueTags.join(' / '));
  const portrait = ordered.slice(0,4).map(i => portraits[i.habit]).filter(Boolean);
  if (warm && !portrait.length) portrait.push('有过直白表达喜欢的互动；其他话题还没聊开，等熟悉一些再慢慢补上。');
  if (otherLikes.length) portrait.push('聊起' + otherLikes.slice(0,3).join('、') + '，是一个自然的话题入口。');
  if (dislikes.length) portrait.push('表达过不喜欢' + dislikes.slice(0,2).map(f => preference(f.text, true)).join('、') + '，聊天时可以留意。');
  if (portrait.length) lines.push('', '群内画像：', ...portrait);
  const current = profile.facts.filter(f => f.kind === 'current_topic').slice(0,3);
  if (current.length) lines.push('', '近期话题：', ...current.map(f => clean(f.text, 100)));
  const style = profile.facts.find(f => f.kind === 'reply_preference');
  if (style) lines.push('', '相处方式：', clean(style.text, 100));
  const quotes = [...new Set(snippets.map(s => clean(s.quote, 95)))].filter(Boolean).slice(0,3);
  if (quotes.length) lines.push('', '聊天片段：', ...quotes.map(q => '“' + q + '”'));
  return lines.join('\n');
}
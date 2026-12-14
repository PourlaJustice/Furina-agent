import './control.css';

type Result = { ok: boolean; data?: any; error?: string };
const api = (window as unknown as { furinaControl?: { state: () => Promise<Result>; action: (name: string, data: unknown) => Promise<Result> } }).furinaControl;
const app = document.querySelector<HTMLDivElement>('#app')!;
let state: any, page = 'overview', dirty = false, pending = false, keyword = '', knowledgeDoc: any;
let toastTimer: ReturnType<typeof setTimeout>;
const pages = [ ['overview','◈','总览'], ['qq','◎','QQ 机器人'], ['models','◇','模型服务'], ['tools','⊞','功能与工具'],
  ['media','◉','语音与生图'], ['persona','♡','人设与记忆'], ['knowledge','▤','知识库'], ['tasks','◷','提醒与待办'], ['logs','≡','运行记录'] ];
const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' })[c]!);
const time = (n: number) => new Date(n).toLocaleString('zh-CN', { hour12: false });
const tag = (text: string, good = false) => `<span class="tag ${good ? 'good' : ''}">${esc(text)}</span>`;
const input = (label: string, name: string, value: unknown, type = 'text', extra = '') => `<label class="field"><span>${label}</span><input name="${name}" type="${type}" value="${esc(value)}" ${extra}></label>`;
const password = (label: string, name: string, configured: boolean) => input(label, name, '', 'password', `autocomplete="new-password" placeholder="${configured ? '已配置 · 留空保留原值' : '未配置 · 可填写新Key'}"`);
const toggle = (label: string, name: string, checked: boolean, description = '') => `<label class="toggle-row"><span><b>${label}</b>${description ? `<small>${description}</small>` : ''}</span><input type="checkbox" name="${name}" ${checked ? 'checked' : ''}><i aria-hidden="true"></i></label>`;
const select = (label: string, name: string, value: string, values: [string,string][]) => `<label class="field"><span>${label}</span><select name="${name}">${values.map(([v,t]) => `<option value="${v}" ${v === value ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select></label>`;
const button = (label: string, action: string, cls = '') => `<button type="button" class="${cls}" data-action="${action}">${label}</button>`;
const save = (label = '保存并应用') => `<div class="form-foot"><span>密钥留空时保留现有配置</span><button type="submit" class="primary">${label}</button></div>`;
const panel = (title: string, subtitle: string, content: string) => `<section class="panel"><div class="panel-head"><h2>${title}</h2><p>${subtitle}</p></div>${content}</section>`;
const empty = (text: string) => `<div class="empty">${text}</div>`;
function notify(text: string, error = false) { const toast = document.querySelector('#toast')!; toast.textContent = text; toast.className = 'show' + (error ? ' error' : ''); clearTimeout(toastTimer); toastTimer = setTimeout(() => toast.className = '', 5500); }
async function call(name: string, values?: unknown, revision?: string) {
  if (!api) throw Error('请从桌宠的“打开控制台”入口打开。');
  const result = await api.action(name, { values, revision }); if (!result.ok) throw Error(result.error); return result.data;
}
async function refresh(force = false) {
  if (!api) { app.innerHTML = '<div class="unavailable"><h1>芙宁娜控制台</h1><p>请从系统托盘选择“打开控制台”，或使用“打开控制台.bat”。</p></div>'; return; }
  try { const result = await api.state(); if (!result.ok) throw Error(result.error);
    if (dirty && !force) { runtime(result.data); return; }
    state = result.data; render();
  } catch (e) { if (!state) app.innerHTML = `<div class="unavailable"><h1>暂时无法读取控制台</h1><p>${esc((e as Error).message)}</p><button id="retry">重试</button></div>`; document.querySelector('#retry')?.addEventListener('click', () => refresh(true)); notify((e as Error).message, true); }
}
function runtime(s: any) { document.querySelectorAll('[data-connection]').forEach(el => { el.textContent = s.qq.connected ? 'QQ 已连接' : s.qq.running ? 'QQ 连接中' : 'QQ 已停止'; el.className = 'connection ' + (s.qq.connected ? 'online' : ''); }); }
function go(next: string) { if (dirty && !confirm('当前有未保存的修改，确定离开吗？')) return; dirty = false; page = next; keyword = ''; void refresh(true).then(() => window.scrollTo(0,0)); }
function feature(title: string, subtitle: string, icon: string, destination: string, enabled: boolean, detail: string) {
  return `<article class="feature" data-feature="${esc(title + subtitle + detail + (title === '图片生成' ? ' 生图 绘画' : ''))}"><div class="feature-top"><div class="feature-icon">${icon}</div>${tag(enabled ? '已启用' : '未启用', enabled)}</div><h3>${title}</h3><p>${subtitle}</p><div class="feature-bottom"><span>${esc(detail)}</span><button data-page="${destination}">管理 <span>↗</span></button></div></article>`;
}
function overview() {
  const s = state;
  return `<div class="hero"><div><span class="eyebrow">FURINA / CONTROL CENTER</span><h2>一切就绪，让舞台亮起来。</h2><p>聊天、群聊、工具与创作，在这里轻松掌控。</p><div class="hero-actions">${button(s.qq.running ? '重新连接 QQ' : '启动 QQ 接入', s.qq.running ? 'qq-restart' : 'qq-start', 'primary')}${button('QQ 设置', 'go-qq')}</div></div><div class="hero-art" aria-hidden="true"><span>✧</span><i>F</i><b>✦</b></div></div>
  <div class="metrics"><div><span>QQ 接入</span><strong>${s.qq.connected ? '已连接' : s.qq.running ? '连接中' : '已停止'}</strong><small>WS ${s.qq.wsConnected ? '在线' : '未连接'}</small></div><div><span>允许的群聊</span><strong>${s.qq.allowedGroups.length}<em> 个群</em></strong><small>仅在白名单群运行</small></div><div><span>在线工具服务</span><strong>${s.tools.servers.filter((x: any) => x.connected).length}<em> / ${s.tools.servers.length}</em></strong><small>${s.tools.count} 个可调用工具</small></div><div><span>当前聊天模型</span><strong class="model-value">${esc(s.chat.model)}</strong><small>生图与语音独立配置</small></div></div>
  <div class="section-heading"><div><h2>我的功能</h2><p>已接入的能力，点击卡片进行管理</p></div><label class="search"><span>⌕</span><input id="feature-search" placeholder="搜索功能…" value="${esc(keyword)}" aria-label="搜索功能"></label></div><div class="features">
  ${feature('QQ 自然群聊','启停机器人，管理群白名单、主动接话和高峰规则。','◎','qq',s.qq.enabled,s.qq.allowedGroups.length + ' 个群聊')}
  ${feature('模型服务','管理聊天模型、API地址和独立的识图服务。','◇','models',!!s.chat.model,s.chat.model)}
  ${feature('MCP 工具','天气、音乐、文件、数据库等已有工具服务。','⊞','tools',s.tools.count > 0,s.tools.count + ' 个工具')}
  ${feature('图片生成','输入画面描述，让芙芙生成图片并发到群里。','✧','media',s.image.enabled,s.image.model)}
  ${feature('语音与表情','调整朗读音色、QQ语音模式和表情收藏。','◉','media',s.qq.voiceEnabled,s.qq.voiceMode === 'auto' ? '自然语音' : '受控语音')}
  ${feature('联网与附近美食','公开网页检索、赛事分析和附近餐馆推荐。','⌁','tools',s.network.enabled,s.network.mapKeyConfigured ? '地图已配置' : '可配置地图服务')}
  ${feature('人设与成员记忆','编辑群聊人设，控制成员长期记忆开关。','♡','persona',s.qq.memoryEnabled,'按群和成员隔离')}
  ${feature('公开知识库','查看并编辑可向群成员公开的资料。','▤','knowledge',s.knowledge.files.length > 0,s.knowledge.files.length + ' 份公开文件')}
  ${feature('提醒与待办','查看桌面及群提醒，添加自己的日程与待办。','◷','tasks',true,'电脑运行时触发')}
  </div>`;
}
function qq() {
  const q = state.qq;
  return `<div class="connection-panel"><div><span class="status-dot ${q.connected ? 'on' : ''}"></span><strong>${q.connected ? 'QQ 机器人已连接' : q.running ? 'Agent已启动，等待QQ连接' : 'QQ Agent已停止'}</strong><p>在 SnowLuma 加载机器人 QQ。这里控制芙宁娜的消息接入。</p></div><div class="actions">${button('启动接入','qq-start','primary')}${button('重新连接','qq-restart')}${button('停止接入','qq-stop','danger')}${button('SnowLuma 登录管理','qq-gateway-open')}</div></div>
  <form id="qq-form">${panel('群聊设置','保存时会重新加载正在运行的QQ Agent。SnowLuma无需退出。',`
  ${toggle('启用 QQ 接入','enabled',q.enabled)}<div class="form-grid">${select('运行模式','mode',q.mode,[['agent','Agent · 聊天与工具'],['chat','Chat · 纯聊天'],['echo','Echo · 收发测试']])}${input('OneBot WebSocket 地址','wsUrl',q.wsUrl)}${password('OneBot Token','token',q.tokenConfigured)}</div>
  <label class="field"><span>群白名单</span><textarea name="allowedGroups" rows="5" placeholder="每行一个群号，保留现有群号可继续接入" required>${esc(q.allowedGroups.join('\n'))}</textarea><small>仅修改允许回复的群，不会自动邀请机器人加入群。</small></label>`)}
  ${panel('对话与媒体','高峰窗口沿用现有时段：' + q.peakWindows.map((v: any) => v.start + '–' + v.end).join('、'),`
  ${toggle('允许未被 @ 时自然接话','allowUnmentioned',q.allowUnmentioned,'关闭后只处理直接触发的对话。')}${toggle('高峰时段仅被 @ 才回复','peakOnly',q.peakOnly,'适用于所有成员，保留原有时段和节假日配置。')}
  <div class="form-grid">${input('参与阈值（0–1，越高越谨慎）','participationScoreThreshold',q.participationScoreThreshold,'number','min="0" max="1" step="0.05" required')}${input('主动接话间隔（秒）','proactiveCooldownSeconds',q.proactiveCooldownSeconds,'number','min="5" max="3600" required')}${input('每5分钟主动回复上限','proactiveMaxPerFiveMinutes',q.proactiveMaxPerFiveMinutes,'number','min="1" max="20" required')}</div>
  ${toggle('成员长期记忆','memoryEnabled',q.memoryEnabled,'关闭记录不会删除已有记忆。')}${toggle('使用真实表情包','stickersEnabled',q.stickersEnabled)}${toggle('自动收藏合适的表情','autoCollect',q.autoCollect)}${toggle('每天收藏两张自己喜欢的表情','dailyCollect',q.dailyCollect,'按北京时间计数；从白名单群的真实表情中挑选，重复不计数。')}<p class="help">每日进度：${q.dailyStickers ? esc(q.dailyStickers.completed) + '/2 · ' + esc(q.dailyStickers.state) : '等待Agent运行后同步'}。需要同时开启表情与自动收藏。</p>${toggle('启用QQ群语音','voiceEnabled',q.voiceEnabled)}
  ${select('QQ群语音模式','voiceMode',q.voiceMode,[['auto','自然语音 · 可以主动使用'],['requested','按要求发语音'],['off','仅文字']])}${save('保存并重新加载QQ')}`)}</form>`;
}
function models() {
  const c = state.chat, vision = state.tools.servers.find((s: any) => s.name === 'qwen-vision');
  return `<div class="notice">聊天、识图、生图、语音是独立的模型配置；保存某一项不会自动替换其他模型。</div>
  <form id="chat-form">${panel('聊天模型','桌面聊天与QQ群Agent共享这项设置，下一轮请求读取新配置。',`<div class="form-grid">${select('服务商','provider',c.provider,[['deepseek','DeepSeek'],['qwen','阿里云百炼'],['kimi','Kimi'],['glm','智谱'],['openrouter','OpenRouter'],['custom','自定义兼容服务']])}${input('模型名称','model',c.model,'text','required')}${input('API Base URL','baseUrl',c.baseUrl,'url','required')}${password('API Key','apiKey',c.keyConfigured)}</div>${save()}`)}</form>
  ${vision ? `<form id="vision-form">${panel('独立识图服务','通过已有qwen-vision MCP服务识别群图片；应用后重连工具。',`${toggle('启用独立识图','enabled',vision.enabled)}${input('百炼视觉模型','model',vision.model,'text','required')}${save('保存并重连工具')}`)}</form>` : empty('尚未配置独立识图MCP服务。')}`;
}
function tools() {
  return `<div class="section-heading"><div><h2>已接入的 MCP 服务</h2><p>管理已有服务；不从网络安装未知插件。</p></div>${tag(state.tools.count + ' 个可用工具',true)}</div><div class="features tool-grid">${state.tools.servers.map((s: any) => `<article class="feature"><div class="feature-top"><div class="feature-icon">⊞</div>${tag(s.connected ? '已连接' : s.enabled ? '未连接' : '已停用',s.connected)}</div><h3>${esc(s.name)}</h3><p>${esc(s.model || s.transport + ' 工具服务')}</p><div class="feature-bottom"><span>更改后重连现有工具</span><button class="${s.enabled ? '' : 'primary'}" data-server="${esc(s.name)}" data-enable="${!s.enabled}">${s.enabled ? '停用' : '启用'}</button></div></article>`).join('')}</div>
  <form id="network-form">${panel('联网搜索与地图','保留现有Key，也可以填写新Key替换；不在界面显示原密钥。',`${toggle('启用联网搜索与地图','enabled',state.network.enabled)}<div class="form-grid">${password('Tavily 搜索 Key','tavilyApiKey',state.network.searchKeyConfigured)}${password('高德地图 Web服务 Key','amapApiKey',state.network.mapKeyConfigured)}</div><p class="help">无Tavily Key时使用现有免Key搜索；附近美食需要发起者分享位置或提供明确地标。</p>${save()}`)}</form>`;
}
function media() {
  const i = state.image, t = state.tts;
  return `<form id="image-form">${panel('AI 图片生成','QQ群发送“@芙宁娜 帮我画一张……”即可。按服务商规则计费，一次生成一张。',`${toggle('开启文字生图','enabled',i.enabled)}<div class="form-grid">${input('生图模型（qwen-image系列）','model',i.model,'text','required')}${select('地域','region',i.region,[['beijing','北京'],['singapore','新加坡']])}${select('图片尺寸','size',i.size,[['1024*1024','正方形 1024 × 1024'],['1536*1024','横图 1536 × 1024'],['1024*1536','竖图 1024 × 1536']])}${input('每人冷却（秒）','userCooldownSeconds',i.userCooldownSeconds,'number','min="10" max="3600" required')}${input('同群冷却（秒）','groupCooldownSeconds',i.groupCooldownSeconds,'number','min="5" max="3600" required')}${password('百炼 Key（可复用现有识图Key）','apiKey',i.keyConfigured)}</div>${save()}`)}</form>
  <form id="tts-form">${panel('语音朗读 · MiniMax','设置桌面与QQ群共用的语音音色。QQ群是否自动使用语音，在QQ设置中调整。',`${toggle('启用桌面语音朗读','enabled',t.enabled)}<div class="form-grid">${select('语音模型','model',t.model,[['speech-2.8-hd','speech-2.8-hd'],['speech-2.8-turbo','speech-2.8-turbo']])}${input('音色 ID','voiceId',t.voiceId)}${input('语速（0.5–2）','speed',t.speed,'number','min="0.5" max="2" step="0.1" required')}${input('音量（0–2）','volume',t.volume,'number','min="0" max="2" step="0.1" required')}${password('MiniMax Key','apiKey',t.keyConfigured)}</div>${save()}`)}</form>
  ${panel('表情与本地翻唱','使用已有的QQ收藏和本地生成曲库。',`<div class="actions">${button('配置QQ表情与语音模式','go-qq')}${button('打开翻唱目录','folder-covers')}</div>`)}`;
}
function persona() {
  return `<form id="persona-form">${panel('QQ群专用人设','只编辑QQ群提示词；不会改动桌宠的系统提示词。',`<label class="field"><span>角色设定 · Markdown</span><textarea class="code-editor" name="persona" rows="19" maxlength="12000" required>${esc(state.persona)}</textarea></label><div class="form-foot"><span>下一轮对话读取保存后的内容</span><button class="primary" type="submit">保存人设</button></div>`)}</form>
  ${panel('成员长期记忆','按群与成员分别保存。暂停记录不会删除历史资料。',`<div class="setting-summary"><span>当前状态</span>${tag(state.qq.memoryEnabled ? '已开启' : '已关闭',state.qq.memoryEnabled)}</div><p class="help">成员可以在QQ群使用 /my-memory、/remember、/memory-delete 和 /forget-me 管理自己的记忆。这里不批量清空成员档案。</p><div class="actions">${button('调整记忆开关','go-qq')}${button('打开本机记忆目录','folder-memory')}</div>`)}`;
}
function knowledge() {
  const files = state.knowledge.files, desktop = state.knowledge.desktop;
  return `<div class="notice">QQ群公开资料与桌面私人知识库分开保存。这里的编辑器只允许打开 knowledge-qq 内已有的普通文本文件。</div>
  ${panel('QQ群公开知识库',`${files.length} 份文件 · 更新后下一次检索读取新内容`, `<div class="actions">${button('打开公开目录','folder-knowledge')}</div><div class="file-list">${files.length ? files.map((f: any) => `<button class="file-row" data-file="${esc(f.name)}"><span>▤ ${esc(f.name)}</span><small>${(f.bytes/1024).toFixed(1)} KB　编辑 ↗</small></button>`).join('') : empty('暂无公开资料，可打开目录添加 .md 或 .txt 文件。')}</div>`)}
  ${knowledgeDoc ? `<form id="knowledge-form">${panel(esc(knowledgeDoc.name),'只将可公开给群友的资料保存到这里。',`<textarea class="code-editor" name="content" rows="15">${esc(knowledgeDoc.content)}</textarea><div class="form-foot"><span>保存前会检查文件是否被其他程序修改</span><button type="submit" class="primary">保存公开资料</button></div>`)}</form>` : ''}
  ${panel('桌面知识库','只显示索引概况；私人资料不会因此共享到QQ群。',`<div class="summary-line"><strong>${desktop.files?.length ?? 0}</strong> 份文件　<strong>${desktop.chunkCount ?? 0}</strong> 个分块　${tag(desktop.embedding ?? '状态未知')}</div><p class="help">导入私人文档请使用现有桌面聊天中的知识库设置。</p>`)}`;
}
function tasks() {
  const t = state.tasks, q = state.qqTasks;
  return `<div class="columns"><form id="todo-form">${panel('添加待办','记录桌面侧的待办事项。',`${input('待办内容','text','','text','required maxlength="500"')}<button class="primary" type="submit">添加待办</button>`)}</form><form id="reminder-form">${panel('设置桌面提醒','电脑与桌宠需要保持运行。',`${input('提醒内容','text','','text','required maxlength="500"')}${input('时间','time','','text','required placeholder="如：10分钟后、明天09:00"')}<button class="primary" type="submit">添加提醒</button>`)}</form></div>
  ${panel('桌面待办','完成后保留记录。', (t.todos ?? []).slice().reverse().slice(0,40).map((v: any) => `<div class="list-row"><span class="${v.done ? 'muted strike' : ''}">${esc(v.text)}</span>${v.done ? tag('已完成',true) : `<button data-done="${esc(v.id)}">完成</button>`}</div>`).join('') || empty('目前没有待办。'))}
  ${panel('桌面提醒','取消通过原有提醒管理器执行。', (t.reminders ?? []).filter((r: any) => !r.fired).map((v: any) => `<div class="list-row"><div>${esc(v.text)}<small>${time(v.dueAt)}</small></div><button data-cancel="${esc(v.id)}">取消</button></div>`).join('') || empty('没有待触发的桌面提醒。'))}
  ${panel('QQ群提醒 · 只读','按群和创建者查看。取消请在对应QQ群用原有提醒指令操作，避免绕过成员身份管理。', (q.reminders ?? []).filter((r: any) => r.delivery === 'scheduled').slice(0,40).map((v: any) => `<div class="list-row"><div>${esc(v.text)}<small>群 ${esc(v.groupId)} · 成员 ${esc(v.creatorQQ)} · ${time(v.dueAt)}</small></div>${tag('待触发')}</div>`).join('') || empty('没有已排定的群提醒。'))}`;
}
function logs() {
  return `${panel('控制台操作记录','本次桌宠进程中的操作记录，不展示群聊天正文、Key或图片下载签名。', state.events.length ? state.events.map((e: any) => `<div class="list-row"><div>${esc(e.message)}<small>${time(e.at)}</small></div>${tag(e.ok ? '完成' : '失败', e.ok)}</div>`).join('') : empty('还没有控制台操作记录。'))}
  ${panel('连接诊断','连接中不等于已登录QQ，状态来自本机Agent心跳。',`<div class="diagnostics"><div>QQ Agent ${tag(state.qq.running ? '运行中' : '已停止',state.qq.running)}</div><div>WebSocket ${tag(state.qq.wsConnected ? '已连接' : '未连接',state.qq.wsConnected)}</div><div>QQ 在线状态 ${tag(state.qq.connected ? '已确认在线' : '尚未确认',state.qq.connected)}</div><div>最后心跳 ${state.qq.lastUpdate ? time(state.qq.lastUpdate) : '暂无当前进程的有效心跳'}</div></div><div class="actions">${button('重新连接QQ','qq-restart')}${button('打开项目目录','folder-project')}</div>`)}`;
}
const views: Record<string, () => string> = { overview, qq, models, tools, media, persona, knowledge, tasks, logs };
function render() {
  const title = pages.find(x => x[0] === page)![2];
  app.innerHTML = `<aside><div class="brand"><div class="brand-mark">F</div><div><strong>芙宁娜</strong><span>CONTROL CENTER</span></div></div><p class="nav-label">工作空间</p><nav>${pages.map(([p,i,t]) => `<button class="nav-item ${page === p ? 'active' : ''}" data-page="${p}"><span>${i}</span>${t}${p === 'qq' ? '<i class="nav-dot"></i>' : ''}</button>`).join('')}</nav><div class="sidebar-foot"><span class="mini-mark">✧</span><div>本地控制台<small>Furina Agent · v1</small></div></div></aside>
  <main><header><div class="breadcrumb">工作空间 <span>/</span> ${title}</div><div class="header-actions"><span data-connection class="connection"></span><button data-action="refresh" aria-label="刷新状态">↻ 刷新</button></div></header><div class="content"><div class="page-heading"><div><span class="eyebrow">FURINA AGENT</span><h1>${page === 'overview' ? '控制台总览' : title}</h1><p>${page === 'overview' ? '把复杂的配置，变成简单的日常操作。' : '管理现有功能，所有操作仅在本机执行。'}</p></div><span id="edit-state">状态每6秒刷新</span></div>${state.errors.map((s: string) => `<div class="notice warning">${esc(s)}</div>`).join('')}${views[page]()}
  <footer>✧ 芙宁娜的后台舞台 <span>配置保存在本机 · 原密钥不回显</span></footer></div></main>`;
  runtime(state); wire(); filterFeatures();
}
function filterFeatures() { document.querySelectorAll<HTMLElement>('[data-feature]').forEach(el => el.hidden = !el.dataset.feature!.toLowerCase().includes(keyword.toLowerCase())); }
async function execute(action: string, values?: unknown, revision?: string) {
  if (dirty && (['qq-stop','qq-start','qq-restart'].includes(action) || (action === 'mcp-save' && page === 'tools')) && !confirm('该操作将放弃页面上未保存的修改，确定继续吗？')) return;
  const preserveEdits = dirty && (action === 'open-folder' || action === 'qq-gateway-open');
  if (pending) return; pending = true; app.classList.add('pending');
  const editState = document.querySelector('#edit-state'); if (editState) editState.textContent = '正在应用，请稍候…';
  (document.activeElement as HTMLElement | null)?.blur();
  app.querySelectorAll('form').forEach(form => form.inert = true);
  try { const data = await call(action, values, revision); if (!preserveEdits) dirty = false; notify(data?.message ?? '操作完成'); if (!preserveEdits) await refresh(true); return data; }
  catch (e) { notify((e as Error).message, true); }
  finally { pending = false; app.classList.remove('pending'); app.querySelectorAll('form').forEach(form => form.inert = false); const status=document.querySelector('#edit-state'); if(status)status.textContent=dirty?'● 有未保存的更改':'状态每6秒刷新'; }
}
function wire() {
  document.querySelectorAll<HTMLButtonElement>('[data-page]').forEach(b => b.onclick = () => go(b.dataset.page!));
  document.querySelectorAll<HTMLButtonElement>('[data-action]').forEach(b => b.onclick = () => {
    const action = b.dataset.action!; if (action === 'refresh') { if (!dirty || confirm('放弃未保存修改并刷新？')) { dirty = false; void refresh(true); } }
    else if (action.startsWith('go-')) go(action.slice(3));
    else if (action.startsWith('folder-')) void execute('open-folder', action.slice(7));
    else void execute(action);
  });
  document.querySelector<HTMLInputElement>('#feature-search')?.addEventListener('input', e => { keyword = (e.target as HTMLInputElement).value; filterFeatures(); });
  document.querySelectorAll('form').forEach(form => {
    form.oninput = () => { dirty = true; document.querySelector('#edit-state')!.textContent = '● 有未保存的更改'; };
    form.onsubmit = e => { e.preventDefault(); const data: any = Object.fromEntries(new FormData(form));
      form.querySelectorAll<HTMLInputElement>('input[type=checkbox]').forEach(i => data[i.name] = i.checked);
      form.querySelectorAll<HTMLInputElement>('input[type=number]').forEach(i => data[i.name] = Number(i.value));
      const map: Record<string,[string,string]> = { 'qq-form':['qq-save','qq-bot.json'], 'chat-form':['chat-save','chat'], 'network-form':['network-save','qq-network.json'], 'image-form':['image-save','qq-imagegen.json'], 'tts-form':['tts-save','tts'] };
      if (form.id === 'qq-form') data.allowedGroups = data.allowedGroups.split(/[\s,，;；]+/).filter(Boolean);
      if (map[form.id]) { const [name,key] = map[form.id]; void execute(name,data,state.revisions[key]); }
      else if (form.id === 'vision-form') void execute('mcp-save', { name:'qwen-vision', ...data }, state.revisions['mcp-servers.json']);
      else if (form.id === 'persona-form') void execute('persona-save',data.persona,state.revisions['qq-persona.md']);
      else if (form.id === 'knowledge-form') void execute('knowledge-save', { name:knowledgeDoc.name,content:data.content }, knowledgeDoc.revision).then(result => { if (result) { knowledgeDoc = undefined; render(); } });
      else if (form.id === 'todo-form') void execute('task-add',data);
      else if (form.id === 'reminder-form') void execute('reminder-add',data);
    };
  });
  const chatForm = document.querySelector<HTMLFormElement>('#chat-form');
  chatForm?.querySelector<HTMLSelectElement>('[name=provider]')?.addEventListener('change', event => {
    const presets: Record<string,[string,string]> = { deepseek:['deepseek-chat','https://api.deepseek.com'], qwen:['qwen3.8-flash','https://dashscope.aliyuncs.com/compatible-mode/v1'], kimi:['moonshot-v1-8k','https://api.moonshot.cn/v1'], glm:['glm-4-flash','https://open.bigmodel.cn/api/paas/v4'], openrouter:['openrouter/auto','https://openrouter.ai/api/v1'], custom:['',''] };
    const [model,url] = presets[(event.target as HTMLSelectElement).value];
    (chatForm.elements.namedItem('model') as HTMLInputElement).value = model;
    (chatForm.elements.namedItem('baseUrl') as HTMLInputElement).value = url;
    (chatForm.elements.namedItem('apiKey') as HTMLInputElement).value = '';
  });
  document.querySelectorAll<HTMLButtonElement>('[data-server]').forEach(b => b.onclick = () => { void execute('mcp-save',{ name:b.dataset.server, enabled:b.dataset.enable === 'true' },state.revisions['mcp-servers.json']); });
  document.querySelectorAll<HTMLButtonElement>('[data-file]').forEach(b => b.onclick = async () => {
    if (dirty && !confirm('放弃未保存的修改并打开其他文件？')) return;
    try { knowledgeDoc = { name:b.dataset.file, ...await call('knowledge-read',{ name:b.dataset.file }) }; dirty = false; render(); document.querySelector('#knowledge-form')?.scrollIntoView({ behavior:'smooth' }); }
    catch (e) { notify((e as Error).message,true); }
  });
  document.querySelectorAll<HTMLButtonElement>('[data-done]').forEach(b => b.onclick = () => { void execute('task-done',{ id:b.dataset.done }); });
  document.querySelectorAll<HTMLButtonElement>('[data-cancel]').forEach(b => b.onclick = () => { void execute('reminder-cancel',{ id:b.dataset.cancel }); });
}
window.addEventListener('beforeunload', event => { if (dirty) { event.preventDefault(); event.returnValue = ''; } });
void refresh(); setInterval(() => { if (!pending && !document.hidden) void refresh(); },6000);

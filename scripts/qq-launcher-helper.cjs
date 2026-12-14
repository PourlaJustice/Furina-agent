// 只读取本机配置和健康状态；不向群发送消息，不输出Token。
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');

function json(file) { return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')); }
function load(root) {
  const settings = json(path.join(root, 'qq-launcher.json'));
  const qq = json(path.join(root, 'qq-bot.json'));
  if (qq.enabled !== true) throw new Error('QQ_DISABLED');
  if (!['echo', 'chat', 'agent'].includes(qq.mode)) throw new Error('QQ_MODE_INVALID');
  if (typeof qq.token !== 'string' || !qq.token.trim()) throw new Error('ONEBOT_TOKEN_EMPTY');
  const ws = new URL(qq.wsUrl);
  if (ws.protocol !== 'ws:' || !['127.0.0.1', 'localhost'].includes(ws.hostname) || ws.pathname !== '/') throw new Error('ONEBOT_URL_INVALID');
  if (!Array.isArray(qq.allowedGroups) || !qq.allowedGroups.length) throw new Error('GROUPS_EMPTY');
  if (settings.provider !== 'snowluma') throw new Error('SNOWLUMA_PROVIDER_REQUIRED');
  const botQQ = String(settings.botQQ ?? '').trim();
  if (!/^\d{5,10}$/.test(botQQ) || qq.expectedBotQQ !== botQQ || qq.gateway !== 'snowluma') throw new Error('BOT_ACCOUNT_INVALID');
  const webUiPort = settings.snowlumaWebUiPort;
  if (!Number.isInteger(webUiPort) || webUiPort < 1024 || webUiPort > 65535 || webUiPort === Number(ws.port)) throw new Error('WEBUI_PORT_INVALID');
  if (!ws.port || ws.search || ws.hash || ws.username || ws.password) throw new Error('ONEBOT_URL_INVALID');
  if (typeof settings.snowlumaDirectory !== 'string' || !path.isAbsolute(settings.snowlumaDirectory)) throw new Error('SNOWLUMA_PATH_INVALID');
  const snowluma = path.resolve(settings.snowlumaDirectory);
  const timeout = Math.min(600, Math.max(30, Number(settings.startupTimeoutSeconds) || 180));
  return { settings, qq, ws, webUiPort, timeout, botQQ, snowluma };
}

function runtime(root) {
  const file = path.join(process.env.APPDATA || path.join(process.env.USERPROFILE, 'AppData/Roaming'), 'furina-agent/qq-bot/runtime.json');
  let state = null;
  try { state = json(file); } catch { /* 旧版本或尚未启动 */ }
  return { file, state, fresh: !!state && Date.now() - state.updatedAt < 45_000 && Date.now() >= state.updatedAt };
}

function fingerprint(root) {
  const entries = [];
  function visit(directory) {
    for (const item of fs.readdirSync(directory, { withFileTypes: true })) {
      const file = path.join(directory, item.name);
      if (item.isSymbolicLink()) continue;
      if (item.isDirectory()) visit(file);
      else if (item.isFile()) { const stat = fs.statSync(file); entries.push(`${path.relative(root, file)}:${stat.size}:${stat.mtimeMs}`); }
    }
  }
  visit(path.join(root, 'src'));
  for (const file of ['package.json', 'package-lock.json', 'tsconfig.main.json', 'tsconfig.preload.json', 'vite.config.ts']) {
    const stat = fs.statSync(path.join(root, file)); entries.push(`${file}:${stat.size}:${stat.mtimeMs}`);
  }
  return createHash('sha256').update(entries.sort().join('\n')).digest('hex');
}

function inspect(root) {
  const value = load(root);
  const stamp = fingerprint(root);
  let previous = null;
  try { previous = json(path.join(root, 'dist/qq-launcher-build.json')); } catch { /* 首次构建 */ }
  const outputs = ['dist/main/main/index.js', 'dist/main/main/qq/index.js', 'dist/preload/preload/index.js', 'dist/renderer/index.html'];
  const needsBuild = previous?.fingerprint !== stamp || outputs.some((file) => !fs.existsSync(path.join(root, file)));
  const status = runtime(root);
  return {
    ok: true, root, snowlumaDirectory: value.snowluma,
    snowlumaNode: path.join(value.snowluma, 'node.exe'),
    snowlumaEntry: path.join(value.snowluma, 'index.mjs'),
    snowlumaHome: path.join(root, '.snowluma-furina'),
    oneBotPort: Number(value.ws.port),
    botQQ: value.botQQ, qqExecutable: value.settings.qqExecutable,
    mode: value.qq.mode, allowedGroups: value.qq.allowedGroups,
    conversationVersion: value.qq.conversation?.version || 1,
    qqConfigStamp: createHash('sha256').update(JSON.stringify(value.qq)).digest('hex'),
    webUiPort: value.webUiPort, startupTimeoutSeconds: value.timeout,
    openQQ: value.settings.openQQ !== false,
    electron: path.join(root, 'node_modules/electron/dist/electron.exe'),
    needsBuild, fingerprint: stamp,
    runtimeFile: status.file, runtime: status.state, runtimeFresh: status.fresh,
    qqModuleStamp: fs.existsSync(path.join(root, 'dist/main/main/qq/index.js'))
      ? fs.statSync(path.join(root, 'dist/main/main/qq/index.js')).mtimeMs : 0,
  };
}

const actions = ['get_login_info', 'get_status', 'get_version_info'];

function probeOneBot(root, Socket = WebSocket) {
  const value = load(root);
  return new Promise((resolve) => {
    let finished = false;
    let socket;
    const results = {};
    const finish = (result) => {
      if (finished) return; finished = true; clearTimeout(timer);
      try { socket?.close(); } catch { /* 已关闭 */ }
      resolve(result);
    };
    const timer = setTimeout(() => finish({ ready: false, reason: 'ONEBOT_TIMEOUT' }), 4000);
    const url = new URL(value.qq.wsUrl); url.searchParams.set('access_token', value.qq.token);
    try { socket = new Socket(url); } catch { finish({ ready: false, reason: 'ONEBOT_CONNECT_FAILED' }); return; }
    socket.addEventListener('open', () => {
      for (const action of actions) socket.send(JSON.stringify({ action, params: {}, echo: action }));
    });
    socket.addEventListener('message', (event) => {
      let message;
      try { message = JSON.parse(String(event.data)); } catch { return; }
      if (!actions.includes(message.echo)) return;
      if (message.status !== 'ok' || Number(message.retcode) !== 0) {
        finish({ ready: false, reason: 'ONEBOT_API_FAILED', retcode: Number(message.retcode) }); return;
      }
      results[message.echo] = message.data;
      if (results.get_login_info && results.get_status && results.get_version_info) {
        const identityMatches = String(results.get_login_info.user_id) === value.botQQ;
        const online = results.get_status.online === true;
        const providerMatches = results.get_version_info.app_name === 'SnowLuma';
        finish({ ready: providerMatches && identityMatches && online, online, identityMatches,
          reason: !providerMatches ? 'WRONG_PROVIDER' : !identityMatches ? 'BOT_ACCOUNT_MISMATCH' : !online ? 'QQ_OFFLINE' : 'READY' });
      }
    });
    socket.addEventListener('error', () => finish({ ready: false, reason: 'ONEBOT_UNAVAILABLE' }));
    socket.addEventListener('close', () => finish({ ready: false, reason: 'ONEBOT_CLOSED' }));
  });
}

async function probeWebUi(root, fetcher = fetch) {
  const { webUiPort } = load(root);
  try {
    const response = await fetcher(`http://127.0.0.1:${webUiPort}/`, {
      redirect: 'error', signal: AbortSignal.timeout(2000),
    });
    return { reachable: response.ok && /<title>SnowLuma[^<]*<\/title>/i.test(await response.text()) };
  } catch { return { reachable: false }; }
}

function prepareSnowLuma(root) {
  const { qq, ws, webUiPort, botQQ } = load(root);
  const home = path.join(root, '.snowluma-furina');
  const config = path.join(home, 'config');
  fs.mkdirSync(config, { recursive: true });
  // The global defaults have no listeners. Only the Furina account gets the local WS listener.
  const empty = { httpServers: [], httpClients: [], wsServers: [], wsClients: [] };
  const profile = { networks: empty, statusCommand: { enabled: false } };
  const profiles = [
    ['runtime.json', { webuiHost: '127.0.0.1', webuiPort: webUiPort, hookAutoLoad: false, webuiTls: { enabled: false } }],
    ['onebot.json', profile],
    [`onebot_${botQQ}.json`, { ...profile, mode: 'snapshot', networks: {
      ...empty, wsServers: [{ name: 'furina', host: '127.0.0.1', port: Number(ws.port), path: '/', role: 'Universal',
        accessToken: qq.token, messageFormat: 'array', reportSelfMessage: false }],
    } }],
  ];
  for (const [name, value] of profiles) {
    const file = path.join(config, name);
    const previous = fs.existsSync(file) ? json(file) : {};
    const data = JSON.stringify({ ...previous, ...value }, null, 2) + '\n';
    if (fs.existsSync(file) && fs.readFileSync(file, 'utf8') === data) continue;
    const temp = file + '.tmp';
    fs.writeFileSync(temp, data);
    fs.renameSync(temp, file);
  }
  return { ok: true };
}

async function cli() {
  const command = process.argv[2];
  const root = path.resolve(process.argv[3] || path.join(__dirname, '..'));
  if (command === 'inspect') return inspect(root);
  if (command === 'onebot') return await probeOneBot(root);
  if (command === 'webui') return await probeWebUi(root);
  if (command === 'prepare-snowluma') return prepareSnowLuma(root);
  if (command === 'mark-built') {
    fs.writeFileSync(path.join(root, 'dist/qq-launcher-build.json'), JSON.stringify({ fingerprint: fingerprint(root), builtAt: Date.now() }, null, 2));
    return { ok: true };
  }
  throw new Error('COMMAND_INVALID');
}
module.exports = { load, inspect, fingerprint, probeOneBot, probeWebUi, prepareSnowLuma };
if (require.main === module) cli().then((result) => console.log(JSON.stringify(result))).catch((error) => {
  const code = /^[A-Z_]+$/.test(error.message) ? error.message : 'CONFIG_OR_FILES_INVALID';
  console.log(JSON.stringify({ ok: false, reason: code })); process.exitCode = 1;
});

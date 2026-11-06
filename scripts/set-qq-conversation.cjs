// Switch conversation behavior only; preserve credentials, groups and all V2 settings.
const fs = require('node:fs');
const path = require('node:path');
const version = Number(process.argv[2]);
if (![1, 2].includes(version)) { console.error('用法：node scripts/set-qq-conversation.cjs 1 或 2'); process.exit(1); }
const file = path.join(__dirname, '..', 'qq-bot.json');
const config = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
if (version === 2 && !config.conversation) { console.error('缺少V2配置，请先完成升级。'); process.exit(1); }
config.conversation = { ...config.conversation, version };
fs.writeFileSync(file, JSON.stringify(config, null, 2) + '\n', 'utf8');
console.log(`已设为V${version}；请从托盘退出桌宠，再重新一键启动。群号和Token保持不变。`);

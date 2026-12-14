import fs from 'node:fs';
import path from 'node:path';
import { app } from 'electron';
import { tool } from '@langchain/core/tools';
import { z } from 'zod';

function publicFiles(): Array<{ name: string; text: string }> {
  const root = path.join(app.getAppPath(), 'knowledge-qq');
  if (!fs.existsSync(root)) return [];
  return fs.readdirSync(root).sort().filter((name) => /\.(md|txt)$/i.test(name))
    .slice(0, 30).flatMap((name) => {
      const file = path.join(root, name);
      const stat = fs.lstatSync(file);
      // 只读此目录的普通文件；不跟随符号链接，不让模型指定文件路径。
      if (!stat.isFile() || stat.size > 100_000) return [];
      return [{ name, text: fs.readFileSync(file, 'utf8') }];
    });
}

async function runLoggedTool(
  name: 'get_time' | 'calculate' | 'knowledge_search',
  execute: () => string | Promise<string>,
): Promise<string> {
  console.log(`[QQ] tool=${name} status=start`);
  try {
    const result = await execute();
    console.log(`[QQ] tool=${name} status=done`);
    return result;
  } catch {
    console.warn(`[QQ] tool=${name} status=error`);
    return '该工具本次执行失败，请如实告知用户暂时无法完成，不要编造结果。';
  }
}

export function buildQQBasicTools() {
  return [
    tool(async () => runLoggedTool('get_time', () => new Intl.DateTimeFormat('zh-CN', {
      timeZone: 'Asia/Shanghai', dateStyle: 'full', timeStyle: 'long',
    }).format(new Date())), {
      name: 'get_time', description: '获取北京时间与日期', schema: z.object({}),
    }),
    tool(async ({ a, b, operation }) => runLoggedTool('calculate', () => {
      if (operation === 'divide' && b === 0) return '除数不能为0';
      const result = operation === 'add' ? a + b : operation === 'subtract' ? a - b
        : operation === 'multiply' ? a * b : a / b;
      return Number.isFinite(result) ? String(result) : '结果超出可计算范围';
    }), {
      name: 'calculate', description: '对两个数做加减乘除；复杂表达式可分步调用',
      schema: z.object({
        a: z.number().finite(), b: z.number().finite(),
        operation: z.enum(['add', 'subtract', 'multiply', 'divide']),
      }),
    }),
    tool(async ({ query }) => runLoggedTool('knowledge_search', () => {
      const terms = query.toLowerCase().split(/[\s\p{P}]+/u).filter(Boolean);
      const chunks = publicFiles().flatMap(({ name, text }) => {
        const parts = text.match(/[\s\S]{1,700}/g) ?? [];
        return parts.map((part) => ({
          name, part,
          score: terms.filter((term) => `${name}\n${part}`.toLowerCase().includes(term)).length,
        }));
      }).filter((chunk) => chunk.score > 0).sort((a, b) => b.score - a.score).slice(0, 5);
      return chunks.length ? chunks.map((c) => `《${c.name}》\n${c.part}`).join('\n\n')
        : '公开知识库没有匹配内容。可用更短的关键词重试；不要虚构查询结果。';
    }), {
      name: 'knowledge_search', description: '按简短关键词检索QQ群公开知识库',
      schema: z.object({ query: z.string().min(1).max(100) }),
    }),
  ];
}

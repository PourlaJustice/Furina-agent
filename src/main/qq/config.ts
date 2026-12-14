import { z } from 'zod';

const integer = (value: number, min: number, max: number) => z.number().int().min(min).max(max).default(value);
const clock = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/);
const peakHours = z.object({
  enabled: z.boolean().default(false), timezone: z.literal('Asia/Shanghai').default('Asia/Shanghai'),
  weekdays: z.array(z.number().int().min(0).max(6)).min(1).max(7).default([1, 2, 3, 4, 5]),
  windows: z.array(z.object({ start: clock, end: clock }).refine(v => v.start < v.end, 'Peak interval must end after start')).min(1).max(12).default([{ start: '09:00', end: '12:00' }, { start: '14:00', end: '18:00' }]),
  holidayDates: z.array(z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(v => { const t = Date.parse(v + 'T00:00:00Z'); return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === v; }, 'Invalid holiday date')).max(1000).default([]),
});
const conversation = z.object({
  version: z.literal(2), style: z.literal('natural').default('natural'),
  contextMessages: z.literal(10).default(10), keepLegacyPersonalHistory: z.literal(false).default(false),
  allowUnmentioned: z.boolean().default(true), aliases: z.array(z.string().min(1).max(20)).min(1).max(10).default(['芙宁娜', '芙芙']),
  alwaysReplyQQs: z.array(z.string().regex(/^\d{5,15}$/)).max(20).default([]),
  designer: z.object({ qq: z.string().regex(/^\d{5,15}$/), name: z.string().trim().min(1).max(40) }).optional(),
  peakHoursMentionOnly: peakHours.default({}),
  memberMemory: z.object({
    enabled: z.boolean().default(false), retentionDays: integer(90, 7, 365),
    maxMembers: integer(1000, 10, 5000), minMessagesForSummary: integer(6, 3, 20),
    summaryCooldownMinutes: integer(30, 5, 1440), maxSummariesPerHour: integer(6, 1, 60),
  }).default({}),
  debounceMs: integer(1000, 0, 5000), maxDebounceMs: integer(3000, 500, 10000),
  evaluationIntervalSeconds: integer(15, 1, 120), proactiveCooldownSeconds: integer(60, 5, 3600),
  proactiveMaxPerFiveMinutes: integer(2, 1, 20), followupSeconds: integer(30, 5, 300),
  participationScoreThreshold: z.number().min(0).max(1).default(0.8),
});
const voice = z.object({
  enabled: z.boolean().default(true), mode: z.enum(['auto', 'requested', 'off']).default('auto'),
  provider: z.literal('existing-minimax').default('existing-minimax'),
  maxCharacters: integer(120, 10, 500), maxSeconds: integer(30, 1, 60),
  autoCooldownSeconds: integer(90, 10, 3600), autoMaxPerHour: integer(12, 1, 60),
  totalMaxPerHour: integer(20, 1, 100), fallbackToText: z.literal(true).default(true),
});
const override = z.object({ allowUnmentioned: z.boolean().optional(), voiceMode: z.enum(['auto', 'requested', 'off']).optional() });
export const overridesSchema = z.record(override);
const schema = z.object({
  enabled: z.literal(true), mode: z.enum(['echo', 'chat', 'agent']),
  wsUrl: z.string().url(), token: z.string().trim().min(1),
  gateway: z.enum(['snowluma']).optional(), expectedBotQQ: z.string().regex(/^\d{5,15}$/).optional(),
  allowedGroups: z.array(z.string().regex(/^\d{5,15}$/)).min(1),
  conversation,
  media: z.object({
    stickers: z.object({ enabled: z.boolean().default(true), source: z.enum(['local', 'qq-favorites', 'both']).default('local'), autoCollect: z.boolean().default(true), dailyCollect: z.boolean().default(false), directory: z.string().default('qq-media/stickers'), maxPerReply: z.literal(1).default(1), cooldownSeconds: integer(60, 0, 3600) }).default({}),
    voice: voice.default({}),
  }).default({}),
  toolAccess: z.object({ ownerQQs: z.array(z.string().regex(/^\d{5,15}$/)).default([]), maxCallsPerTurn: integer(4, 1, 8) }).default({}),
  reminders: z.object({ timezone: z.literal('Asia/Shanghai').default('Asia/Shanghai'), lateDeliveryGraceSeconds: integer(600, 0, 86400), maxPendingPerUser: integer(10, 1, 50) }).default({}),
  groupOverrides: overridesSchema.default({}),
});
export type V2Config = z.infer<typeof schema>;
export function parseV2Config(raw: unknown): V2Config {
  const config = schema.parse(raw);
  const url = new URL(config.wsUrl);
  if (url.protocol !== 'ws:' || !['127.0.0.1', 'localhost'].includes(url.hostname)
    || url.pathname !== '/' || url.search || url.username || url.password) throw new Error('QQ_V2_WS_LOCAL_ROOT_REQUIRED');
  if (config.conversation.debounceMs > config.conversation.maxDebounceMs) throw new Error('QQ_V2_DEBOUNCE_INVALID');
  return config;
}

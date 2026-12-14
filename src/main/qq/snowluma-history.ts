import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

type StoredMessage = { data: string };

export function readSnowLumaRecentMessages(root: string, botQQ: string, group: string, count: number): unknown[] {
  if (!/^\d{5,15}$/.test(botQQ) || !/^\d{5,15}$/.test(group)) return [];
  const file = path.join(root, '.snowluma-furina', 'data', botQQ, 'messages.db');
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const rows = db.prepare(
      `SELECT data FROM (
        SELECT sequence, timestamp, data FROM messages
        WHERE is_group = 1 AND session_id = ? AND data IS NOT NULL
        ORDER BY sequence DESC LIMIT ?
      ) WHERE timestamp >= ?`,
    ).all(Number(group), count, Math.floor(Date.now() / 1000) - 90) as StoredMessage[];
    return rows.flatMap(({ data }) => {
      try { return [JSON.parse(data) as unknown]; } catch { return []; }
    });
  } finally { db.close(); }
}

import { db, schema } from '@/db/client';
import { buildControlReport } from '@/lib/transfer-control-server';
import { todayTashkent, yesterdayTashkent } from '@/lib/period';

/**
 * Вечерняя сводка «Контроль основного склада» админу в Telegram.
 *
 * Шлётся общим ботом (`TG_BOT_TOKEN`; можно переопределить отдельным
 * `TG_NOTIFY_BOT_TOKEN`) в личку админа (`TG_ADMIN_CHAT_ID`), а не в группу
 * закупа, чтобы не тонула. ⚠️ Админ должен хоть раз нажать /start у бота —
 * иначе Telegram не даст боту написать первым.
 */
const HANG_HOURS = 6;
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const fmt = (n: number) => String(Math.round(n * 100) / 100);

function env(name: string): string {
  return String(process.env[name] || '').trim().replace(/^["']|["']$/g, '');
}

async function send(text: string): Promise<boolean> {
  const token = env('TG_NOTIFY_BOT_TOKEN') || env('TG_BOT_TOKEN');
  const chat = env('TG_ADMIN_CHAT_ID');
  if (!token || !chat) throw new Error('Не заданы TG_BOT_TOKEN / TG_ADMIN_CHAT_ID');
  const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chat_id: chat, text, parse_mode: 'HTML', disable_web_page_preview: true }),
    cache: 'no-store',
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) console.error('[transfer-digest]', res.status, (await res.text()).slice(0, 300));
  return res.ok;
}

export async function sendTransferControlDigest(): Promise<{ sent: number; filials: number; errors: string[] }> {
  const filials = await db.select({ id: schema.filials.id, name: schema.filials.name }).from(schema.filials);
  const from = yesterdayTashkent();
  const to = todayTashkent();
  let sent = 0;
  const errors: string[] = [];

  for (const f of filials) {
    try {
      const r = await buildControlReport(f.id, from, to);
      const bad = r.rows.filter((x) => x.status === 'not_moved' || x.status === 'partial');
      const hanging = r.pendingTransfers.filter((p) => p.hours >= HANG_HOURS);
      if (!bad.length && !hanging.length) continue; // всё чисто — не шумим

      const lines: string[] = [`🔎 <b>${esc(r.store.name)}</b> · ${esc(f.name)}`, `${from} — ${to}`];
      if (bad.length) {
        lines.push('', `📦 <b>Пришло и не ушло дальше</b> (${bad.length}):`);
        for (const x of bad.slice(0, 25)) {
          lines.push(`• ${esc(x.name)} — пришло ${fmt(x.arrived)}, не ушло ${fmt(x.left)} ${esc(x.unit || '')}`);
        }
        if (bad.length > 25) lines.push(`…и ещё ${bad.length - 25}`);
      }
      if (hanging.length) {
        lines.push('', `⏳ <b>Созданы, но не приняты</b> дольше ${HANG_HOURS} ч (${hanging.length}):`);
        for (const p of hanging.slice(0, 15)) {
          lines.push(`• → ${esc(p.to)} · ${p.items} поз. · ${Math.round(p.hours)} ч · ${esc(p.creator)}`);
        }
      }
      if (await send(lines.join('\n'))) sent++;
    } catch (e) {
      errors.push(`filial ${f.id}: ${(e as Error).message}`);
    }
  }
  return { sent, filials: filials.length, errors };
}

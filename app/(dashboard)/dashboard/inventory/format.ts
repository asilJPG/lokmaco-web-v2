const TASHKENT_OFFSET_MS = 5 * 3600_000;

function pad(n: number): string {
  return String(n).padStart(2, '0');
}

/** Сегодня по Ташкенту, YYYY-MM-DD. */
export function todayTashkent(): string {
  return new Date(Date.now() + TASHKENT_OFFSET_MS).toISOString().slice(0, 10);
}

/** YYYY-MM-DD → ДД.ММ.ГГГГ */
export function fmtDay(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  return m ? `${m[3]}.${m[2]}.${m[1]}` : iso;
}

/** Момент времени → «15.11 14:05» по Ташкенту. */
export function fmtWhen(iso: string): string {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return '';
  const d = new Date(t + TASHKENT_OFFSET_MS);
  return `${pad(d.getUTCDate())}.${pad(d.getUTCMonth() + 1)} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
}

/** Количество: до граммов, без хвоста нулей. */
export function fmtQty(n: number): string {
  return new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 3 }).format(n);
}

export function fmtDiff(n: number): string {
  return `${n > 0 ? '+' : n < 0 ? '−' : ''}${fmtQty(Math.abs(n))}`;
}

'use client';

import { useCallback, useEffect, useState } from 'react';

type Move = { target: string; qty: number; target_diff: number };
type Group = {
  kind: 'missing_transfer' | 'extra_transfer';
  product_id: string;
  product_name: string;
  unit: string;
  source: string;
  source_diff: number;
  moves: Move[];
  source_left: number;
  targets_left: { store: string; left: number }[];
  dates: string[];
};
type Inv = { id: number; store: string; date: string; status: string; counted: number };

const fmtQty = (n: number) => new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 3 }).format(n);
const signed = (n: number) => (n > 0 ? `+${fmtQty(n)}` : fmtQty(n));
const fmtDate = (iso: string) => iso.split('-').reverse().join('.');

function today(offset = 0) {
  return new Date(Date.now() + 5 * 3600_000 + offset * 86400_000).toISOString().slice(0, 10);
}

/**
 * Фикс инвентаризации: какие внутренние перемещения не создали или создали
 * лишними. Только подсказка — в iiko отсюда ничего не уходит.
 */
export function InventoryFix() {
  const [from, setFrom] = useState(today(-7));
  const [to, setTo] = useState(today());
  const [groups, setGroups] = useState<Group[]>([]);
  const [inventories, setInventories] = useState<Inv[]>([]);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/inventory/fix?from=${from}&to=${to}`);
      const j = await res.json();
      if (!res.ok) throw new Error(j.error || 'Ошибка загрузки');
      setGroups(j.groups || []);
      setInventories(j.inventories || []);
      setWarnings(j.warnings || []);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Ошибка загрузки');
    } finally {
      setLoading(false);
    }
  }, [from, to]);

  useEffect(() => { load(); }, [load]);

  const missing = groups.filter((g) => g.kind === 'missing_transfer');
  const extra = groups.filter((g) => g.kind === 'extra_transfer');

  return (
    <div className="grid">
      <div className="card" style={{ display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'end' }}>
        <label style={{ display: 'grid', gap: 4, fontSize: 12 }}>
          С
          <input className="input" type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} />
        </label>
        <label style={{ display: 'grid', gap: 4, fontSize: 12 }}>
          По
          <input className="input" type="date" value={to} min={from} onChange={(e) => setTo(e.target.value)} />
        </label>
        <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>
          Пересчётов за период: {inventories.length}
          {inventories.length > 0 && ` (${[...new Set(inventories.map((i) => i.store))].join(', ')})`}
        </span>
      </div>

      {warnings.map((w) => <div key={w} className="banner banner--warn">{w}</div>)}
      {loading && <div className="card"><div className="empty-state">Загрузка…</div></div>}
      {error && <div className="banner banner--error">{error}</div>}
      {!loading && !error && groups.length === 0 && (
        <div className="card"><div className="empty-state">Пар «недостача на источнике — излишек на другом складе» не найдено</div></div>
      )}

      {!loading && !error && missing.length > 0 && (
        <FixSection
          title={`🚚 Не создали перемещение — ${missing.length}`}
          hint="На складе-источнике недостача, на других складах излишек того же товара: товар ушёл, а перемещение не провели. Создайте перемещения ниже."
          groups={missing}
          verb="Переместить"
        />
      )}
      {!loading && !error && extra.length > 0 && (
        <FixSection
          title={`↩️ Лишнее перемещение — ${extra.length}`}
          hint="На складе-источнике излишек (книжный остаток ушёл в минус), на других складах недостача: перемещение провели, а товар не ушёл, или провели дважды. Сторнируйте или верните перемещение."
          groups={extra}
          verb="Вернуть"
        />
      )}

      <p style={{ fontSize: 12, color: 'var(--text-muted)', margin: 0 }}>
        Берутся пересчёты, заведённые на сайте (черновики и проведённые). Разница = факт − книжный остаток. Если склад пересчитывали
        несколько раз, разницы складываются. Смеси сверяются с Заготовочным цехом, остальное — с Основным складом. Недостача
        источника раскидывается по всем складам с излишком, крупные первыми. В iiko отсюда ничего не уходит.
      </p>
    </div>
  );
}

function FixSection({ title, hint, groups, verb }: { title: string; hint: string; groups: Group[]; verb: string }) {
  return (
    <section className="card grid" style={{ gap: 10 }}>
      <div>
        <h2 style={{ margin: 0, fontSize: 16 }}>{title}</h2>
        <p style={{ margin: '4px 0 0', fontSize: 12, color: 'var(--text-muted)' }}>{hint}</p>
      </div>
      {groups.map((g) => (
        <div key={`${g.product_id}|${g.source}`} style={{ borderTop: '1px solid var(--border)', paddingTop: 8 }}>
          <div style={{ fontWeight: 700 }}>{g.product_name}</div>
          <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
            {g.source}: {signed(g.source_diff)} {g.unit} · {g.dates.map(fmtDate).join(', ')}
          </div>
          <ul style={{ margin: '6px 0 0', paddingLeft: 18, fontSize: 14 }}>
            {g.moves.map((m) => (
              <li key={m.target}>
                {verb} <b>{fmtQty(m.qty)} {g.unit}</b>: {verb === 'Вернуть' ? `${m.target} → ${g.source}` : `${g.source} → ${m.target}`}
                <span style={{ color: 'var(--text-muted)', fontSize: 12 }}> (на складе {signed(m.target_diff)})</span>
              </li>
            ))}
          </ul>
          {g.source_left !== 0 && (
            <div style={{ fontSize: 12, color: 'var(--danger)', marginTop: 4 }}>
              Не объяснено перемещениями: {g.source} {signed(g.source_left)} {g.unit}
            </div>
          )}
          {g.targets_left.map((t) => (
            <div key={t.store} style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 2 }}>
              Остаток разницы: {t.store} {signed(t.left)} {g.unit}
            </div>
          ))}
        </div>
      ))}
    </section>
  );
}

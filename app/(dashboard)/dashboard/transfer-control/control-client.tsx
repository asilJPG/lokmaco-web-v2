'use client';

import { useCallback, useEffect, useState } from 'react';

type Row = {
  product_id: string; name: string; unit: string;
  arrived: number; moved: number; pending: number; left: number; balance: number | null;
  status: 'not_moved' | 'partial' | 'waiting' | 'ok' | 'over';
  to: Record<string, number>;
};
type Pending = { id: string; created_at: string; creator: string; to: string; items: number; status: string; hours: number };
type Report = {
  store: { name: string }; from: string; to: string;
  invoices: { id: string; number: string; date: string; items: number; sum: number }[];
  transfers: number; pendingTransfers: Pending[]; rows: Row[]; movedWithoutArrival: Row[]; warnings: string[];
};

const iso = (offset: number) => new Date(Date.now() + 5 * 3600_000 + offset * 86400_000).toISOString().slice(0, 10);
const fmt = (n: number) => n.toLocaleString('ru-RU', { maximumFractionDigits: 3 });
const LABEL: Record<Row['status'], { text: string; color: string }> = {
  not_moved: { text: 'не перемещено', color: 'var(--danger)' },
  partial: { text: 'частично', color: '#b45309' },
  waiting: { text: 'создано, ждёт подтверждения', color: '#2563eb' },
  over: { text: 'больше прихода', color: '#b45309' },
  ok: { text: 'ок', color: 'var(--success)' },
};

function dest(to: Record<string, number>): string {
  return Object.entries(to).map(([k, v]) => `${k}: ${fmt(v)}`).join(', ') || '—';
}

export function ControlClient() {
  const [from, setFrom] = useState(iso(-1));
  const [to, setTo] = useState(iso(0));
  const [data, setData] = useState<Report | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [onlyBad, setOnlyBad] = useState(true);

  const load = useCallback(async () => {
    setLoading(true); setError(null);
    try {
      const res = await fetch(`/api/transfer-control?from=${from}&to=${to}`, { cache: 'no-store' });
      const j = await res.json();
      if (!res.ok || j.error) throw new Error(j.error || 'Не загрузилось');
      setData(j as Report);
    } catch (e) {
      setData(null); setError(e instanceof Error ? e.message : 'Не загрузилось');
    } finally { setLoading(false); }
  }, [from, to]);

  useEffect(() => { void load(); }, [load]);

  const rows = data ? (onlyBad ? data.rows.filter((r) => r.status !== 'ok') : data.rows) : [];
  const bad = data ? data.rows.filter((r) => r.status === 'not_moved' || r.status === 'partial').length : 0;

  return (
    <div className="grid">
      <section className="card" style={{ padding: 16 }}>
        <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'flex-end' }}>
          <label className="field"><span className="field__label">Приходы с</span>
            <input type="date" className="input" value={from} max={to} onChange={(e) => setFrom(e.target.value)} /></label>
          <label className="field"><span className="field__label">по</span>
            <input type="date" className="input" value={to} min={from} onChange={(e) => setTo(e.target.value)} /></label>
          <button type="button" className="btn btn--soft" onClick={() => void load()} disabled={loading}>{loading ? 'Считаю…' : '↻ Обновить'}</button>
          <label style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 14 }}>
            <input type="checkbox" checked={onlyBad} onChange={(e) => setOnlyBad(e.target.checked)} /> только проблемные
          </label>
        </div>
        <div className="field__hint" style={{ marginTop: 8 }}>
          Перемещения смотрим на сутки дольше периода: товар могут переместить на следующий день.
        </div>
      </section>

      {error && <div className="banner banner--warn">{error}</div>}
      {data?.warnings.map((w) => <div key={w} className="banner banner--warn">{w}</div>)}

      {data && (
        <>
          <div className="stat-grid">
            <div className="stat-card"><div className="stat-card__label">Накладных на {data.store.name}</div><div className="stat-card__value">{data.invoices.length}</div></div>
            <div className="stat-card"><div className="stat-card__label">Перемещений с него</div><div className="stat-card__value">{data.transfers}</div></div>
            <div className="stat-card"><div className="stat-card__label">Не ушло / частично</div>
              <div className="stat-card__value" style={{ color: bad ? 'var(--danger)' : 'var(--success)' }}>{bad}</div></div>
          </div>

          {data.pendingTransfers.length > 0 && (
            <section className="card" style={{ padding: 16, overflowX: 'auto', borderLeft: '3px solid #2563eb' }}>
              <div className="card__title"><span className="card__title-text">Созданы, но получатель ещё не принял</span></div>
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 14 }}>
                <thead><tr style={{ textAlign: 'left' }}><th>Создано</th><th>Кто</th><th>Куда</th><th>Позиций</th><th>Ждёт</th></tr></thead>
                <tbody>
                  {data.pendingTransfers.map((p) => (
                    <tr key={p.id} style={{ borderTop: '1px solid var(--border)' }}>
                      <td style={{ padding: '6px 8px 6px 0' }}>{new Date(p.created_at).toLocaleString('ru-RU', { timeZone: 'Asia/Tashkent', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}</td>
                      <td>{p.creator}</td><td>{p.to}</td><td>{p.items}</td>
                      <td style={{ color: p.hours >= 12 ? 'var(--danger)' : '#2563eb', fontWeight: 600 }}>{p.hours} ч</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
          )}

          <section className="card" style={{ padding: 16, overflowX: 'auto' }}>
            <div className="card__title"><span className="card__title-text">Пришло и не ушло дальше</span></div>
            {rows.length === 0 ? (
              <div className="empty-state">{data.rows.length === 0 ? 'За период приходов на этот склад нет' : 'Всё, что пришло, переместили 👍'}</div>
            ) : (
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 14 }}>
                <thead><tr style={{ textAlign: 'left' }}>
                  <th>Товар</th><th>Пришло</th><th>Ушло (принято)</th><th>Ждёт</th><th>Не ушло</th><th>Остаток сейчас</th><th>Куда ушло</th><th>Статус</th>
                </tr></thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={r.product_id} style={{ borderTop: '1px solid var(--border)' }}>
                      <td style={{ padding: '6px 8px 6px 0' }}>{r.name}</td>
                      <td>{fmt(r.arrived)} {r.unit}</td>
                      <td>{fmt(r.moved)}</td>
                      <td style={{ color: r.pending ? '#2563eb' : undefined }}>{r.pending ? fmt(r.pending) : '—'}</td>
                      <td style={{ fontWeight: 600 }}>{fmt(r.left)}</td>
                      <td>{r.balance === null ? '—' : fmt(r.balance)}</td>
                      <td style={{ fontSize: 12, color: 'var(--text-muted)' }}>{dest(r.to)}</td>
                      <td style={{ color: LABEL[r.status].color, fontWeight: 600 }}>{LABEL[r.status].text}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </section>

          {data.movedWithoutArrival.length > 0 && (
            <section className="card" style={{ padding: 16, overflowX: 'auto' }}>
              <div className="card__title"><span className="card__title-text">Перемещено без прихода за период (со склада «по остатку»)</span></div>
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 14 }}>
                <thead><tr style={{ textAlign: 'left' }}><th>Товар</th><th>Ушло</th><th>Остаток сейчас</th><th>Куда</th></tr></thead>
                <tbody>
                  {data.movedWithoutArrival.map((r) => (
                    <tr key={r.product_id} style={{ borderTop: '1px solid var(--border)' }}>
                      <td style={{ padding: '6px 8px 6px 0' }}>{r.name}</td>
                      <td>{fmt(r.moved)} {r.unit}</td>
                      <td>{r.balance === null ? '—' : fmt(r.balance)}</td>
                      <td style={{ fontSize: 12, color: 'var(--text-muted)' }}>{dest(r.to)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
          )}

          <section className="card" style={{ padding: 16, overflowX: 'auto' }}>
            <div className="card__title"><span className="card__title-text">Накладные за период</span></div>
            {data.invoices.length === 0 ? <div className="empty-state">Нет</div> : (
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 14 }}>
                <thead><tr style={{ textAlign: 'left' }}><th>Дата</th><th>№</th><th>Позиций</th><th>Сумма</th></tr></thead>
                <tbody>
                  {data.invoices.map((i) => (
                    <tr key={i.id} style={{ borderTop: '1px solid var(--border)' }}>
                      <td style={{ padding: '6px 8px 6px 0' }}>{i.date}</td><td>{i.number}</td><td>{i.items}</td><td>{fmt(i.sum)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </section>
        </>
      )}
    </div>
  );
}

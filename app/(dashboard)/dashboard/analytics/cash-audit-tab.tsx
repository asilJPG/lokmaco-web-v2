'use client';

import { Fragment, useEffect, useState } from 'react';
import type { CashAudit, AuditOrder, AuditStep, Risk } from '@/lib/cash-audit';

const fmt = (n: number) => Math.round(n).toLocaleString('ru-RU');
const time = (iso: string) => (iso ? `${iso.slice(8, 10)}.${iso.slice(5, 7)} ${iso.slice(11, 16)}` : '');

const RISK: Record<Risk, { text: string; color: string; bg: string }> = {
  high: { text: 'Высокий', color: 'var(--danger)', bg: 'rgba(220,38,38,0.08)' },
  medium: { text: 'Средний', color: '#d97706', bg: 'rgba(217,119,6,0.07)' },
  low: { text: 'Низкий', color: 'var(--text-muted, #6b7280)', bg: 'transparent' },
};

const STEP: Record<AuditStep['kind'], string> = {
  cancel_precheque: 'Отмена пречека',
  deleted_printed: 'Удалено приготовленное',
  deleted_new: 'Удалено (не напечатано)',
  order_deleted: 'Заказ удалён',
  returned: 'Возврат чека',
};

const th: React.CSSProperties = { textAlign: 'left', padding: '6px 8px', borderBottom: '1px solid var(--border)', whiteSpace: 'nowrap' };
const td: React.CSSProperties = { padding: '6px 8px', borderBottom: '1px solid var(--border)', verticalAlign: 'top' };

export function CashAuditTab({ from, to }: { from: string; to: string }) {
  const [data, setData] = useState<CashAudit | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [minRisk, setMinRisk] = useState<Risk>('medium');
  const [who, setWho] = useState('');
  const [open, setOpen] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    fetch(`/api/iiko/analytics/cash-audit?from=${from}&to=${to}`)
      .then((r) => r.json())
      .then((j) => {
        if (cancelled) return;
        if (j.error) setError(j.error);
        setData(j.data || null);
      })
      .catch((e) => !cancelled && setError(String(e)))
      .finally(() => !cancelled && setLoading(false));
    return () => { cancelled = true; };
  }, [from, to]);

  if (loading) return <div className="card" style={{ padding: 16 }}>Читаю журнал кассы iiko…</div>;
  if (error) return <div className="banner banner--warn">{error}</div>;
  if (!data) return null;

  const level: Record<Risk, number> = { high: 3, medium: 2, low: 1 };
  const orders = data.orders.filter((o) =>
    level[o.risk] >= level[minRisk] && (!who || o.steps.some((s) => s.user === who) || o.cashier === who));

  return (
    <div className="grid">
      <div className="field__hint">
        Журнал событий кассы iiko: отмены пречека, удаления блюд и заказов, возвраты. «Потеря» — насколько итог
        меньше суммы, которую гость видел в пречеке. Высокий риск: заказ удалён после пречека или после отмены
        пречека и удаления блюд закрыт дешевле за наличные.
      </div>

      <div className="stat-grid">
        <div className="stat-card"><div className="stat-card__label">Высокий риск</div>
          <div className="stat-card__value" style={{ color: data.totals.high ? 'var(--danger)' : 'var(--success)' }}>{data.totals.high}</div></div>
        <div className="stat-card"><div className="stat-card__label">Потеря против пречека</div>
          <div className="stat-card__value">{fmt(data.totals.loss)}</div></div>
        <div className="stat-card"><div className="stat-card__label">Удалено приготовленного без списания</div>
          <div className="stat-card__value">{fmt(data.totals.deletedNoWriteoff)}</div></div>
        <div className="stat-card"><div className="stat-card__label">Отмен пречека / возвратов</div>
          <div className="stat-card__value">{data.totals.cancels} / {data.totals.returns}</div></div>
      </div>

      {data.byEmployee.length > 0 && (
        <section className="card" style={{ padding: 16, overflowX: 'auto' }}>
          <div className="card__title"><span className="card__title-text">Кто нажимал</span></div>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 14 }}>
            <thead><tr>
              <th style={th}>Сотрудник</th><th style={th}>Заказов</th><th style={th}>Высокий риск</th>
              <th style={th}>Потеря</th><th style={th}>Удалил без списания</th>
            </tr></thead>
            <tbody>
              {data.byEmployee.map((e) => (
                <tr key={e.name} style={{ cursor: 'pointer', background: who === e.name ? 'var(--surface-2, rgba(0,0,0,0.04))' : undefined }}
                  onClick={() => setWho(who === e.name ? '' : e.name)}>
                  <td style={td}>{e.name}</td><td style={td}>{e.orders}</td>
                  <td style={{ ...td, color: e.high ? 'var(--danger)' : undefined, fontWeight: e.high ? 600 : undefined }}>{e.high}</td>
                  <td style={td}>{fmt(e.loss)}</td><td style={td}>{fmt(e.deletedSum)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="field__hint" style={{ marginTop: 6 }}>Нажми на сотрудника, чтобы оставить только его заказы.</div>
        </section>
      )}

      <section className="card" style={{ padding: 16, overflowX: 'auto' }}>
        <div className="card__title" style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
          <span className="card__title-text">Заказы{who ? ` · ${who}` : ''}</span>
          <div className="segmented">
            {(['high', 'medium', 'low'] as Risk[]).map((r) => (
              <button key={r} type="button" className="segmented__item" aria-selected={minRisk === r} onClick={() => setMinRisk(r)}>
                {r === 'high' ? 'Только высокий' : r === 'medium' ? 'Средний и выше' : 'Все'}
              </button>
            ))}
          </div>
        </div>
        {orders.length === 0 ? <div className="empty-state">Ничего подозрительного 👍</div> : (
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 14 }}>
            <thead><tr>
              <th style={th}>Когда</th><th style={th}>Чек / стол</th><th style={th}>Что случилось</th>
              <th style={th}>Пречек</th><th style={th}>Оплачено</th><th style={th}>Потеря</th><th style={th}>Риск</th>
            </tr></thead>
            <tbody>
              {orders.map((o) => <OrderRow key={o.orderId} o={o} open={open === o.orderId} toggle={() => setOpen(open === o.orderId ? null : o.orderId)} />)}
            </tbody>
          </table>
        )}
      </section>
    </div>
  );
}

function OrderRow({ o, open, toggle }: { o: AuditOrder; open: boolean; toggle: () => void }) {
  const r = RISK[o.risk];
  return (
    <Fragment>
      <tr onClick={toggle} style={{ cursor: 'pointer', background: r.bg }}>
        <td style={{ ...td, whiteSpace: 'nowrap' }}>{time(o.openTime)}</td>
        <td style={td}>№{o.orderNum} · стол {o.table}<div style={{ fontSize: 12, opacity: 0.7 }}>{o.waiter}</div></td>
        <td style={td}>{o.flags.join(' · ')}</td>
        <td style={td}>{o.maxPrecheque ? fmt(o.maxPrecheque) : '—'}</td>
        <td style={td}>{o.paid ? fmt(o.paid) : '—'}{o.paidCash > 0 && <div style={{ fontSize: 12, opacity: 0.7 }}>нал {fmt(o.paidCash)}</div>}</td>
        <td style={{ ...td, fontWeight: o.loss ? 600 : undefined }}>{o.loss ? fmt(o.loss) : '—'}</td>
        <td style={{ ...td, color: r.color, fontWeight: 600 }}>{r.text} {open ? '▴' : '▾'}</td>
      </tr>
      {open && (
        <tr><td colSpan={7} style={{ ...td, background: 'var(--surface-2, rgba(0,0,0,0.03))' }}>
          {o.payments && <div style={{ marginBottom: 6 }}>Оплата: {o.payments}{o.cashier ? ` · кассир ${o.cashier}` : ''}</div>}
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
            <tbody>
              {o.steps.map((s, i) => (
                <tr key={i}>
                  <td style={{ ...td, whiteSpace: 'nowrap' }}>{s.time.slice(11, 19)}</td>
                  <td style={td}>{STEP[s.kind]}{s.kind !== 'cancel_precheque' && s.kind !== 'order_deleted' && s.kind !== 'returned' && (s.withWriteoff ? ' (со списанием)' : ' (без списания)')}</td>
                  <td style={td}>{s.dishes}</td>
                  <td style={td}>{s.sum ? fmt(s.sum) : ''}</td>
                  <td style={td}>{[s.reason, s.comment].filter(Boolean).join(' — ')}</td>
                  <td style={td}>{s.user}{s.auth && s.auth !== s.user ? ` (PIN: ${s.auth})` : ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </td></tr>
      )}
    </Fragment>
  );
}

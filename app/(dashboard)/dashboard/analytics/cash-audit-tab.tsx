'use client';

import { useEffect, useMemo, useState } from 'react';
import type { CashAudit, AuditOrder, AuditStep, Risk, ReturnRow, Payment } from '@/lib/cash-audit';

const fmt = (n: number) => Math.round(n).toLocaleString('ru-RU');
const day = (iso: string) => (iso ? `${iso.slice(8, 10)}.${iso.slice(5, 7)}` : '');
const hm = (iso: string) => iso.slice(11, 16);

/** Слова для руководителя, а не для айтишника. */
const RISK: Record<Risk, { text: string; color: string; bg: string; border: string }> = {
  high: { text: 'Проверить', color: 'var(--danger)', bg: 'rgba(220,38,38,0.07)', border: 'var(--danger)' },
  medium: { text: 'Посмотреть', color: '#d97706', bg: 'rgba(217,119,6,0.06)', border: '#d97706' },
  low: { text: 'Похоже на норму', color: 'var(--text-muted, #6b7280)', bg: 'transparent', border: 'var(--border)' },
};

const STEP: Record<AuditStep['kind'], string> = {
  cancel_precheque: 'Отменил счёт гостя',
  deleted_printed: 'Удалил приготовленное',
  deleted_new: 'Убрал из заказа',
  order_deleted: 'Удалил заказ',
  returned: 'Возврат',
  moved: 'Перенёс на другой стол',
};

const th: React.CSSProperties = { textAlign: 'left', padding: '6px 8px', borderBottom: '1px solid var(--border)', whiteSpace: 'nowrap', fontWeight: 500, opacity: 0.7 };
const td: React.CSSProperties = { padding: '6px 8px', borderBottom: '1px solid var(--border)', verticalAlign: 'top' };

/** Заказ и возврат — в одном списке: руководителю важно «что случилось», а не тип события. */
type Case =
  | { kind: 'order'; key: string; when: string; num: string; who: string; risk: Risk; loss: number; story: string; o: AuditOrder }
  | { kind: 'return'; key: string; when: string; num: string; who: string; risk: Risk; loss: number; story: string; r: ReturnRow };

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

  const cases = useMemo<Case[]>(() => {
    if (!data) return [];
    const list: Case[] = [
      ...data.orders.map((o): Case => ({
        kind: 'order', key: 'o' + o.orderId, when: o.steps.find((s) => s.kind !== 'deleted_new')?.time || o.openTime,
        num: o.orderNum, who: o.steps.find((s) => s.kind !== 'deleted_new' && s.user)?.user || o.cashier,
        risk: o.risk, loss: o.loss, story: o.story, o,
      })),
      ...data.returns.map((r): Case => ({
        kind: 'return', key: 'r' + r.orderId + r.returnedAt, when: r.returnedAt, num: r.orderNum, who: r.user,
        risk: r.risk, loss: r.loss, story: r.story, r,
      })),
    ];
    const rank: Record<Risk, number> = { high: 0, medium: 1, low: 2 };
    return list.sort((a, b) => rank[a.risk] - rank[b.risk] || b.loss - a.loss || b.when.localeCompare(a.when));
  }, [data]);

  if (loading) return <div className="card" style={{ padding: 16 }}>Читаю журнал кассы iiko…</div>;
  if (error) return <div className="banner banner--warn">{error}</div>;
  if (!data) return null;

  const level: Record<Risk, number> = { high: 3, medium: 2, low: 1 };
  const shown = cases.filter((c) => level[c.risk] >= level[minRisk] && (!who || c.who === who));
  const check = cases.filter((c) => c.risk === 'high');
  const look = cases.filter((c) => c.risk === 'medium');
  const sumAt = (l: Case[]) => l.reduce((s, c) => s + c.loss, 0);

  return (
    <div className="grid">
      <section className="card" style={{ padding: 16 }}>
        <div className="card__title"><span className="card__title-text">Как читать</span></div>
        <div style={{ fontSize: 14, lineHeight: 1.6 }}>
          Здесь заказы, где после выдачи счёта гостю что-то отменяли, удаляли или возвращали деньги.
          Под каждым — что произошло, простыми словами, и <b>разница</b>: на сколько в кассу пришло меньше, чем было в счёте гостя.
          <br />
          <b style={{ color: RISK.high.color }}>Проверить</b> — деньги могли уйти мимо кассы: пересмотрите камеру на это время и спросите кассира.
          {' '}<b style={{ color: RISK.medium.color }}>Посмотреть</b> — может быть честно (отказ гостя, «с собой»), но лучше уточнить.
          {' '}Остальное — обычные исправления, они в «Все».
        </div>
      </section>

      <div className="stat-grid">
        <div className="stat-card"><div className="stat-card__label">Проверить</div>
          <div className="stat-card__value" style={{ color: check.length ? 'var(--danger)' : 'var(--success)' }}>{check.length}</div>
          <div style={{ fontSize: 12, opacity: 0.7, marginTop: 2 }}>разница {fmt(sumAt(check))}</div></div>
        <div className="stat-card"><div className="stat-card__label">Посмотреть</div>
          <div className="stat-card__value" style={{ color: look.length ? '#d97706' : undefined }}>{look.length}</div>
          <div style={{ fontSize: 12, opacity: 0.7, marginTop: 2 }}>разница {fmt(sumAt(look))}</div></div>
        <div className="stat-card"><div className="stat-card__label">Удалено готовых блюд без списания</div>
          <div className="stat-card__value">{fmt(data.totals.deletedNoWriteoff)}</div>
          <div style={{ fontSize: 12, opacity: 0.7, marginTop: 2 }}>еда приготовлена, денег и списания нет</div></div>
        <div className="stat-card"><div className="stat-card__label">Счёт гостю отменяли</div>
          <div className="stat-card__value">{data.totals.cancels} раз</div></div>
      </div>

      {data.byEmployee.length > 0 && (
        <section className="card" style={{ padding: 16, overflowX: 'auto' }}>
          <div className="card__title"><span className="card__title-text">Кто это делал</span></div>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 14 }}>
            <thead><tr>
              <th style={th}>Сотрудник</th><th style={th}>Случаев</th><th style={th}>Из них «проверить»</th><th style={th}>Разница</th>
            </tr></thead>
            <tbody>
              {data.byEmployee.map((e) => (
                <tr key={e.name} style={{ cursor: 'pointer', background: who === e.name ? 'rgba(127,127,127,0.12)' : undefined }}
                  onClick={() => setWho(who === e.name ? '' : e.name)}>
                  <td style={td}>{e.name}</td><td style={td}>{e.orders}</td>
                  <td style={{ ...td, color: e.high ? 'var(--danger)' : undefined, fontWeight: e.high ? 600 : undefined }}>{e.high}</td>
                  <td style={td}>{fmt(e.loss)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="field__hint" style={{ marginTop: 6 }}>Нажмите на сотрудника — останутся только его случаи.</div>
        </section>
      )}

      <section className="card" style={{ padding: 16 }}>
        <div className="card__title" style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap', justifyContent: 'space-between' }}>
          <span className="card__title-text">Случаи{who ? ` · ${who}` : ''} ({shown.length})</span>
          <div className="segmented">
            {(['high', 'medium', 'low'] as Risk[]).map((r) => (
              <button key={r} type="button" className="segmented__item" aria-selected={minRisk === r} onClick={() => setMinRisk(r)}>
                {r === 'high' ? 'Проверить' : r === 'medium' ? 'Проверить и посмотреть' : 'Все'}
              </button>
            ))}
          </div>
        </div>

        {shown.length === 0 ? <div className="empty-state">Ничего подозрительного 👍</div> : (
          <div style={{ display: 'grid', gap: 10 }}>
            {shown.map((c) => {
              const k = RISK[c.risk];
              const isOpen = open === c.key;
              return (
                <div key={c.key} style={{ borderLeft: `4px solid ${k.border}`, background: k.bg, borderRadius: 8, padding: '10px 12px' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap', alignItems: 'baseline' }}>
                    <div style={{ fontWeight: 600 }}>
                      {day(c.when)} в {hm(c.when)} · чек №{c.num}
                      {c.kind === 'return' && <span style={{ fontWeight: 400, opacity: 0.7 }}> · возврат денег</span>}
                      <span style={{ color: k.color, marginLeft: 10 }}>{k.text}</span>
                    </div>
                    <div style={{ fontSize: 18, fontWeight: 700, color: c.loss ? k.color : undefined }}>
                      {c.loss ? `−${fmt(c.loss)}` : 'сумма та же'}
                    </div>
                  </div>
                  <div style={{ marginTop: 6, fontSize: 14, lineHeight: 1.55 }}>{c.story}</div>
                  <button type="button" className="btn btn--ghost btn--sm" style={{ marginTop: 6, padding: '2px 0' }}
                    onClick={() => setOpen(isOpen ? null : c.key)}>
                    {isOpen ? 'Скрыть подробности ▴' : 'Подробно по минутам ▾'}
                  </button>
                  {isOpen && (c.kind === 'order' ? <OrderDetails o={c.o} /> : <ReturnDetails r={c.r} />)}
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}

function OrderDetails({ o }: { o: AuditOrder }) {
  return (
    <div style={{ marginTop: 8, overflowX: 'auto' }}>
      <div style={{ fontSize: 13, marginBottom: 6, opacity: 0.8 }}>
        Стол {o.table} · официант {o.waiter || '—'}{o.payments ? ` · оплата: ${o.payments}` : ''}{o.cashier ? ` · кассир ${o.cashier}` : ''}
      </div>
      <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
        <thead><tr>
          <th style={th}>Время</th><th style={th}>Что сделал</th><th style={th}>Когда по ходу заказа</th><th style={th}>Блюда</th>
          <th style={th}>Сумма</th><th style={th}>Комментарий</th><th style={th}>Кто / чей PIN</th>
        </tr></thead>
        <tbody>
          {o.steps.map((s, i) => (
            <tr key={i}>
              <td style={{ ...td, whiteSpace: 'nowrap' }}>{s.time.slice(11, 19)}</td>
              <td style={td}>{STEP[s.kind]}{(s.kind === 'deleted_printed' || s.kind === 'deleted_new') && (s.withWriteoff ? ' (списано)' : ' (не списано)')}</td>
              <td style={{ ...td, color: /гость видел счёт|после оплаты/.test(s.stage) ? 'var(--danger)' : undefined }}>{s.stage}</td>
              <td style={td}>{s.dishes}</td>
              <td style={td}>{s.sum ? fmt(s.sum) : ''}</td>
              <td style={{ ...td, fontWeight: s.comment ? 600 : undefined }}>{s.comment || '—'}</td>
              <td style={td}>{s.user}{s.auth && s.auth !== s.user ? ` (PIN: ${s.auth})` : ''}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const pays = (p: Payment[]) => (p.length ? p.map((x) => `${x.type} ${fmt(x.amount)}`).join(' + ') : '—');

function ReturnDetails({ r }: { r: ReturnRow }) {
  return (
    <div style={{ marginTop: 8, fontSize: 13, lineHeight: 1.6 }}>
      <div>Стол {r.table} · официант {r.waiter || '—'}</div>
      <div>Оплачен: {r.paidAt ? `${day(r.paidAt)} ${hm(r.paidAt)}` : 'раньше периода'} — {fmt(r.sum)} ({pays(r.before)})</div>
      <div>Возврат: {day(r.returnedAt)} {hm(r.returnedAt)} — {r.user}</div>
      <div>Новый чек: {r.newNum ? `№${r.newNum}` : 'не создан'}{r.newPaidAt ? ` — ${fmt(r.newSum)} (${pays(r.after)})` : r.newNum ? ' — не оплачен' : ''}</div>
      <div>Блюда: {r.dishes || '—'}</div>
      <div>Комментарий: <b>{r.comment || '—'}</b></div>
      {r.flags.length > 0 && <div style={{ opacity: 0.7 }}>Пометки: {r.flags.join(' · ')}</div>}
    </div>
  );
}

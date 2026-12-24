'use client';

import { useMemo, useState } from 'react';
import type { Asset } from '@/db/schema';
import { placeKey, planLabels, roomsOf } from '@/lib/equipment/csv';

const money = (n: number) => Math.round(n).toLocaleString('ru-RU');
const val = (v: string | null | undefined) => (v === null || v === undefined || v === '' ? null : Number(v));
const NO_PLACE = 'Место не указано';
/** В `.xls` ячейки не переносятся; длинные примечания растягивали таблицу до 3500 px. */
const wrap = (min: number, max: number) => ({ whiteSpace: 'normal' as const, minWidth: min, maxWidth: max, verticalAlign: 'top' as const });

/**
 * Таблица «Списка оборудования с планом»: строка описи = строка списка.
 *
 * Ничего не группирует и не досчитывает: «без цены» так и показывается, а
 * сумма берётся из строки. Номер на плане — кнопка: открывает вкладку «Карта»
 * и подсвечивает предмет.
 *
 * Фильтр по помещению ловит строку, если помещение есть среди её мест
 * («Кухня; Бар» видна и в «Кухне», и в «Баре»). Итоги по помещениям идут по
 * полю «Где стоит» целиком — деньги строки с несколькими местами не делятся.
 */
export function EquipmentTable({ rows, onEdit, onDelete, onShowOnPlan }: {
  rows: Asset[];
  onEdit: (a: Asset) => void;
  onDelete: (a: Asset) => void;
  onShowOnPlan: (label: string) => void;
}) {
  const [room, setRoom] = useState('all');
  const [cat, setCat] = useState('all');
  const [showTotals, setShowTotals] = useState(true);

  const rooms = useMemo(() => {
    const set = new Set<string>();
    let empty = false;
    for (const a of rows) {
      const r = roomsOf(a.location);
      if (r.length === 0) empty = true;
      r.forEach((x) => set.add(x));
    }
    const list = Array.from(set).sort((a, b) => a.localeCompare(b, 'ru'));
    return empty ? [...list, NO_PLACE] : list;
  }, [rows]);
  const cats = useMemo(
    () => Array.from(new Set(rows.map((a) => a.category || '').filter(Boolean))).sort((a, b) => a.localeCompare(b, 'ru')),
    [rows]
  );

  const shown = useMemo(() => rows
    .filter((a) => {
      if (cat !== 'all' && (a.category || '') !== cat) return false;
      if (room === 'all') return true;
      const r = roomsOf(a.location);
      return room === NO_PLACE ? r.length === 0 : r.includes(room);
    })
    .sort((a, b) => (a.sortOrder ?? 1e9) - (b.sortOrder ?? 1e9) || (a.name || '').localeCompare(b.name || '', 'ru')),
  [rows, room, cat]);

  const sum = (list: Asset[]) => list.reduce((s, a) => s + (val(a.initialCost) ?? 0), 0);
  const noPrice = (list: Asset[]) => list.filter((a) => val(a.initialCost) === null).length;

  const groups = useMemo(() => {
    const m = new Map<string, Asset[]>();
    for (const a of shown) {
      const key = placeKey(a.location) || NO_PLACE;
      (m.get(key) || m.set(key, []).get(key)!).push(a);
    }
    return Array.from(m.entries())
      .map(([name, list]) => ({ name, list, total: sum(list), qty: list.reduce((n, a) => n + (a.quantity || 0), 0), noPrice: noPrice(list) }))
      .sort((a, b) => b.total - a.total || a.name.localeCompare(b.name, 'ru'));
  }, [shown]);

  const filtered = room !== 'all' || cat !== 'all';

  return (
    <div className="grid">
      <div className="card" style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
        <select className="select" value={room} onChange={(e) => setRoom(e.target.value)} style={{ width: 'auto', maxWidth: '100%' }} aria-label="Помещение">
          <option value="all">Все помещения</option>
          {rooms.map((r) => <option key={r} value={r}>{r}</option>)}
        </select>
        <select className="select" value={cat} onChange={(e) => setCat(e.target.value)} style={{ width: 'auto', maxWidth: '100%' }} aria-label="Категория">
          <option value="all">Все категории</option>
          {cats.map((c) => <option key={c} value={c}>{c}</option>)}
        </select>
        {filtered && <button type="button" className="btn btn--sm" onClick={() => { setRoom('all'); setCat('all'); }}>Сбросить</button>}
        <div style={{ marginLeft: 'auto', textAlign: 'right' }}>
          <div style={{ fontWeight: 700, fontSize: 18 }}>{money(sum(shown))} сум</div>
          <div className="page-subtitle" style={{ margin: 0 }}>
            {shown.length} строк · {shown.reduce((n, a) => n + (a.quantity || 0), 0)} шт
            {noPrice(shown) > 0 && ` · без цены ${noPrice(shown)}`}
            {filtered && ` · всего по описи ${money(sum(rows))}`}
          </div>
        </div>
      </div>

      <div className="card xls-card" style={{ padding: 0 }}>
        <button type="button" className="xls__toggle" style={{ padding: '10px 12px', width: '100%' }} onClick={() => setShowTotals((v) => !v)}>
          <span className="xls__chev">{showTotals ? '▾' : '▸'}</span>
          <b>Итоги по помещениям</b>
          <span className="xls__count">{groups.length}</span>
        </button>
        {showTotals && (
          <div className="xls-wrap">
            <table className="xls">
              <thead>
                <tr>
                  <th>Где стоит</th>
                  <th style={{ textAlign: 'right' }}>Строк</th>
                  <th style={{ textAlign: 'right' }}>Шт</th>
                  <th style={{ textAlign: 'right' }}>Без цены</th>
                  <th style={{ textAlign: 'right' }}>Сумма</th>
                </tr>
              </thead>
              <tbody>
                {groups.map((g) => (
                  <tr key={g.name}>
                    <td className="xls__name" style={{ whiteSpace: 'normal' }}>{g.name}</td>
                    <td className="xls__num">{g.list.length}</td>
                    <td className="xls__num">{g.qty}</td>
                    <td className="xls__num">{g.noPrice || ''}</td>
                    <td className="xls__num">{money(g.total)}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr>
                  <td>Итого</td>
                  <td className="xls__num">{shown.length}</td>
                  <td className="xls__num">{shown.reduce((n, a) => n + (a.quantity || 0), 0)}</td>
                  <td className="xls__num">{noPrice(shown) || ''}</td>
                  <td className="xls__num">{money(sum(shown))}</td>
                </tr>
              </tfoot>
            </table>
          </div>
        )}
      </div>

      <div className="card xls-card" style={{ padding: 0 }}>
        <div className="xls-wrap">
          <table className="xls">
            <thead>
              <tr>
                <th className="xls__rownum" />
                <th>Категория</th>
                <th>Название</th>
                <th>Размер</th>
                <th style={{ textAlign: 'right' }}>Кол-во</th>
                <th style={{ textAlign: 'right' }}>Цена за 1 шт</th>
                <th style={{ textAlign: 'right' }}>Сумма</th>
                <th>Где стоит</th>
                <th>На плане</th>
                <th>Примечание</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {shown.map((a, i) => {
                const price = val(a.unitPrice);
                const total = val(a.initialCost);
                const labels = planLabels(a.planNumbers);
                return (
                  <tr key={a.id}>
                    <td className="xls__rownum">{i + 1}</td>
                    <td className="xls__dim" style={wrap(130, 170)}>{a.category}</td>
                    <td className="xls__name" style={wrap(160, 240)}>
                      {a.name}
                      {a.status === 'archived' && <span className="asset-chip">архив</span>}
                    </td>
                    <td style={wrap(100, 160)}>{a.size}</td>
                    <td className="xls__num">{a.quantity ?? ''}</td>
                    <td className="xls__num">{price === null ? <span className="xls__warn">без цены</span> : money(price)}</td>
                    <td className="xls__num">{total === null ? <span className="xls__warn">без цены</span> : money(total)}</td>
                    <td style={wrap(170, 260)}>{a.location}</td>
                    <td style={wrap(150, 220)}>
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                        {labels.map((l) => (
                          <button key={l} type="button" className="btn btn--sm" style={{ padding: '2px 8px', minHeight: 0 }} title="Показать на плане" onClick={() => onShowOnPlan(l)}>
                            {l}
                          </button>
                        ))}
                      </div>
                    </td>
                    <td className="xls__dim" style={wrap(220, 360)}>{a.notes}</td>
                    <td className="xls__acts">
                      <button type="button" className="btn btn--sm btn--icon" title="Изменить" onClick={() => onEdit(a)}>✎</button>
                      <button type="button" className="btn btn--sm btn--icon btn--danger" title="Удалить" onClick={() => onDelete(a)}>✕</button>
                    </td>
                  </tr>
                );
              })}
              {shown.length === 0 && (
                <tr><td colSpan={11}><div className="empty-state">Ничего не найдено</div></td></tr>
              )}
            </tbody>
            <tfoot>
              <tr>
                <td className="xls__rownum" />
                <td colSpan={3}>Строк: {shown.length}</td>
                <td className="xls__num">{shown.reduce((n, a) => n + (a.quantity || 0), 0)}</td>
                <td />
                <td className="xls__num">{money(sum(shown))}</td>
                <td colSpan={4} />
              </tr>
            </tfoot>
          </table>
        </div>
      </div>
    </div>
  );
}

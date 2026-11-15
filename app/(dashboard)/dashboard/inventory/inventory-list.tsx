'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { StoreSelect } from '@/components/store-select';
import { useStores } from '@/lib/stores-client';
import { fmtDay, fmtWhen, todayTashkent } from './format';

type Row = {
  id: number;
  status: 'draft' | 'sending' | 'sent';
  document_number: string | null;
  store_id: string;
  store_name: string;
  doc_date: string;
  total: number;
  counted: number;
  locked: number;
  created_by: string;
  updated_at: string;
  updated_by: string;
  sent_at: string | null;
  sent_by: string | null;
  last_error: string | null;
};

export function InventoryList({ ownStoreId }: { ownStoreId: string }) {
  const router = useRouter();
  const [rows, setRows] = useState<Row[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [storeId, setStoreId] = useState(ownStoreId);
  const [storeName, setStoreName] = useState('');
  const [docDate, setDocDate] = useState(todayTashkent);
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);

  useEffect(() => {
    (async () => {
      try {
        const res = await fetch('/api/inventory', { cache: 'no-store' });
        const j = await res.json();
        if (!res.ok) throw new Error(j.error || 'Ошибка загрузки');
        setRows(j.items || []);
      } catch (e) {
        setError(e instanceof Error ? e.message : 'Ошибка загрузки');
      }
    })();
  }, []);

  const drafts = (rows || []).filter((r) => r.status !== 'sent');
  const sent = (rows || []).filter((r) => r.status === 'sent');
  const sameStoreDraft = drafts.find((r) => r.store_id === storeId);
  // Склад, подставленный по роли, не проходил через onChange — имя берём из справочника.
  const { stores } = useStores();
  const pickedName = storeName || stores.find((s) => s.id === storeId)?.name || '';

  async function create() {
    setCreating(true);
    setCreateError(null);
    try {
      const res = await fetch('/api/inventory', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ store_id: storeId, store_name: pickedName, doc_date: docDate }),
      });
      const j = await res.json();
      if (!res.ok) throw new Error(j.error || 'Не удалось создать');
      router.push(`/dashboard/inventory/${j.id}`);
    } catch (e) {
      setCreateError(e instanceof Error ? e.message : 'Не удалось создать');
      setCreating(false);
    }
  }

  return (
    <div className="grid">
      <section className="card">
        <div className="card__title"><span className="card__title-text">➕ Новая инвентаризация</span></div>
        <div className="inv-new">
          <StoreSelect
            value={storeId}
            onChange={(id, name) => { setStoreId(id); setStoreName(name); }}
          />
          <div className="field">
            <label className="field__label">Дата документа</label>
            <input type="date" className="input" value={docDate} max={todayTashkent()} onChange={(e) => setDocDate(e.target.value)} />
          </div>
          <button type="button" className="btn btn--primary inv-new__btn" onClick={create} disabled={!storeId || !docDate || creating}>
            {creating ? 'Создаю…' : 'Начать пересчёт'}
          </button>
        </div>
        {sameStoreDraft && (
          <div className="banner banner--warn" style={{ marginTop: 12 }}>
            По этому складу уже есть черновик от {fmtDay(sameStoreDraft.doc_date)} —{' '}
            <Link href={`/dashboard/inventory/${sameStoreDraft.id}`} style={{ fontWeight: 600, textDecoration: 'underline' }}>продолжить его</Link>
          </div>
        )}
        {createError && <div className="banner banner--error" style={{ marginTop: 12 }}>{createError}</div>}
      </section>

      {error && <div className="banner banner--error">{error}</div>}
      {rows === null && !error && <div className="card"><div className="empty-state">Загрузка…</div></div>}

      {rows !== null && (
        <>
          <section className="card">
            <div className="card__title"><span className="card__title-text">📝 Черновики{drafts.length ? ` (${drafts.length})` : ''}</span></div>
            {drafts.length === 0 ? (
              <div className="empty-state">Незавершённых пересчётов нет</div>
            ) : (
              <div className="inv-list">
                {drafts.map((r) => (
                  <Link key={r.id} href={`/dashboard/inventory/${r.id}`} className="inv-list__row">
                    <div className="inv-list__main">
                      <div className="inv-list__title">{r.store_name || 'Склад'} · {fmtDay(r.doc_date)}</div>
                      <div className="inv-list__meta">
                        посчитано {r.counted} из {r.total} · зафиксировано {r.locked} · изменил {r.updated_by}, {fmtWhen(r.updated_at)}
                      </div>
                      {r.last_error && <div className="inv-list__meta" style={{ color: 'var(--danger)' }}>iiko: {r.last_error}</div>}
                    </div>
                    <span className={`badge ${r.status === 'sending' ? 'badge--warning' : 'badge--neutral'}`}>
                      {r.status === 'sending' ? 'отправляется' : 'черновик'}
                    </span>
                  </Link>
                ))}
              </div>
            )}
          </section>

          <section className="card">
            <div className="card__title"><span className="card__title-text">✅ Проведённые{sent.length ? ` (${sent.length})` : ''}</span></div>
            {sent.length === 0 ? (
              <div className="empty-state">С сайта инвентаризации ещё не проводились</div>
            ) : (
              <div className="inv-list">
                {sent.map((r) => (
                  <Link key={r.id} href={`/dashboard/inventory/${r.id}`} className="inv-list__row">
                    <div className="inv-list__main">
                      <div className="inv-list__title">{r.store_name || 'Склад'} · {fmtDay(r.doc_date)}</div>
                      <div className="inv-list__meta">
                        {r.total} поз. · провёл {r.sent_by || r.updated_by}{r.sent_at ? `, ${fmtWhen(r.sent_at)}` : ''}
                      </div>
                    </div>
                    <span className="badge badge--success">№ {r.document_number || '—'}</span>
                  </Link>
                ))}
              </div>
            )}
          </section>
        </>
      )}
    </div>
  );
}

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

/**
 * Пересчёт из старой версии страницы: он жил только в localStorage браузера
 * (`lib/use-draft.ts`, ключ `lokmaco_v2_inventory_draft_<склад>_<филиал>`).
 * Новая версия хранит черновики на сервере, поэтому найденное предлагаем
 * перенести — иначе полчаса вбитых цифр остались бы невидимыми.
 */
type OldDraft = {
  key: string;
  storeId: string;
  savedAt: number;
  comment: string;
  items: { product_id: string; product_name: string; unit: string; quantity: number }[];
};

const OLD_KEY = /^lokmaco_v2_inventory_draft_(.+)_[^_]+$/;

function findOldDrafts(): OldDraft[] {
  const out: OldDraft[] = [];
  try {
    for (let i = 0; i < window.localStorage.length; i++) {
      const key = window.localStorage.key(i) || '';
      const m = OLD_KEY.exec(key);
      if (!m) continue;
      try {
        const parsed = JSON.parse(window.localStorage.getItem(key) || '');
        const items = (Array.isArray(parsed?.data?.items) ? parsed.data.items : [])
          .filter((it: { product_id?: unknown }) => typeof it?.product_id === 'string' && it.product_id)
          .map((it: { product_id: string; product_name?: string; unit?: string; quantity?: number }) => ({
            product_id: it.product_id,
            product_name: it.product_name || 'Товар',
            unit: it.unit || 'шт',
            quantity: Number(it.quantity) || 0,
          }));
        if (items.length === 0) continue;
        out.push({
          key,
          storeId: m[1],
          savedAt: Number(parsed.savedAt) || 0,
          comment: typeof parsed.data.comment === 'string' ? parsed.data.comment : '',
          items,
        });
      } catch { /* битая запись — пропускаем */ }
    }
  } catch { /* localStorage недоступен */ }
  return out;
}

export function InventoryList({ ownStoreId }: { ownStoreId: string }) {
  const router = useRouter();
  const [rows, setRows] = useState<Row[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [storeId, setStoreId] = useState(ownStoreId);
  const [storeName, setStoreName] = useState('');
  const [docDate, setDocDate] = useState(todayTashkent);
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);

  const { stores } = useStores();
  const [oldDrafts, setOldDrafts] = useState<OldDraft[]>([]);
  const [importing, setImporting] = useState<string | null>(null);
  const [importError, setImportError] = useState<string | null>(null);
  useEffect(() => { setOldDrafts(findOldDrafts()); }, []);

  async function importOld(d: OldDraft) {
    setImporting(d.key);
    setImportError(null);
    try {
      const day = d.savedAt ? new Date(d.savedAt + 5 * 3600_000).toISOString().slice(0, 10) : todayTashkent();
      const created = await fetch('/api/inventory', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ store_id: d.storeId, store_name: stores.find((s) => s.id === d.storeId)?.name || '', doc_date: day }),
      });
      const cj = await created.json();
      if (!created.ok) throw new Error(cj.error || 'Не удалось создать черновик');

      // В старой форме пустое поле и ноль не различались: ноль переносим как
      // «не посчитано», чтобы в iiko не ушло обнуление непосчитанного товара.
      // Новые строки встают наверх, поэтому шлём с конца — порядок как в старом списке.
      const ops = d.items.slice().reverse().flatMap((it) => [
        { op: 'add', product_id: it.product_id, product_name: it.product_name, unit: it.unit },
        ...(it.quantity > 0 ? [{ op: 'qty', product_id: it.product_id, quantity: it.quantity }] : []),
      ]);
      const saved = await fetch(`/api/inventory/${cj.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ops, comment: d.comment }),
      });
      const sj = await saved.json();
      if (!saved.ok) throw new Error(sj.error || 'Черновик создан, но строки не перенеслись — открой его и попробуй ещё раз');
      if ((sj.doc?.items?.length || 0) < d.items.length) throw new Error('Перенеслись не все строки — старый пересчёт оставлен в браузере');

      // Старую копию убираем только когда сервер подтвердил все строки.
      try { window.localStorage.removeItem(d.key); } catch { /* не страшно */ }
      router.push(`/dashboard/inventory/${cj.id}`);
    } catch (e) {
      setImportError(e instanceof Error ? e.message : 'Не удалось перенести');
      setImporting(null);
    }
  }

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
      {oldDrafts.map((d) => (
        <div key={d.key} className="banner banner--info draft-banner">
          <span>
            В этом браузере остался пересчёт из старой версии: {stores.find((s) => s.id === d.storeId)?.name || 'склад'},{' '}
            {d.items.length} поз.{d.savedAt ? `, сохранён ${fmtWhen(new Date(d.savedAt).toISOString())}` : ''}
          </span>
          <button type="button" className="btn btn--sm btn--primary" onClick={() => importOld(d)} disabled={importing !== null}>
            {importing === d.key ? 'Переношу…' : 'Перенести в черновик'}
          </button>
        </div>
      ))}
      {importError && <div className="banner banner--error">{importError}</div>}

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

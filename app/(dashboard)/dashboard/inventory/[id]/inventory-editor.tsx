'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { applyOps, normQty, summarize, type InvDetails, type InvItem, type InvOp } from '@/lib/inventory';
import { fmtDay, fmtDiff, fmtQty, fmtWhen, todayTashkent } from '../format';

type Doc = InvDetails & { id: number; document_number: string | null; created_at: string; blind?: boolean };
type Product = { id: string; name: string; num: string; mainUnit: string };
type Sync = 'saved' | 'saving' | 'error';
type Filter = 'all' | 'todo' | 'diff';

/** Столько ждём ответа прошлой отправки, прежде чем предлагать повтор. */
const SENDING_STALE_MS = 2 * 60_000;
const queueKey = (id: number) => `lokmaco:inv-queue:${id}`;

function readQueue(id: number): InvOp[] {
  try {
    const raw = window.localStorage.getItem(queueKey(id));
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function InventoryEditor({ id, me }: { id: number; me: string }) {
  const router = useRouter();
  const [doc, setDoc] = useState<Doc | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [items, setItems] = useState<InvItem[]>([]);
  const [comment, setComment] = useState('');
  const [docDate, setDocDate] = useState('');
  const [sync, setSync] = useState<Sync>('saved');
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const [products, setProducts] = useState<Product[]>([]);
  const [balances, setBalances] = useState<Map<string, number> | null>(null);
  const [balanceError, setBalanceError] = useState<string | null>(null);
  const [productError, setProductError] = useState<string | null>(null);

  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const searchRef = useRef<HTMLInputElement>(null);
  const focusRowRef = useRef<string | null>(null);
  const [flashId, setFlashId] = useState<string | null>(null);
  const flashTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Несохранённые операции. Копия лежит в localStorage: на складе в подвале
  // связь рвётся, и закрытая вкладка не должна стирать посчитанное.
  const queueRef = useRef<InvOp[]>([]);
  const flightRef = useRef<InvOp[]>([]);
  const fieldsRef = useRef<{ comment?: string; doc_date?: string }>({});
  const busyRef = useRef(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const flushRef = useRef<() => Promise<void>>(async () => {});

  const persist = useCallback(() => {
    try {
      const all = [...flightRef.current, ...queueRef.current];
      if (all.length) window.localStorage.setItem(queueKey(id), JSON.stringify(all));
      else window.localStorage.removeItem(queueKey(id));
    } catch { /* переполнен или запрещён — живём без копии */ }
  }, [id]);

  const schedule = useCallback((ms: number) => {
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => { void flushRef.current(); }, ms);
  }, []);

  /** Сервер — правда; поверх него накладываем то, что ещё не доехало. */
  const adopt = useCallback((d: Doc) => {
    setDoc(d);
    if (d.status === 'draft') {
      setItems(applyOps(d.items, queueRef.current, me, new Date().toISOString()));
    } else {
      queueRef.current = [];
      fieldsRef.current = {};
      persist();
      setItems(d.items);
    }
  }, [me, persist]);

  const flush = useCallback(async () => {
    if (busyRef.current) return;
    const ops = queueRef.current;
    const fields = fieldsRef.current;
    if (ops.length === 0 && Object.keys(fields).length === 0) {
      setSync('saved');
      return;
    }
    queueRef.current = [];
    fieldsRef.current = {};
    flightRef.current = ops;
    busyRef.current = true;
    setSync('saving');
    let retry = false;
    try {
      const res = await fetch(`/api/inventory/${id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ops, ...fields }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.status >= 500) throw new Error(data.error || `Ошибка ${res.status}`);
      flightRef.current = [];
      if (res.ok && data.doc) {
        adopt(data.doc);
      } else if (res.status === 409 && data.doc) {
        // Кто-то уже провёл документ с другого устройства.
        adopt(data.doc);
        setMsg({ ok: false, text: data.error || 'Документ уже не черновик' });
      } else {
        setMsg({ ok: false, text: data.error || 'Не удалось сохранить' });
      }
    } catch {
      // Сеть или сервер: возвращаем в очередь и пробуем снова.
      queueRef.current = [...ops, ...queueRef.current];
      fieldsRef.current = { ...fields, ...fieldsRef.current };
      flightRef.current = [];
      retry = true;
    } finally {
      busyRef.current = false;
      persist();
    }
    if (retry) {
      setSync('error');
      schedule(4000);
    } else if (queueRef.current.length || Object.keys(fieldsRef.current).length) {
      schedule(0);
    } else {
      setSync('saved');
    }
  }, [id, adopt, persist, schedule]);
  flushRef.current = flush;

  const apply = useCallback((ops: InvOp[], delay = 700) => {
    setItems((prev) => applyOps(prev, ops, me, new Date().toISOString()));
    const q = queueRef.current;
    for (const op of ops) {
      const last = q[q.length - 1];
      // Каждая цифра в поле — отдельная правка; на сервер нужна последняя.
      if (op.op === 'qty' && last?.op === 'qty' && last.product_id === op.product_id) q[q.length - 1] = op;
      else q.push(op);
    }
    persist();
    setSync('saving');
    schedule(delay);
  }, [me, persist, schedule]);

  const loadBalances = useCallback(async (date: string) => {
    setBalanceError(null);
    try {
      const res = await fetch(`/api/inventory/${id}/balances?date=${date}`, { cache: 'no-store' });
      const j = await res.json();
      if (!res.ok || j.error) throw new Error(j.error || 'Остатки не загрузились');
      setBalances(new Map((j.items as { id: string; amount: number }[]).map((b) => [b.id, b.amount])));
    } catch (e) {
      setBalanceError(e instanceof Error ? e.message : 'Остатки не загрузились');
    }
  }, [id]);

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const res = await fetch(`/api/inventory/${id}`, { cache: 'no-store' });
        const j = await res.json();
        if (!res.ok) throw new Error(j.error || 'Не удалось открыть');
        if (!alive) return;
        const d = j.doc as Doc;
        if (d.status === 'draft') queueRef.current = readQueue(id);
        adopt(d);
        setComment(d.comment);
        setDocDate(d.doc_date);
        if (queueRef.current.length) {
          setSync('saving');
          schedule(0);
        }
      } catch (e) {
        if (alive) setLoadError(e instanceof Error ? e.message : 'Не удалось открыть');
      }
    })();
    return () => { alive = false; };
  }, [id, adopt, schedule]);

  const isDraft = doc?.status === 'draft';

  useEffect(() => {
    if (!isDraft) return;
    (async () => {
      try {
        const res = await fetch('/api/iiko/products');
        const j = await res.json();
        setProducts(j.products || []);
        if (j.error) setProductError(j.error);
      } catch (e) {
        setProductError(e instanceof Error ? e.message : 'нет связи');
      }
    })();
  }, [isDraft]);

  // Остаток — на конец даты документа, поэтому при смене даты берём заново.
  useEffect(() => {
    if (isDraft && docDate) void loadBalances(docDate);
  }, [isDraft, docDate, loadBalances]);

  // Уходя со страницы, досылаем хвост. keepalive ограничен 64 КБ — большие
  // пачки (заполнение из остатков) уезжают обычным сохранением раньше.
  useEffect(() => {
    const onHide = () => {
      if (document.visibilityState !== 'hidden' || busyRef.current) return;
      const ops = queueRef.current;
      const fields = fieldsRef.current;
      if (ops.length === 0 && Object.keys(fields).length === 0) return;
      const body = JSON.stringify({ ops, ...fields });
      if (body.length > 50_000) return;
      void fetch(`/api/inventory/${id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body, keepalive: true }).catch(() => {});
    };
    document.addEventListener('visibilitychange', onHide);
    return () => {
      document.removeEventListener('visibilitychange', onHide);
      // Ушли со страницы по ссылке внутри сайта — досылаем сразу, не по таймеру.
      if (timerRef.current) clearTimeout(timerRef.current);
      void flushRef.current();
    };
  }, [id]);

  useEffect(() => {
    const pid = focusRowRef.current;
    if (!pid) return;
    const el = document.getElementById(`inv-qty-${pid}`) as HTMLInputElement | null;
    if (!el) return;
    focusRowRef.current = null;
    // Строка стоит сразу под поиском, поэтому страницу не двигаем: только если
    // строка где-то далеко (товар уже был в списке), подтягиваем её в видимость.
    el.focus({ preventScroll: true });
    el.scrollIntoView({ block: 'nearest' });
    el.select();
  }, [items, filter]);

  const onQty = useCallback((pid: string, raw: string) => {
    apply([{ op: 'qty', product_id: pid, quantity: normQty(raw) }]);
  }, [apply]);
  const onLock = useCallback((pid: string, quantity: number, backToSearch: boolean) => {
    apply([{ op: 'lock', product_id: pid, quantity }], 100);
    if (backToSearch) searchRef.current?.focus();
  }, [apply]);
  const onUnlock = useCallback((pid: string) => apply([{ op: 'unlock', product_id: pid }], 100), [apply]);
  const onRemove = useCallback((pid: string) => apply([{ op: 'remove', product_id: pid }], 100), [apply]);

  const inList = useMemo(() => new Set(items.map((it) => it.product_id)), [items]);

  const found = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    return products.filter((p) => p.name.toLowerCase().includes(q) || p.num.toLowerCase().includes(q)).slice(0, 15);
  }, [query, products]);

  function pick(p: Product) {
    setQuery('');
    setFilter('all');
    focusRowRef.current = p.id;
    // Подсветка строки: видно, что товар уже был и куда ушёл курсор.
    setFlashId(null);
    requestAnimationFrame(() => setFlashId(p.id));
    if (flashTimer.current) clearTimeout(flashTimer.current);
    flashTimer.current = setTimeout(() => setFlashId(null), 2200);
    if (inList.has(p.id)) setItems((prev) => prev.slice());
    else apply([{ op: 'add', product_id: p.id, product_name: p.name, unit: p.mainUnit || 'шт' }], 100);
  }

  function fillFromBalances() {
    if (!balances) return;
    // В остатках только id; имя и единица — из справочника. Чего в справочнике
    // нет (блюда, услуги), то в инвентаризацию товаров и не идёт.
    const fresh = products.filter((p) => balances.has(p.id) && !inList.has(p.id)).sort((a, b) => a.name.localeCompare(b.name, 'ru'));
    if (fresh.length === 0) {
      setMsg({ ok: true, text: 'Все товары с остатком уже в списке' });
      return;
    }
    if (!confirm(`Добавить в список ${fresh.length} товаров, которые числятся на складе? Количество останется пустым — его нужно посчитать.`)) return;
    // Каждое добавление встаёт наверх, поэтому шлём в обратном порядке —
    // в списке всё получится по алфавиту.
    apply(fresh.reverse().map((p) => ({ op: 'add' as const, product_id: p.id, product_name: p.name, unit: p.mainUnit || 'шт' })), 0);
  }

  // Складовщик считает вслепую: сервер не отдаёт ему ни остатки, ни разницу.
  const blind = !!doc?.blind;

  const bookOf = useCallback((pid: string): number | null => {
    if (!balances) return null;
    return balances.get(pid) ?? 0;
  }, [balances]);

  const stats = useMemo(() => {
    const s = summarize(items);
    let surplus = 0, shortage = 0;
    for (const it of items) {
      if (it.quantity === null) continue;
      const book = isDraft ? bookOf(it.product_id) : it.book ?? null;
      if (book === null) continue;
      const diff = Math.round((it.quantity - book) * 1000) / 1000;
      if (diff > 0) surplus++;
      else if (diff < 0) shortage++;
    }
    return { ...s, surplus, shortage };
  }, [items, bookOf, isDraft]);

  const visible = useMemo(() => {
    if (filter === 'all') return items;
    return items.filter((it) => {
      if (filter === 'todo') return it.quantity === null;
      const book = isDraft ? bookOf(it.product_id) : it.book ?? null;
      return it.quantity !== null && book !== null && Math.abs(it.quantity - book) >= 0.0005;
    });
  }, [items, filter, bookOf, isDraft]);

  async function flushAll(): Promise<boolean> {
    if (timerRef.current) clearTimeout(timerRef.current);
    for (let i = 0; i < 20; i++) {
      const pending = queueRef.current.length || Object.keys(fieldsRef.current).length;
      if (!pending && !busyRef.current) return true;
      if (busyRef.current) await new Promise((r) => setTimeout(r, 150));
      else await flush();
    }
    return false;
  }

  async function send(force = false) {
    if (!doc) return;
    setMsg(null);
    setBusy(true);
    try {
      if (!force) {
        if (!(await flushAll())) {
          setMsg({ ok: false, text: 'Не всё сохранено — проверь связь и попробуй ещё раз' });
          return;
        }
        const todo = stats.total - stats.counted;
        const unlocked = items.filter((it) => it.quantity !== null && !it.locked).length;
        const lines = [
          'Провести инвентаризацию в iiko?',
          '',
          `Склад: ${doc.store_name}`,
          `Дата документа: ${fmtDay(docDate)}`,
          `Позиций в документе: ${stats.counted}`,
        ];
        if (todo) lines.push(`Не посчитано и НЕ попадёт в документ: ${todo}`);
        if (unlocked) lines.push(`Не зафиксировано: ${unlocked}`);
        lines.push('', 'После проведения остатки склада в iiko изменятся, исправить можно будет только в iiko.');
        if (!confirm(lines.join('\n'))) return;
      }
      const res = await fetch(`/api/inventory/${id}/send`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ force }),
      });
      const data = await res.json().catch(() => ({}));
      if (data.doc) adopt(data.doc);
      if (res.ok) setMsg({ ok: true, text: `Проведено в iiko — документ № ${data.documentNumber}` });
      else setMsg({ ok: false, text: data.error || 'iiko не принял документ' });
    } catch {
      setMsg({ ok: false, text: 'Нет ответа от сервера. Обнови страницу и проверь статус, прежде чем отправлять снова.' });
    } finally {
      setBusy(false);
    }
  }

  async function removeDraft() {
    if (!confirm('Удалить черновик? Посчитанное пропадёт.')) return;
    setBusy(true);
    try {
      const res = await fetch(`/api/inventory/${id}`, { method: 'DELETE' });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setMsg({ ok: false, text: data.error || 'Не удалось удалить' });
        return;
      }
      queueRef.current = [];
      persist();
      router.push('/dashboard/inventory');
    } finally {
      setBusy(false);
    }
  }

  const back = <Link href="/dashboard/inventory" className="btn btn--ghost btn--sm">← Все инвентаризации</Link>;

  if (loadError) return <div className="grid">{back}<div className="banner banner--error">{loadError}</div></div>;
  if (!doc) return <div className="grid">{back}<div className="card"><div className="empty-state">Загрузка…</div></div></div>;

  const sendingStale = doc.status === 'sending' && Date.now() - Date.parse(doc.sending_at || '') > SENDING_STALE_MS;

  return (
    <div className={`grid${isDraft ? ' inv-editor' : ''}`}>
      <div className="inv-head">
        {back}
        {isDraft && (
          <span className={`inv-sync inv-sync--${sync}`}>
            {sync === 'saved' ? '✓ Сохранено' : sync === 'saving' ? 'Сохраняю…' : '⚠ Нет связи — повторяю'}
          </span>
        )}
      </div>

      <div>
        <h1 className="page-title">
          {doc.store_name || 'Склад'} · {fmtDay(isDraft ? docDate : doc.doc_date)}
        </h1>
        <p className="page-subtitle">
          {doc.status === 'sent'
            ? `Проведена в iiko — документ № ${doc.document_number || '—'} · ${doc.sent_by || ''}${doc.sent_at ? `, ${fmtWhen(doc.sent_at)}` : ''}`
            : doc.status === 'sending'
              ? 'Документ отправляется в iiko'
              : `Черновик · начал ${doc.created_by}, ${fmtWhen(doc.created_at)}`}
        </p>
      </div>

      {doc.status === 'sending' && (
        <div className="banner banner--warn" style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
          <span style={{ flex: 1, minWidth: 220 }}>
            {sendingStale
              ? `iiko не подтвердил приём${doc.last_error ? ` (${doc.last_error})` : ''}. Проверь в iiko, появилась ли инвентаризация за ${fmtDay(doc.doc_date)} по этому складу. Отправляй повторно, только если её там нет.`
              : 'Отправка идёт. Обнови страницу через минуту.'}
          </span>
          <button type="button" className="btn btn--sm" onClick={() => window.location.reload()}>Обновить</button>
          {sendingStale && (
            <button
              type="button"
              className="btn btn--sm btn--danger"
              disabled={busy}
              onClick={() => { if (confirm('Точно отправить ещё раз? Если документ уже есть в iiko, остатки скорректируются дважды.')) void send(true); }}
            >
              Отправить повторно
            </button>
          )}
        </div>
      )}
      {isDraft && doc.last_error && !msg && (
        <div className="banner banner--error">Прошлая отправка не прошла — iiko: {doc.last_error}</div>
      )}

      {isDraft && (
        <section className="card">
          <div className="inv-fields">
            <div className="field">
              <label className="field__label">Дата документа</label>
              <input
                type="date"
                className="input"
                value={docDate}
                max={todayTashkent()}
                onChange={(e) => {
                  if (!e.target.value) return;
                  setDocDate(e.target.value);
                  fieldsRef.current.doc_date = e.target.value;
                  setSync('saving');
                  schedule(700);
                }}
              />
            </div>
            <div className="field" style={{ flex: 1, minWidth: 200 }}>
              <label className="field__label">Комментарий</label>
              <input
                className="input"
                value={comment}
                placeholder="необязательно"
                maxLength={1000}
                onChange={(e) => {
                  setComment(e.target.value);
                  fieldsRef.current.comment = e.target.value;
                  setSync('saving');
                  schedule(900);
                }}
              />
            </div>
          </div>
          <div className="field__hint" style={{ marginTop: 8 }}>
            Остаток и разница считаются на конец {fmtDay(docDate)} — этим временем документ и проведётся в iiko.
          </div>
        </section>
      )}
      {!isDraft && doc.comment && <div className="card" style={{ fontSize: 13 }}>💬 {doc.comment}</div>}

      <div className="stat-grid">
        <div className="stat-card">
          <div className="stat-card__label">Посчитано</div>
          <div className="stat-card__value">{stats.counted}<span className="inv-of"> из {stats.total}</span></div>
        </div>
        <div className="stat-card">
          <div className="stat-card__label">Зафиксировано</div>
          <div className="stat-card__value">{stats.locked}</div>
        </div>
        {!blind && <div className="stat-card">
          <div className="stat-card__label">Излишек / недостача, поз.</div>
          <div className="stat-card__value">
            <span style={{ color: 'var(--success)' }}>{stats.surplus}</span>
            <span className="inv-of"> / </span>
            <span style={{ color: 'var(--danger)' }}>{stats.shortage}</span>
          </div>
        </div>}
      </div>

      {isDraft && (
        <section className="card">
          <div className="field">
            <label className="field__label">Добавить товар</label>
            <input
              ref={searchRef}
              className="input"
              placeholder="Название или артикул"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter' && found[0]) { e.preventDefault(); pick(found[0]); } }}
            />
            {found.length > 0 && (
              <div className="inv-found">
                {found.map((p) => {
                  const book = bookOf(p.id);
                  return (
                    <button key={p.id} type="button" className="inv-found__row" onClick={() => pick(p)}>
                      <span className="inv-found__main">
                        <span className="inv-found__name">{p.name}</span>
                        <span className="inv-found__meta">{p.num || '—'} · {p.mainUnit}{inList.has(p.id) ? ' · уже в списке' : ''}</span>
                      </span>
                      {!blind && (
                        <span className="inv-found__book">
                          {book === null ? '…' : <>остаток <b>{fmtQty(book)}</b> {p.mainUnit}</>}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            )}
            {query.trim() && found.length === 0 && <div className="field__hint">Ничего не найдено</div>}
          </div>
          {!blind && <div className="inv-tools">
            <button type="button" className="btn btn--sm btn--soft" onClick={fillFromBalances} disabled={!balances || products.length === 0}>
              Добавить всё, что числится на складе
            </button>
            <button type="button" className="btn btn--sm btn--ghost" onClick={() => void loadBalances(docDate)}>
              ↻ Обновить остатки
            </button>
          </div>}
          {productError && products.length === 0 && <div className="banner banner--warn" style={{ marginTop: 8 }}>Справочник товаров iiko не загрузился: {productError}. Обнови страницу.</div>}
          {!blind && balanceError && <div className="banner banner--warn" style={{ marginTop: 8 }}>Остатки iiko не загрузились: {balanceError}. Считать можно, разница появится после загрузки.</div>}
        </section>
      )}

      <section className="card inv-card">
        <div className="inv-card__head">
          <div className="segmented" role="tablist">
            <button type="button" role="tab" aria-selected={filter === 'all'} className="segmented__item" onClick={() => setFilter('all')}>Все {stats.total}</button>
            {isDraft && (
              <button type="button" role="tab" aria-selected={filter === 'todo'} className="segmented__item" onClick={() => setFilter('todo')}>Не посчитано {stats.total - stats.counted}</button>
            )}
            {!blind && <button type="button" role="tab" aria-selected={filter === 'diff'} className="segmented__item" onClick={() => setFilter('diff')}>С разницей {stats.surplus + stats.shortage}</button>}
          </div>
        </div>
        {visible.length === 0 ? (
          <div className="empty-state">
            {items.length === 0 ? 'Найди товар в поиске выше или добавь всё, что числится на складе' : 'В этом фильтре пусто'}
          </div>
        ) : (
          <div className="inv-rows">
            {visible.map((it) => (
              <Row
                key={it.product_id}
                item={it}
                book={isDraft ? bookOf(it.product_id) : it.book ?? null}
                readOnly={!isDraft}
                blind={blind}
                flash={flashId === it.product_id}
                onQty={onQty}
                onLock={onLock}
                onUnlock={onUnlock}
                onRemove={onRemove}
              />
            ))}
          </div>
        )}
        {doc.status === 'sent' && (doc.skipped || 0) > 0 && (
          <div className="field__hint" style={{ padding: '10px 16px' }}>
            Непосчитанных строк не вошло в документ: {doc.skipped}
          </div>
        )}
      </section>

      {msg && !isDraft && <div className={`banner ${msg.ok ? 'banner--success' : 'banner--error'}`}>{msg.text}</div>}

      {isDraft && (
        <div className="action-bar">
          <button type="button" className="btn btn--danger btn--sm" onClick={removeDraft} disabled={busy}>Удалить</button>
          {msg ? (
            <div className={`banner ${msg.ok ? 'banner--success' : 'banner--error'}`} style={{ flex: 1 }}>{msg.text}</div>
          ) : (
            <span className="inv-bar-hint">Черновик сохраняется сам — можно закрыть и вернуться.</span>
          )}
          <button type="button" className="btn btn--primary action-bar__btn inv-bar-send" onClick={() => void send()} disabled={busy || stats.counted === 0}>
            {busy ? 'Отправка…' : 'Провести в iiko'}
          </button>
        </div>
      )}
    </div>
  );
}

const Row = memo(function Row({
  item, book, readOnly, blind, flash, onQty, onLock, onUnlock, onRemove,
}: {
  item: InvItem;
  book: number | null;
  readOnly: boolean;
  blind: boolean;
  flash: boolean;
  onQty: (pid: string, raw: string) => void;
  onLock: (pid: string, quantity: number, backToSearch: boolean) => void;
  onUnlock: (pid: string) => void;
  onRemove: (pid: string) => void;
}) {
  const { product_id: pid, quantity, locked, history } = item;
  const diff = quantity !== null && book !== null ? Math.round((quantity - book) * 1000) / 1000 : null;
  const last = history[history.length - 1];

  return (
    <div className={`inv-row${locked ? ' inv-row--locked' : ''}${flash ? ' inv-row--flash' : ''}`}>
      <div className="inv-row__main">
        <div className="inv-row__name">{item.product_name}</div>
        <div className="inv-row__meta">
          {!blind && <span>Остаток: {book === null ? '—' : <b>{fmtQty(book)}</b>} {item.unit}</span>}
          {!blind && diff !== null && (
            <span className={`inv-diff ${diff > 0 ? 'inv-diff--plus' : diff < 0 ? 'inv-diff--minus' : ''}`}>
              {diff === 0 ? 'сходится' : `разница ${fmtDiff(diff)}`}
            </span>
          )}
        </div>
        {history.length > 1 && (
          <div className="inv-row__hist" title={history.map((h) => `${fmtQty(h.qty)} — ${h.by}, ${fmtWhen(h.at)}`).join('\n')}>
            ✎ {history.map((h) => fmtQty(h.qty)).join(' → ')} · {last.by}, {fmtWhen(last.at)}
          </div>
        )}
        {history.length === 1 && locked && (
          <div className="inv-row__hist">🔒 {last.by}, {fmtWhen(last.at)}</div>
        )}
        {!locked && !readOnly && last && quantity !== last.qty && (
          <div className="inv-row__hist inv-row__hist--warn">
            было зафиксировано {fmtQty(last.qty)} ({last.by}) — зафиксируй заново
          </div>
        )}
      </div>

      {readOnly ? (
        <div className="inv-row__fact">{quantity === null ? '—' : fmtQty(quantity)} <span>{item.unit}</span></div>
      ) : (
        <>
          <input
            id={`inv-qty-${pid}`}
            type="number"
            inputMode="decimal"
            step="0.001"
            min="0"
            className="input input--inline input--number inv-row__qty"
            value={quantity ?? ''}
            placeholder="факт"
            disabled={locked}
            onChange={(e) => onQty(pid, e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && quantity !== null) {
                e.preventDefault();
                onLock(pid, quantity, true);
              }
            }}
          />
          <button
            type="button"
            className={`btn btn--icon inv-lock${locked ? ' inv-lock--on' : ''}`}
            title={locked ? 'Зафиксировано — нажми, чтобы снять и изменить' : quantity === null ? 'Сначала введи количество' : 'Зафиксировать количество'}
            aria-pressed={locked}
            disabled={!locked && quantity === null}
            onClick={() => (locked ? onUnlock(pid) : quantity !== null && onLock(pid, quantity, false))}
          >
            ✓
          </button>
          <button
            type="button"
            className="btn btn--danger btn--icon"
            title={locked ? 'Зафиксированную строку удалить нельзя — сначала сними галочку' : 'Убрать из списка'}
            disabled={locked}
            onClick={() => onRemove(pid)}
          >
            ×
          </button>
        </>
      )}
    </div>
  );
});

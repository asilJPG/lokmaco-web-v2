'use client';

import { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import type { Asset } from '@/db/schema';
import { PLAN_URL } from './plan-view';
import { planLabels } from '@/lib/equipment/csv';
import { PLAN_STORAGE_KEY, applyState, parsePlanHtml } from '@/lib/equipment/plan-data';
import {
  Engine, HI, OPIS_COLORS, normLabel,
  type ColorMode, type FloorMode, type Hover, type OpisState, type Picked, type Stats, type WallMode,
} from './plan-3d-engine';

export type Plan3DHandle = { focus: (label: string) => boolean };

const PREFS = 'lokmaco_assets_3d';
type Prefs = { floor: FloorMode; walls: WallMode; labels: boolean; color: ColorMode };
const DEFAULT_PREFS: Prefs = { floor: '1', walls: 'cut', labels: true, color: 'normal' };

/**
 * 3D-вид плана. Сцена — в `plan-3d-engine.ts`; здесь кнопки, карточка
 * выбранного предмета и связь с описью.
 */
export const Plan3D = forwardRef<Plan3DHandle, {
  rows: Asset[];
  pending?: string | null;
  onPendingDone?: (found: boolean) => void;
  onShowInTable?: (label: string) => void;
}>(function Plan3D({ rows, pending, onPendingDone, onShowInTable }, ref) {
  const wrap = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const eng = useRef<Engine | null>(null);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [prefs, setPrefs] = useState<Prefs>(DEFAULT_PREFS);
  const [picked, setPicked] = useState<Picked | null>(null);
  const [hover, setHover] = useState<Hover>(null);
  const [stats, setStats] = useState<Stats | null>(null);
  const [walking, setWalking] = useState(false);
  const [full, setFull] = useState(false);
  const [q, setQ] = useState('');
  const [found, setFound] = useState<{ q: string; list: string[]; i: number } | null>(null);
  const [menu, setMenu] = useState(false);

  /** Метка → у всех ли строк описи с этим номером есть цена. */
  const opis = useMemo(() => {
    const m = new Map<string, OpisState>();
    for (const a of rows) {
      const priced = a.initialCost !== null && a.initialCost !== '';
      for (const l of planLabels(a.planNumbers)) {
        const k = normLabel(l);
        m.set(k, m.get(k) === 'noprice' || !priced ? 'noprice' : 'priced');
      }
    }
    return m;
  }, [rows]);
  const opisRef = useRef(opis);
  opisRef.current = opis;

  useEffect(() => {
    let dead = false;
    let saved = DEFAULT_PREFS;
    try { saved = { ...DEFAULT_PREFS, ...JSON.parse(localStorage.getItem(PREFS) || '{}') }; } catch { /* по умолчанию */ }
    setPrefs(saved);
    (async () => {
      try {
        const [THREE, { OrbitControls }, { CSS2DRenderer, CSS2DObject }, html] = await Promise.all([
          import('three'),
          import('three/examples/jsm/controls/OrbitControls.js'),
          import('three/examples/jsm/renderers/CSS2DRenderer.js'),
          fetch(PLAN_URL, { cache: 'no-store' }).then((r) => { if (!r.ok) throw new Error('план не загрузился'); return r.text(); }),
        ]);
        if (dead || !box.current) return;
        const data = parsePlanHtml(html);
        // Правки, сделанные в редакторе 2D-плана в этом браузере.
        try { applyState(data, JSON.parse(localStorage.getItem(PLAN_STORAGE_KEY) || 'null')); } catch { /* нет правок */ }
        const e = new Engine({ THREE, OrbitControls, CSS2DRenderer, CSS2DObject }, box.current, data, {
          onPick: setPicked,
          onHover: setHover,
          onStats: setStats,
          onWalkEnd: () => setWalking(false),
        });
        eng.current = e;
        // Только для отладки в dev: сцену можно потрогать из консоли.
        if (process.env.NODE_ENV !== 'production') (window as unknown as { __plan3d?: Engine }).__plan3d = e;
        e.setOptions({ ...saved, opis: opisRef.current }, true);
        setReady(true);
      } catch (err) {
        if (!dead) setError((err as Error).message || 'Не удалось построить 3D');
      }
    })();
    return () => { dead = true; eng.current?.dispose(); eng.current = null; };
  }, []);

  // Опись поменялась (правка, добавление) — перекрасить, если включена раскраска.
  useEffect(() => {
    const e = eng.current;
    if (!e || !ready) return;
    if (e.options.color === 'opis') e.setOptions({ opis }); else e.options.opis = opis;
  }, [opis, ready]);

  useEffect(() => {
    const obs = new MutationObserver(() => eng.current?.retheme());
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    const fs = () => setFull(document.fullscreenElement === wrap.current);
    document.addEventListener('fullscreenchange', fs);
    return () => { obs.disconnect(); document.removeEventListener('fullscreenchange', fs); };
  }, []);

  function change(p: Partial<Prefs>) {
    const next = { ...prefs, ...p };
    setPrefs(next);
    try { localStorage.setItem(PREFS, JSON.stringify(next)); } catch { /* не критично */ }
    eng.current?.setOptions(p);
  }

  const focus = useCallback((label: string) => {
    const e = eng.current;
    if (!e) return false;
    const ok = e.focus(label);
    if (ok) {
      setWalking(false);
      const f = e.options.floor;
      setPrefs((p) => (p.floor === f ? p : { ...p, floor: f }));
      wrap.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
    return ok;
  }, []);

  useImperativeHandle(ref, () => ({ focus }), [focus]);

  useEffect(() => {
    if (ready && pending) onPendingDone?.(focus(pending));
  }, [ready, pending, focus, onPendingDone]);

  function runSearch() {
    const e = eng.current;
    if (!e || !q.trim()) return;
    let st = found;
    if (!st || st.q !== q) st = { q, list: e.search(q), i: -1 };
    if (!st.list.length) { setFound({ ...st, i: -1 }); return; }
    const i = (st.i + 1) % st.list.length;
    setFound({ ...st, i });
    focus(st.list[i]);
  }

  function snapshot() {
    const url = eng.current?.snapshot();
    if (!url) return;
    const a = document.createElement('a');
    a.href = url;
    a.download = `план-3d-${new Date().toISOString().slice(0, 10)}.png`;
    a.click();
  }

  function toggleFull() {
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    else wrap.current?.requestFullscreen?.().catch(() => {});
  }

  function walk() {
    const e = eng.current;
    if (!e) return;
    if (walking) { e.exitWalk(); setWalking(false); return; }
    setPicked(null);
    e.select(null);
    e.enterWalk();
    setWalking(true);
  }

  const linked = picked ? rows.filter((a) => planLabels(a.planNumbers).some((l) => normLabel(l) === normLabel(picked.label))) : [];
  const money = (v: string | null) => (v === null || v === '' ? 'без цены' : `${Math.round(Number(v)).toLocaleString('ru-RU')} сум`);
  const seg = (on: boolean) => `btn btn--sm ${on ? 'btn--primary' : ''}`;
  const small = { width: '100%', minHeight: 0, padding: '6px 28px 6px 10px', fontSize: 13 } as const;
  const tight = { minHeight: 0, padding: '6px 10px', fontSize: 13 } as const;
  const room = picked ? 'calc(100% - 360px)' : '100%';
  const hold = (key: string) => ({
    onPointerDown: (ev: React.PointerEvent) => { ev.preventDefault(); eng.current?.press(key, true); },
    onPointerUp: () => eng.current?.press(key, false),
    onPointerLeave: () => eng.current?.press(key, false),
    onPointerCancel: () => eng.current?.press(key, false),
  });

  return (
    <div ref={wrap} className="card" style={{ padding: 0, overflow: 'hidden', position: 'relative', background: 'var(--surface)' }}>
      <style>{'@media (max-width: 640px) { .plan3d-hint { display: none } }'}</style>
      <div ref={box} style={{ width: '100%', height: full ? '100vh' : 'calc(100dvh - 120px)', minHeight: 560, position: 'relative', touchAction: 'none' }} />

      <div style={{ position: 'absolute', top: 10, left: 10, right: 10, display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 6, zIndex: 7, pointerEvents: 'none' }}>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center', pointerEvents: 'auto', maxWidth: room }}>
          <div style={{ display: 'flex', gap: 2, padding: 2, borderRadius: 10, background: 'var(--bg)', border: '1px solid var(--border)' }}>
            {([['1', '1 этаж'], ['b', 'Подвал'], ['both', 'Оба']] as const).map(([v, t]) => (
              <button key={v} type="button" className={seg(prefs.floor === v)} style={tight} onClick={() => change({ floor: v })}>{t}</button>
            ))}
          </div>
          <form onSubmit={(e) => { e.preventDefault(); runSearch(); }} style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
            <input
              className="input"
              style={{ width: 150, minHeight: 0, padding: '6px 10px', fontSize: 13 }}
              placeholder="№ или название"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              aria-label="Найти на плане"
            />
            <button type="submit" className="btn btn--sm" style={tight} aria-label="Найти">🔍</button>
            {found && found.q === q && (
              <span className="page-subtitle" style={{ margin: 0, fontSize: 12, background: 'var(--surface)', padding: '2px 6px', borderRadius: 6 }}>
                {found.list.length ? `${found.i + 1} из ${found.list.length}` : 'нет на плане'}
              </span>
            )}
          </form>
          <button type="button" className="btn btn--sm" style={tight} title="Весь план" onClick={() => { setWalking(false); eng.current?.frame(); }}>⟲</button>
          <button type="button" className={seg(walking)} style={tight} onClick={walk}>{walking ? '✕ Выйти' : '🚶 Пройтись'}</button>
          <button type="button" className={seg(menu)} style={tight} aria-expanded={menu} onClick={() => setMenu((v) => !v)} title="Ещё">⋯</button>
        </div>
        {menu && (
          <div className="card" style={{ pointerEvents: 'auto', padding: 10, display: 'grid', gap: 8, width: 260, boxShadow: '0 8px 30px rgba(0,0,0,.18)' }}>
            <label style={{ display: 'grid', gap: 4, fontSize: 12, color: 'var(--text-muted)' }}>
              Стены
              <select className="select" style={small} value={prefs.walls} onChange={(e) => change({ walls: e.target.value as WallMode })}>
                <option value="cut">Срез на 1,2 м — видно, что внутри</option>
                <option value="full">Целиком, до потолка</option>
                <option value="none">Без стен</option>
              </select>
            </label>
            <label style={{ display: 'grid', gap: 4, fontSize: 12, color: 'var(--text-muted)' }}>
              Цвета
              <select className="select" style={small} value={prefs.color} onChange={(e) => change({ color: e.target.value as ColorMode })}>
                <option value="normal">Как есть</option>
                <option value="opis">По описи: цена / без цены / нет</option>
              </select>
            </label>
            <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 13 }}>
              <input type="checkbox" checked={prefs.labels} onChange={() => change({ labels: !prefs.labels })} />
              Номера на предметах
            </label>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              <button type="button" className="btn btn--sm" onClick={() => { setMenu(false); setWalking(false); eng.current?.top(); }}>⬇ Сверху</button>
              <button type="button" className="btn btn--sm" onClick={() => { setMenu(false); snapshot(); }}>📷 Снимок</button>
              <button type="button" className="btn btn--sm" onClick={() => { setMenu(false); toggleFull(); }}>{full ? '⤡ Свернуть' : '⛶ Весь экран'}</button>
            </div>
          </div>
        )}
      </div>

      {!ready && !error && (
        <div className="empty-state" style={{ position: 'absolute', inset: 0, display: 'grid', placeItems: 'center', zIndex: 4 }}>Строю 3D…</div>
      )}
      {error && (
        <div className="banner banner--error" style={{ position: 'absolute', top: 90, left: 12, right: 12, zIndex: 6 }}>3D не построилось: {error}</div>
      )}

      {hover && !walking && (
        <div style={{
          position: 'absolute', left: hover.x, top: hover.y - 12, transform: 'translate(-50%, -100%)', zIndex: 6, pointerEvents: 'none',
          background: 'rgba(17,17,17,.92)', color: '#fff', padding: '4px 8px', borderRadius: 6, fontSize: 12, whiteSpace: 'nowrap',
        }}>
          <b>{hover.label}</b> · {hover.name}
        </div>
      )}

      {prefs.color === 'opis' && stats && (
        <div className="card" style={{ position: 'absolute', left: 10, bottom: 34, zIndex: 5, padding: '8px 12px', fontSize: 12, display: 'grid', gap: 4 }}>
          <b style={{ fontSize: 12 }}>Предметы на плане и опись</b>
          <Legend color={OPIS_COLORS.priced} text={`в описи, с ценой — ${stats.priced}`} />
          <Legend color={OPIS_COLORS.noprice} text={`в описи, без цены — ${stats.noprice}`} />
          <Legend color={OPIS_COLORS.none} text={`нет в описи — ${stats.none}`} />
        </div>
      )}

      {walking && (
        <>
          <div className="card" style={{ position: 'absolute', left: 10, bottom: 34, zIndex: 5, padding: '6px 12px', fontSize: 12, maxWidth: 'calc(100% - 200px)', minWidth: 200 }}>
            W A S D или стрелки — идти, Shift — быстрее, тянуть мышью — смотреть, Esc — выйти
          </div>
          <div style={{ position: 'absolute', right: 14, bottom: 80, zIndex: 5, display: 'grid', gridTemplateColumns: 'repeat(3, 44px)', gap: 4 }}>
            <span /><button type="button" className="btn" style={{ touchAction: 'none' }} {...hold('w')}>▲</button><span />
            <button type="button" className="btn" style={{ touchAction: 'none' }} {...hold('arrowleft')}>⟲</button>
            <button type="button" className="btn" style={{ touchAction: 'none' }} {...hold('s')}>▼</button>
            <button type="button" className="btn" style={{ touchAction: 'none' }} {...hold('arrowright')}>⟳</button>
          </div>
        </>
      )}

      {!walking && (
        <div className="page-subtitle plan3d-hint" style={{ position: 'absolute', bottom: 8, left: 12, right: 12, margin: 0, fontSize: 12, pointerEvents: 'none', zIndex: 5 }}>
          Крутить — левой кнопкой или пальцем, двигать — правой или двумя пальцами, колесо — ближе/дальше. Нажми на предмет — откроется карточка.
        </div>
      )}

      {picked && (
        <div className="card" style={{ position: 'absolute', top: 10, right: 10, width: 'min(340px, calc(100% - 20px))', maxHeight: 'calc(100% - 20px)', overflowY: 'auto', boxShadow: '0 8px 30px rgba(0,0,0,.18)', zIndex: 6 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'start', gap: 8 }}>
            <span style={{ display: 'inline-grid', placeItems: 'center', minWidth: 34, height: 34, padding: '0 6px', borderRadius: 17, background: HI, color: '#111', fontWeight: 700 }}>
              {picked.label}
            </span>
            <button type="button" className="btn btn--sm btn--icon" onClick={() => { setPicked(null); eng.current?.select(null); }} aria-label="Закрыть">✕</button>
          </div>
          <div style={{ fontSize: 18, fontWeight: 600, marginTop: 8 }}>{picked.name}</div>
          {picked.size && <div style={{ fontVariantNumeric: 'tabular-nums', marginTop: 2 }}>{picked.size}</div>}
          {picked.where && <div className="page-subtitle" style={{ margin: '6px 0 0' }}>{picked.where}</div>}
          {picked.note && <div className="page-subtitle" style={{ margin: '6px 0 0', fontSize: 12 }}>{picked.note}</div>}
          {picked.kind !== 'room' && (
            <button type="button" className="btn btn--sm" style={{ marginTop: 8 }} onClick={() => { const l = picked.label; setPicked(null); if (eng.current?.walkAt(l)) setWalking(true); }}>
              🚶 Встать здесь
            </button>
          )}
          {picked.kind !== 'room' && (
            <div style={{ marginTop: 10, borderTop: '1px solid var(--border)', paddingTop: 8 }}>
              <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-muted)', marginBottom: 4 }}>В описи</div>
              {linked.length === 0 && <div style={{ fontSize: 13, color: OPIS_COLORS.none }}>Нет строки с этим номером</div>}
              {linked.map((a) => (
                <div key={a.id} style={{ display: 'flex', justifyContent: 'space-between', gap: 8, fontSize: 13, padding: '3px 0' }}>
                  <span>{a.name}{a.size ? `, ${a.size}` : ''} · {a.quantity ?? 1} шт</span>
                  <span style={{ whiteSpace: 'nowrap', color: a.initialCost === null ? 'var(--warning)' : undefined }}>{money(a.initialCost)}</span>
                </div>
              ))}
              {linked.length > 0 && onShowInTable && (
                <button type="button" className="btn btn--sm" style={{ marginTop: 8 }} onClick={() => onShowInTable(picked.label)}>▤ Показать в таблице</button>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
});

function Legend({ color, text }: { color: string; text: string }) {
  return (
    <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
      <span style={{ width: 12, height: 12, borderRadius: 3, background: color, display: 'inline-block' }} />
      {text}
    </span>
  );
}

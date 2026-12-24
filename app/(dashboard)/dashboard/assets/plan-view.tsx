'use client';

import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react';

export const PLAN_URL = '/plans/lokmaco-2026-12-24.html';

export type PlanViewHandle = { focus: (label: string) => boolean };

/**
 * Интерактивный план Lokmaco, встроенный как есть.
 *
 * ⚠️ Файл плана не правим: он живёт своей жизнью (редактор, расстановка в
 * localStorage). Встраиваем в iframe того же сайта и управляем снаружи:
 * высота — под экран, тему берём у сайта, а номер из таблицы
 * находим в списке справа на плане и «нажимаем» его — план сам переключит
 * этаж, подсветит предмет и откроет карточку. Номер, которого на плане нет,
 * возвращает false — вызывающий пишет об этом.
 */
export const PlanView = forwardRef<PlanViewHandle, { pending?: string | null; onPendingDone?: (found: boolean) => void }>(
  function PlanView({ pending, onPendingDone }, ref) {
    const frame = useRef<HTMLIFrameElement>(null);
    const [ready, setReady] = useState(false);

    const doc = () => frame.current?.contentDocument || null;

    const syncTheme = useCallback(() => {
      const d = doc();
      if (!d) return;
      const t = document.documentElement.getAttribute('data-theme');
      if (t === 'light' || t === 'dark') d.documentElement.setAttribute('data-theme', t);
      else d.documentElement.removeAttribute('data-theme');
    }, []);

    /**
     * Найти предмет по метке («191», «С3», «V40», «Д1») и открыть его.
     *
     * Сначала — список справа на плане. Уличных предметов (фонари 144–149,
     * кондиционеры 334–335) в нём нет, поэтому запасной путь — нажать сам
     * значок на схеме: у плана на нажатие висит тот же `open()`.
     */
    const focus = useCallback((label: string) => {
      const d = doc();
      const win = frame.current?.contentWindow;
      if (!d || !win) return false;
      const want = label.trim().toLowerCase();
      const btn = Array.from(d.querySelectorAll<HTMLButtonElement>('#list button[data-n]'))
        .find((b) => (b.querySelector('.n')?.textContent || '').trim().toLowerCase() === want);
      if (btn) btn.click();
      else {
        const g = /^\d+$/.test(want) ? d.querySelector<SVGGElement>(`#plan .eqg[data-n="${want}"]`) : null;
        if (!g) return false;
        const PE = (win as unknown as { PointerEvent?: typeof PointerEvent }).PointerEvent || PointerEvent;
        g.dispatchEvent(new PE('pointerdown', { bubbles: true, pointerId: 1 }));
        g.dispatchEvent(new PE('pointerup', { bubbles: true, pointerId: 1 }));
      }
      // На широком экране план и карточка — наверху страницы плана; на узком
      // план сам докручивает до карточки, ему не мешаем.
      if (d.documentElement.clientWidth > 860) win.scrollTo({ top: 0, behavior: 'smooth' });
      frame.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      return true;
    }, []);

    useImperativeHandle(ref, () => ({ focus }), [focus]);

    useEffect(() => {
      const obs = new MutationObserver(syncTheme);
      obs.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
      return () => obs.disconnect();
    }, [syncTheme]);

    useEffect(() => {
      if (ready && pending) onPendingDone?.(focus(pending));
    }, [ready, pending, focus, onPendingDone]);

    // Высота — под экран, прокрутка внутри: список у плана на ~340 строк, и
    // растянутый по содержимому iframe делал страницу длиной в 17 000 px.
    return (
      <div className="card" style={{ padding: 0, overflow: 'hidden' }}>
        <iframe
          ref={frame}
          src={PLAN_URL}
          title="План Lokmaco с номерами оборудования"
          style={{ width: '100%', height: 'calc(100dvh - 120px)', minHeight: 560, border: 0, display: 'block' }}
          onLoad={() => { syncTheme(); setReady(true); }}
        />
      </div>
    );
  }
);

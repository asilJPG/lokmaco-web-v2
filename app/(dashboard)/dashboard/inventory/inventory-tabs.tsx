'use client';

import { useState } from 'react';
import { InventoryList } from './inventory-list';
import { DiscrepanciesReport } from './discrepancies';
import { InventoryFix } from './inventory-fix';

/**
 * Пересчёты и их результат живут рядом, как в легаси: вкладка «Расхождения»
 * появляется только у админа — суммы недостач по складам не для тех ролей,
 * которые эти пересчёты и проводят.
 */
export function InventoryTabs({ canSeeDiscrepancies, ownStoreId }: { canSeeDiscrepancies: boolean; ownStoreId: string }) {
  const [view, setView] = useState<'list' | 'discrepancies' | 'fix'>('list');

  if (!canSeeDiscrepancies) return <InventoryList ownStoreId={ownStoreId} />;

  return (
    <div className="grid">
      <div className="segmented" role="tablist">
        <button type="button" role="tab" aria-selected={view === 'list'} className="segmented__item" onClick={() => setView('list')}>
          📋 Инвентаризации
        </button>
        <button type="button" role="tab" aria-selected={view === 'discrepancies'} className="segmented__item" onClick={() => setView('discrepancies')}>
          📊 Расхождения
        </button>
        <button type="button" role="tab" aria-selected={view === 'fix'} className="segmented__item" onClick={() => setView('fix')}>
          🔧 Фикс
        </button>
      </div>
      {view === 'list' ? <InventoryList ownStoreId={ownStoreId} /> : view === 'fix' ? <InventoryFix /> : <DiscrepanciesReport />}
    </div>
  );
}

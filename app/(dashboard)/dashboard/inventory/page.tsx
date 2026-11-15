import { getSession } from '@/lib/auth-session';
import { canAccess, requireAccess } from '@/lib/access';
import { InventoryTabs } from './inventory-tabs';

export const metadata = { title: 'Инвентаризация' };
export const dynamic = 'force-dynamic';

export default async function InventoryPage() {
  const session = await getSession();
  requireAccess(session?.role, 'inventory', '/dashboard/warehouse');

  // Роль вида `bar:<storeId>` считает только свой склад.
  const [baseRole, storeId] = (session?.role || '').split(':');
  const ownStoreId = ['admin', 'director', 'accountant'].includes(baseRole) ? '' : storeId || '';

  return (
    <div className="grid">
      <div>
        <h1 className="page-title">Инвентаризация</h1>
        <p className="page-subtitle">Пересчёт сохраняется как черновик на сайте и уходит в iiko одним документом при проведении.</p>
      </div>
      <InventoryTabs canSeeDiscrepancies={canAccess(session?.role, 'reconciliation')} ownStoreId={ownStoreId} />
    </div>
  );
}

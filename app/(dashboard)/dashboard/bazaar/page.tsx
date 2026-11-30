import { getSession } from '@/lib/auth-session';
import { requireAccess, baseRole } from '@/lib/access';
import { getUserPermissions } from '@/lib/user-permissions';
import BazaarClient from './bazaar-client';

export const metadata = { title: 'Сверка закупа' };
export const dynamic = 'force-dynamic';

export default async function BazaarPage() {
  const session = await getSession();
  const permissions = session ? await getUserPermissions(session.id) : null;
  requireAccess(session?.role, 'bazaar', '/dashboard', permissions);

  const role = baseRole(session?.role);

  return (
    <div className="grid">
      <h1 className="page-title">Сверка закупа на базаре</h1>
      <p className="page-subtitle">Детектор невнесённых накладных</p>
      <BazaarClient isAdmin={role === 'admin'} />
    </div>
  );
}

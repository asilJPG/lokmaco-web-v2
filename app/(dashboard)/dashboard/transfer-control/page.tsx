import { getSession } from '@/lib/auth-session';
import { requireAccess } from '@/lib/access';
import { getUserPermissions } from '@/lib/user-permissions';
import { ControlClient } from './control-client';

export const metadata = { title: 'Контроль основного склада' };
export const dynamic = 'force-dynamic';

export default async function TransferControlPage() {
  const session = await getSession();
  requireAccess(session?.role, 'warehouseControl', '/dashboard/warehouse', session ? await getUserPermissions(session.id) : null);
  return (
    <div className="grid">
      <div>
        <h1 className="page-title">Контроль основного склада</h1>
        <p className="page-subtitle">Что пришло по накладным iiko и что с основного склада ушло перемещениями. Приходы — из iiko, перемещения — из нашей базы: созданные, но ещё не принятые получателем, видны отдельно синим.</p>
      </div>
      <ControlClient />
    </div>
  );
}

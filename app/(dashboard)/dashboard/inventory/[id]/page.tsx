import { notFound } from 'next/navigation';
import { getSession } from '@/lib/auth-session';
import { requireAccess } from '@/lib/access';
import { InventoryEditor } from './inventory-editor';

export const metadata = { title: 'Инвентаризация' };
export const dynamic = 'force-dynamic';

export default async function InventoryDocPage({ params }: { params: { id: string } }) {
  const session = await getSession();
  requireAccess(session?.role, 'inventory', '/dashboard/warehouse');

  const id = Number(params.id);
  if (!Number.isInteger(id) || id <= 0) notFound();

  return <InventoryEditor id={id} me={session?.name || ''} />;
}

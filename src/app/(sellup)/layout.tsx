import { redirect } from 'next/navigation';
import { createClient } from '@/lib/supabase/server';
import { AppShell } from '@/components/layout/app-shell';
import { TreeCompanyNavProvider } from '@/components/prospect-batches/corporate-tree/tree-company-nav-provider';
import { isCurrentUserAdmin, getCurrentUser } from '@/modules/access/actions';
import type { NavAccessContext } from '@/config/navigation';
import { readRealUser, readRolePreview } from '@/modules/access/role-preview.server';
import { canUseRolePreview } from '@/modules/access/role-preview';
import { accessPathForStatus } from '@/modules/access/access-status-routes';

export default async function SellUpLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) redirect('/login');

  // Consulta directa a la tabla - más confiable que RPC con RLS
  const { data: internalUser } = await supabase
    .from('internal_users')
    .select('access_status')
    .eq('auth_user_id', user.id)
    .single();

  const accessStatus = internalUser?.access_status ?? 'pending_approval';

  if (accessStatus !== 'active') redirect(accessPathForStatus(accessStatus));

  const [{ count }, isAdmin, internalUserRecord, realUser, rolePreview] = await Promise.all([
    supabase
      .from('user_notifications')
      .select('id', { count: 'exact', head: true })
      .eq('is_read', false),
    isCurrentUserAdmin(),
    getCurrentUser(),
    readRealUser(),
    readRolePreview(),
  ]);

  const unreadCount = count ?? 0;

  // Permission context for the sidebar. Only serializable primitives cross the
  // Server → Client boundary; the nav renderers filter items with the pure
  // helper from @/config/navigation so unavailable modules are never shown.
  const navAccess: NavAccessContext = {
    isAdmin,
    roleKey: internalUserRecord?.role_key ?? null,
    rolePreview: {
      allowed: !!realUser && canUseRolePreview(realUser),
      active: rolePreview ? { roleKey: rolePreview.roleKey, asName: rolePreview.asUser.name } : null,
    },
  };

  return (
    <AppShell user={user} initialUnreadCount={unreadCount} navAccess={navAccess}>
      {/* Propuesta 09-12 — las fichas que se abren desde un árbol, encima de donde se está. */}
      <TreeCompanyNavProvider>{children}</TreeCompanyNavProvider>
    </AppShell>
  );
}

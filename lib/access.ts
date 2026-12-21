import { redirect } from 'next/navigation';

/**
 * Кто какой раздел видит. Матрица перенесена один в один из легаси —
 * функция `hasAccess` в `components/LocmacoApp.jsx` плюс фильтр вкладок
 * аналитики. Менять здесь что-то «на глаз» нельзя: это единственное место,
 * где решается видимость, и от него зависят и меню, и сами страницы.
 *
 * Легаси-названия вкладок → разделы v2:
 *   incoming → invoice · cash → cashier · reports → reconciliation
 *   fixed_assets → assets · agent → assistant · employees → admin/users
 *
 * `'all'` — любой залогиненный, как и в легаси (там такие разделы просто не
 * попадали в switch и были доступны всем через прямые вызовы API).
 */
export type Section =
  | 'home' | 'profile' | 'assistant'
  | 'cashier' | 'inbox' | 'history' | 'attendance' | 'banquets'
  | 'balances' | 'transfer' | 'transferDirect' | 'invoice' | 'inventory' | 'production'
  | 'writeoff' | 'services' | 'documents' | 'warehouseControl' | 'assets'
  | 'analytics' | 'analytics.pl' | 'analytics.abc' | 'analytics.liquidity'
  | 'analytics.sales' | 'analytics.purchases' | 'analytics.waiters' | 'analytics.cashAudit'
  | 'bazaar'
  | 'safe' | 'wages' | 'pnl' | 'reconciliation' | 'taxReport'
  | 'adminUsers' | 'adminFilials';

const ALL = 'all' as const;

const ACCESS: Record<Section, readonly string[] | typeof ALL> = {
  // Оболочка v2, в легаси отдельными вкладками не была.
  home: ALL,
  profile: ALL,

  // agent — только admin.
  assistant: ['admin'],

  // Банкеты и брони столов — менеджеры, директор, касса, зал и админ
  banquets: ['admin', 'director', 'manager', 'cashier', 'hall'],

  // cash — admin + cashier.
  cashier: ['admin', 'cashier'],
  // Подтверждения — часть потока перемещений, видны создателям, складам и бухгалтеру/админу.
  inbox: ['admin', 'kitchen', 'prep_chef', 'bar', 'supplier', 'hall', 'accountant'],
  // История смен кассы — для тех, кто закрывает или проверяет смены.
  history: ['admin', 'director', 'cashier', 'manager'],
  // attendance: вкладка «Кадры» скрыта от менеджера.
  attendance: ['admin', 'director'],

  // Раздел «Склад»: доступен бухгалтеру целиком (остатки, перемещения, накладные, ОС и т.д.)
  balances: ['admin', 'director', 'supplier', 'kitchen', 'prep_chef', 'bar', 'cashier', 'hall', 'accountant'],
  transfer: ['admin', 'kitchen', 'prep_chef', 'bar', 'supplier', 'hall', 'accountant'],
  // Отправка перемещения напрямую в iiko или через подтверждение.
  transferDirect: ['admin', 'accountant'],
  invoice: ['admin', 'supplier', 'accountant'],
  inventory: ['admin', 'kitchen', 'prep_chef', 'bar', 'supplier', 'accountant'],
  production: ['admin', 'prep_chef', 'bar', 'accountant'],
  writeoff: ['admin', 'bar', 'accountant'],
  services: ['admin', 'supplier', 'director', 'accountant'],
  // Документы iiko — просмотр всех документов по складу.
  documents: ['admin', 'director', 'accountant'],
  // Контроль основного склада: приходы iiko против перемещений.
  warehouseControl: ['admin', 'director', 'accountant'],
  // Опись ОС.
  assets: ['admin', 'manager', 'accountant'],

  // Аналитика: сама вкладка — director/manager/admin, дальше по под-вкладкам.
  analytics: ['admin', 'director', 'manager'],
  'analytics.pl': ['admin', 'director'],
  // ABC, ликвидность и закупки — разделы v2. Ставим как у «Категорий»
  // (admin/director): это та же кухонная экономика, что скрыта от менеджера.
  'analytics.abc': ['admin', 'director'],
  'analytics.liquidity': ['admin', 'director'],
  'analytics.sales': ['admin', 'director'],
  'analytics.purchases': ['admin', 'director'],
  'analytics.waiters': ['admin', 'director', 'manager'],
  'analytics.cashAudit': ['admin', 'director'],

  // Сверка закупа на базаре — бухгалтер вносит остаток, админ всё + удаление.
  bazaar: ['admin', 'accountant', 'director'],

  // cash_expenses и wages — admin/director.
  safe: ['admin', 'director'],
  wages: ['admin', 'director'],
  pnl: ['admin', 'director'],
  // reports — только admin.
  reconciliation: ['admin'],
  taxReport: ['admin', 'director'],

  adminUsers: ['admin'],
  adminFilials: ['admin'],
};

/** Все роли, которые знает сайт (встречаются хоть в одном разделе). */
export function knownRoles(): Set<string> {
  const out = new Set<string>();
  for (const v of Object.values(ACCESS)) if (Array.isArray(v)) v.forEach((r) => out.add(r));
  return out;
}

/** Роль без хвоста со складом: `bar:<storeId>` → `bar`. */
export function baseRole(role: string | null | undefined): string {
  return (role || '').split(':')[0];
}

export function canAccess(
  role: string | null | undefined,
  section: Section,
  permissions?: (string | Section)[] | null
): boolean {
  // Если для пользователя настроены индивидуальные права (галочки):
  if (Array.isArray(permissions)) {
    if (section === 'home' || section === 'profile') return true;
    return permissions.includes(section);
  }

  const allowed = ACCESS[section];
  if (allowed === ALL) return true;
  return allowed.includes(baseRole(role));
}

/**
 * Страница, закрытая для роли, не должна открываться по прямой ссылке —
 * прятать пункт в меню мало. Уводим туда, куда роли точно можно.
 */
export function requireAccess(
  role: string | null | undefined,
  section: Section,
  fallback = '/dashboard',
  permissions?: (string | Section)[] | null
): void {
  if (!canAccess(role, section, permissions)) redirect(fallback);
}

/** Путь дашборда → раздел матрицы. Нужен плиткам лендингов. */
const HREF_TO_SECTION: Record<string, Section> = {
  '/dashboard': 'home',
  '/dashboard/profile': 'profile',
  '/dashboard/assistant': 'assistant',
  '/dashboard/cashier': 'cashier',
  '/dashboard/inbox': 'inbox',
  '/dashboard/history': 'history',
  '/dashboard/attendance': 'attendance',
  '/dashboard/balances': 'balances',
  '/dashboard/transfer': 'transfer',
  '/dashboard/invoice': 'invoice',
  '/dashboard/inventory': 'inventory',
  '/dashboard/production': 'production',
  '/dashboard/writeoff': 'writeoff',
  '/dashboard/services': 'services',
  '/dashboard/documents': 'documents',
  '/dashboard/transfer-control': 'warehouseControl',
  '/dashboard/assets': 'assets',
  '/dashboard/analytics': 'analytics',
  '/dashboard/bazaar': 'bazaar',
  '/dashboard/safe': 'safe',
  '/dashboard/wages': 'wages',
  '/dashboard/pnl': 'pnl',
  '/dashboard/reconciliation': 'reconciliation',
  '/dashboard/tax-report': 'taxReport',
  '/dashboard/admin/users': 'adminUsers',
  '/dashboard/admin/filials': 'adminFilials',
};

export function sectionForHref(href: string): Section | null {
  return HREF_TO_SECTION[href.split('?')[0]] ?? null;
}

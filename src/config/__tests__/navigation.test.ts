/**
 * Permission-aware sidebar navigation — unit tests for the pure visibility
 * helpers (`canAccessNavItem`, `getVisibleNavItems`).
 *
 * Verifies that admins keep every module while non-admin roles (seller_bd,
 * commercial_manager, commercial_lead) lose the admin-only modules (Uso de IA,
 * Configuración) and keep the operativa ones (Empresas, Contactos, Pipeline).
 *
 * Pure logic only — no DOM, no React render, no Supabase, no data mutation.
 * Uses the Node.js built-in test runner.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  mainNavItems,
  canAccessNavItem,
  getVisibleNavItems,
  DASHBOARDS_ROUTE,
  PROSPECTOS_TAB_ROUTE,
  GROWTH_ROUTE,
  LLAMATON_ROUTE,
  QUOTES_ROUTE,
  ROI_CALCULATOR_ROUTE,
  SOURCE_CATALOG_ROUTE,
  type NavAccessContext,
  type NavItem,
} from '@/config/navigation';

const adminCtx: NavAccessContext = { isAdmin: true, roleKey: 'admin' };
const sellerCtx: NavAccessContext = { isAdmin: false, roleKey: 'seller_bd' };
const managerCtx: NavAccessContext = { isAdmin: false, roleKey: 'commercial_manager' };
const leadCtx: NavAccessContext = { isAdmin: false, roleKey: 'commercial_lead' };

const hrefs = (items: readonly NavItem[]): string[] => items.map((i) => i.href);

describe('navigation visibility — canAccessNavItem', () => {
  it('treats an item with no explicit access as public (visible to everyone)', () => {
    const publicItem: NavItem = { title: 'X', href: '/x', icon: mainNavItems[0].icon };
    assert.equal(canAccessNavItem(publicItem, sellerCtx), true);
    assert.equal(canAccessNavItem(publicItem, adminCtx), true);
  });

  it('shows adminOnly items to admins only', () => {
    const adminItem: NavItem = {
      title: 'X',
      href: '/x',
      icon: mainNavItems[0].icon,
      access: 'adminOnly',
    };
    assert.equal(canAccessNavItem(adminItem, adminCtx), true);
    assert.equal(canAccessNavItem(adminItem, sellerCtx), false);
    assert.equal(canAccessNavItem(adminItem, managerCtx), false);
    assert.equal(canAccessNavItem(adminItem, leadCtx), false);
  });
});

describe('navigation visibility — Tableros (TABLEROS-1, dueño 25-11)', () => {
  it('todos los roles ven «Tableros»: cada uno con su alcance (la página lo aplica)', () => {
    for (const ctx of [adminCtx, sellerCtx, managerCtx, leadCtx, { isAdmin: false, roleKey: 'growth' }]) {
      assert.ok(hrefs(getVisibleNavItems(mainNavItems, ctx)).includes(DASHBOARDS_ROUTE), String(ctx.roleKey));
    }
  });
});

describe('navigation visibility — getVisibleNavItems', () => {
  it('admin sees every module', () => {
    assert.deepEqual(hrefs(getVisibleNavItems(mainNavItems, adminCtx)), hrefs(mainNavItems));
  });

  it('Growth does NOT see Uso de IA (dueña 12-11)', () => {
    assert.ok(!hrefs(getVisibleNavItems(mainNavItems, { isAdmin: false, roleKey: 'growth' })).includes('/ai-usage'));
  });

  it('seller_bd does NOT see Uso de IA nor Configuración', () => {
    const visible = hrefs(getVisibleNavItems(mainNavItems, sellerCtx));
    assert.ok(!visible.includes('/ai-usage'), 'Uso de IA must be hidden for seller_bd');
    assert.ok(!visible.includes('/settings'), 'Configuración must be hidden for seller_bd');
  });

  it('seller_bd keeps operativa modules (Empresas, Contactos, Pipeline)', () => {
    const visible = hrefs(getVisibleNavItems(mainNavItems, sellerCtx));
    assert.ok(visible.includes('/accounts'), 'Empresas must stay visible');
    assert.ok(visible.includes('/contacts'), 'Contactos must stay visible');
    assert.ok(visible.includes('/pipeline'), 'Pipeline must stay visible');
  });

  it('Prospección masiva is no longer a module: it lives in Empresas (dueña 28-10)', () => {
    for (const ctx of [sellerCtx, adminCtx, { isAdmin: false, roleKey: 'growth' }]) {
      assert.ok(!hrefs(getVisibleNavItems(mainNavItems, ctx)).includes(GROWTH_ROUTE));
    }
  });

  it('the ROI calculator is public and sits right after the source catalog', () => {
    const visible = hrefs(getVisibleNavItems(mainNavItems, sellerCtx));
    assert.ok(visible.includes(ROI_CALCULATOR_ROUTE), 'Calculadora de ROI must be visible for seller_bd');
    const routes = hrefs(mainNavItems);
    assert.equal(routes.indexOf(ROI_CALCULATOR_ROUTE), routes.indexOf(SOURCE_CATALOG_ROUTE) + 1);
  });

  it('the Cotizador is public and sits right after the ROI calculator', () => {
    for (const ctx of [sellerCtx, managerCtx, leadCtx, adminCtx, { isAdmin: false, roleKey: 'growth' }]) {
      assert.ok(hrefs(getVisibleNavItems(mainNavItems, ctx)).includes(QUOTES_ROUTE), 'Cotizador must be visible');
    }
    const routes = hrefs(mainNavItems);
    assert.equal(routes.indexOf(QUOTES_ROUTE), routes.indexOf(ROI_CALCULATOR_ROUTE) + 1);
  });

  it('commercial_manager and commercial_lead see Uso de IA (their team, dueña 12-11) but not Configuración', () => {
    const managerVisible = hrefs(getVisibleNavItems(mainNavItems, managerCtx));
    const leadVisible = hrefs(getVisibleNavItems(mainNavItems, leadCtx));
    for (const visible of [managerVisible, leadVisible]) {
      assert.ok(visible.includes('/ai-usage'));
      assert.ok(!visible.includes('/settings'));
      assert.ok(visible.includes('/accounts'));
      assert.ok(visible.includes('/contacts'));
    }
  });

  it('does not mutate the source list', () => {
    const before = hrefs(mainNavItems);
    getVisibleNavItems(mainNavItems, sellerCtx);
    assert.deepEqual(hrefs(mainNavItems), before);
  });
});

describe('Q3F-5AZ.2D-1 — Prospectos review consolidated into Empresas', () => {
  it('no longer exposes the standalone "Revisión de prospectos" sidebar entry', () => {
    const titles = mainNavItems.map((i) => i.title);
    const routes = mainNavItems.map((i) => i.href);
    assert.ok(
      !titles.includes('Revisión de prospectos'),
      '"Revisión de prospectos" must not appear in the sidebar',
    );
    assert.ok(
      !routes.includes('/prospect-batches/review'),
      'the review-queue route must not be linked in the sidebar',
    );
  });

  it('keeps Empresas as the official surface (Prospectos lives inside it)', () => {
    // Prospectos is not a standalone module: it is reachable via /accounts and
    // its ?tab=prospectos param, which is where review now happens.
    const empresas = mainNavItems.find((i) => i.href === '/accounts');
    assert.ok(empresas, 'Empresas (/accounts) must remain in the sidebar');
    assert.equal(empresas?.title, 'Empresas');
    // For every audience, /accounts stays visible.
    for (const ctx of [adminCtx, sellerCtx, managerCtx, leadCtx]) {
      assert.ok(hrefs(getVisibleNavItems(mainNavItems, ctx)).includes('/accounts'));
    }
  });

  it('keeps PROSPECTOS_TAB_ROUTE pointing at the official Prospectos surface', () => {
    // Q3F-5AZ.2F — the retired /prospect-batches/review route redirects here, so
    // this canonical constant is the single source of truth for the surface.
    assert.equal(PROSPECTOS_TAB_ROUTE, '/accounts?tab=prospectos');
  });
});

describe('Llamatón (dueña 10-12, decisión 4)', () => {
  it('lo ven admin y Growth; vendedores y líderes no', () => {
    const sees = (ctx: NavAccessContext) => hrefs(getVisibleNavItems(mainNavItems, ctx)).includes(LLAMATON_ROUTE);
    assert.equal(sees({ isAdmin: true, roleKey: 'admin' }), true);
    assert.equal(sees({ isAdmin: false, roleKey: 'growth' }), true);
    for (const roleKey of ['seller_bd', 'commercial_lead', 'commercial_manager']) {
      assert.equal(sees({ isAdmin: false, roleKey }), false, roleKey);
    }
  });
});

// T138.2 — decision ق-14 (FR-1619; contract 6.14): "شجرة المحتوى" in /admin.
import { QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import ContentTree, { type NodeDetail, type TreeNode, type TreeSummary } from '../src/admin/ContentTree';
import { ADMIN_PAGES } from '../src/admin/nav';
import { makeQueryClient } from '../src/lib/queryClient';

const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'X-Sa7-Build': 'dev' } });
const JF = '4'.padStart(32, '0');
const node = (ref: string, kind: TreeNode['kind'], name: string, o: Partial<TreeNode> = {}): TreeNode => ({ ref, kind, name, sub: null, leaf: false, nas: null, portal: null, verdict: { code: 'none', text: '', tone: 'muted' }, ...o });
const SUMMARY: TreeSummary = { nasFiles: 71319, portalFiles: 59647, unlinked: { folders: 3, files: 11672 }, hidden: { sections: 1, titles: 2, collective: 1 }, picture: { status: 'ok', at: '2026-12-12T00:30:00.000Z' }, countedAt: '2026-12-12T01:00:00.000Z' };
const SERIES = node(`title:${JF}`, 'title', 'مسلاسلات سورية تاريخية', { sub: 'مسلسل', nas: 13, portal: 11, verdict: { code: 'collective', text: 'مجلد جامع قُرئ مسلسلاً واحداً', tone: 'warn' } });
const CHILDREN: Record<string, { items: TreeNode[]; next: number | null }> = {
  root: {
    items: [
      node('branch:unlinked', 'branch', 'على الـ NAS وغير مربوط', { sub: '3 مجلد', verdict: { code: 'unlinked', text: 'غير مربوط: لا يقع في أي مكتبة', tone: 'bad' } }),
      node('branch:hidden', 'branch', 'مربوط وغير ظاهر', { sub: '1 قسم' }),
      node('tab:2', 'tab', 'مسلسلات', { sub: '1 قسم' }),
    ],
    next: null,
  },
  'tab:2': { items: [node('section:2', 'section', 'مسلسلات رمضان', { sub: 'عملان · مفعّل', nas: 16, portal: 14, verdict: { code: 'partial', text: 'جزئي: ينقص البوابة ملفان من ملفات الـ NAS', tone: 'warn' } })], next: null },
  'section:2': { items: [node('folder:9', 'folder', 'مسلسلات شامية', { nas: 16, portal: 14 })], next: null },
  'folder:9': { items: [SERIES], next: null },
  [`title:${JF}`]: { items: [node('season:5', 'season', 'هارون الرشيد', { sub: '6 حلقة' })], next: null },
  'season:5': { items: [node('episode:e1', 'episode', 'الحلقة 1', { leaf: true })], next: null },
  nasroot: { items: [node('nas:1', 'nas', 'sa7-05', { nas: 71319, portal: 59647, verdict: { code: 'has_libraries', text: 'فيه مجلدات مربوطة بمكتبات', tone: 'muted' } })], next: null },
  'nas:1': { items: [node('nas:2', 'nas', 'الهيبة', { leaf: true, nas: 12, portal: 0, verdict: { code: 'unlinked', text: 'غير مربوط: لا يقع في أي مكتبة', tone: 'bad' } })], next: null },
};
const many = (from: number, n: number) => Array.from({ length: n }, (_, i) => node(`title:${String(from + i).padStart(32, '0')}`, 'title', `فيلم ${from + i}`, { leaf: true }));
const DETAILS: Record<string, NodeDetail> = {
  [`title:${JF}`]: {
    node: SERIES,
    path: ['root', 'tab:2', 'section:2', 'folder:9', `title:${JF}`],
    view: 'portal',
    nasPath: '\\\\192.168.50.233\\sa7-08\\مكتبة رمضان\\مسلاسلات سورية تاريخية',
    facts: [{ label: 'القسم', value: 'مسلسلات رمضان (مفعّل)' }],
    guidance: 'Jellyfin قرأ هذا المجلد مسلسلاً واحداً، وفيه مسلسلات: الزير سالم، هارون الرشيد.',
    actions: [{ type: 'reread', folder: 'sa7-08/مكتبة رمضان/مسلاسلات سورية تاريخية' }, { type: 'syncFolder', sectionId: 2, path: '\\\\192.168.50.233\\sa7-08\\مكتبة رمضان\\مسلاسلات سورية تاريخية' }, { type: 'fixTitle', titleId: JF }],
  },
  'nas:2': {
    node: CHILDREN['nas:1']?.items[0] as TreeNode,
    path: ['nasroot', 'nas:1', 'nas:2'],
    view: 'nas',
    nasPath: '\\\\192.168.50.233\\sa7-05\\SA7\\الهيبة',
    facts: [],
    guidance: 'هذا المجلد في صفحة «مجلدات الـ NAS»: «ربط ومزامنة» هناك يضيفه إلى مكتبته ويُظهره في البوابة.',
    actions: [{ type: 'reread', folder: 'sa7-05/sa7/الهيبة' }, { type: 'openNasFolders', nasFolderId: 7 }],
  },
  'folder:9': { node: CHILDREN['section:2']?.items[0] as TreeNode, path: ['root', 'tab:2', 'section:2', 'folder:9'], view: 'portal', nasPath: '\\\\192.168.50.233\\sa7-08\\مكتبة رمضان', facts: [{ label: 'الاسم على الـ NAS', value: 'مسلسلات شامية' }], guidance: null, actions: [] },
  'section:2': { node: CHILDREN['tab:2']?.items[0] as TreeNode, path: ['root', 'tab:2', 'section:2'], view: 'portal', nasPath: null, facts: [], guidance: null, actions: [{ type: 'activateSection', sectionId: 2 }, { type: 'syncLibrary', sectionId: 2 }] },
};

let calls: { method: string; url: string; body: unknown }[];
let refuse: string | null;
beforeEach(() => {
  calls = [];
  refuse = null;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit = {}) => {
      const method = init.method ?? 'GET';
      calls.push({ method, url: decodeURIComponent(url), body: typeof init.body === 'string' ? JSON.parse(init.body) : undefined });
      const u = new URL(url, 'http://x');
      if (u.pathname === '/api/admin/tree/summary') return json(SUMMARY);
      if (u.pathname === '/api/admin/tree/children') {
        const ref = u.searchParams.get('ref') as string;
        const offset = Number(u.searchParams.get('offset'));
        if (ref === 'section:9') return json(offset === 0 ? { items: many(0, 100), next: 100 } : { items: many(100, 3), next: null });
        return json(CHILDREN[ref] ?? { items: [], next: null });
      }
      if (u.pathname === '/api/admin/tree/node') return json(DETAILS[u.searchParams.get('ref') as string]);
      if (u.pathname === '/api/admin/tree/search')
        return json({ items: [{ node: SERIES, path: DETAILS[`title:${JF}`]?.path, view: 'portal' }, { node: CHILDREN['nas:1']?.items[0], path: ['nasroot', 'nas:1', 'nas:2'], view: 'nas' }] });
      if (u.pathname === `/api/admin/titles/${JF}`)
        return json({
          id: JF, name: 'مسلاسلات سورية تاريخية', kind: 'series', year: null, section: { id: 2, name: 'مسلسلات رمضان', status: 'active', langBadge: null }, badges: { lang: null }, visible: true, override: null,
          derived: { lang: null, langSource: null, compat: 'web' }, files: [],
          download: { own: 'inherit', inherited: false, effective: false, blocked: null }, downloadRate: { own: { mode: 'inherit', value: null }, effective: { mode: 'fixed', value: 1, from: 'global' }, bytesPerSecond: null, seconds: null }, episodes: [],
          searchAliases: [], searchNames: { folder: null, files: [], groups: ['الزير سالم', 'هارون الرشيد'] },
        });
      if (method !== 'GET') {
        if (refuse) return json({ error: { code: 'CONFLICT', message: refuse, details: null } }, 409);
        return json({ runId: 1 }, 202);
      }
      return json({ error: { code: 'NOT_FOUND', message: 'x', details: null } }, 404);
    }),
  );
});
afterEach(() => vi.unstubAllGlobals());

function mount() {
  const routes = [
    { path: '/admin/content-tree', element: <ContentTree /> },
    { path: '/admin/nas-folders', element: <p>صفحة المجلدات</p> },
  ];
  const router = createMemoryRouter(routes, { initialEntries: ['/admin/content-tree'] });
  render(
    <QueryClientProvider client={makeQueryClient()}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return router;
}
const toggle = async (name: string) => {
  await act(async () => {
    fireEvent.click(await screen.findByRole('button', { name: `فتح ${name}` }));
  });
};
const posts = () => calls.filter((c) => c.method !== 'GET').map((c) => [c.method, c.url, c.body]);

describe('شجرة المحتوى', () => {
  it('is in the panel\'s menu, right after the statistics', () => {
    expect(ADMIN_PAGES.slice(0, 2).map((p) => p.label)).toEqual(['الإحصاءات', 'شجرة المحتوى']);
    expect(ADMIN_PAGES[1]?.path).toBe('content-tree');
  });

  it('the summary, then the subscribers\' view opened level by level down to the episodes', async () => {
    mount();
    expect(await screen.findByText('على الـ NAS:')).toBeTruthy();
    expect(screen.getAllByText(/غير مربوط:/)[0]?.textContent).toBe('غير مربوط: 3 مجلدات (11,672 ملفاً)');
    expect(screen.getByText(/غير ظاهر:/).textContent).toBe('غير ظاهر: أقسام غير مفعّلة 1 · أعمال مخفية 2 · مجلدات جامعة 1');
    expect(await screen.findByText('على الـ NAS وغير مربوط')).toBeTruthy();
    await toggle('مسلسلات');
    const section = await screen.findByText('مسلسلات رمضان');
    expect(section.closest('div')?.textContent).toBe('◂مسلسلات رمضانعملان · مفعّلالـ NAS 16 · البوابة 14جزئي: ينقص البوابة ملفان من ملفات الـ NAS');
    await toggle('مسلسلات رمضان');
    await toggle('مسلسلات شامية');
    expect((await screen.findByText('مجلد جامع قُرئ مسلسلاً واحداً')).className).toContain('text-warn');
    await toggle('مسلاسلات سورية تاريخية');
    await toggle('هارون الرشيد');
    expect(await screen.findByText('الحلقة 1')).toBeTruthy();
    // a folder opens in the panel too; a season only opens and closes
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'مسلسلات شامية' }));
    });
    expect(await screen.findByRole('region', { name: 'تفاصيل مسلسلات شامية' })).toBeTruthy();
    expect(screen.getAllByRole('button', { name: 'هارون الرشيد' })).toHaveLength(1);
    // closing a level
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'إغلاق هارون الرشيد' }));
    });
    expect(screen.queryByText('الحلقة 1')).toBeNull();
  });

  it('a work opens in the panel: its folder on the NAS, what to do, and the actions through their own routes', async () => {
    mount();
    await toggle('مسلسلات');
    await toggle('مسلسلات رمضان');
    await toggle('مسلسلات شامية');
    await act(async () => {
      fireEvent.click(await screen.findByRole('button', { name: 'مسلاسلات سورية تاريخية' }));
    });
    const panel = await screen.findByRole('region', { name: 'تفاصيل مسلاسلات سورية تاريخية' });
    expect(within(panel).getByText('على الـ NAS (لك وحدك):')).toBeTruthy();
    expect(within(panel).getByText(/وفيه مسلسلات: الزير سالم، هارون الرشيد/)).toBeTruthy();
    expect(within(panel).getAllByRole('button').map((b) => b.textContent)).toEqual(['×', 'إعادة قراءة هذا المجلد', 'مزامنة هذا المجلد', 'صحّح العمل']);
    await act(async () => {
      fireEvent.click(within(panel).getByRole('button', { name: 'إعادة قراءة هذا المجلد' }));
    });
    expect(await within(panel).findByRole('status')).toHaveProperty('textContent', 'بدأت إعادة قراءة المجلد من الـ NAS (الأسماء فقط). تتجدد الأعداد حين تنتهي.');
    await act(async () => {
      fireEvent.click(within(panel).getByRole('button', { name: 'مزامنة هذا المجلد' }));
    });
    expect(posts()).toEqual([
      ['POST', '/api/admin/nas-tree/refresh', { folder: 'sa7-08/مكتبة رمضان/مسلاسلات سورية تاريخية' }],
      ['POST', '/api/admin/nas-folders/sync-folder', { sectionId: 2, path: '\\\\192.168.50.233\\sa7-08\\مكتبة رمضان\\مسلاسلات سورية تاريخية' }],
    ]);
    // the correction of the work, in the panel
    await act(async () => {
      fireEvent.click(within(panel).getByRole('button', { name: 'صحّح العمل' }));
    });
    expect(await within(panel).findByRole('group', { name: 'تصحيح «مسلاسلات سورية تاريخية»' })).toBeTruthy();
  });

  it('refused: the reason in the panel', async () => {
    refuse = 'قياس الأحجام جارٍ الآن.';
    mount();
    await toggle('مسلسلات');
    await act(async () => {
      fireEvent.click(await screen.findByRole('button', { name: 'مسلسلات رمضان' }));
    });
    const panel = await screen.findByRole('region', { name: 'تفاصيل مسلسلات رمضان' });
    await act(async () => {
      fireEvent.click(within(panel).getByRole('button', { name: 'تفعيل القسم للمشتركين' }));
    });
    expect((await within(panel).findByRole('alert')).textContent).toBe('قياس الأحجام جارٍ الآن.');
    expect(posts()).toEqual([['PUT', '/api/admin/sections/2', { status: 'active' }]]);
  });

  it('the NAS\'s view; an unlinked folder opens the page of NAS folders on it', async () => {
    const router = mount();
    await act(async () => {
      fireEvent.click(await screen.findByRole('tab', { name: 'كما على الـ NAS' }));
    });
    await toggle('sa7-05');
    await act(async () => {
      fireEvent.click(await screen.findByRole('button', { name: 'الهيبة' }));
    });
    const panel = await screen.findByRole('region', { name: 'تفاصيل الهيبة' });
    await act(async () => {
      fireEvent.click(within(panel).getByRole('link', { name: 'فتح في «مجلدات الـ NAS»' }));
    });
    expect(router.state.location).toMatchObject({ pathname: '/admin/nas-folders', hash: '#nas-folder-7' });
  });

  it('a search opens the tree down to what it found, in its view', async () => {
    mount();
    fireEvent.change(await screen.findByRole('searchbox', { name: 'ابحث في الشجرة' }), { target: { value: 'هارون' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'بحث' }));
    });
    const results = await screen.findByRole('region', { name: 'نتائج البحث في الشجرة' });
    expect(within(results).getByText('نتيجتان')).toBeTruthy();
    expect(calls.some((c) => c.url === '/api/admin/tree/search?q=هارون')).toBe(true);
    await act(async () => {
      fireEvent.click(within(results).getByRole('button', { name: 'مسلاسلات سورية تاريخية' }));
    });
    expect(await screen.findByRole('region', { name: 'تفاصيل مسلاسلات سورية تاريخية' })).toBeTruthy();
    expect(await screen.findByRole('button', { name: 'إغلاق مسلسلات شامية' })).toBeTruthy();
    // the other result, on the NAS
    await act(async () => {
      fireEvent.click(within(results).getByRole('button', { name: 'الهيبة' }));
    });
    expect(screen.getByRole('tab', { name: 'كما على الـ NAS' }).getAttribute('aria-selected')).toBe('true');
    expect(await screen.findByRole('region', { name: 'تفاصيل الهيبة' })).toBeTruthy();
  });

  it('a hundred at a time, and the rest on asking', async () => {
    CHILDREN['tab:2'] = { items: [node('section:9', 'section', 'كثير')], next: null };
    try {
      mount();
      await toggle('مسلسلات');
      await toggle('كثير');
      expect(await screen.findByText('فيلم 99')).toBeTruthy();
      expect(screen.queryByText('فيلم 100')).toBeNull();
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'عرض المزيد' }));
      });
      expect(await screen.findByText('فيلم 102')).toBeTruthy();
      expect(screen.queryByRole('button', { name: 'عرض المزيد' })).toBeNull();
    } finally {
      CHILDREN['tab:2'] = { items: [node('section:2', 'section', 'مسلسلات رمضان', { sub: 'عملان · مفعّل', nas: 16, portal: 14, verdict: { code: 'partial', text: 'جزئي: ينقص البوابة ملفان من ملفات الـ NAS', tone: 'warn' } })], next: null };
    }
  });
});

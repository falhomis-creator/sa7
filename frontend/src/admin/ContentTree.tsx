// T138.2 — Decision ق-14 (FR-1619; contract 6.14): "شجرة المحتوى", after "الإحصاءات".
//
// Two views of what there is: the subscribers' (tab -> section -> folders -> works -> seasons ->
// episodes, under the two branches "على الـ NAS وغير مربوط" and "مربوط وغير ظاهر") and the NAS's
// (share -> folders, from the picture). Every node: the files on the NAS under it, the files the
// portal has under it, and a verdict in one sentence (ق-14.17). A node opens in a panel with its
// folder on the NAS (for the owner only, د2), its facts, what to do, and the panel's own actions,
// each through its own route and guards (ق-14.20): the tree itself writes nothing.
// A search finds works, the catalogue's folders and the NAS's, and opens the tree down to them.

import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { ErrorState, Spinner } from '../app/states';
import { ApiError } from '../lib/api';
import { count, counted, FILES, FOLDERS, RESULTS } from '../lib/format';
import { ADMIN_KEY, adminApi, ME_KEY } from './api';
import { PathText, yemenStamp } from './NasFolders';
import { TitleFix } from './Reports';

export type Tone = 'ok' | 'warn' | 'bad' | 'muted';
export interface TreeNode {
  ref: string;
  kind: 'branch' | 'group' | 'tab' | 'section' | 'folder' | 'title' | 'season' | 'episode' | 'nas';
  name: string;
  sub: string | null;
  leaf: boolean;
  nas: number | null;
  portal: number | null;
  verdict: { code: string; text: string; tone: Tone };
}
export type Action =
  | { type: 'reread'; folder: string }
  | { type: 'openNasFolders'; nasFolderId: number }
  | { type: 'scanNew' }
  | { type: 'syncFolder'; sectionId: number; path: string }
  | { type: 'syncLibrary'; sectionId: number }
  | { type: 'activateSection'; sectionId: number }
  | { type: 'unhide'; titleId: string }
  | { type: 'fixTitle'; titleId: string };
export interface NodeDetail {
  node: TreeNode;
  path: string[];
  view: 'portal' | 'nas';
  nasPath: string | null;
  facts: { label: string; value: string }[];
  guidance: string | null;
  actions: Action[];
}
export interface TreeSummary {
  nasFiles: number;
  portalFiles: number;
  unlinked: { folders: number; files: number };
  hidden: { sections: number; titles: number; collective: number };
  picture: { status: string; at: string | null } | null;
  countedAt: string | null;
}
type View = 'portal' | 'nas';
interface Found {
  node: TreeNode;
  path: string[];
  view: View;
}

export const TREE_KEY = [ADMIN_KEY, 'tree'] as const;
const ROOT: Record<View, string> = { portal: 'root', nas: 'nasroot' };
/** The nodes the panel opens (contract 6.14); the others only open and close. */
const OPENS = /^(section|folder|title|nas):/;
const TONE: Record<Tone, string> = { ok: 'bg-ok/10 text-ok', warn: 'bg-warn/15 text-warn', bad: 'bg-danger/10 text-danger', muted: 'bg-surface-2 text-muted' };
const PICTURE: Record<string, string> = { ok: 'اكتملت', partial: 'لم تكتمل', failed: 'فشلت', interrupted: 'قُطعت' };
const rowId = (ref: string) => `tree-${ref.replace(/[^\w-]/g, '_')}`;

const ACTION_LABEL: Record<Action['type'], string> = {
  reread: 'إعادة قراءة هذا المجلد',
  openNasFolders: 'فتح في «مجلدات الـ NAS»',
  scanNew: 'فحص المجلدات الجديدة الآن',
  syncFolder: 'مزامنة هذا المجلد',
  syncLibrary: 'مزامنة المكتبة',
  activateSection: 'تفعيل القسم للمشتركين',
  unhide: 'إظهار العمل للمشتركين',
  fixTitle: 'صحّح العمل',
};

function Counts({ node }: { node: TreeNode }) {
  if (node.nas === null && node.portal === null) return null;
  return (
    <span className="whitespace-nowrap text-xs text-muted">
      {node.nas !== null && (
        <>
          الـ NAS <bdi>{count(node.nas)}</bdi>
        </>
      )}
      {node.nas !== null && node.portal !== null && ' · '}
      {node.portal !== null && (
        <>
          البوابة <bdi>{count(node.portal)}</bdi>
        </>
      )}
    </span>
  );
}

function Verdict({ node }: { node: TreeNode }) {
  if (!node.verdict.text) return null;
  return <span className={`rounded-full px-2 py-0.5 text-xs ${TONE[node.verdict.tone]}`}>{node.verdict.text}</span>;
}

/** One level of the tree: its nodes, a hundred at a time (ق-14.21). */
function Level(p: { parent: string; depth: number; open: Set<string>; selected: string | null; onToggle: (ref: string) => void; onSelect: (ref: string) => void }) {
  const q = useInfiniteQuery({
    queryKey: [...TREE_KEY, 'children', p.parent],
    queryFn: ({ pageParam }) => adminApi.get<{ items: TreeNode[]; next: number | null }>(`/api/admin/tree/children?ref=${encodeURIComponent(p.parent)}&offset=${pageParam}`),
    initialPageParam: 0,
    getNextPageParam: (last) => last.next ?? undefined,
  });
  if (q.isPending) return <p className="px-2 py-1 text-xs text-muted">يُحمَّل…</p>;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const items = q.data.pages.flatMap((pg) => pg.items);
  if (items.length === 0) return <p className="px-2 py-1 text-xs text-muted">لا شيء هنا.</p>;
  return (
    <ul role="group" className={p.depth ? 'border-s border-line ps-3' : ''}>
      {items.map((n) => {
        const isOpen = p.open.has(n.ref);
        const opens = OPENS.test(n.ref);
        return (
          <li key={n.ref}>
            <div id={rowId(n.ref)} className={`flex flex-wrap items-center gap-x-2 gap-y-1 rounded-lg px-1 py-1 ${p.selected === n.ref ? 'bg-accent/10' : 'hover:bg-surface-2'}`}>
              {n.leaf ? (
                <span className="inline-block w-6" aria-hidden />
              ) : (
                <button type="button" onClick={() => p.onToggle(n.ref)} aria-expanded={isOpen} aria-label={`${isOpen ? 'إغلاق' : 'فتح'} ${n.name}`} className="h-6 w-6 rounded text-muted hover:bg-line">
                  {isOpen ? '▾' : '◂'}
                </button>
              )}
              {opens ? (
                <button type="button" onClick={() => p.onSelect(n.ref)} className="text-start font-medium hover:underline" aria-current={p.selected === n.ref ? 'true' : undefined}>
                  <bdi>{n.name}</bdi>
                </button>
              ) : n.leaf ? (
                <span>
                  <bdi>{n.name}</bdi>
                </span>
              ) : (
                <button type="button" onClick={() => p.onToggle(n.ref)} className="text-start font-medium">
                  <bdi>{n.name}</bdi>
                </button>
              )}
              {n.sub && (
                <span className="text-xs text-faint">
                  <bdi>{n.sub}</bdi>
                </span>
              )}
              <Counts node={n} />
              <Verdict node={n} />
            </div>
            {isOpen && !n.leaf && <Level {...p} parent={n.ref} depth={p.depth + 1} />}
          </li>
        );
      })}
      {q.hasNextPage && (
        <li>
          <button type="button" onClick={() => void q.fetchNextPage()} disabled={q.isFetchingNextPage} className="my-1 rounded-full bg-surface-2 px-3 py-1 text-xs hover:bg-line disabled:opacity-60">
            عرض المزيد
          </button>
        </li>
      )}
    </ul>
  );
}

type Run = (fn: () => Promise<unknown>, done?: string) => void;

function Panel({ nodeRef, onClose }: { nodeRef: string; onClose: () => void }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: [...TREE_KEY, 'node', nodeRef], queryFn: () => adminApi.get<NodeDetail>(`/api/admin/tree/node?ref=${encodeURIComponent(nodeRef)}`) });
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [fixing, setFixing] = useState(false);
  const act = useMutation({
    mutationFn: (v: { run: () => Promise<unknown>; done?: string }) => v.run(),
    onSuccess: (_r, v) => {
      if (v.done) setNotice({ ok: true, text: v.done });
      void qc.invalidateQueries({ queryKey: TREE_KEY });
      void qc.invalidateQueries({ queryKey: ME_KEY });
    },
    onError: (e) => setNotice({ ok: false, text: e instanceof ApiError ? e.message : 'حدث خطأ، حاول مرة أخرى.' }),
  });
  const run: Run = (fn, done) => act.mutate({ run: fn, ...(done ? { done } : {}) });
  if (q.isPending) return <Spinner />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const d = q.data;
  const name = d.node.name;
  const busy = act.isPending;
  const doAction = (a: Action) => {
    switch (a.type) {
      case 'reread':
        return run(() => adminApi.post('/api/admin/nas-tree/refresh', { folder: a.folder }), 'بدأت إعادة قراءة المجلد من الـ NAS (الأسماء فقط). تتجدد الأعداد حين تنتهي.');
      case 'scanNew':
        return run(() => adminApi.post('/api/admin/nas-folders/scan', {}), 'بدأ فحص المجلدات الجديدة. تابعه في «مجلدات الـ NAS».');
      case 'syncFolder':
        return run(() => adminApi.post('/api/admin/nas-folders/sync-folder', { sectionId: a.sectionId, path: a.path }), 'بدأت مزامنة هذا المجلد. تابعها في «مجلدات الـ NAS».');
      case 'syncLibrary':
        return run(() => adminApi.post('/api/admin/nas-folders/sync', { sectionId: a.sectionId }), 'بدأت مزامنة المكتبة. تابعها في «مجلدات الـ NAS».');
      case 'activateSection':
        return run(() => adminApi.put(`/api/admin/sections/${a.sectionId}`, { status: 'active' }), 'فُعّل القسم: يراه المشتركون الآن.');
      case 'unhide':
        return run(() => adminApi.put(`/api/admin/titles/${a.titleId}/override`, { hidden: false, hiddenUntil: null }), `«${name}» ظاهر للمشتركين من جديد.`);
      case 'fixTitle':
        return setFixing((f) => !f);
      case 'openNasFolders':
        return undefined;
    }
  };
  const fix = d.actions.find((a): a is Extract<Action, { type: 'fixTitle' }> => a.type === 'fixTitle');
  return (
    <section aria-label={`تفاصيل ${name}`} className="space-y-3 rounded-card border border-line bg-surface p-4 text-sm">
      <div className="flex items-start gap-2">
        <h2 className="text-base font-bold">
          <bdi>{name}</bdi>
        </h2>
        <button type="button" onClick={onClose} aria-label="إغلاق التفاصيل" className="ms-auto rounded-full px-2 text-muted hover:bg-surface-2">
          ×
        </button>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Verdict node={d.node} />
        <Counts node={d.node} />
      </div>
      {d.nasPath && (
        <div className="space-y-1">
          <p className="text-xs text-faint">على الـ NAS (لك وحدك):</p>
          <PathText path={d.nasPath} className="block break-all text-start text-xs text-muted" />
        </div>
      )}
      {d.facts.length > 0 && (
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
          {d.facts.map((f) => (
            <div key={f.label} className="contents">
              <dt className="text-muted">{f.label}</dt>
              <dd>
                <bdi>{f.value}</bdi>
              </dd>
            </div>
          ))}
        </dl>
      )}
      {d.guidance && <p className="rounded-lg bg-warn/10 px-3 py-2">{d.guidance}</p>}
      {d.actions.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {d.actions.map((a) =>
            a.type === 'openNasFolders' ? (
              <Link key={a.type} to={`/admin/nas-folders#nas-folder-${a.nasFolderId}`} className="rounded-full bg-accent px-3 py-1.5 font-medium text-accent-ink">
                {ACTION_LABEL[a.type]}
              </Link>
            ) : (
              <button key={a.type} type="button" disabled={busy} onClick={() => doAction(a)} aria-pressed={a.type === 'fixTitle' ? fixing : undefined} className="rounded-full bg-surface-2 px-3 py-1.5 hover:bg-line disabled:opacity-60">
                {ACTION_LABEL[a.type]}
              </button>
            ),
          )}
        </div>
      )}
      {notice && (
        <p role={notice.ok ? 'status' : 'alert'} className={`rounded-lg px-3 py-2 ${notice.ok ? 'bg-ok/10 text-ok' : 'bg-danger/10 text-danger'}`}>
          {notice.text}
        </p>
      )}
      {fixing && fix && <TitleFix id={fix.titleId} busy={busy} run={run} />}
    </section>
  );
}

function Summary({ s }: { s: TreeSummary }) {
  const hidden = s.hidden.sections + s.hidden.titles + s.hidden.collective;
  return (
    <div className="flex flex-wrap gap-x-5 gap-y-1 rounded-card border border-line bg-surface px-4 py-3 text-sm">
      <span>
        على الـ NAS: <bdi className="font-medium">{counted(s.nasFiles, FILES)}</bdi>
      </span>
      <span>
        في البوابة: <bdi className="font-medium">{counted(s.portalFiles, FILES)}</bdi>
      </span>
      <span className={s.unlinked.folders ? 'text-danger' : 'text-muted'}>
        غير مربوط: <bdi>{counted(s.unlinked.folders, FOLDERS)}</bdi>
        {s.unlinked.files > 0 && (
          <>
            {' '}
            (<bdi>{counted(s.unlinked.files, FILES)}</bdi>)
          </>
        )}
      </span>
      <span className={hidden ? 'text-warn' : 'text-muted'}>
        غير ظاهر: أقسام غير مفعّلة <bdi>{count(s.hidden.sections)}</bdi> · أعمال مخفية <bdi>{count(s.hidden.titles)}</bdi> · مجلدات جامعة <bdi>{count(s.hidden.collective)}</bdi>
      </span>
      <span className="text-xs text-faint">
        {s.picture ? (
          <>
            صورة الـ NAS {PICTURE[s.picture.status] ?? s.picture.status}
            {s.picture.at && (
              <>
                {' '}
                <bdi dir="ltr">{yemenStamp(s.picture.at)}</bdi>
              </>
            )}
          </>
        ) : (
          <>
            لم تُقرأ صورة الـ NAS بعد: <Link to="/admin/nas-folders" className="underline">اقرأها من «مجلدات الـ NAS»</Link>
          </>
        )}
      </span>
    </div>
  );
}

export default function ContentTree() {
  const summary = useQuery({ queryKey: [...TREE_KEY, 'summary'], queryFn: () => adminApi.get<TreeSummary>('/api/admin/tree/summary') });
  const [view, setView] = useState<View>('portal');
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [selected, setSelected] = useState<string | null>(null);
  const [text, setText] = useState('');
  const [query, setQuery] = useState('');
  const found = useQuery({
    queryKey: [...TREE_KEY, 'search', query],
    queryFn: () => adminApi.get<{ items: Found[] }>(`/api/admin/tree/search?q=${encodeURIComponent(query)}`),
    enabled: query.length >= 2,
  });
  // a node opened from a search: its row is brought into view once its level has loaded
  const [goTo, setGoTo] = useState<string | null>(null);
  useEffect(() => {
    if (!goTo) return;
    const timer = window.setInterval(() => {
      const el = document.getElementById(rowId(goTo));
      if (el) {
        el.scrollIntoView?.({ block: 'center' });
        setGoTo(null);
      }
    }, 150);
    const stop = window.setTimeout(() => setGoTo(null), 10_000);
    return () => {
      window.clearInterval(timer);
      window.clearTimeout(stop);
    };
  }, [goTo]);

  const toggle = (ref: string) =>
    setOpen((o) => {
      const n = new Set(o);
      if (n.has(ref)) n.delete(ref);
      else n.add(ref);
      return n;
    });
  const openAt = (f: Found) => {
    setView(f.view);
    const target = f.path[f.path.length - 1] as string;
    setOpen((o) => new Set([...o, ...f.path.slice(0, -1)]));
    if (OPENS.test(target)) setSelected(target);
    setGoTo(target);
  };
  const search = (e: FormEvent) => {
    e.preventDefault();
    setQuery(text.trim());
  };

  return (
    <section className="space-y-4">
      <header className="space-y-1">
        <h1 className="text-xl font-bold">شجرة المحتوى</h1>
        <p className="text-sm text-muted">
          كل ما في البوابة كما يراه المشتركون، وكل ما على الـ NAS، وأمام كل مجلد وعمل ملفاته هنا وهناك وحكم في جملة. للقراءة فقط: الأدوات في لوحة التفاصيل هي أدوات صفحاتها نفسها.
        </p>
      </header>
      {summary.isPending ? <Spinner /> : summary.isError ? <ErrorState error={summary.error} onRetry={() => void summary.refetch()} /> : <Summary s={summary.data} />}

      <form onSubmit={search} role="search" className="flex flex-wrap items-center gap-2">
        <input
          type="search"
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="ابحث باسم عمل أو مجلد…"
          aria-label="ابحث في الشجرة"
          className="h-10 min-w-0 flex-1 rounded-lg border border-line bg-bg px-3"
        />
        <button type="submit" disabled={text.trim().length < 2} className="rounded-full bg-accent px-4 py-2 font-medium text-accent-ink disabled:opacity-60">
          بحث
        </button>
        {query && (
          <button
            type="button"
            onClick={() => {
              setQuery('');
              setText('');
            }}
            className="rounded-full bg-surface-2 px-4 py-2 hover:bg-line"
          >
            مسح
          </button>
        )}
      </form>
      {query.length >= 2 && (
        <section aria-label="نتائج البحث في الشجرة" className="space-y-2 rounded-card border border-line bg-surface p-3 text-sm">
          {found.isPending ? (
            <Spinner />
          ) : found.isError ? (
            <ErrorState error={found.error} onRetry={() => void found.refetch()} />
          ) : (
            <>
              <p className="text-muted">{counted(found.data.items.length, RESULTS)}</p>
              <ul className="space-y-1">
                {found.data.items.map((f) => (
                  <li key={`${f.view}-${f.node.ref}`} className="flex flex-wrap items-center gap-2">
                    <button type="button" onClick={() => openAt(f)} className="text-start font-medium hover:underline">
                      <bdi>{f.node.name}</bdi>
                    </button>
                    <span className="text-xs text-faint">{f.view === 'nas' ? 'على الـ NAS' : f.node.kind === 'folder' ? 'مجلد في البوابة' : 'عمل في البوابة'}</span>
                    <Counts node={f.node} />
                    <Verdict node={f.node} />
                  </li>
                ))}
              </ul>
            </>
          )}
        </section>
      )}

      <div role="tablist" aria-label="العرض" className="flex gap-2">
        {(['portal', 'nas'] as const).map((v) => (
          <button key={v} type="button" role="tab" aria-selected={view === v} onClick={() => setView(v)} className={`rounded-full px-4 py-1.5 text-sm ${view === v ? 'bg-accent font-medium text-accent-ink' : 'bg-surface-2 hover:bg-line'}`}>
            {v === 'portal' ? 'كما يراه المشتركون' : 'كما على الـ NAS'}
          </button>
        ))}
      </div>

      <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_24rem]">
        <div role="tabpanel" aria-label={view === 'portal' ? 'كما يراه المشتركون' : 'كما على الـ NAS'} className="min-w-0 rounded-card border border-line bg-surface p-2 text-sm">
          <Level key={view} parent={ROOT[view]} depth={0} open={open} selected={selected} onToggle={toggle} onSelect={setSelected} />
        </div>
        <div className="lg:sticky lg:top-4">
          {selected ? <Panel key={selected} nodeRef={selected} onClose={() => setSelected(null)} /> : <p className="rounded-card border border-dashed border-line p-4 text-sm text-muted">اختر قسماً أو مجلداً أو عملاً لترى تفاصيله وما يُفعل به.</p>}
        </div>
      </div>
    </section>
  );
}

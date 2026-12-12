// T069 — "إدارة الأقسام والترتيب" (FR-1601, FR-1602, FR-1605; contract 6.2).
//
// - New libraries from Jellyfin wait at the top until the owner activates them (FR-1601).
// - Tabs, each with its sections in order: drag a section within a tab or onto another tab, or use
//   the up/down buttons (keyboard, touch). Every move sends the whole result (PUT .../order).
// - Per section: show/hide, display name, icon, kind, tab, default language badge, home row,
//   trending exclusion. Per tab: name, icon, show/hide, order, delete when empty, add.
// Nothing here writes to the NAS or to Jellyfin (FR-1605): only the portal's own tables change.
// The editor sends only the fields that changed.
//
// T109 (FR-1503; contract 6.2): the first two levels of the download permission. A switch on each
// tab (on or off for everything under it), and in each section's editor a list of three: follow the
// tab, on, or off ("مخفي": no button), with what that gives now, so the owner sees the effect of
// what a section follows. One title or one episode is set from its own correction (Reports.tsx).
//
// T110 (FR-1504): the download speed policy of the same two levels, in the tab's and the section's
// own forms ("تعديل"): follow the level above, a fixed speed, or a share of the video's length;
// under it what applies now and from which level it comes (DownloadRate.tsx).

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type DragEvent, type FormEvent, type ReactNode } from 'react';
import { ErrorState, Spinner } from '../app/states';
import { ApiError } from '../lib/api';
import { counted, FOLDERS, TITLES } from '../lib/format';
import { ICON_NAMES, SECTION_ICONS, SectionIcon } from '../lib/sectionIcons';
import type { FolderTile } from '../lib/types';
import { ADMIN_KEY, adminApi, ME_KEY } from './api';
import { choiceOf, draftOf, effectiveText, RateField, sameChoice, type EffectiveRate, type RateChoice } from './DownloadRate';

export interface AdminTab {
  id: number;
  name: string;
  icon: string | null;
  visible: boolean;
  sortOrder: number;
  download: boolean;
  downloadRate: RateChoice;
  downloadRateEffective: EffectiveRate;
}
export type DownloadChoice = 'inherit' | 'on' | 'off';
export interface AdminSection {
  id: number;
  jfName: string;
  displayName: string | null;
  icon: string | null;
  kind: 'movies' | 'series' | 'clips' | 'audio';
  tabId: number | null;
  sortOrder: number;
  status: 'pending' | 'active' | 'hidden' | 'gone';
  langBadge: 'subbed' | 'dubbed' | 'none' | null;
  homeRow: boolean;
  trendingExcluded: boolean;
  /** T139 (ق-15.2, ق-15.10); absent from a backend older than T139. */
  browseFolders?: boolean;
  showYears?: boolean;
  itemCount: number;
  collectionType: string | null;
  lastSyncedAt: string | null;
  download: DownloadChoice;
  downloadRate: RateChoice;
  downloadRateEffective: EffectiveRate;
}
interface Data {
  tabs: AdminTab[];
  sections: AdminSection[];
}
type Patch = Partial<Pick<AdminSection, 'displayName' | 'icon' | 'kind' | 'tabId' | 'langBadge' | 'homeRow' | 'trendingExcluded' | 'browseFolders' | 'showYears' | 'download' | 'downloadRate'>> & { status?: 'active' | 'hidden' };

const KEY = [ADMIN_KEY, 'sections'] as const;
export const KIND_LABEL: Record<AdminSection['kind'], string> = { movies: 'أفلام', series: 'مسلسلات', clips: 'مقاطع ومنوعات', audio: 'صوتيات' };
export const STATUS_LABEL: Record<AdminSection['status'], string> = { pending: 'بانتظار التفعيل', active: 'ظاهر', hidden: 'مخفي', gone: 'لم تعد في Jellyfin' };
const STATUS_CLASS: Record<AdminSection['status'], string> = { pending: 'bg-warn/15 text-warn', active: 'bg-ok/15 text-ok', hidden: 'bg-surface-2 text-muted', gone: 'bg-danger/10 text-danger' };
const LANG_LABEL: Record<string, string> = { '': 'من الملف نفسه', subbed: 'مترجم', dubbed: 'مدبلج', none: 'بلا شارة' };
const name = (s: AdminSection) => s.displayName ?? s.jfName;

/** Do the titles of a section that follow it get a download button? Its own choice, else its tab's; in no tab: no. */
export function sectionDownloads(choice: DownloadChoice, tab: Pick<AdminTab, 'download'> | null | undefined): boolean {
  return choice === 'inherit' ? tab?.download === true : choice === 'on';
}

/**
 * The speed policy a section gets with this choice, in this tab: its own, else its tab's (which is
 * the tab's own or the general setting). In no tab: the general setting, as the server last said
 * it for any level that follows it; null when no level on the page follows it.
 */
export function sectionRate(choice: RateChoice, tab: Pick<AdminTab, 'downloadRateEffective'> | null, general: EffectiveRate | null): EffectiveRate | null {
  return choice.mode !== 'inherit' ? { ...choice, from: 'section' } : tab ? tab.downloadRateEffective : general;
}
/** The general setting, read from any tab or section that follows it. */
export function generalRate(d: Data): EffectiveRate | null {
  return [...d.tabs, ...d.sections].find((x) => x.downloadRateEffective.from === 'global')?.downloadRateEffective ?? null;
}
const count = (n: number) => (n === 1 ? 'عمل واحد' : n === 2 ? 'عملان' : n >= 3 && n <= 10 ? `${n} أعمال` : `${n} عملاً`);

/** Sections of each tab in order, tabs in their order, then those without a tab (null). */
export function groupSections(d: Data): [number | null, AdminSection[]][] {
  const byTab = (id: number | null) => d.sections.filter((s) => s.tabId === id).sort((a, b) => a.sortOrder - b.sortOrder || a.id - b.id);
  const out: [number | null, AdminSection[]][] = [...d.tabs].sort((a, b) => a.sortOrder - b.sortOrder || a.id - b.id).map((t) => [t.id, byTab(t.id)]);
  const loose = byTab(null);
  if (loose.length) out.push([null, loose]);
  return out;
}

/** Moves one section before `beforeId` (or to the end) of tab `toTab`; returns the whole order. */
export function moveSection(groups: [number | null, AdminSection[]][], id: number, toTab: number | null, beforeId: number | null): { id: number | null; sectionIds: number[] }[] {
  const out = groups.map(([tab, list]) => ({ id: tab, sectionIds: list.map((s) => s.id).filter((x) => x !== id) }));
  let target = out.find((g) => g.id === toTab);
  if (!target) {
    target = { id: toTab, sectionIds: [] };
    out.push(target);
  }
  const at = beforeId === null ? -1 : target.sectionIds.indexOf(beforeId);
  if (at < 0) target.sectionIds.push(id);
  else target.sectionIds.splice(at, 0, id);
  return out;
}

function errorText(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.code === 'VALIDATION' && e.details && typeof e.details === 'object') return `${e.message} (${Object.keys(e.details).join('، ')})`;
    return e.message;
  }
  return 'حدث خطأ، حاول مرة أخرى.';
}

export default function Sections() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: KEY, queryFn: () => adminApi.get<Data>('/api/admin/sections'), staleTime: 0 });
  const [message, setMessage] = useState<string | null>(null);
  const [editing, setEditing] = useState<number | null>(null);
  const [dragged, setDragged] = useState<number | null>(null);

  const done = (d?: Data) => {
    if (d) qc.setQueryData(KEY, d);
    else void qc.invalidateQueries({ queryKey: KEY });
    void qc.invalidateQueries({ queryKey: ME_KEY });
    setMessage(null);
  };
  const failed = (e: unknown) => {
    setMessage(errorText(e));
    void qc.invalidateQueries({ queryKey: KEY });
  };

  const patch = useMutation({
    mutationFn: ({ id, p }: { id: number; p: Patch }) => adminApi.put<AdminSection>(`/api/admin/sections/${id}`, p),
    onSuccess: (s, v) => {
      setEditing(null);
      // a change of tab renumbers the others too: read everything again
      if ('tabId' in v.p) return done();
      qc.setQueryData<Data>(KEY, (d) => (d ? { ...d, sections: d.sections.map((x) => (x.id === s.id ? s : x)) } : d));
      done(qc.getQueryData<Data>(KEY));
    },
    onError: failed,
  });
  const order = useMutation({
    mutationFn: (tabs: { id: number | null; sectionIds: number[] }[]) => adminApi.put<Data>('/api/admin/sections/order', { tabs }),
    onMutate: (tabs) => {
      // show the new order at once; the answer (or a fresh read after an error) replaces it
      qc.setQueryData<Data>(KEY, (d) => {
        if (!d) return d;
        const pos = new Map<number, { tab: number | null; n: number }>();
        let n = 0;
        for (const g of tabs) for (const id of g.sectionIds) pos.set(id, { tab: g.id, n: ++n });
        return { ...d, sections: d.sections.map((s) => ({ ...s, tabId: pos.get(s.id)?.tab ?? s.tabId, sortOrder: pos.get(s.id)?.n ?? s.sortOrder })) };
      });
    },
    onSuccess: done,
    onError: failed,
  });
  const tabs = useMutation({
    mutationFn: (a: { kind: 'add'; name: string; icon: string | null } | { kind: 'edit'; id: number; p: Partial<AdminTab> } | { kind: 'order'; ids: number[] } | { kind: 'delete'; id: number }) => {
      switch (a.kind) {
        case 'add':
          return adminApi.post<unknown>('/api/admin/tabs', { name: a.name, icon: a.icon });
        case 'edit':
          return adminApi.put<unknown>(`/api/admin/tabs/${a.id}`, a.p);
        case 'order':
          return adminApi.put<unknown>('/api/admin/tabs/order', { ids: a.ids });
        case 'delete':
          return adminApi.del<unknown>(`/api/admin/tabs/${a.id}`);
      }
    },
    onSuccess: () => done(),
    onError: failed,
  });

  if (q.isPending) return <Spinner />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const data = q.data;
  const groups = groupSections(data);
  const pending = data.sections.filter((s) => s.status === 'pending');
  const busy = patch.isPending || order.isPending || tabs.isPending;
  const sortedTabs = [...data.tabs].sort((a, b) => a.sortOrder - b.sortOrder || a.id - b.id);

  const drop = (toTab: number | null, beforeId: number | null) => (e: DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (dragged === null || dragged === beforeId) return setDragged(null);
    order.mutate(moveSection(groups, dragged, toTab, beforeId));
    setDragged(null);
  };
  const step = (s: AdminSection, by: -1 | 1) => {
    const list = groups.find(([t]) => t === s.tabId)?.[1] ?? [];
    const i = list.findIndex((x) => x.id === s.id);
    const j = i + by;
    if (j < 0 || j >= list.length) return;
    // before the one above, or before the one after the one below
    const before = by === -1 ? (list[j] as AdminSection).id : (list[j + 1]?.id ?? null);
    order.mutate(moveSection(groups, s.id, s.tabId, before));
  };
  const moveTab = (id: number, by: -1 | 1) => {
    const ids = sortedTabs.map((t) => t.id);
    const i = ids.indexOf(id);
    const j = i + by;
    if (j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j] as number, ids[i] as number];
    tabs.mutate({ kind: 'order', ids });
  };

  return (
    <section className="space-y-6" aria-busy={busy}>
      <header className="space-y-1">
        <h1 className="text-xl font-bold">الأقسام والترتيب</h1>
        <p className="text-sm text-muted">ما تغيّره هنا يظهر للمشتركين خلال ثوانٍ. لا يتغير شيء في مجلدات الـ NAS ولا في مكتبات Jellyfin.</p>
      </header>

      {message && (
        <p role="alert" className="flex items-start justify-between gap-3 rounded-lg bg-danger/10 px-4 py-3 text-sm text-danger">
          <span>{message}</span>
          <button type="button" onClick={() => setMessage(null)} className="shrink-0 underline">
            إغلاق
          </button>
        </p>
      )}

      {pending.length > 0 && (
        <section aria-labelledby="pending-title" className="space-y-3 rounded-card border border-warn/40 bg-warn/5 p-4">
          <h2 id="pending-title" className="font-medium text-warn">
            مكتبات جديدة بانتظار التفعيل ({pending.length})
          </h2>
          <p className="text-sm text-muted">ظهرت في Jellyfin وهي مخفية عن المشتركين حتى تفعّلها.</p>
          <ul className="divide-y divide-line">
            {pending.map((s) => (
              <li key={s.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 py-2.5">
                <span className="font-medium">{name(s)}</span>
                <span className="text-sm text-muted">
                  {KIND_LABEL[s.kind]} · {count(s.itemCount)} · تبويب: {data.tabs.find((t) => t.id === s.tabId)?.name ?? 'بلا تبويب'}
                </span>
                {s.itemCount === 0 && <span className="text-sm text-warn">لا أعمال فيها بعد: انتظر انتهاء الفحص والمزامنة</span>}
                <span className="ms-auto flex gap-2">
                  <Btn primary disabled={busy} onClick={() => patch.mutate({ id: s.id, p: { status: 'active' } })} label={`تفعيل ${name(s)}`}>
                    تفعيل
                  </Btn>
                  <Btn disabled={busy} onClick={() => patch.mutate({ id: s.id, p: { status: 'hidden' } })} label={`إبقاء ${name(s)} مخفياً`}>
                    إبقاؤه مخفياً
                  </Btn>
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}

      <div className="space-y-4">
        {groups.map(([tabId, list]) => {
          const t = data.tabs.find((x) => x.id === tabId) ?? null;
          const ti = t ? sortedTabs.findIndex((x) => x.id === t.id) : -1;
          return (
            <section
              key={tabId ?? 'none'}
              aria-label={t ? `تبويب ${t.name}` : 'أقسام بلا تبويب'}
              className="rounded-card border border-line bg-surface"
              onDragOver={(e) => e.preventDefault()}
              onDrop={drop(tabId, null)}
            >
              {t ? (
                <TabHeader
                  tab={t}
                  general={generalRate(data)}
                  count={list.length}
                  first={ti === 0}
                  last={ti === sortedTabs.length - 1}
                  busy={busy}
                  onMove={(by) => moveTab(t.id, by)}
                  onEdit={(p) => tabs.mutate({ kind: 'edit', id: t.id, p })}
                  onDelete={() => tabs.mutate({ kind: 'delete', id: t.id })}
                />
              ) : (
                <h2 className="border-b border-line px-4 py-3 font-medium text-muted">بلا تبويب</h2>
              )}
              {list.length === 0 ? (
                <p className="px-4 py-4 text-sm text-faint">لا أقسام هنا. اسحب قسماً إلى هذا التبويب، أو غيّر تبويبه من «تعديل».</p>
              ) : (
                <ol className="divide-y divide-line">
                  {list.map((s, i) => (
                    <li
                      key={s.id}
                      draggable={!busy}
                      onDragStart={() => setDragged(s.id)}
                      onDragEnd={() => setDragged(null)}
                      onDragOver={(e) => e.preventDefault()}
                      onDrop={drop(tabId, s.id)}
                      className={dragged === s.id ? 'opacity-40' : ''}
                      data-section={s.id}
                    >
                      <Row
                        s={s}
                        downloads={sectionDownloads(s.download, t)}
                        busy={busy}
                        first={i === 0}
                        last={i === list.length - 1}
                        onStep={(by) => step(s, by)}
                        onStatus={(st) => patch.mutate({ id: s.id, p: { status: st } })}
                        onEdit={() => setEditing(editing === s.id ? null : s.id)}
                      />
                      {editing === s.id && <Editor s={s} tabs={sortedTabs} general={generalRate(data)} busy={busy} onCancel={() => setEditing(null)} onSave={(p) => patch.mutate({ id: s.id, p })} />}
                    </li>
                  ))}
                </ol>
              )}
            </section>
          );
        })}
      </div>

      <AddTab busy={busy} onAdd={(n, icon) => tabs.mutate({ kind: 'add', name: n, icon })} />
    </section>
  );
}

function Btn({ children, onClick, disabled, primary, label }: { children: ReactNode; onClick: () => void; disabled?: boolean; primary?: boolean; label?: string }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-label={label}
      className={`rounded-full px-3 py-1.5 text-sm disabled:opacity-40 ${primary ? 'bg-accent font-medium text-accent-ink' : 'bg-surface-2 hover:bg-line'}`}
    >
      {children}
    </button>
  );
}

function Row({ s, downloads, busy, first, last, onStep, onStatus, onEdit }: { s: AdminSection; downloads: boolean; busy: boolean; first: boolean; last: boolean; onStep: (by: -1 | 1) => void; onStatus: (st: 'active' | 'hidden') => void; onEdit: () => void }) {
  const n = name(s);
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3">
      <span className="cursor-grab select-none text-faint" aria-hidden="true">
        ⋮⋮
      </span>
      <SectionIcon icon={s.icon} className="size-5 text-muted" />
      <span className="min-w-0">
        <span className="font-medium">{n}</span>
        {s.displayName && <span className="ms-2 text-xs text-faint">({s.jfName})</span>}
        <span className="block text-xs text-muted">
          {KIND_LABEL[s.kind]} · {count(s.itemCount)}
          {!s.homeRow && ' · ليس في الرئيسية'}
          {s.browseFolders && ' · يُتصفح بالمجلدات'}
          {s.langBadge && ` · ${LANG_LABEL[s.langBadge]}`}
          {downloads && <span className="text-ok"> · يُحمَّل</span>}
        </span>
      </span>
      <span className={`rounded-full px-2.5 py-0.5 text-xs ${STATUS_CLASS[s.status]}`}>{STATUS_LABEL[s.status]}</span>
      <span className="ms-auto flex flex-wrap gap-2">
        <Btn disabled={busy || first} onClick={() => onStep(-1)} label={`${n}: أعلى`}>
          ↑
        </Btn>
        <Btn disabled={busy || last} onClick={() => onStep(1)} label={`${n}: أسفل`}>
          ↓
        </Btn>
        {s.status === 'active' && (
          <Btn disabled={busy} onClick={() => onStatus('hidden')} label={`إخفاء ${n}`}>
            إخفاء
          </Btn>
        )}
        {(s.status === 'hidden' || s.status === 'pending') && (
          <Btn primary disabled={busy} onClick={() => onStatus('active')} label={`إظهار ${n}`}>
            إظهار
          </Btn>
        )}
        <Btn disabled={busy} onClick={onEdit} label={`تعديل ${n}`}>
          تعديل
        </Btn>
      </span>
    </div>
  );
}

function IconSelect({ value, onChange, label }: { value: string | null; onChange: (v: string | null) => void; label: string }) {
  return (
    <label className="block space-y-1">
      <span className="text-sm text-muted">{label}</span>
      <select value={value ?? ''} onChange={(e) => onChange(e.target.value || null)} className="w-full rounded-lg border border-line bg-bg px-3 py-2">
        <option value="">بلا أيقونة</option>
        {ICON_NAMES.map((n) => (
          <option key={n} value={n}>
            {SECTION_ICONS[n].label}
          </option>
        ))}
      </select>
    </label>
  );
}

function Editor({ s, tabs, general, busy, onSave, onCancel }: { s: AdminSection; tabs: AdminTab[]; general: EffectiveRate | null; busy: boolean; onSave: (p: Patch) => void; onCancel: () => void }) {
  const [v, setV] = useState({
    displayName: s.displayName ?? '',
    icon: s.icon,
    kind: s.kind,
    tabId: s.tabId,
    langBadge: s.langBadge,
    homeRow: s.homeRow,
    trendingExcluded: s.trendingExcluded,
    browseFolders: s.browseFolders ?? false,
    showYears: s.showYears ?? true,
    download: s.download,
  });
  const [rate, setRate] = useState(() => draftOf(s.downloadRate));
  // what the choice gives, in the tab chosen in this form (not yet saved)
  const tab = tabs.find((t) => t.id === v.tabId) ?? null;
  const downloads = sectionDownloads(v.download, tab);
  const rateChoice = choiceOf(rate);
  const rateNow = rateChoice.ok ? sectionRate(rateChoice.choice, tab, general) : null;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!rateChoice.ok) return;
    const p: Patch = {};
    if (!sameChoice(rateChoice.choice, s.downloadRate)) p.downloadRate = rateChoice.choice;
    const dn = v.displayName.trim() === '' ? null : v.displayName.trim();
    if (dn !== s.displayName) p.displayName = dn;
    if (v.icon !== s.icon) p.icon = v.icon;
    if (v.kind !== s.kind) p.kind = v.kind;
    if (v.tabId !== s.tabId) p.tabId = v.tabId;
    if (v.langBadge !== s.langBadge) p.langBadge = v.langBadge;
    if (v.homeRow !== s.homeRow) p.homeRow = v.homeRow;
    if (v.trendingExcluded !== s.trendingExcluded) p.trendingExcluded = v.trendingExcluded;
    if (s.browseFolders !== undefined && v.browseFolders !== s.browseFolders) p.browseFolders = v.browseFolders;
    if (s.showYears !== undefined && v.showYears !== s.showYears) p.showYears = v.showYears;
    if (v.download !== s.download) p.download = v.download;
    if (Object.keys(p).length === 0) return onCancel();
    onSave(p);
  };
  const field = 'w-full rounded-lg border border-line bg-bg px-3 py-2';
  return (
    <form onSubmit={submit} aria-label={`تعديل ${name(s)}`} className="grid gap-4 border-t border-line bg-bg/40 px-4 py-4 sm:grid-cols-2">
      <label className="block space-y-1 sm:col-span-2">
        <span className="text-sm text-muted">الاسم الظاهر (فارغ = اسم Jellyfin: {s.jfName})</span>
        <input value={v.displayName} maxLength={60} onChange={(e) => setV({ ...v, displayName: e.target.value })} className={field} />
      </label>
      <IconSelect label="الأيقونة" value={v.icon} onChange={(icon) => setV({ ...v, icon })} />
      <label className="block space-y-1">
        <span className="text-sm text-muted">النوع</span>
        <select value={v.kind} onChange={(e) => setV({ ...v, kind: e.target.value as AdminSection['kind'] })} className={field}>
          {(Object.keys(KIND_LABEL) as AdminSection['kind'][]).map((k) => (
            <option key={k} value={k}>
              {KIND_LABEL[k]}
            </option>
          ))}
        </select>
      </label>
      <label className="block space-y-1">
        <span className="text-sm text-muted">التبويب</span>
        <select value={v.tabId ?? ''} onChange={(e) => setV({ ...v, tabId: e.target.value ? Number(e.target.value) : null })} className={field}>
          {tabs.map((t) => (
            <option key={t.id} value={t.id}>
              {t.name}
            </option>
          ))}
          <option value="">بلا تبويب</option>
        </select>
      </label>
      <label className="block space-y-1">
        <span className="text-sm text-muted">شارة اللغة الافتراضية</span>
        <select value={v.langBadge ?? ''} onChange={(e) => setV({ ...v, langBadge: (e.target.value || null) as AdminSection['langBadge'] })} className={field}>
          {Object.entries(LANG_LABEL).map(([k, l]) => (
            <option key={k} value={k}>
              {l}
            </option>
          ))}
        </select>
      </label>
      <label className="flex items-center gap-2">
        <input type="checkbox" checked={v.homeRow} onChange={(e) => setV({ ...v, homeRow: e.target.checked })} className="size-4 accent-accent" />
        <span>صف في الصفحة الرئيسية</span>
      </label>
      <label className="flex items-center gap-2">
        <input type="checkbox" checked={v.trendingExcluded} onChange={(e) => setV({ ...v, trendingExcluded: e.target.checked })} className="size-4 accent-accent" />
        <span>لا يدخل «الأكثر مشاهدة»</span>
      </label>
      {s.browseFolders !== undefined && <BrowseFolders s={s} on={v.browseFolders} years={v.showYears} onOn={(browseFolders) => setV({ ...v, browseFolders })} onYears={(showYears) => setV({ ...v, showYears })} />}
      <div className="space-y-1 sm:col-span-2">
        <label className="block space-y-1">
          <span className="text-sm text-muted">تحميل الفيديوهات</span>
          <select value={v.download} onChange={(e) => setV({ ...v, download: e.target.value as DownloadChoice })} className={field}>
            <option value="inherit">{tab ? `يتبع القسم الرئيسي «${tab.name}» (${tab.download ? 'مفعّل' : 'موقوف'})` : 'يتبع القسم الرئيسي (بلا تبويب: موقوف)'}</option>
            <option value="on">مفعّل</option>
            <option value="off">مخفي</option>
          </select>
        </label>
        <p className={`text-sm ${downloads ? 'text-ok' : 'text-muted'}`} data-testid="download-result">
          {downloads ? 'النتيجة: يُحمَّل. زر «تحميل» يظهر في أعمال هذا القسم.' : 'النتيجة: لا يُحمَّل. لا يظهر زر التحميل في هذا القسم.'}
        </p>
        <p className="text-xs text-faint">عمل بعينه يخالف قسمه من «البلاغات» ← «صحّح عملاً آخر».</p>
      </div>
      <div className="space-y-1 sm:col-span-2">
        <span className="block text-sm text-muted">سرعة التحميل</span>
        <RateField label="سرعة التحميل" inheritLabel={tab ? `يتبع القسم الرئيسي «${tab.name}»` : 'يتبع الإعداد العام'} draft={rate} onChange={setRate} />
        {rateChoice.ok ? (
          <p className="text-sm text-muted" data-testid="rate-result">
            {rateNow ? effectiveText(rateNow, 'section') : 'يتبع الإعداد العام.'}
          </p>
        ) : (
          <p className="text-sm text-danger" role="alert">
            {rateChoice.why}
          </p>
        )}
      </div>
      <div className="flex gap-2 sm:col-span-2">
        <button type="submit" disabled={busy} className="rounded-full bg-accent px-5 py-2 font-medium text-accent-ink disabled:opacity-50">
          حفظ
        </button>
        <button type="button" onClick={onCancel} className="rounded-full bg-surface-2 px-5 py-2">
          إلغاء
        </button>
      </div>
    </form>
  );
}

interface FoldersPreview {
  browseFolders: boolean;
  showYears: boolean;
  foldersTotal: number;
  folders: FolderTile[];
}

/** T139.3 (ق-15.2, ق-15.10, ق-15.11): the two switches, and the first level as subscribers would see it. */
function BrowseFolders({ s, on, years, onOn, onYears }: { s: AdminSection; on: boolean; years: boolean; onOn: (v: boolean) => void; onYears: (v: boolean) => void }) {
  const q = useQuery({ queryKey: [ADMIN_KEY, 'section-folders', s.id], queryFn: () => adminApi.get<FoldersPreview>(`/api/admin/sections/${s.id}/folders`) });
  const tiles = q.data?.folders ?? [];
  const shown = tiles.filter((t) => years || !t.year);
  return (
    <fieldset className="space-y-2 rounded-lg border border-line p-3 sm:col-span-2">
      <legend className="px-1 text-sm text-muted">التصفح بالمجلدات</legend>
      <label className="flex items-center gap-2">
        <input type="checkbox" checked={on} onChange={(e) => onOn(e.target.checked)} className="size-4 accent-accent" />
        <span>يتصفح المشتركون هذا القسم بمجلداته (مربعات فوق الأعمال)</span>
      </label>
      <label className="flex items-center gap-2">
        <input type="checkbox" checked={years} onChange={(e) => onYears(e.target.checked)} className="size-4 accent-accent" />
        <span>إظهار مستوى السنوات (مربعات المجلدات التي اسمها سنة)</span>
      </label>
      {q.isPending ? (
        <Spinner />
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      ) : tiles.length === 0 ? (
        <p className="text-sm text-muted">لا مجلدات في هذا القسم بعد: تبنيها «المزامنة الكاملة».</p>
      ) : (
        <div className="space-y-1" aria-label={`ما يراه المشتركون أولاً في ${name(s)}`} role="group">
          <p className="text-sm text-muted">
            ما يراه المشتركون أولاً ({counted(shown.length, FOLDERS)} من {counted(q.data.foldersTotal, FOLDERS)} في القسم):
          </p>
          <ul className="flex flex-wrap gap-1.5 text-sm">
            {tiles.map((t) => (
              <li key={t.id} className={`rounded-full px-2.5 py-0.5 ${t.year && !years ? 'bg-surface-2 text-faint line-through' : 'bg-surface-2'}`}>
                <bdi>{t.name}</bdi> <span className="text-xs text-muted">{counted(t.count, TITLES)}</span>
                {t.year && !years && <span className="sr-only"> (مطوية)</span>}
              </li>
            ))}
          </ul>
          <p className="text-xs text-faint">الأسماء أسماء المجلدات على الـ NAS بعد تنظيفها؛ أعمال المجلدات المطوية تبقى في الشبكة وفلتر السنة.</p>
        </div>
      )}
    </fieldset>
  );
}

function TabHeader({ tab, general, count: n, first, last, busy, onMove, onEdit, onDelete }: {
  tab: AdminTab; general: EffectiveRate | null; count: number; first: boolean; last: boolean; busy: boolean;
  onMove: (by: -1 | 1) => void; onEdit: (p: Partial<AdminTab>) => void; onDelete: () => void;
}) {
  const [renaming, setRenaming] = useState(false);
  const [v, setV] = useState({ name: tab.name, icon: tab.icon });
  const [rate, setRate] = useState(() => draftOf(tab.downloadRate));
  const rateChoice = choiceOf(rate);
  const save = (e: FormEvent) => {
    e.preventDefault();
    if (!rateChoice.ok) return;
    const p: Partial<AdminTab> = {};
    if (v.name.trim() !== tab.name) p.name = v.name.trim();
    if (v.icon !== tab.icon) p.icon = v.icon;
    if (!sameChoice(rateChoice.choice, tab.downloadRate)) p.downloadRate = rateChoice.choice;
    if (Object.keys(p).length) onEdit(p);
    setRenaming(false);
  };
  return (
    <div className="border-b border-line px-4 py-3">
      <div className="flex flex-wrap items-center gap-3">
        <SectionIcon icon={tab.icon} className="size-5 text-accent" />
        <h2 className="font-medium">{tab.name}</h2>
        {!tab.visible && <span className="rounded-full bg-surface-2 px-2.5 py-0.5 text-xs text-muted">مخفي عن المشتركين</span>}
        <span className="ms-auto flex flex-wrap gap-2">
          <button
            type="button"
            role="switch"
            aria-checked={tab.download}
            aria-label={`التحميل في تبويب ${tab.name}`}
            title="زر «تحميل» لكل أقسام هذا التبويب التي تتبعه"
            disabled={busy}
            onClick={() => onEdit({ download: !tab.download })}
            className={`rounded-full px-3 py-1.5 text-sm disabled:opacity-40 ${tab.download ? 'bg-ok/15 font-medium text-ok' : 'bg-surface-2 text-muted hover:bg-line'}`}
          >
            التحميل: {tab.download ? 'مفعّل' : 'موقوف'}
          </button>
          <Btn disabled={busy || first} onClick={() => onMove(-1)} label={`تبويب ${tab.name}: أعلى`}>
            ↑
          </Btn>
          <Btn disabled={busy || last} onClick={() => onMove(1)} label={`تبويب ${tab.name}: أسفل`}>
            ↓
          </Btn>
          <Btn disabled={busy} onClick={() => onEdit({ visible: !tab.visible })} label={`${tab.visible ? 'إخفاء' : 'إظهار'} تبويب ${tab.name}`}>
            {tab.visible ? 'إخفاء' : 'إظهار'}
          </Btn>
          <Btn disabled={busy} onClick={() => setRenaming(!renaming)} label={`تعديل تبويب ${tab.name}`}>
            تعديل
          </Btn>
          <Btn disabled={busy || n > 0} onClick={onDelete} label={n > 0 ? `حذف تبويب ${tab.name} (فيه أقسام)` : `حذف تبويب ${tab.name}`}>
            حذف
          </Btn>
        </span>
      </div>
      {renaming && (
        <form onSubmit={save} aria-label={`تعديل تبويب ${tab.name}`} className="mt-3 grid gap-3 sm:grid-cols-[1fr_12rem_auto]">
          <label className="block space-y-1">
            <span className="text-sm text-muted">اسم التبويب</span>
            <input value={v.name} maxLength={30} required onChange={(e) => setV({ ...v, name: e.target.value })} className="w-full rounded-lg border border-line bg-bg px-3 py-2" />
          </label>
          <IconSelect label="أيقونة التبويب" value={v.icon} onChange={(icon) => setV({ ...v, icon })} />
          <button type="submit" disabled={busy || !v.name.trim() || !rateChoice.ok} className="self-end rounded-full bg-accent px-5 py-2 font-medium text-accent-ink disabled:opacity-50">
            حفظ
          </button>
          <div className="space-y-1 sm:col-span-3">
            <span className="block text-sm text-muted">سرعة التحميل لكل ما في هذا التبويب</span>
            <RateField label={`سرعة التحميل لتبويب ${tab.name}`} inheritLabel="يتبع الإعداد العام" draft={rate} onChange={setRate} />
            {rateChoice.ok ? (
              <p className="text-sm text-muted" data-testid="tab-rate-result">
                {rateChoice.choice.mode !== 'inherit' ? effectiveText({ ...rateChoice.choice, from: 'tab' }, 'tab') : general ? effectiveText(general, 'tab') : 'يتبع الإعداد العام.'}
              </p>
            ) : (
              <p className="text-sm text-danger" role="alert">
                {rateChoice.why}
              </p>
            )}
          </div>
        </form>
      )}
    </div>
  );
}

function AddTab({ busy, onAdd }: { busy: boolean; onAdd: (name: string, icon: string | null) => void }) {
  const [v, setV] = useState<{ name: string; icon: string | null }>({ name: '', icon: null });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!v.name.trim()) return;
    onAdd(v.name.trim(), v.icon);
    setV({ name: '', icon: null });
  };
  return (
    <form onSubmit={submit} aria-label="إضافة تبويب" className="grid gap-3 rounded-card border border-dashed border-line p-4 sm:grid-cols-[1fr_12rem_auto]">
      <label className="block space-y-1">
        <span className="text-sm text-muted">تبويب جديد</span>
        <input value={v.name} maxLength={30} placeholder="مثلاً: مسرحيات" onChange={(e) => setV({ ...v, name: e.target.value })} className="w-full rounded-lg border border-line bg-bg px-3 py-2" />
      </label>
      <IconSelect label="أيقونته" value={v.icon} onChange={(icon) => setV({ ...v, icon })} />
      <button type="submit" disabled={busy || !v.name.trim()} className="self-end rounded-full bg-surface-2 px-5 py-2 hover:bg-line disabled:opacity-50">
        إضافة
      </button>
    </form>
  );
}

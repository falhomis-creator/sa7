// Decision ق-02 — "مجلدات الـ NAS" (contract 6.8).
//
// Folders on the NAS that hold media and belong to no Jellyfin library. The backend looks after the
// nightly sync and when asked here ("فحص المجلدات الجديدة الآن"); it only reads folder names.
//   - what waits: folders that showed up after the first look, each with what the plan of batches
//     says to do (the command to run on the server), and "تجاهل"
//   - what was already there at the first look ("معروفة مسبقاً"), and what is ignored, by the
//     owner's list of names or by his own press
//   - what is watched: the shares, the names left out, and whether the nightly look runs
// Decision ق-05 (it replaces "no linking from here" of ق-02): a folder is linked to a library that
// exists with "ربط ومزامنة", and a library is scanned and synced with "مزامنة مكتبة"; both end
// with a proof (NasLink.tsx). Creating a library stays with the guarded batch script.
// While a look or an operation runs the page asks every 3 seconds.
// Decision ق-14 (T137.2): "صورة الـ NAS" (NasPicture.tsx), the picture of every folder the content tree reads.

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { useLocation } from 'react-router';
import { ErrorState, Spinner } from '../app/states';
import { ApiError } from '../lib/api';
import { count, counted, FILES, FOLDERS } from '../lib/format';
import { ADMIN_KEY, adminApi, ME_KEY } from './api';
import { NasPicture } from './NasPicture';
import { intoView, LinkControl, OpDone, OpRunning, RecentOps, SyncBox, type LibraryRef, type LinkInfo, type Linking } from './NasLink';

export type FolderStatus = 'new' | 'known' | 'ignored';
export type Hint =
  | { kind: 'batch'; batch: number; library: string; command: string }
  | { kind: 'excepted'; batch: number; library: string }
  /** Inside a folder added from this page before: its library is decided (ق-05.13). */
  | { kind: 'added'; library: string }
  | { kind: 'library'; library: string }
  | { kind: 'plan' };
export interface NasFolder {
  id: number;
  name: string;
  path: string;
  share: string;
  status: FolderStatus;
  origin: 'scan' | 'baseline' | 'rule';
  mediaFiles: number;
  countedAll: boolean;
  siblingLibrary: string | null;
  hint: Hint;
  /** ق-05: where this folder may be linked from the page; null: this backend does not link. */
  link: LinkInfo | null;
  firstSeenAt: string;
  lastSeenAt: string;
  decidedAt: string | null;
  decidedBy: string | null;
}
export interface NasLook {
  scanId: number;
  source: 'nightly' | 'admin';
  startedAt: string;
  finishedAt: string | null;
  status: 'ok' | 'partial' | 'failed' | 'interrupted';
  foldersRead: number;
  foundNew: number;
  message: string | null;
}
export interface NasFoldersData {
  enabled: boolean;
  shares: string[];
  ignore: string[];
  running: { scanId: number; startedAt: string } | null;
  last: NasLook | null;
  counts: Record<FolderStatus, number>;
  folders: NasFolder[];
  /** ق-05: the libraries that exist, the operation that runs, and the last ones. */
  linking: Linking | null;
}

const KEY = [ADMIN_KEY, 'nas-folders'] as const;
export const RUNNING_EVERY_MS = 3_000;
export const IDLE_EVERY_MS = 30_000;

/** "2026-12-05 04:05" in Yemen time, left to right. Not the browser's own Arabic date: it puts direction marks in the text. */
export const yemenStamp = (iso: string): string => new Date(Date.parse(iso) + 3 * 3600_000).toISOString().slice(0, 16).replace('T', ' ');
const when = (iso: string | null): ReactNode => (iso === null ? 'غير معروف' : <bdi dir="ltr">{yemenStamp(iso)}</bdi>);
const LOOK_STATUS: Record<NasLook['status'], string> = { ok: 'اكتمل', partial: 'لم يكتمل', failed: 'فشل', interrupted: 'قُطع بإيقاف الخلفية' };
const LOOK_CLASS: Record<NasLook['status'], string> = { ok: 'text-ok', partial: 'text-warn', failed: 'text-danger', interrupted: 'text-warn' };
const SOURCE: Record<NasLook['source'], string> = { nightly: 'الليلي', admin: 'من اللوحة' };

const ltr = (text: string): ReactNode => (
  <bdi dir="ltr" className="font-mono text-xs">
    {text}
  </bdi>
);

/**
 * A path on the NAS, left to right, each folder name on its own: two Arabic names side by side
 * would otherwise be read as one right-to-left run and swap places ("…\\2027\\الهندية\\مسلسلات").
 * No fixed-width font: the ones a server has do not join Arabic letters.
 */
export function PathText({ path, className }: { path: string; className: string }) {
  return (
    <span dir="ltr" className={className}>
      {path.split(/([\\/]+)/).map((part, i) => (i % 2 ? part : <bdi key={i}>{part}</bdi>))}
    </span>
  );
}

/** "12 ملفاً", "أكثر من 300 ملف" when the count stopped at its ceiling, and what an uncounted folder says. */
export function filesText(f: Pick<NasFolder, 'mediaFiles' | 'countedAll' | 'origin' | 'status'>): string {
  if (f.mediaFiles === 0) return f.origin === 'rule' && f.status === 'ignored' ? 'لم تُعدّ ملفاته' : 'يُعدّ في الفحص التالي';
  return f.countedAll ? counted(f.mediaFiles, FILES) : `أكثر من ${count(f.mediaFiles)} ملف`;
}

/** What to do with a folder that waits, in the owner's words. */
export function HintText({ hint, linkable = false }: { hint: Hint; linkable?: boolean }) {
  // ق-05: a folder that can be linked from the page needs no command
  if (linkable && hint.kind === 'batch') return <>تتبع المجلدات التي بجانبه مكتبة «{hint.library}» في خطة المكتبات (الدفعة {hint.batch}).</>;
  if (hint.kind === 'added') return <>أُضيف المجلد الذي يحتويه إلى مكتبة «{hint.library}» من هذه الصفحة، فهو يتبعها.</>;
  if (linkable && hint.kind === 'library') {
    // several neighbours come as one text, with the Arabic comma between their names
    return hint.library.includes('،') ? <>بجانبه مجلدات أكثر من مكتبة ({hint.library}). اختر مكتبته من القائمة، منها أو من غيرها.</> : <>بجانبه مجلدات مكتبة «{hint.library}». إن لم تكن مكتبته فاختر غيرها.</>;
  }
  if (linkable && hint.kind === 'plan') return <>لا مكتبة بجانبه. إن كانت مكتبته موجودة فاخترها؛ وإن كان قسماً جديداً فإنشاء مكتبته من السيرفر (أبلغ المدير).</>;
  if (hint.kind === 'batch')
    return (
      <>
        تأخذه الدفعة {hint.batch} من الخطة (مكتبة «{hint.library}»). على السيرفر شغّل {ltr(hint.command)} ليعرض ما سيفعله، ثم الأمر نفسه مع {ltr('--apply')}.
      </>
    );
  if (hint.kind === 'excepted')
    return (
      <>
        مستثنى بالاسم في الدفعة {hint.batch} من الخطة (مكتبة «{hint.library}»). لربطه يُحذف اسمه من {ltr('except')} في {ltr('libraries-plan.json')}؛ وإن كان مستثنى عن قصد فاضغط «تجاهل».
      </>
    );
  if (hint.kind === 'library')
    return (
      <>
        بجانبه مجلدات مكتبة «{hint.library}»، ولا دفعة في الخطة تأخذه: يُضاف مساره إلى تلك المكتبة في {ltr('libraries-plan.json')}.
      </>
    );
  return <>لا مكتبة بجانبه: يحتاج دفعة جديدة في الخطة ({ltr('libraries-plan.json')}).</>;
}

const lines = (text: string): string[] => text.split('\n').map((l) => l.trim()).filter(Boolean);

export default function NasFolders() {
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: KEY,
    queryFn: () => adminApi.get<NasFoldersData>('/api/admin/nas-folders'),
    staleTime: 0,
    refetchInterval: (query) => (query.state.data?.running || query.state.data?.linking?.running ? RUNNING_EVERY_MS : IDLE_EVERY_MS),
  });
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  // ق-14 (T138.2): "فتح في «مجلدات الـ NAS»" from the content tree comes with #nas-folder-<id>
  const { hash } = useLocation();
  const marked = /^#nas-folder-\d+$/.test(hash) ? Number(hash.slice('#nas-folder-'.length)) : null;
  const loaded = q.data !== undefined;
  useEffect(() => {
    if (loaded && marked !== null) document.getElementById(`nas-folder-${marked}`)?.scrollIntoView?.({ block: 'center' });
  }, [loaded, marked]);
  const failed = (e: unknown) => setNotice({ ok: false, text: e instanceof ApiError ? e.message : 'حدث خطأ، حاول مرة أخرى.' });

  const look = useMutation({
    mutationFn: () => adminApi.post<{ scanId: number }>('/api/admin/nas-folders/scan', {}),
    onSuccess: () => {
      setNotice({ ok: true, text: 'بدأ الفحص. يقرأ أسماء المجلدات فقط، ولا يكتب شيئاً على الـ NAS.' });
      void qc.invalidateQueries({ queryKey: KEY });
    },
    onError: (e) => {
      failed(e);
      void qc.invalidateQueries({ queryKey: KEY });
    },
  });
  const decide = useMutation({
    mutationFn: (v: { id: number; status: 'ignored' | 'new' }) => adminApi.put<NasFolder>(`/api/admin/nas-folders/${v.id}`, { status: v.status }),
    onSuccess: (f) => {
      setNotice({ ok: true, text: f.status === 'ignored' ? `«${f.name}» متجاهَل الآن: لا تنبيه عليه.` : `«${f.name}» عاد تنبيهاً في «ما ينتظرك».` });
      void qc.invalidateQueries({ queryKey: KEY });
      void qc.invalidateQueries({ queryKey: ME_KEY });
    },
    onError: (e) => {
      failed(e);
      void qc.invalidateQueries({ queryKey: KEY });
    },
  });

  // ق-05: "ربط ومزامنة" and "مزامنة مكتبة"; the answer is the operation's number, the rest comes with the page
  const started = (text: string) => () => {
    setNotice({ ok: true, text });
    void qc.invalidateQueries({ queryKey: KEY });
  };
  const refused = (e: unknown) => {
    failed(e);
    void qc.invalidateQueries({ queryKey: KEY });
  };
  const link = useMutation({
    mutationFn: (v: { id: number; library: string | undefined }) => adminApi.post<{ opId: number }>(`/api/admin/nas-folders/${v.id}/link`, v.library === undefined ? {} : { library: v.library }),
    onSuccess: started('بدأ الربط. تابع الخطوات أدناه.'),
    onError: refused,
  });
  const sync = useMutation({
    mutationFn: (sectionId: number | null) => adminApi.post<{ opId: number }>('/api/admin/nas-folders/sync', sectionId === null ? {} : { sectionId }),
    onSuccess: started('بدأت المزامنة. تابع الخطوات أدناه.'),
    onError: refused,
  });
  const syncFolder = useMutation({
    mutationFn: (v: { sectionId: number; path: string }) => adminApi.post<{ opId: number }>('/api/admin/nas-folders/sync-folder', v),
    onSuccess: started('أُبلغ Jellyfin بالمجلد. تابع الخطوات أدناه.'),
    onError: refused,
  });
  // an operation that just ended changed what waits: the header's count is asked again
  const runningOp = q.data?.linking?.running?.id ?? null;
  const lastRunning = useRef<number | null>(null);
  /** The operation that ended while this page was open: its result is shown at the top. */
  const [doneId, setDoneId] = useState<number | null>(null);
  useEffect(() => {
    if (lastRunning.current !== null && runningOp === null) {
      setNotice(null);
      setDoneId(lastRunning.current);
      void qc.invalidateQueries({ queryKey: ME_KEY });
    }
    if (runningOp !== null) setDoneId(null);
    lastRunning.current = runningOp;
  }, [runningOp, qc]);

  if (q.isPending) return <Spinner />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const d = q.data;
  const by = (s: FolderStatus) => d.folders.filter((f) => f.status === s);
  const waiting = by('new');
  const busy = decide.isPending;
  const linking = d.linking;
  const libraries: LibraryRef[] = linking?.libraries ?? [];
  const opBusy = (linking?.running ?? null) !== null || link.isPending || sync.isPending || syncFolder.isPending;
  const onLink = (id: number, library: string | undefined) => link.mutate({ id, library });
  const done = doneId === null ? null : (linking?.recent.find((o) => o.id === doneId) ?? null);

  return (
    <section className="space-y-6">
      <header className="space-y-1">
        <h1 className="text-xl font-bold">مجلدات الـ NAS</h1>
        <p className="text-sm text-muted">
          المجلدات التي فيها ملفات وسائط ولا تتبع أي مكتبة في Jellyfin، فلا يراها المشتركون. «ربط ومزامنة» يضيف المجلد إلى مكتبته ويُظهره في البوابة. الفحص يقرأ أسماء المجلدات فقط، ولا يكتب شيئاً على الـ NAS ولا يغيّر المكتبات.
        </p>
      </header>

      <div className="flex flex-wrap items-center gap-3 rounded-card border border-line bg-surface px-4 py-3 text-sm">
        {d.running ? (
          <p role="status" className="font-medium text-accent">
            الفحص جارٍ الآن، بدأ {when(d.running.startedAt)}.
          </p>
        ) : d.last ? (
          <p role="status">
            آخر فحص ({SOURCE[d.last.source] ?? d.last.source}) {when(d.last.finishedAt ?? d.last.startedAt)}: <span className={`font-medium ${LOOK_CLASS[d.last.status] ?? ''}`}>{LOOK_STATUS[d.last.status] ?? d.last.status}</span>
            {' · '}قرأ {counted(d.last.foldersRead, FOLDERS)}
            {d.last.message && (
              <>
                {' · '}
                <bdi dir="ltr" className="text-xs text-muted">
                  {d.last.message}
                </bdi>
              </>
            )}
          </p>
        ) : (
          <p role="status">لم يجرِ أي فحص بعد. الفحص الأول يسجّل ما يجده «معروفاً مسبقاً» بلا تنبيه، والتنبيه لما يظهر بعده.</p>
        )}
        <button type="button" onClick={() => look.mutate()} disabled={d.running !== null || look.isPending} className="ms-auto rounded-full bg-accent px-4 py-1.5 font-medium text-accent-ink disabled:opacity-60">
          فحص المجلدات الجديدة الآن
        </button>
      </div>

      {notice && (
        <p ref={intoView} role={notice.ok ? 'status' : 'alert'} className={`rounded-lg px-4 py-3 text-sm ${notice.ok ? 'bg-ok/10 text-ok' : 'bg-danger/10 text-danger'}`}>
          {notice.text}
        </p>
      )}

      {linking?.running && <OpRunning op={linking.running} />}
      {done && !linking?.running && <OpDone op={done} />}

      <section aria-labelledby="nas-new" className="space-y-3">
        <h2 id="nas-new" className="font-medium">
          مجلدات جديدة تنتظرك ({count(d.counts.new)})
        </h2>
        {waiting.length === 0 ? (
          <p className="rounded-card border border-line bg-surface px-4 py-6 text-center text-muted">لا مجلد جديد غير مربوط.</p>
        ) : (
          <ul className="space-y-3">
            {waiting.map((f) => (
              <li key={f.id} id={`nas-folder-${f.id}`} className={`space-y-2 rounded-card border border-warn/50 bg-warn/5 p-4 ${marked === f.id ? 'ring-2 ring-accent' : ''}`}>
                <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                  <p className="font-medium">
                    <bdi>{f.name}</bdi>
                  </p>
                  <span className="text-sm text-muted">{filesText(f)}</span>
                  <span className="text-xs text-faint">ظهر {when(f.firstSeenAt)}</span>
                  <button type="button" onClick={() => decide.mutate({ id: f.id, status: 'ignored' })} disabled={busy} aria-label={`تجاهل ${f.name}`} className="ms-auto rounded-full bg-surface-2 px-4 py-1.5 text-sm hover:bg-line disabled:opacity-60">
                    تجاهل
                  </button>
                </div>
                <PathText path={f.path} className="block break-all text-start text-xs text-muted" />
                <p className="text-sm">
                  <HintText hint={f.hint} linkable={f.link !== null && f.link.refused === null} />
                </p>
                <LinkControl folder={f} link={f.link} libraries={libraries} busy={opBusy} onLink={onLink} />
              </li>
            ))}
          </ul>
        )}
      </section>

      <FolderTable
        id="nas-known"
        title={`معروفة مسبقاً (${count(d.counts.known)})`}
        about="كانت موجودة عند الفحص الأول لمشاركتها، فلا تنبيه عليها. «نبّهني» يجعل المجلد تنبيهاً، و«تجاهل» ينقله إلى المتجاهَلة."
        folders={by('known')}
        busy={busy}
        actions={[
          { label: 'نبّهني', status: 'new' },
          { label: 'تجاهل', status: 'ignored' },
        ]}
        onDecide={(id, status) => decide.mutate({ id, status })}
        marked={marked}
        extra={(f) => <LinkControl folder={f} link={f.link} libraries={libraries} busy={opBusy} onLink={onLink} />}
      />
      <FolderTable
        id="nas-ignored"
        title={`متجاهَلة (${count(d.counts.ignored)})`}
        about="مستثناة باسمها في القائمة أدناه، أو ضغطتَ «تجاهل» عليها. لا تُفتح في الفحص ولا تُعدّ ملفاتها."
        folders={by('ignored')}
        busy={busy}
        actions={[{ label: 'إلغاء التجاهل', status: 'new' }]}
        onDecide={(id, status) => decide.mutate({ id, status })}
        marked={marked}
      />
      {d.folders.length < d.counts.new + d.counts.known + d.counts.ignored && <p className="text-xs text-faint">تظهر أول {count(d.folders.length)} مجلد فقط؛ الجديدة كلها بينها.</p>}

      {linking && <SyncBox libraries={libraries} busy={opBusy} onSync={(sectionId) => sync.mutate(sectionId)} onSyncFolder={(sectionId, path) => syncFolder.mutate({ sectionId, path })} />}
      {linking && <RecentOps ops={done ? linking.recent.filter((o) => o.id !== done.id) : linking.recent} />}

      {/* ق-14 (T137.2): the picture of the NAS's folders, for the content tree */}
      <NasPicture />

      {/* a fresh form after each save: the key makes React start it again from the saved values */}
      <Watched key={JSON.stringify([d.enabled, d.shares, d.ignore])} data={d} onSaved={(text) => setNotice({ ok: true, text })} />
    </section>
  );
}

function FolderTable(p: {
  id: string;
  title: string;
  about: string;
  folders: NasFolder[];
  busy: boolean;
  actions: { label: string; status: 'ignored' | 'new' }[];
  onDecide: (id: number, status: 'ignored' | 'new') => void;
  /** ق-05: under the folder's path (its "ربط ومزامنة"). */
  extra?: (f: NasFolder) => ReactNode;
  /** ق-14 (T138.2): the folder the content tree opened this page on. */
  marked?: number | null;
}) {
  return (
    <section aria-labelledby={p.id} className="space-y-2">
      <h2 id={p.id} className="font-medium">
        {p.title}
      </h2>
      <p className="text-sm text-muted">{p.about}</p>
      {p.folders.length > 0 && (
        <div className="relative overflow-x-auto rounded-card border border-line">
          {/* relative: the header's screen-reader word is absolute and must stay inside the box that scrolls, or a narrow page scrolls sideways */}
          <table className="w-full text-sm">
            <thead className="bg-surface text-muted">
              <tr>
                <th className="px-3 py-2 text-start font-normal">المجلد</th>
                <th className="px-3 py-2 text-start font-normal">ملفات الوسائط</th>
                <th className="px-3 py-2 text-start font-normal">آخر مرة رُئي</th>
                <th className="px-3 py-2 text-start font-normal">
                  <span className="sr-only">إجراء</span>
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {p.folders.map((f) => (
                <tr key={f.id} id={`nas-folder-${f.id}`} className={p.marked === f.id ? 'bg-accent/10' : undefined}>
                  {/* min-w: on a phone the table scrolls sideways inside its box instead of breaking the sentence under the path word by word */}
                  <td className={`max-w-md px-3 py-2 ${p.extra ? 'min-w-64' : ''}`}>
                    <bdi className="block font-medium">{f.name}</bdi>
                    <PathText path={f.path} className="block break-all text-start text-xs text-faint" />
                    {p.extra && <div className="mt-2">{p.extra(f)}</div>}
                  </td>
                  <td className="whitespace-nowrap px-3 py-2">{filesText(f)}</td>
                  <td className="whitespace-nowrap px-3 py-2 text-muted">{when(f.lastSeenAt)}</td>
                  <td className="whitespace-nowrap px-3 py-2 text-end">
                    {p.actions.map((a) => (
                      <button key={a.label} type="button" onClick={() => p.onDecide(f.id, a.status)} disabled={p.busy} aria-label={`${a.label}: ${f.name}`} className="ms-2 rounded-full bg-surface-2 px-3 py-1 hover:bg-line disabled:opacity-60">
                        {a.label}
                      </button>
                    ))}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

/** What is watched: the nightly look, the shares, and the folder names left out of every library. */
function Watched({ data, onSaved }: { data: NasFoldersData; onSaved: (text: string) => void }) {
  const qc = useQueryClient();
  const [enabled, setEnabled] = useState(data.enabled);
  const [shares, setShares] = useState(data.shares.join('\n'));
  const [ignore, setIgnore] = useState(data.ignore.join('\n'));
  const [error, setError] = useState<string | null>(null);

  const changes: Record<string, unknown> = {};
  if (enabled !== data.enabled) changes['nas.watch_enabled'] = enabled;
  if (JSON.stringify(lines(shares)) !== JSON.stringify(data.shares)) changes['nas.watch_shares'] = lines(shares);
  if (JSON.stringify(lines(ignore)) !== JSON.stringify(data.ignore)) changes['nas.watch_ignore'] = lines(ignore);
  const dirty = Object.keys(changes).length > 0;

  const save = useMutation({
    mutationFn: () => adminApi.put<unknown>('/api/admin/settings', { changes }),
    onSuccess: () => {
      setError(null);
      onSaved('حُفظ. يسري من الفحص التالي.');
      void qc.invalidateQueries({ queryKey: KEY });
    },
    onError: (e) => {
      const details = e instanceof ApiError && e.details && typeof e.details === 'object' ? Object.values(e.details as Record<string, string>).join(' · ') : null;
      setError(e instanceof ApiError ? `${e.message}${details ? ` (${details})` : ''}` : 'حدث خطأ، حاول مرة أخرى.');
    },
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (dirty) save.mutate();
  };

  return (
    <form onSubmit={submit} aria-labelledby="nas-watched" className="space-y-4 rounded-card border border-line bg-surface p-4">
      <h2 id="nas-watched" className="font-medium">
        ما يُفحص
      </h2>
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
        فحص تلقائي كل ليلة بعد المزامنة الليلية
      </label>
      <div className="grid gap-4 sm:grid-cols-2">
        <label className="space-y-1 text-sm">
          <span className="block font-medium">المشاركات المفحوصة (اسم في كل سطر)</span>
          <textarea dir="ltr" rows={8} value={shares} onChange={(e) => setShares(e.target.value)} className="w-full rounded-lg border border-line bg-bg px-3 py-2 font-mono text-sm" />
          <span className="block text-xs text-faint">مشاركة تُضاف هنا يُسجَّل ما فيها «معروفاً مسبقاً» في فحصها الأول.</span>
        </label>
        <label className="space-y-1 text-sm">
          <span className="block font-medium">مجلدات مستثناة بالاسم (اسم في كل سطر)</span>
          <textarea dir="auto" rows={8} value={ignore} onChange={(e) => setIgnore(e.target.value)} className="w-full rounded-lg border border-line bg-bg px-3 py-2 text-sm" />
          <span className="block text-xs text-faint">الاسم يطابق أعلى مجلد غير مربوط أينما كان، ولا يهم التطويل والمسافات الزائدة.</span>
        </label>
      </div>
      {error && (
        <p role="alert" className="rounded-lg bg-danger/10 px-4 py-3 text-sm text-danger">
          {error}
        </p>
      )}
      <button type="submit" disabled={!dirty || save.isPending} className="rounded-full bg-accent px-5 py-2 text-sm font-medium text-accent-ink disabled:opacity-60">
        حفظ
      </button>
    </form>
  );
}

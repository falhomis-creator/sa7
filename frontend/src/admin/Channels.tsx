// T079 — "القنوات المباشرة" (FR-1403; contract 6.7): the live folder, the channels (add, rename,
// group, hide, order, logo, delete), their groups, and many channels at once from a list.
//
// A channel is a playlist file in the live folder (picked from the files found there) or a full
// address elsewhere. Every change is one request; the page then shows what the server says, so a
// refusal leaves the page as the server has it.
// T080: the state of each channel comes from the checker (one look a minute); the page asks again
// every half minute, lists the channels that stopped until the owner says he has seen them, and
// says of an outside address that it is not checked.

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { ErrorState, Spinner } from '../app/states';
import { ApiError } from '../lib/api';
import { ADMIN_KEY, adminApi, adminUpload, ME_KEY } from './api';

export type ChannelStatus = 'ok' | 'stalled' | 'missing' | 'unknown';
export interface AdminChannel {
  id: number;
  name: string;
  groupId: number | null;
  logo: string | null;
  url: string;
  status: ChannelStatus;
  sourceType: 'local' | 'url';
  source: string;
  visible: boolean;
  sortOrder: number;
  checkedAt: string | null;
  /** When its playlist last moved, as the checker saw it (T080). */
  lastChangeAt?: string | null;
  /** It stopped and the owner has not said he saw it yet. */
  alert?: boolean;
}
export interface AdminGroup {
  id: number;
  name: string;
  sortOrder: number;
  channels: number;
}
export interface ChannelsData {
  liveDir: { path: string; exists: boolean; files: string[] };
  groups: AdminGroup[];
  channels: AdminChannel[];
}

export const CHANNELS_KEY = [ADMIN_KEY, 'channels'] as const;
export const STATUS: Record<ChannelStatus, { label: string; tone: string }> = {
  ok: { label: 'تعمل', tone: 'bg-ok/15 text-ok' },
  stalled: { label: 'متوقفة', tone: 'bg-danger/15 text-danger' },
  missing: { label: 'الملف غير موجود', tone: 'bg-danger/15 text-danger' },
  unknown: { label: 'لم تُفحص بعد', tone: 'bg-surface-2 text-muted' },
};
const LOGO_MAX_BYTES = 512 * 1024;

/** The ids with one moved a step up (-1) or down (+1); the same list when it is already at the end. */
export function moveId(ids: number[], id: number, step: -1 | 1): number[] {
  const i = ids.indexOf(id);
  const j = i + step;
  if (i < 0 || j < 0 || j >= ids.length) return ids;
  const out = [...ids];
  [out[i], out[j]] = [out[j] as number, out[i] as number];
  return out;
}

/** Playlists in the live folder that no channel uses yet. */
export function freeFiles(d: ChannelsData, except?: AdminChannel): string[] {
  const used = new Set(d.channels.filter((c) => c.sourceType === 'local' && c.id !== except?.id).map((c) => c.source));
  return d.liveDir.files.filter((f) => !used.has(f));
}

/** The backend's reasons in the owner's language. What is not known is shown as it came. */
const REASONS: [RegExp, string][] = [
  [/no such file in the live folder/, 'الملف غير موجود في مجلد البث الآن'],
  [/live folder does not exist/, 'مجلد البث غير موجود على السيرفر'],
  [/another channel already uses it|a channel already uses it/, 'مستعمل في قناة أخرى'],
  [/earlier line/, 'الملف أو الرابط نفسه في سطر سابق'],
  [/playlist name/, 'اسم ملف مثل live1.m3u8: أحرف إنجليزية وأرقام و _ و - فقط'],
  [/user name or password/, 'رابط فيه اسم مستخدم أو كلمة مرور يراه كل المشتركين: غير مقبول'],
  [/http:\/\/ or https:\/\/|full address/, 'رابط كامل يبدأ بـ http:// أو https://'],
  [/the name: 1 to/, 'الاسم مطلوب، 60 حرفاً على الأكثر'],
  [/the group:/, 'اسم المجموعة 30 حرفاً على الأكثر'],
  [/name,file or address,group/, 'الصيغة: الاسم,الملف أو الرابط,المجموعة'],
  [/group with this name exists/, 'توجد مجموعة بهذا الاسم'],
  [/no such group/, 'المجموعة غير موجودة'],
  [/PNG, JPEG or WebP/, 'صورة PNG أو JPEG أو WebP، 512 كيلوبايت على الأكثر'],
  [/nothing to import/, 'لا يوجد ما يُستورد'],
  [/lines at most/, '200 سطر على الأكثر'],
  [/existing folder|does not exist|not a folder|folder/, 'المجلد غير موجود على السيرفر أو مساره غير مقبول'],
];
const FIELDS: Record<string, string> = { name: 'الاسم', source: 'المصدر', groupId: 'المجموعة', logo: 'الشعار', lines: 'القائمة', 'live.dir': 'مجلد البث', ids: 'الترتيب' };

export function errorLines(e: unknown): string[] {
  if (!(e instanceof ApiError)) return ['حدث خطأ، حاول مرة أخرى.'];
  const details = e.details && typeof e.details === 'object' ? (e.details as Record<string, unknown>) : null;
  const lines = Object.entries(details ?? {})
    .filter(([, v]) => typeof v === 'string')
    .map(([k, v]) => {
      const why = REASONS.find(([re]) => re.test(v as string))?.[1] ?? (v as string);
      const line = /^line (\d+)$/.exec(k);
      return `${line ? `السطر ${line[1]}` : (FIELDS[k] ?? k)}: ${why}`;
    });
  return lines.length ? lines : [e.message];
}

const input = 'h-10 rounded-lg border border-line bg-surface px-3 text-ink placeholder:text-faint focus:border-accent focus:outline-none';
const button = 'rounded-full bg-surface-2 px-4 py-2 text-sm font-medium hover:bg-line disabled:opacity-50';
const primary = 'rounded-full bg-accent px-5 py-2 text-sm font-medium text-accent-ink disabled:opacity-50';
const small = 'rounded-full bg-surface-2 px-3 py-1 text-sm hover:bg-line disabled:opacity-40';

export default function Channels() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: CHANNELS_KEY, queryFn: () => adminApi.get<ChannelsData>('/api/admin/channels'), staleTime: 0, refetchInterval: 30_000 });
  const [notice, setNotice] = useState<{ ok: boolean; lines: string[] } | null>(null);
  // One change at a time: each one is a request, and the list is read again after it.
  const act = useMutation({
    mutationFn: (a: { run: () => Promise<unknown>; done?: string }) => a.run().then(() => a.done ?? null),
    onSuccess: (done) => setNotice(done ? { ok: true, lines: [done] } : null),
    onError: (e) => setNotice({ ok: false, lines: errorLines(e) }),
    onSettled: () => qc.invalidateQueries({ queryKey: CHANNELS_KEY }),
  });
  const run = (fn: () => Promise<unknown>, done?: string) => act.mutate({ run: fn, ...(done ? { done } : {}) });

  if (q.isPending) return <Spinner />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const d = q.data;
  const busy = act.isPending;

  return (
    <section className="space-y-6">
      <header className="space-y-1">
        <h1 className="text-xl font-bold">القنوات المباشرة</h1>
        <p className="text-sm text-muted">القناة ملف قائمة (<span dir="ltr">.m3u8</span>) في مجلد البث الذي يكتب فيه برنامج البث، أو رابط خارجي. ما تغيّره هنا يظهر للمشتركين فوراً.</p>
      </header>

      {notice && (
        <div role={notice.ok ? 'status' : 'alert'} className={`rounded-card px-4 py-3 text-sm ${notice.ok ? 'bg-ok/15 text-ok' : 'bg-danger/15 text-danger'}`}>
          {notice.lines.map((l) => (
            <p key={l}>{l}</p>
          ))}
        </div>
      )}

      <Alerts d={d} busy={busy} run={(fn, done) => run(() => fn().then(() => qc.invalidateQueries({ queryKey: ME_KEY })), done)} />
      <Folder d={d} busy={busy} run={run} />
      <AddChannel key={d.channels.length} d={d} busy={busy} run={run} />
      <ChannelList d={d} busy={busy} run={run} />
      <Groups d={d} busy={busy} run={run} />
      <Import busy={busy} run={run} />
    </section>
  );
}

interface Part {
  d: ChannelsData;
  busy: boolean;
  run: (fn: () => Promise<unknown>, done?: string) => void;
}

/** "منذ 3 دقائق", for when a channel last moved. */
export function ago(iso: string | null | undefined, now = Date.now()): string | null {
  if (!iso) return null;
  const m = Math.max(0, Math.round((now - Date.parse(iso)) / 60_000));
  if (m < 1) return 'منذ أقل من دقيقة';
  if (m < 60) return `منذ ${m} دقيقة`;
  const h = Math.round(m / 60);
  return h < 48 ? `منذ ${h} ساعة` : `منذ ${Math.round(h / 24)} يوم`;
}

/** The channels that stopped and were not seen yet: said once here, counted in the header until "seen". */
function Alerts({ d, busy, run }: Part) {
  const stopped = d.channels.filter((c) => c.alert);
  if (!stopped.length) return null;
  return (
    <div role="alert" aria-label="قنوات توقفت" className="space-y-2 rounded-card bg-danger/10 p-4 text-sm">
      <p className="font-bold text-danger">{stopped.length === 1 ? 'قناة توقفت' : `${stopped.length} قنوات توقفت`}</p>
      <ul className="space-y-1">
        {stopped.map((c) => (
          <li key={c.id}>
            {c.name}: {c.status === 'ok' ? 'توقفت ثم عادت تعمل' : c.status === 'missing' ? 'ملفها غير موجود في مجلد البث' : 'برنامج البث لا يكتب فيها'}
            {c.status !== 'ok' && ago(c.lastChangeAt) ? ` (آخر حركة ${ago(c.lastChangeAt)})` : ''}
          </li>
        ))}
      </ul>
      <button type="button" className={button} disabled={busy} onClick={() => run(() => adminApi.post('/api/admin/channels/alerts/seen'))}>
        تمّ الاطلاع
      </button>
    </div>
  );
}

function Folder({ d, busy, run }: Part) {
  const [path, setPath] = useState(d.liveDir.path);
  const changed = path.trim() !== '' && path.trim() !== d.liveDir.path;
  return (
    <form
      className="space-y-3 rounded-card bg-surface p-4"
      aria-label="مجلد البث"
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        if (changed) run(() => adminApi.put('/api/admin/settings', { changes: { 'live.dir': path.trim() } }), 'حُفظ مجلد البث.');
      }}
    >
      <h2 className="font-bold">مجلد البث</h2>
      <p className={`text-sm ${d.liveDir.exists ? 'text-muted' : 'text-danger'}`}>
        {d.liveDir.exists ? `فيه ${d.liveDir.files.length} ملف قائمة يصلح قناة.` : 'هذا المجلد غير موجود على السيرفر: القنوات المحلية لن تعمل حتى يُصحَّح.'}
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <input aria-label="مسار مجلد البث" dir="ltr" value={path} onChange={(e) => setPath(e.target.value)} className={`${input} min-w-0 flex-1 font-mono text-sm`} maxLength={240} />
        <button type="submit" disabled={busy || !changed} className={button}>
          حفظ المجلد
        </button>
      </div>
      <p className="text-xs text-faint">تغيير المجلد يعيد تحميل إعداد السيرفر دون قطع المشاهدات. القنوات تبقى بأسماء ملفاتها.</p>
    </form>
  );
}

function SourceFields({ d, type, source, setType, setSource, except }: { d: ChannelsData; type: 'local' | 'url'; source: string; setType: (t: 'local' | 'url') => void; setSource: (s: string) => void; except?: AdminChannel }) {
  const files = freeFiles(d, except);
  return (
    <>
      <select aria-label="نوع المصدر" value={type} onChange={(e) => (setType(e.target.value as 'local' | 'url'), setSource(''))} className={input}>
        <option value="local">ملف في مجلد البث</option>
        <option value="url">رابط خارجي</option>
      </select>
      {type === 'local' ? (
        <select aria-label="ملف القائمة" value={source} onChange={(e) => setSource(e.target.value)} className={`${input} font-mono text-sm`} dir="ltr">
          <option value="">{files.length ? 'اختر الملف' : 'لا ملفات غير مستعملة'}</option>
          {files.map((f) => (
            <option key={f} value={f}>
              {f}
            </option>
          ))}
        </select>
      ) : (
        <input aria-label="رابط القناة" dir="ltr" value={source} onChange={(e) => setSource(e.target.value)} placeholder="http://…/list.m3u8" className={`${input} min-w-0 flex-1 font-mono text-sm`} maxLength={500} />
      )}
    </>
  );
}

function GroupSelect({ d, value, onChange, label }: { d: ChannelsData; value: number | null; onChange: (v: number | null) => void; label: string }) {
  return (
    <select aria-label={label} value={value ?? ''} onChange={(e) => onChange(e.target.value === '' ? null : Number(e.target.value))} className={input}>
      <option value="">بلا مجموعة</option>
      {d.groups.map((g) => (
        <option key={g.id} value={g.id}>
          {g.name}
        </option>
      ))}
    </select>
  );
}

function AddChannel({ d, busy, run }: Part) {
  const [name, setName] = useState('');
  const [groupId, setGroupId] = useState<number | null>(null);
  const [type, setType] = useState<'local' | 'url'>('local');
  const [source, setSource] = useState('');
  const ready = name.trim() !== '' && source.trim() !== '';
  return (
    <form
      className="space-y-3 rounded-card bg-surface p-4"
      aria-label="إضافة قناة"
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        if (ready) run(() => adminApi.post('/api/admin/channels', { name: name.trim(), groupId, sourceType: type, source: source.trim() }), `أُضيفت «${name.trim()}».`);
      }}
    >
      <h2 className="font-bold">إضافة قناة</h2>
      <div className="flex flex-wrap items-center gap-2">
        <input aria-label="اسم القناة" value={name} onChange={(e) => setName(e.target.value)} placeholder="اسم القناة" className={`${input} w-48`} maxLength={60} />
        <GroupSelect d={d} value={groupId} onChange={setGroupId} label="مجموعة القناة الجديدة" />
        <SourceFields d={d} type={type} source={source} setType={setType} setSource={setSource} />
        <button type="submit" disabled={busy || !ready} className={primary}>
          إضافة
        </button>
      </div>
    </form>
  );
}

function ChannelList({ d, busy, run }: Part) {
  const ids = d.channels.map((c) => c.id);
  if (!d.channels.length) return <p className="rounded-card bg-surface p-4 text-muted">لا قنوات بعد. أضف الأولى من النموذج أعلاه، أو استورد قائمة من أسفل الصفحة.</p>;
  return (
    <div className="space-y-2">
      <h2 className="font-bold">القنوات ({d.channels.length})</h2>
      <ul className="space-y-2" aria-label="القنوات">
        {d.channels.map((c, i) => (
          <ChannelRow key={c.id} c={c} d={d} busy={busy} run={run} first={i === 0} last={i === d.channels.length - 1} move={(step) => run(() => adminApi.put('/api/admin/channels/order', { ids: moveId(ids, c.id, step) }))} />
        ))}
      </ul>
    </div>
  );
}

function ChannelRow({ c, d, busy, run, first, last, move }: Part & { c: AdminChannel; first: boolean; last: boolean; move: (step: -1 | 1) => void }) {
  const [editing, setEditing] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [name, setName] = useState(c.name);
  const [groupId, setGroupId] = useState(c.groupId);
  const [type, setType] = useState(c.sourceType);
  const [source, setSource] = useState(c.source);
  const group = d.groups.find((g) => g.id === c.groupId)?.name ?? 'بلا مجموعة';
  // an outside address is not looked at by the server: said so, instead of "not checked yet" for ever
  const st = c.sourceType === 'url' ? { label: 'رابط خارجي: لا يُفحص', tone: STATUS.unknown.tone } : STATUS[c.status];

  const save = (e: FormEvent) => {
    e.preventDefault();
    const patch: Record<string, unknown> = {};
    if (name.trim() !== c.name) patch.name = name.trim();
    if (groupId !== c.groupId) patch.groupId = groupId;
    if (type !== c.sourceType || source.trim() !== c.source) Object.assign(patch, { sourceType: type, source: source.trim() });
    setEditing(false);
    if (Object.keys(patch).length) run(() => adminApi.put(`/api/admin/channels/${c.id}`, patch), 'حُفظ التعديل.');
  };
  const pick = (file: File | undefined) => {
    if (!file) return;
    // said here, before sending half a megabyte the server would refuse
    if (file.size > LOGO_MAX_BYTES) return run(() => Promise.reject(new ApiError('VALIDATION', 'الصورة أكبر من 512 كيلوبايت.')));
    run(() => adminUpload(`/api/admin/channels/${c.id}/logo`, file), 'حُفظ الشعار.');
  };

  return (
    <li className={`rounded-card bg-surface p-3 ${c.visible ? '' : 'opacity-70'}`} aria-label={c.name}>
      <div className="flex flex-wrap items-center gap-3">
        {c.logo ? <img src={c.logo} alt="" className="size-12 rounded-lg bg-surface-2 object-contain" /> : <div className="grid size-12 place-items-center rounded-lg bg-surface-2 text-xs text-faint">بلا شعار</div>}
        <div className="min-w-0 flex-1">
          <p className="truncate font-medium">
            {c.name} {!c.visible && <span className="text-sm text-muted">(مخفية)</span>}
          </p>
          <p className="truncate text-sm text-muted">
            {group} · <span dir="ltr" className="font-mono">{c.source}</span>
          </p>
        </div>
        <span className={`rounded-full px-3 py-1 text-xs ${st.tone}`}>{st.label}</span>
        <div className="flex flex-wrap items-center gap-1.5">
          <button type="button" className={small} disabled={busy || first} onClick={() => move(-1)} aria-label={`تقديم ${c.name}`}>
            ↑
          </button>
          <button type="button" className={small} disabled={busy || last} onClick={() => move(1)} aria-label={`تأخير ${c.name}`}>
            ↓
          </button>
          <button type="button" className={small} disabled={busy} onClick={() => run(() => adminApi.put(`/api/admin/channels/${c.id}`, { visible: !c.visible }))}>
            {c.visible ? 'إخفاء' : 'إظهار'}
          </button>
          <button type="button" className={small} disabled={busy} onClick={() => setEditing((v) => !v)} aria-expanded={editing}>
            تعديل
          </button>
          <label className={`${small} cursor-pointer`}>
            {c.logo ? 'تغيير الشعار' : 'شعار'}
            <input type="file" accept="image/png,image/jpeg,image/webp" className="sr-only" aria-label={`شعار ${c.name}`} disabled={busy} onChange={(e) => (pick(e.target.files?.[0]), (e.target.value = ''))} />
          </label>
          {c.logo && (
            <button type="button" className={small} disabled={busy} onClick={() => run(() => adminApi.del(`/api/admin/channels/${c.id}/logo`))}>
              حذف الشعار
            </button>
          )}
          {confirm ? (
            <>
              <button type="button" className="rounded-full bg-danger px-3 py-1 text-sm text-white disabled:opacity-40" disabled={busy} onClick={() => run(() => adminApi.del(`/api/admin/channels/${c.id}`), `حُذفت «${c.name}».`)}>
                تأكيد الحذف
              </button>
              <button type="button" className={small} onClick={() => setConfirm(false)}>
                تراجع
              </button>
            </>
          ) : (
            <button type="button" className={small} disabled={busy} onClick={() => setConfirm(true)} aria-label={`حذف ${c.name}`}>
              حذف
            </button>
          )}
        </div>
      </div>
      {editing && (
        <form className="mt-3 flex flex-wrap items-center gap-2 border-t border-line pt-3" onSubmit={save} aria-label={`تعديل ${c.name}`}>
          <input aria-label="الاسم" value={name} onChange={(e) => setName(e.target.value)} className={`${input} w-48`} maxLength={60} />
          <GroupSelect d={d} value={groupId} onChange={setGroupId} label="المجموعة" />
          <SourceFields d={d} type={type} source={source} setType={setType} setSource={setSource} except={c} />
          <button type="submit" disabled={busy || name.trim() === '' || source.trim() === ''} className={primary}>
            حفظ
          </button>
        </form>
      )}
    </li>
  );
}

function Groups({ d, busy, run }: Part) {
  const [name, setName] = useState('');
  const [renaming, setRenaming] = useState<{ id: number; name: string } | null>(null);
  const ids = d.groups.map((g) => g.id);
  return (
    <div className="space-y-3 rounded-card bg-surface p-4">
      <h2 className="font-bold">المجموعات (تبويبات صفحة القنوات)</h2>
      <ul className="space-y-1.5" aria-label="المجموعات">
        {d.groups.map((g, i) => (
          <li key={g.id} className="flex flex-wrap items-center gap-2" aria-label={g.name}>
            {renaming?.id === g.id ? (
              <form
                className="flex flex-1 items-center gap-2"
                onSubmit={(e: FormEvent) => {
                  e.preventDefault();
                  const n = renaming.name.trim();
                  setRenaming(null);
                  if (n !== '' && n !== g.name) run(() => adminApi.put(`/api/admin/channel-groups/${g.id}`, { name: n }));
                }}
              >
                <input aria-label="اسم المجموعة" value={renaming.name} onChange={(e) => setRenaming({ id: g.id, name: e.target.value })} className={`${input} w-48`} maxLength={30} />
                <button type="submit" className={small}>
                  حفظ
                </button>
              </form>
            ) : (
              <span className="flex-1">
                {g.name} <span className="text-sm text-muted">({g.channels})</span>
              </span>
            )}
            <button type="button" className={small} disabled={busy || i === 0} onClick={() => run(() => adminApi.put('/api/admin/channel-groups/order', { ids: moveId(ids, g.id, -1) }))} aria-label={`تقديم مجموعة ${g.name}`}>
              ↑
            </button>
            <button type="button" className={small} disabled={busy || i === d.groups.length - 1} onClick={() => run(() => adminApi.put('/api/admin/channel-groups/order', { ids: moveId(ids, g.id, 1) }))} aria-label={`تأخير مجموعة ${g.name}`}>
              ↓
            </button>
            <button type="button" className={small} disabled={busy} onClick={() => setRenaming({ id: g.id, name: g.name })}>
              تسمية
            </button>
            <button type="button" className={small} disabled={busy || g.channels > 0} title={g.channels > 0 ? 'انقل قنواتها إلى مجموعة أخرى أولاً' : undefined} onClick={() => run(() => adminApi.del(`/api/admin/channel-groups/${g.id}`))} aria-label={`حذف مجموعة ${g.name}`}>
              حذف
            </button>
          </li>
        ))}
      </ul>
      <form
        className="flex flex-wrap items-center gap-2"
        aria-label="إضافة مجموعة"
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          const n = name.trim();
          if (n === '') return;
          setName('');
          run(() => adminApi.post('/api/admin/channel-groups', { name: n }));
        }}
      >
        <input aria-label="اسم المجموعة الجديدة" value={name} onChange={(e) => setName(e.target.value)} placeholder="مجموعة جديدة" className={`${input} w-48`} maxLength={30} />
        <button type="submit" disabled={busy || name.trim() === ''} className={button}>
          إضافة مجموعة
        </button>
      </form>
    </div>
  );
}

function Import({ busy, run }: Omit<Part, 'd'>) {
  const [lines, setLines] = useState('');
  return (
    <form
      className="space-y-3 rounded-card bg-surface p-4"
      aria-label="استيراد قنوات"
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        if (lines.trim() === '') return;
        run(() => adminApi.post<{ added: number }>('/api/admin/channels/import', { lines }).then(() => setLines('')), 'أُضيفت القنوات.');
      }}
    >
      <h2 className="font-bold">استيراد عدة قنوات</h2>
      <p className="text-sm text-muted">
        قناة في كل سطر: <span dir="ltr" className="font-mono">الاسم,الملف أو الرابط,المجموعة</span>. المجموعة اختيارية، والمجموعة غير الموجودة تُنشأ. سطر واحد خاطئ يوقف الاستيراد كله ويُذكر رقمه.
      </p>
      <textarea aria-label="قائمة القنوات" value={lines} onChange={(e) => setLines(e.target.value)} rows={5} className="w-full rounded-lg border border-line bg-surface p-3 font-mono text-sm focus:border-accent focus:outline-none" placeholder={'beIN 1,live1.m3u8,رياضة\nالجزيرة,live2.m3u8,أخبار'} />
      <button type="submit" disabled={busy || lines.trim() === ''} className={button}>
        استيراد
      </button>
    </form>
  );
}

// T070 — "الحماية والسرعة" (FR-301, FR-303; contract 6.4).
//
// The speed of video (ceiling, floor, factor, first burst), connections per subscriber, route b
// sessions and the blocked download programs. One "حفظ" sends only what changed; the server checks
// every value (registry) and refuses the whole save if one is wrong, with the reason per field.
// A key that is not in use yet (meta.since) shows disabled with the task that brings it.
// Below: the change log (settings_audit), newest first.
// T110: the general download speed policy (FR-1504), the top of the chain the tabs, sections and
// titles follow: a fixed speed per subscriber or a share of the video's length, the ceiling of that
// share, and the downloads at a time per subscriber; with a worked example that follows the fields.
// T072: maintenance at the top, its own form and button (FR-304): on/off, the message subscribers
// read (1-300 characters, line breaks kept), and whether the live channels stay open. No nginx reload.

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent, type ReactNode } from 'react';
import { ErrorState, Spinner } from '../app/states';
import { ApiError } from '../lib/api';
import { ADMIN_KEY, adminApi, ME_KEY } from './api';
import { duration } from '../lib/format';
import { downloadRate, policyText, QUICK_PERCENTS, speedText, type RateMode } from './DownloadRate';

type Value = number | boolean | string | string[] | null;
interface Meta {
  default: Value;
  min: number | null;
  max: number | null;
  unit: string | null;
  reload: boolean;
  since: string | null;
}
interface Settings {
  values: Record<string, Value>;
  meta: Record<string, Meta>;
}
interface AuditItem {
  changedAt: string;
  key: string;
  oldValue: Value;
  newValue: unknown;
  result: 'applied' | 'rejected' | 'rolled_back';
  message: string | null;
  admin: string | null;
}

const KEY = [ADMIN_KEY, 'settings'] as const;
const AUDIT_KEY = [ADMIN_KEY, 'settings-audit'] as const;

/** The keys on this page, with what the owner reads. */
export const FIELDS: { key: string; label: string; hint: string; step?: number }[] = [
  { key: 'stream.rate_max_kbps', label: 'سقف سرعة المشاهدة', hint: 'أعلى سرعة يأخذها مشترك واحد لملف واحد، مهما كانت جودة الملف.' },
  { key: 'stream.rate_min_kbps', label: 'أدنى سرعة', hint: 'لا تنزل سرعة ملف عن هذه، ولو كانت جودته منخفضة. لا تكون أعلى من السقف.' },
  { key: 'stream.rate_factor', label: 'معامل السرعة', hint: 'سرعة الملف = جودته × هذا المعامل. 1.5 تعني أسرع من المشاهدة بالنصف.', step: 0.1 },
  { key: 'stream.burst_kb', label: 'الدفعة الأولى السريعة', hint: 'تُرسل بلا سقف عند بدء التشغيل أو التقديم، ليمتلئ المخزن بسرعة. 0 يلغيها.' },
  { key: 'stream.conn_per_client', label: 'الاتصالات لكل مشترك', hint: 'عدد ملفات الفيديو المفتوحة في وقت واحد من عنوان واحد.' },
  { key: 'stream.remux_max_sessions', label: 'جلسات التحويل الخفيف', hint: 'أقصى عدد من المشاهدات بالمسار ب (MKV) في وقت واحد. 0 يوقف المسار ب.' },
  // T105: the home page's "most watched" row
  { key: 'trending.min_devices', label: 'أقل عدد أجهزة للعمل', hint: 'العمل يدخل صف «الأكثر مشاهدة» إذا شاهده هذا العدد من الأجهزة المختلفة خلال 24 ساعة. والصف يظهر حين تتأهل 3 أعمال.' },
  // T107: "اقترح لي سهرة"
  { key: 'suggest.min_rating', label: 'أقل تقييم للاقتراح', hint: 'يُقترح العمل المقيَّم بهذا التقييم أو أعلى (من 10). الأعمال بلا تقييم تدخل من «المختارات» و«الأكثر مشاهدة».', step: 0.1 },
  // T110: the general download speed (the mode itself is DL_MODE below)
  { key: 'dl.rate_mbps', label: 'السرعة الثابتة لكل مشترك', hint: '0 = بلا حد. وهي أيضاً ما يُرجع إليه في وضع النسبة حين لا تُعرف مدة الفيديو.', step: 0.1 },
  { key: 'dl.rate_percent', label: 'النسبة من مدة الفيديو', hint: 'زمن التحميل = هذه النسبة من مدة الفيديو، مهما كان حجمه. 50 تعني: فيلم ساعتين يُحمَّل في ساعة.' },
  { key: 'dl.ratio_max_mbps', label: 'أقصى سرعة لوضع النسبة', hint: 'سقف لكل مشترك، حتى لا يأخذ ملف كبير بنسبة صغيرة سرعة عالية. 0 = بلا سقف.', step: 0.1 },
  { key: 'dl.conn_per_client', label: 'التحميلات في الوقت نفسه لكل مشترك', hint: 'السرعة لكل مشترك، وتُقسم على هذا العدد: كل تحميل يأخذ نصيبه منها.' },
];
export const DL_MODE = 'dl.rate_mode';
const DL_KEYS = ['dl.rate_mbps', 'dl.rate_percent', 'dl.ratio_max_mbps', 'dl.conn_per_client'] as const;
const byKey = (key: string) => FIELDS.find((f) => f.key === key) as (typeof FIELDS)[number];
/** The film of the worked example: two hours, 1.5 GB (the first example of data-model.md). */
export const EXAMPLE_FILM = { size: 1.5 * 1024 * 1_048_576, durationS: 7200 };
export const AGENTS = 'stream.blocked_agents';
const LABELS: Record<string, string> = Object.fromEntries([
  ...FIELDS.map((f) => [f.key, f.label]),
  [AGENTS, 'البرامج المحظورة'],
  [DL_MODE, 'سياسة سرعة التحميل'],
  ['maintenance.enabled', 'وضع الصيانة'],
  ['maintenance.message', 'رسالة الصيانة'],
  ['maintenance.live_exempt', 'البث المباشر أثناء الصيانة'],
]);
const UNIT: Record<string, string> = { 'KB/s': 'كيلوبايت/ث', 'MB/s': 'ميجابايت/ث', KB: 'كيلوبايت', x: 'ضعف', sessions: 'جلسة', connections: 'اتصال', devices: 'أجهزة' };
const RESULT: Record<AuditItem['result'], string> = { applied: 'طُبّق', rejected: 'رُفض', rolled_back: 'رُفض من Nginx وأُعيد السابق' };

/** "2048 كيلوبايت/ث ≈ 16 ميجابت/ث", so the owner can compare with the line speed. */
export function mbps(kbps: number): string {
  const m = (kbps * 8) / 1024;
  return `≈ ${m >= 10 ? Math.round(m) : Math.round(m * 10) / 10} ميجابت/ث`;
}
const MODE_LABEL: Record<RateMode, string> = { fixed: 'سرعة ثابتة', ratio: 'نسبة من مدة الفيديو' };
const show = (v: unknown): string =>
  Array.isArray(v) ? `${v.length} برنامجاً` : v === null || v === undefined ? 'الافتراضي' : v === true ? 'نعم' : v === false ? 'لا' : v === 'fixed' || v === 'ratio' ? MODE_LABEL[v] : String(v);

/** The worked example under the download fields, by the values in them (the first example of data-model.md). */
export function exampleText(mode: RateMode, v: { mbps: number; percent: number; ratioMaxMbps: number; conn: number }): string {
  const policy = mode === 'ratio' ? { mode, value: v.percent } : { mode, value: v.mbps };
  const rate = downloadRate(policy, EXAMPLE_FILM, v);
  const result = rate > 0 ? `بسرعة ${speedText(rate)} ويكتمل في ${duration(Math.ceil(EXAMPLE_FILM.size / rate))}` : 'بلا حد للسرعة';
  return `${policyText(policy)}: فيلم ساعتان بحجم 1.5 جيجابايت يُحمَّل ${result}${v.conn > 1 ? ` (لكل تحميل من ${v.conn} في الوقت نفسه)` : ''}.`;
}

const sameList = (a: string[], b: string[]) => a.length === b.length && a.every((x, i) => x === b[i]);

interface Notice {
  ok: boolean;
  text: string;
  output?: string;
}

export default function Protection() {
  const q = useQuery({ queryKey: KEY, queryFn: () => adminApi.get<Settings>('/api/admin/settings'), staleTime: 0 });
  // kept here, above the form: the form starts again after a save, and "saved" must outlive that
  // (found with T110: inside the form the notice was gone as soon as it showed)
  const [notice, setNotice] = useState<Notice | null>(null);
  if (q.isPending) return <Spinner />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  // a fresh form after each save: the key makes React start the form again from the saved values
  return <Form key={JSON.stringify(q.data.values)} data={q.data} notice={notice} setNotice={setNotice} />;
}

function Form({ data, notice, setNotice }: { data: Settings; notice: Notice | null; setNotice: (n: Notice | null) => void }) {
  const qc = useQueryClient();
  const [draft, setDraft] = useState<Record<string, string>>(() => Object.fromEntries(FIELDS.map((f) => [f.key, String(data.values[f.key] ?? '')])));
  const [agents, setAgents] = useState(() => ((data.values[AGENTS] as string[] | null) ?? []).join('\n'));
  const [mode, setMode] = useState<RateMode>(() => (data.values[DL_MODE] === 'ratio' ? 'ratio' : 'fixed'));
  const [errors, setErrors] = useState<Record<string, string>>({});

  const agentList = agents.split('\n').map((a) => a.trim()).filter(Boolean);
  const changes: Record<string, unknown> = {};
  const local: Record<string, string> = {};
  for (const f of FIELDS) {
    // not in use yet, or a server that does not know this key
    if (data.meta[f.key]?.since || data.values[f.key] === undefined) continue;
    const raw = (draft[f.key] ?? '').trim();
    const n = Number(raw);
    if (raw === '' || !Number.isFinite(n)) local[f.key] = 'اكتب رقماً.';
    else if (n !== data.values[f.key]) changes[f.key] = n;
  }
  if (!sameList(agentList, (data.values[AGENTS] as string[] | null) ?? [])) changes[AGENTS] = agentList;
  if (DL_MODE in data.values && mode !== data.values[DL_MODE]) changes[DL_MODE] = mode;
  // the worked example follows the fields as they are typed; a field that is not a number yet keeps its saved value
  const typed = (key: string): number => {
    const n = Number((draft[key] ?? '').trim() === '' ? NaN : draft[key]);
    return Number.isFinite(n) ? n : Number(data.values[key] ?? 0);
  };
  const dirty = Object.keys(changes).length > 0;

  const save = useMutation({
    mutationFn: () => adminApi.put<{ applied: string[]; reloaded: boolean; values: Record<string, Value> }>('/api/admin/settings', { changes }),
    onSuccess: (r) => {
      setErrors({});
      setNotice({ ok: true, text: r.reloaded ? 'حُفظ وطُبّق على Nginx.' : 'حُفظ. يسري على الطلبات الجديدة فوراً دون قطع أي مشاهدة.' });
      qc.setQueryData<Settings>(KEY, (d) => (d ? { ...d, values: r.values } : d));
      void qc.invalidateQueries({ queryKey: AUDIT_KEY });
    },
    onError: (e) => {
      void qc.invalidateQueries({ queryKey: AUDIT_KEY });
      if (e instanceof ApiError && e.code === 'VALIDATION' && e.details && typeof e.details === 'object') {
        setErrors(e.details as Record<string, string>);
        setNotice({ ok: false, text: 'لم يُحفظ شيء: قيمة أو أكثر خارج المسموح (موضحة تحت الحقل).' });
      } else if (e instanceof ApiError && e.code === 'NGINX_REJECTED') {
        setErrors({});
        setNotice({ ok: false, text: 'رفض Nginx الإعداد الجديد، فبقي السابق يعمل. لم يُحفظ شيء.', output: String((e.details as { output?: unknown } | null)?.output ?? '') });
      } else {
        setNotice({ ok: false, text: e instanceof ApiError ? e.message : 'حدث خطأ، حاول مرة أخرى.' });
      }
    },
  });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (Object.keys(local).length) {
      setErrors(local);
      setNotice({ ok: false, text: 'صحّح الحقول المعلّمة أولاً.' });
      return;
    }
    if (!dirty || save.isPending) return;
    save.mutate();
  };

  return (
    <section className="space-y-6">
      <header className="space-y-1">
        <h1 className="text-xl font-bold">الحماية والسرعة</h1>
        <p className="text-sm text-muted">التغيير يسري على الطلبات الجديدة خلال ثوانٍ، والمشاهدات الجارية تكمل دون انقطاع.</p>
      </header>

      <Maintenance data={data} />

      <form onSubmit={submit} aria-label="الحماية والسرعة" className="space-y-6" noValidate>
        <Group title="سرعة المشاهدة">
          {FIELDS.slice(0, 4).map((f) => (
            <NumberField key={f.key} f={f} meta={data.meta[f.key]} value={draft[f.key] ?? ''} error={errors[f.key] ?? local[f.key]} onChange={(v) => setDraft({ ...draft, [f.key]: v })} />
          ))}
        </Group>
        <Group title="الاتصالات والتحويل">
          {FIELDS.slice(4, 6).map((f) => (
            <NumberField key={f.key} f={f} meta={data.meta[f.key]} value={draft[f.key] ?? ''} error={errors[f.key] ?? local[f.key]} onChange={(v) => setDraft({ ...draft, [f.key]: v })} />
          ))}
        </Group>
        <Group title="الأكثر مشاهدة في الرئيسية">
          {FIELDS.slice(6, 7).map((f) => (
            <NumberField key={f.key} f={f} meta={data.meta[f.key]} value={draft[f.key] ?? ''} error={errors[f.key] ?? local[f.key]} onChange={(v) => setDraft({ ...draft, [f.key]: v })} />
          ))}
        </Group>
        <Group title="اقترح لي سهرة">
          {FIELDS.slice(7, 8).map((f) => (
            <NumberField key={f.key} f={f} meta={data.meta[f.key]} value={draft[f.key] ?? ''} error={errors[f.key] ?? local[f.key]} onChange={(v) => setDraft({ ...draft, [f.key]: v })} />
          ))}
        </Group>
        {DL_MODE in data.values && (
          <Group title="تحميل الفيديوهات">
            <div className="space-y-1.5 sm:col-span-2">
              <label className="block space-y-1.5">
                <span className="font-medium">سياسة السرعة العامة</span>
                <select aria-label="سياسة سرعة التحميل" value={mode} onChange={(e) => setMode(e.target.value as RateMode)} aria-invalid={Boolean(errors[DL_MODE])} className="w-full rounded-lg border border-line bg-bg px-3 py-2 sm:w-72">
                  <option value="fixed">{MODE_LABEL.fixed}</option>
                  <option value="ratio">{MODE_LABEL.ratio}</option>
                </select>
              </label>
              <span className="block text-xs text-muted">
                تسري على كل ما لم يُضبط له شيء في «الأقسام» أو في العمل نفسه. التحميل موقوف حتى تفعّله هناك، وهذه السرعة لا تمس سرعة المشاهدة ولا البث المباشر.
              </span>
              {errors[DL_MODE] && <span className="block text-sm text-danger">{errors[DL_MODE]}</span>}
            </div>
            {DL_KEYS.map((key) => (
              <div key={key} className="space-y-1.5">
                <NumberField f={byKey(key)} meta={data.meta[key]} value={draft[key] ?? ''} error={errors[key] ?? local[key]} onChange={(v) => setDraft({ ...draft, [key]: v })} />
                {key === 'dl.rate_percent' && (
                  <span className="flex flex-wrap gap-1.5" role="group" aria-label="نسب سريعة">
                    {QUICK_PERCENTS.map((p) => (
                      <button
                        key={p}
                        type="button"
                        aria-pressed={draft[key] === String(p)}
                        onClick={() => setDraft({ ...draft, [key]: String(p) })}
                        className={`rounded-full px-3 py-1 text-sm ${draft[key] === String(p) ? 'bg-accent font-medium text-accent-ink' : 'bg-surface-2 hover:bg-line'}`}
                      >
                        {p}%
                      </button>
                    ))}
                  </span>
                )}
              </div>
            ))}
            <p className="rounded-lg bg-surface-2 px-3 py-2 text-sm sm:col-span-2" data-testid="dl-example">
              مثال بما في الحقول الآن: {exampleText(mode, { mbps: typed('dl.rate_mbps'), percent: typed('dl.rate_percent'), ratioMaxMbps: typed('dl.ratio_max_mbps'), conn: Math.max(1, Math.round(typed('dl.conn_per_client'))) })}
            </p>
          </Group>
        )}
        <Group title="البرامج المحظورة">
          <label className="block space-y-1.5 sm:col-span-2">
            <span className="text-sm text-muted">
              جزء من اسم البرنامج كما يرسله (User-Agent)، سطر لكل برنامج. لا تضف okhttp ولا Dalvik: تستخدمها مشغلات أندرويد العادية.
            </span>
            <textarea
              value={agents}
              onChange={(e) => setAgents(e.target.value)}
              rows={8}
              dir="ltr"
              spellCheck={false}
              aria-invalid={Boolean(errors[AGENTS])}
              className="w-full rounded-lg border border-line bg-bg px-3 py-2 font-mono text-sm"
            />
            <span className="flex flex-wrap items-center gap-3 text-xs text-muted">
              <span>{agentList.length} برنامجاً (حتى 200، كل سطر 2–60 حرفاً)</span>
              <button type="button" className="underline" onClick={() => setAgents(((data.meta[AGENTS]?.default as string[] | null) ?? []).join('\n'))}>
                إرجاع القائمة الأولى
              </button>
            </span>
            {errors[AGENTS] && <span className="block text-sm text-danger">{errors[AGENTS]}</span>}
          </label>
        </Group>

        {notice && (
          <div role={notice.ok ? 'status' : 'alert'} className={`rounded-lg px-4 py-3 text-sm ${notice.ok ? 'bg-ok/10 text-ok' : 'bg-danger/10 text-danger'}`}>
            <p>{notice.text}</p>
            {notice.output && (
              <pre dir="ltr" className="mt-2 overflow-x-auto whitespace-pre-wrap text-xs text-muted">
                {notice.output}
              </pre>
            )}
          </div>
        )}

        <div className="flex items-center gap-3">
          <button type="submit" disabled={!dirty || save.isPending} className="rounded-full bg-accent px-6 py-2.5 font-medium text-accent-ink disabled:opacity-50">
            {save.isPending ? 'جارٍ الحفظ…' : 'حفظ'}
          </button>
          {dirty && <span className="text-sm text-warn">تغييرات لم تُحفظ: {Object.keys(changes).map((k) => LABELS[k] ?? k).join('، ')}</span>}
        </div>
      </form>

      <Audit />
    </section>
  );
}

export const MESSAGE_MAX = 300;

function Maintenance({ data }: { data: Settings }) {
  const qc = useQueryClient();
  const on = data.values['maintenance.enabled'] === true;
  const [message, setMessage] = useState(String(data.values['maintenance.message'] ?? ''));
  const [liveOpen, setLiveOpen] = useState(data.values['maintenance.live_exempt'] !== false);
  const [error, setError] = useState<string | null>(null);
  const length = [...message.trim()].length;

  const save = useMutation({
    mutationFn: (changes: Record<string, unknown>) => adminApi.put<{ values: Record<string, Value> }>('/api/admin/settings', { changes }),
    onSuccess: (r) => {
      setError(null);
      qc.setQueryData<Settings>(KEY, (d) => (d ? { ...d, values: r.values } : d));
      void qc.invalidateQueries({ queryKey: ME_KEY });
      void qc.invalidateQueries({ queryKey: AUDIT_KEY });
    },
    onError: (e) => {
      const details = e instanceof ApiError && e.details && typeof e.details === 'object' ? Object.values(e.details as Record<string, string>).join('، ') : null;
      setError(e instanceof ApiError ? `${e.message}${details ? ` (${details})` : ''}` : 'حدث خطأ، حاول مرة أخرى.');
    },
  });
  /** The message and the live choice when they changed, with the state asked for. */
  const send = (enabled: boolean) => {
    if (length < 1 || length > MESSAGE_MAX) return setError(`اكتب رسالة من 1 إلى ${MESSAGE_MAX} حرف.`);
    const changes: Record<string, unknown> = {};
    if (enabled !== on) changes['maintenance.enabled'] = enabled;
    if (message.trim() !== String(data.values['maintenance.message'] ?? '')) changes['maintenance.message'] = message;
    if (liveOpen !== (data.values['maintenance.live_exempt'] !== false)) changes['maintenance.live_exempt'] = liveOpen;
    if (Object.keys(changes).length === 0) return;
    save.mutate(changes);
  };

  return (
    <section aria-labelledby="mt-title" className={`space-y-4 rounded-card border p-4 ${on ? 'border-danger/60 bg-danger/5' : 'border-line bg-surface'}`}>
      <div className="flex flex-wrap items-center gap-3">
        <h2 id="mt-title" className="font-medium">
          وضع الصيانة
        </h2>
        <span role="status" className={`rounded-full px-3 py-0.5 text-sm ${on ? 'bg-danger/15 text-danger' : 'bg-ok/15 text-ok'}`}>
          {on ? 'مفعّل: المشتركون يرون صفحة الصيانة' : 'متوقف: الاستراحة تعمل'}
        </span>
      </div>
      <label className="block space-y-1.5">
        <span className="text-sm text-muted">الرسالة التي يراها المشتركون</span>
        <textarea value={message} onChange={(e) => setMessage(e.target.value)} rows={3} maxLength={MESSAGE_MAX + 20} className="w-full rounded-lg border border-line bg-bg px-3 py-2" />
        <span className={`block text-xs ${length > MESSAGE_MAX ? 'text-danger' : 'text-faint'}`}>
          {length} / {MESSAGE_MAX}
        </span>
      </label>
      <label className="flex items-center gap-2">
        <input type="checkbox" checked={liveOpen} onChange={(e) => setLiveOpen(e.target.checked)} className="size-4 accent-accent" />
        <span>إبقاء البث المباشر يعمل أثناء الصيانة</span>
      </label>
      <p className="text-xs text-faint">لوحة الإدارة تبقى تعمل أثناء الصيانة. التفعيل والإيقاف فوريان ولا يعيدان تحميل Nginx.</p>
      {error && (
        <p role="alert" className="rounded-lg bg-danger/10 px-3 py-2 text-sm text-danger">
          {error}
        </p>
      )}
      <div className="flex flex-wrap gap-3">
        {on ? (
          <>
            <button type="button" disabled={save.isPending} onClick={() => send(false)} className="rounded-full bg-ok px-5 py-2 font-medium text-bg disabled:opacity-50">
              إيقاف الصيانة وإعادة الاستراحة
            </button>
            <button type="button" disabled={save.isPending} onClick={() => send(true)} className="rounded-full bg-surface-2 px-5 py-2 disabled:opacity-50">
              حفظ الرسالة
            </button>
          </>
        ) : (
          <>
            <button type="button" disabled={save.isPending} onClick={() => send(true)} className="rounded-full bg-danger px-5 py-2 font-medium text-white disabled:opacity-50">
              تفعيل الصيانة الآن
            </button>
            <button type="button" disabled={save.isPending} onClick={() => send(false)} className="rounded-full bg-surface-2 px-5 py-2 disabled:opacity-50">
              حفظ دون تفعيل
            </button>
          </>
        )}
      </div>
    </section>
  );
}

function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <fieldset className="rounded-card border border-line bg-surface p-4">
      <legend className="px-1 font-medium">{title}</legend>
      <div className="grid gap-5 sm:grid-cols-2">{children}</div>
    </fieldset>
  );
}

function NumberField({ f, meta, value, error, onChange }: { f: (typeof FIELDS)[number]; meta: Meta | undefined; value: string; error: string | undefined; onChange: (v: string) => void }) {
  const off = Boolean(meta?.since);
  const n = Number(value);
  return (
    <label className="block space-y-1.5">
      <span className="flex items-baseline justify-between gap-2">
        <span className="font-medium">{f.label}</span>
        {meta?.min !== null && meta?.max !== null && meta && (
          <span className="text-xs text-faint">
            {meta.min}–{meta.max} {meta.unit ? (UNIT[meta.unit] ?? meta.unit) : ''}
          </span>
        )}
      </span>
      <input
        type="number"
        inputMode="decimal"
        dir="ltr"
        min={meta?.min ?? undefined}
        max={meta?.max ?? undefined}
        step={f.step ?? 1}
        value={value}
        disabled={off}
        aria-invalid={Boolean(error)}
        onChange={(e) => onChange(e.target.value)}
        className="w-full rounded-lg border border-line bg-bg px-3 py-2 disabled:opacity-50 aria-[invalid=true]:border-danger"
      />
      <span className="block text-xs text-muted">
        {f.hint}
        {meta?.unit === 'KB/s' && Number.isFinite(n) && value !== '' && ` (${mbps(n)})`}
      </span>
      {off && <span className="block text-xs text-warn">يُفعَّل مع {meta?.since}.</span>}
      {meta?.reload && !off && <span className="block text-xs text-faint">تغييره يعيد تحميل Nginx دون قطع المشاهدات.</span>}
      {error && <span className="block text-sm text-danger">{error}</span>}
    </label>
  );
}

function Audit() {
  const q = useQuery({ queryKey: AUDIT_KEY, queryFn: () => adminApi.get<{ items: AuditItem[] }>('/api/admin/settings/audit', { query: { limit: 30 } }), staleTime: 0 });
  return (
    <section aria-labelledby="audit-title" className="space-y-3">
      <h2 id="audit-title" className="font-medium">
        سجل التغييرات
      </h2>
      {q.isPending ? (
        <Spinner />
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      ) : q.data.items.length === 0 ? (
        <p className="text-sm text-faint">لم يُغيَّر شيء بعد: كل القيم على افتراضها.</p>
      ) : (
        <div className="overflow-x-auto rounded-card border border-line">
          <table className="w-full text-sm">
            <thead className="bg-surface text-muted">
              <tr>
                <th className="px-3 py-2 text-start font-normal">الوقت</th>
                <th className="px-3 py-2 text-start font-normal">الإعداد</th>
                <th className="px-3 py-2 text-start font-normal">من ← إلى</th>
                <th className="px-3 py-2 text-start font-normal">النتيجة</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {q.data.items.map((a, i) => (
                <tr key={i}>
                  <td className="whitespace-nowrap px-3 py-2 text-muted">
                    <time dateTime={a.changedAt}>{new Date(a.changedAt).toLocaleString('ar-YE', { dateStyle: 'short', timeStyle: 'short', timeZone: 'Asia/Aden' })}</time>
                  </td>
                  <td className="px-3 py-2">{LABELS[a.key] ?? a.key}</td>
                  <td className="px-3 py-2" dir="ltr">
                    {show(a.oldValue)} → {show(a.newValue)}
                  </td>
                  <td className="px-3 py-2">
                    <span className={a.result === 'applied' ? 'text-ok' : 'text-danger'}>{RESULT[a.result]}</span>
                    {a.result !== 'applied' && a.message && <span className="block text-xs text-faint" dir="auto">{a.message}</span>}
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

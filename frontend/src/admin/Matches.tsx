// T101 — "المباريات" (FR-403 to FR-405; contract 6.7, decisions x1-x8 in 3.12).
//
// Three tabs:
//   المباريات            the switch that shows the card, the source's state and "refresh now",
//                        a Yemen day's matches (channel override, hide), manual matches
//   البطولات والقنوات    which competitions show and in what order, and competition -> channel rules
//   القاموس              Arabic names: the names still in English first, then the owner's own
//                        names, then the built-in dictionary to search and rename (T128)
// T128 (FR-1611, decision q-10): the well-known teams and competitions come in Arabic from the
// built-in dictionary. Beside each team of a match, "ترجمة" (a name no dictionary has) or
// "الأسماء العربية" opens its Arabic name to write or change: saved once, it holds for every match
// of that team, those already stored and those to come.
// T129.5 (decision ق-11.17): a coming match's row has "توقّع واربح", the setup of the cards page's
// "التوقعات" tab (CardRounds.tsx), or "التوقع مفعّل" once it is opened.
// T140 (decision ق-16): the source answers at times from an old copy. "تحتاج نتيجة منك" lists the
// matches of any day that wait for a result, or that the source gives another one than the owner's;
// his result is written there or in the match's row, and no fetch changes it. Beside "آخر جلب
// ناجح": how many were written, how many the source gave an older copy of, and what it gave that
// could not be read.
// Days and times are Yemen time whatever this computer's clock says (Asia/Aden, UTC+3).

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent, type ReactNode } from 'react';
import { ErrorState, Spinner } from '../app/states';
import { ApiError } from '../lib/api';
import { count, counted, MATCHES } from '../lib/format';
import { ADMIN_KEY, adminApi } from './api';
import { MatchPredictButton } from './CardRounds';
import { moveId } from './Channels';

export type Status = 'scheduled' | 'live' | 'finished' | 'postponed' | 'cancelled';
/** As shown: `awaiting` is never stored and never chosen (ق-16.10). */
export type ShownStatus = Status | 'awaiting';
export type NameOrigin = 'admin' | 'builtin';
export interface AdminMatch {
  id: number;
  provider: string;
  manual: boolean;
  competitionId: number;
  competition: string;
  competitionEnabled: boolean;
  home: string;
  away: string;
  homeAr: string | null;
  awayAr: string | null;
  /** Who gave the Arabic name: the owner, or the built-in dictionary. */
  homeArFrom: NameOrigin | null;
  awayArFrom: NameOrigin | null;
  kickoffAt: number;
  day: string;
  time: string;
  status: Status;
  shownStatus: ShownStatus;
  homeScore: number | null;
  awayScore: number | null;
  hidden: boolean;
  channelOverrideId: number | null;
  ruleChannelId: number | null;
  channelId: number | null;
  updatedAt: number;
  /** The owner's result, with what the source says beside it (ق-16.11); null: as the source gives it. */
  ownResult?: { status: Status; homeScore: number | null; awayScore: number | null; differs: boolean } | null;
}
export interface Competition {
  id: number;
  provider: string;
  providerCode: string;
  name: string;
  nameAr: string | null;
  enabled: boolean;
  sortOrder: number;
}
export interface DayView {
  day: string;
  today: string;
  enabled: boolean;
  provider: { configured: boolean; competitions: number; lastOkAt: number | null; lastError: string | null; lastErrorAt: number | null; requestsToday: number; last?: { saved: number; kept: number; skipped: number; notes: string[] } | null };
  matches: AdminMatch[];
  /** Of any day: those that need the owner (ق-16.14). */
  attention?: AdminMatch[];
  channels: { id: number; name: string; visible: boolean }[];
  competitions: Competition[];
  missing: { team: string[]; competition: string[] };
}
interface Rule {
  id: number;
  competitionId: number;
  channelId: number;
  priority: number;
  active: boolean;
}
interface NameEntry {
  id: number;
  kind: 'team' | 'competition';
  source: string;
  nameAr: string;
}
export interface BuiltinEntry {
  kind: 'team' | 'competition';
  /** Its first spelling. */
  source: string;
  /** What is shown now. */
  nameAr: string;
  /** The built-in name, where the owner's differs from it. */
  original: string | null;
}
interface RunResult {
  ok: boolean;
  saved: number;
  kept?: number;
  skipped: number;
  error: string | null;
  asked: boolean;
}

const KEY = [ADMIN_KEY, 'matches'] as const;
export const STATUS_LABEL: Record<Status, string> = { scheduled: 'لم تبدأ', live: 'جارية', finished: 'انتهت', postponed: 'مؤجلة', cancelled: 'ملغاة' };
const SHOWN_LABEL: Record<ShownStatus, string> = { ...STATUS_LABEL, awaiting: 'بانتظار النتيجة' };
const STATUS_TONE: Record<ShownStatus, string> = { awaiting: 'bg-warn/15 text-warn', scheduled: 'bg-info/15 text-info', live: 'bg-ok/15 text-ok', finished: 'bg-surface-2 text-muted', postponed: 'bg-warn/15 text-warn', cancelled: 'bg-surface-2 text-muted' };
const input = 'h-10 rounded-lg border border-line bg-surface px-3 text-ink placeholder:text-faint focus:border-accent focus:outline-none';
const small = 'rounded-full bg-surface-2 px-3 py-1 text-sm hover:bg-line disabled:opacity-40';
const primary = 'rounded-full bg-accent px-5 py-2 text-sm font-medium text-accent-ink disabled:opacity-50';
const danger = 'rounded-full bg-danger px-3 py-1 text-sm text-white disabled:opacity-40';

/** "الخميس 3 ديسمبر، 9:30 م" in Yemen time. */
export function yemenWhen(s: number): string {
  return new Date(s * 1000).toLocaleString('ar', { timeZone: 'Asia/Aden', weekday: 'long', day: 'numeric', month: 'long', hour: 'numeric', minute: '2-digit', numberingSystem: 'latn' });
}
/** A Yemen date (YYYY-MM-DD) moved by whole days. */
export function shiftDay(day: string, by: number): string {
  const d = new Date(`${day}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + by);
  return d.toISOString().slice(0, 10);
}
/** "الخميس 3 ديسمبر" for a Yemen date. */
const dayLabel = (day: string) => new Date(`${day}T12:00:00Z`).toLocaleDateString('ar', { timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'long', numberingSystem: 'latn' });

const REASONS: [RegExp, string][] = [
  [/1 to (\d+) characters/, 'مطلوب، وطوله محدود'],
  [/a Yemen date and time/, 'تاريخ ووقت صحيحان بتوقيت اليمن'],
  [/both scores or none/, 'النتيجتان معاً أو لا شيء'],
  [/the same team twice/, 'الفريقان متشابهان'],
  [/no such competition/, 'البطولة غير موجودة'],
  [/no such channel/, 'القناة غير موجودة'],
  [/this rule exists/, 'هذه القاعدة موجودة'],
  [/already in the dictionary/, 'الاسم موجود في القاموس (بأحرف كبيرة أو صغيرة)'],
  [/already added/, 'مضافة من قبل'],
  [/set by the source: give it an Arabic name/, 'اسمها من المصدر: أعطها اسماً عربياً من القاموس'],
  [/set by the source/, 'يأتي من المصدر ولا يُعدَّل هنا'],
  [/every competition exactly once/, 'تغيّرت القائمة، أعد المحاولة'],
];
const FIELDS: Record<string, string> = {
  competitionId: 'البطولة', home: 'صاحب الأرض', away: 'الضيف', day: 'الموعد', time: 'الوقت', homeScore: 'النتيجة', awayScore: 'النتيجة', status: 'الحالة',
  channelOverrideId: 'القناة', channelId: 'القناة', priority: 'الأولوية', source: 'الاسم في المصدر', nameAr: 'الاسم العربي', name: 'الاسم', providerCode: 'البطولة', ids: 'الترتيب',
};
export function errorLines(e: unknown): string[] {
  if (!(e instanceof ApiError)) return ['حدث خطأ، حاول مرة أخرى.'];
  const details = e.details && typeof e.details === 'object' ? (e.details as Record<string, unknown>) : null;
  const lines = Object.entries(details ?? {})
    .filter(([, v]) => typeof v === 'string')
    .map(([k, v]) => `${FIELDS[k] ?? k}: ${REASONS.find(([re]) => re.test(v as string))?.[1] ?? (v as string)}`);
  return lines.length ? [...new Set(lines)] : [e.message];
}

/** What one fetch did, in words: written, kept as ours, left out. */
export const fetchedText = (f: { saved: number; kept?: number; skipped: number }): string => {
  const all = f.saved + (f.kept ?? 0);
  return [
    all ? `جُلبت ${counted(all, MATCHES)}` : 'لم يعطِ المصدر أي مباراة (ولم يُحذف شيء)',
    ...(f.kept ? [`نسخ قديمة من المصدر لم نأخذها: ${count(f.kept)}`] : []),
    ...(f.skipped ? [`لم تُفهم: ${count(f.skipped)}`] : []),
  ].join('، ');
};

type Run = (fn: () => Promise<unknown>, done?: string | ((r: unknown) => string | null)) => void;
type Tab = 'matches' | 'setup' | 'names';
const TABS: [Tab, string][] = [['matches', 'المباريات'], ['setup', 'البطولات والقنوات'], ['names', 'القاموس']];

export default function Matches() {
  const qc = useQueryClient();
  const [tab, setTab] = useState<Tab>('matches');
  const [day, setDay] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ ok: boolean; lines: string[] } | null>(null);
  const q = useQuery({ queryKey: [...KEY, day ?? 'today'], queryFn: () => adminApi.get<DayView>(`/api/admin/matches${day ? `?day=${day}` : ''}`), refetchInterval: 60_000 });
  const act = useMutation({
    mutationFn: async (a: { run: () => Promise<unknown>; done?: string | ((r: unknown) => string | null) }) => {
      const r = await a.run();
      return typeof a.done === 'function' ? a.done(r) : (a.done ?? null);
    },
    onSuccess: (done) => setNotice(done ? { ok: true, lines: [done] } : null),
    onError: (e) => setNotice({ ok: false, lines: errorLines(e) }),
    // everything on the page reads the same tables: one change refreshes all of it
    onSettled: () => qc.invalidateQueries({ queryKey: KEY }),
  });
  const run: Run = (fn, done) => act.mutate({ run: fn, ...(done ? { done } : {}) });

  if (q.isPending) return <Spinner />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const v = q.data;
  const busy = act.isPending;

  return (
    <section className="space-y-6">
      <header className="space-y-1">
        <h1 className="text-xl font-bold">المباريات</h1>
        <p className="text-sm text-muted">كارت «مباريات اليوم» في رئيسية المشتركين. البطولات الأوروبية تأتي من football-data.org وحدها، ودوري روشن والبطولات العربية تضيفها هنا يدوياً. كل الأوقات بتوقيت اليمن.</p>
      </header>
      <Switch v={v} busy={busy} run={run} />
      {v.attention && v.attention.length > 0 && <Attention list={v.attention} busy={busy} run={run} />}
      {notice && (
        <div role={notice.ok ? 'status' : 'alert'} className={`rounded-card px-4 py-3 text-sm ${notice.ok ? 'bg-ok/15 text-ok' : 'bg-danger/15 text-danger'}`}>
          {notice.lines.map((l) => (
            <p key={l}>{l}</p>
          ))}
        </div>
      )}
      <div role="tablist" className="flex flex-wrap gap-2" aria-label="أقسام صفحة المباريات">
        {TABS.map(([t, label]) => (
          <button key={t} type="button" role="tab" aria-selected={tab === t} onClick={() => setTab(t)} className={`rounded-full px-4 py-2 text-sm font-medium ${tab === t ? 'bg-accent text-accent-ink' : 'bg-surface-2 hover:bg-line'}`}>
            {label}
            {t === 'names' && v.missing.team.length + v.missing.competition.length > 0 && <span className={`ms-1.5 rounded-full px-1.5 text-xs ${tab === t ? 'bg-accent-ink/20 text-accent-ink' : 'bg-warn/20 text-warn'}`}>{v.missing.team.length + v.missing.competition.length}</span>}
          </button>
        ))}
      </div>
      {tab === 'matches' && <DayPanel v={v} busy={busy} run={run} setDay={(d) => setDay(d === v.today ? null : d)} />}
      {tab === 'setup' && <Setup v={v} busy={busy} run={run} />}
      {tab === 'names' && <Names missing={v.missing} busy={busy} run={run} />}
    </section>
  );
}

// ------------------------------------------------------------------ the switch and the source
function Switch({ v, busy, run }: { v: DayView; busy: boolean; run: Run }) {
  const p = v.provider;
  const failing = p.lastErrorAt !== null && (p.lastOkAt === null || p.lastErrorAt > p.lastOkAt);
  return (
    <div className="space-y-3 rounded-card bg-surface p-4">
      <div className="flex flex-wrap items-center gap-3">
        <p className="flex-1 font-medium">{v.enabled ? 'الكارت ظاهر للمشتركين.' : 'الكارت مخفي عن المشتركين.'}</p>
        <button
          type="button"
          className={v.enabled ? small : primary}
          disabled={busy}
          onClick={() => run(() => adminApi.put('/api/admin/settings', { changes: { 'matches.enabled': !v.enabled } }), v.enabled ? 'أُخفي الكارت.' : 'ظهر الكارت للمشتركين.')}
        >
          {v.enabled ? 'إخفاء الكارت' : 'إظهار الكارت'}
        </button>
      </div>
      <div className="space-y-1 border-t border-line pt-3 text-sm" aria-label="حالة المصدر">
        {!p.configured ? (
          <p className="text-muted">لا يوجد مفتاح football-data.org في ملف <span dir="ltr">.env</span>، فلا جلب تلقائي: تظهر المباريات اليدوية وحدها.</p>
        ) : (
          <>
            {p.competitions === 0 && <p className="text-warn">لا بطولة مفعّلة من football-data.org، فلا يُطلب شيء.</p>}
            <p className="text-muted">
              آخر جلب ناجح: {p.lastOkAt ? yemenWhen(p.lastOkAt) : 'لم ينجح جلب بعد'}. طلبات اليوم: {p.requestsToday}.
            </p>
            {p.last && <p className={p.last.skipped || p.last.saved + p.last.kept === 0 ? 'text-warn' : 'text-muted'}>في آخر جلب: {fetchedText(p.last)}.</p>}
            {p.last && p.last.notes.length > 0 && (
              <details className="text-muted">
                <summary className="cursor-pointer">ما لم يُفهم (لم يُحذف شيء بسببه)</summary>
                <ul dir="ltr" className="mt-1 space-y-1 text-start text-xs [overflow-wrap:anywhere]" aria-label="ما لم يُفهم">
                  {p.last.notes.map((n) => (
                    <li key={n}>{n}</li>
                  ))}
                </ul>
              </details>
            )}
            {failing && (
              <p className="text-danger">
                آخر محاولة فشلت ({yemenWhen(p.lastErrorAt as number)}): <span dir="ltr">{p.lastError}</span>. المشتركون يرون آخر ما جُلب.
              </p>
            )}
            <button
              type="button"
              className={small}
              disabled={busy}
              onClick={() =>
                run(
                  () => adminApi.post<{ configured: boolean; result: RunResult | null }>('/api/admin/matches/refresh'),
                  (r) => {
                    const res = (r as { result: RunResult | null }).result;
                    if (!res) return 'لا مفتاح للمصدر.';
                    if (!res.asked) return 'لا بطولة مفعّلة من المصدر، لم يُطلب شيء.';
                    if (!res.ok) throw new ApiError('INTERNAL', `تعذّر الجلب: ${res.error ?? ''}`);
                    return `${fetchedText(res)}.`;
                  },
                )
              }
            >
              تحديث الآن
            </button>
          </>
        )}
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ what needs the owner (ق-16)
function Attention({ list, busy, run }: { list: AdminMatch[]; busy: boolean; run: Run }) {
  return (
    <section aria-labelledby="attention" className="space-y-3 rounded-card border border-warn/40 bg-surface p-4">
      <h2 id="attention" className="font-bold text-warn">
        تحتاج نتيجة منك
      </h2>
      <p className="text-sm text-muted">مضت 3 ساعات على موعدها ولم ينهها المصدر، أو أعطى نتيجة غير نتيجتك. نتيجتك لا يغيّرها الجلب بعد ذلك.</p>
      <ul className="space-y-3" aria-label="مباريات تحتاج نتيجة منك">
        {list.map((m) => (
          <li key={m.id} aria-label={pairOf(m)} className="space-y-2 border-t border-line pt-3">
            <p className="text-sm">
              <span className="font-medium">{pairOf(m)}</span>{' '}
              <span className="text-muted">
                {m.competition} · {yemenWhen(m.kickoffAt)}
              </span>
            </p>
            {m.manual ? <p className="text-sm text-muted">مباراة يدوية تركتها «جارية»: اكتب نتيجتها من «تعديل» في يومها.</p> : <Result key={`${m.ownResult ? 'own' : 'none'}-${m.homeScore}-${m.awayScore}`} m={m} busy={busy} run={run} />}
          </li>
        ))}
      </ul>
    </section>
  );
}

const pairOf = (m: AdminMatch): string => `${nameOf(m.home, m.homeAr)} - ${nameOf(m.away, m.awayAr)}`;

/** The owner's result of a fetched match: to write, to change, or beside what the source says. */
function Result({ m, busy, run }: { m: AdminMatch; busy: boolean; run: Run }) {
  const own = m.ownResult ?? null;
  const [hs, setHs] = useState(own ? String(m.homeScore) : '');
  const [as, setAs] = useState(own ? String(m.awayScore) : '');
  const home = nameOf(m.home, m.homeAr);
  const away = nameOf(m.away, m.awayAr);
  const good = (x: string) => /^\d{1,2}$/.test(x.trim());
  const changed = !own || Number(hs) !== m.homeScore || Number(as) !== m.awayScore;
  const put = (h: number, a: number, done: string) => run(() => adminApi.put(`/api/admin/matches/${m.id}/result`, { home: h, away: a }), done);
  // each score beside its own team's name: "3 - 0" alone reads either way in Arabic
  const says = own && (own.homeScore !== null && own.awayScore !== null && own.status === 'finished' ? `${home} ${own.homeScore}، ${away} ${own.awayScore}` : `«${STATUS_LABEL[own.status]}»`);
  return (
    <div className="space-y-2 text-sm">
      {own && (
        <p className={own.differs ? 'text-warn' : 'text-muted'}>
          نتيجتك: {home} {m.homeScore}، {away} {m.awayScore} (مقفلة). المصدر يقول: {says}.
        </p>
      )}
      {own?.differs && (
        <div className="flex flex-wrap gap-2">
          <button type="button" className={small} disabled={busy} onClick={() => put(m.homeScore as number, m.awayScore as number, 'بقيت نتيجتك.')}>
            أبقِ نتيجتي
          </button>
          <button type="button" className={small} disabled={busy} onClick={() => run(() => adminApi.del(`/api/admin/matches/${m.id}/result`), 'أُخذ ما يقوله المصدر.')}>
            خذ ما يقوله المصدر
          </button>
        </div>
      )}
      <form
        className="flex flex-wrap items-end gap-2"
        aria-label={`نتيجة ${pairOf(m)}`}
        onSubmit={(e) => {
          e.preventDefault();
          if (good(hs) && good(as) && changed) put(Number(hs), Number(as), `حُفظت نتيجتك: ${home} ${Number(hs)}، ${away} ${Number(as)}. لن يغيّرها الجلب.`);
        }}
      >
        <label className="flex items-center gap-1.5">
          {home}
          <input aria-label={`أهداف ${home}`} inputMode="numeric" dir="ltr" maxLength={2} value={hs} onChange={(e) => setHs(e.target.value)} className={`${input} h-9 w-14 text-center`} />
        </label>
        <label className="flex items-center gap-1.5">
          {away}
          <input aria-label={`أهداف ${away}`} inputMode="numeric" dir="ltr" maxLength={2} value={as} onChange={(e) => setAs(e.target.value)} className={`${input} h-9 w-14 text-center`} />
        </label>
        <button type="submit" className={good(hs) && good(as) && changed ? primary : small} disabled={busy || !good(hs) || !good(as) || !changed}>
          {own ? 'عدّل نتيجتي' : 'احفظ النتيجة'}
        </button>
        {own && !own.differs && (
          <button type="button" className={small} disabled={busy} onClick={() => run(() => adminApi.del(`/api/admin/matches/${m.id}/result`), 'أُلغيت نتيجتك، وعادت المباراة كما يقول المصدر.')}>
            ألغِ نتيجتي
          </button>
        )}
      </form>
    </div>
  );
}

// ------------------------------------------------------------------ a day's matches
function DayPanel({ v, busy, run, setDay }: { v: DayView; busy: boolean; run: Run; setDay: (d: string) => void }) {
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className={small} onClick={() => setDay(shiftDay(v.day, -1))}>
          اليوم السابق
        </button>
        <input type="date" aria-label="اليوم" dir="ltr" value={v.day} onChange={(e) => e.target.value && setDay(e.target.value)} className={input} />
        <button type="button" className={small} onClick={() => setDay(shiftDay(v.day, 1))}>
          اليوم التالي
        </button>
        {v.day !== v.today && (
          <button type="button" className={small} onClick={() => setDay(v.today)}>
            اليوم
          </button>
        )}
        <h2 className="font-bold">
          {dayLabel(v.day)}
          {v.day === v.today ? ' (اليوم)' : ''}
        </h2>
      </div>
      {v.matches.length === 0 ? (
        <p className="rounded-card bg-surface p-4 text-muted">لا مباريات في هذا اليوم.</p>
      ) : (
        <ul className="space-y-2" aria-label="مباريات اليوم">
          {v.matches.map((m) => (
            <MatchRow key={m.id} m={m} v={v} busy={busy} run={run} />
          ))}
        </ul>
      )}
      <ManualForm key={`new-${v.day}-${v.matches.length}`} v={v} busy={busy} onSave={(body, done) => run(() => adminApi.post('/api/admin/matches', body), done)} />
    </div>
  );
}

const nameOf = (source: string, ar: string | null) => (ar ? ar : source.trim() ? source : 'لم يُحدَّد');

function MatchRow({ m, v, busy, run }: { m: AdminMatch; v: DayView; busy: boolean; run: Run }) {
  const [editing, setEditing] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [naming, setNaming] = useState(false);
  const label = `${nameOf(m.home, m.homeAr)} - ${nameOf(m.away, m.awayAr)}`;
  // a team written in Arabic already (a manual match) or not known yet has nothing to translate
  const teams = ([[m.home, m.homeAr, m.homeArFrom], [m.away, m.awayAr, m.awayArFrom]] as const).filter(([source]) => translatable(source));
  const untranslated = teams.filter(([, ar]) => ar === null).length;
  const ruleName = v.channels.find((c) => c.id === m.ruleChannelId)?.name;
  const put = (body: Record<string, unknown>, done?: string) => run(() => adminApi.put(`/api/admin/matches/${m.id}`, body), done);
  const score = m.homeScore !== null && m.awayScore !== null && (m.shownStatus === 'live' || m.shownStatus === 'finished') ? `${m.awayScore} - ${m.homeScore}` : null; // right to left: the home team's goals beside its name, as on the phones' card
  // written in the box above the tabs while it needs him; here otherwise
  const listed = v.attention?.some((x) => x.id === m.id) ?? false;
  return (
    <li className={`rounded-card bg-surface p-3 ${m.hidden || !m.competitionEnabled ? 'opacity-60' : ''}`} aria-label={label}>
      <div className="flex flex-wrap items-start gap-3">
        <span dir="ltr" className="w-12 shrink-0 pt-0.5 font-mono text-sm">
          {m.time}
        </span>
        <div className="min-w-0 flex-1 space-y-1">
          <p className="text-xs text-muted">
            {m.competition}
            {m.manual ? ' · يدوية' : ''}
            {!m.competitionEnabled ? ' · البطولة موقوفة' : ''}
            {m.hidden ? ' · مخفية' : ''}
          </p>
          <p className="font-medium [overflow-wrap:anywhere]">
            <Team source={m.home} ar={m.homeAr} onTranslate={() => setNaming(true)} /> {score ? <span dir="ltr" className="mx-1 font-mono">{score}</span> : <span className="mx-1 text-faint">-</span>}{' '}
            <Team source={m.away} ar={m.awayAr} onTranslate={() => setNaming(true)} />
          </p>
        </div>
        <span className={`rounded-full px-3 py-1 text-xs ${STATUS_TONE[m.shownStatus]}`}>{SHOWN_LABEL[m.shownStatus]}</span>
      </div>
      {!m.manual && !listed && (m.shownStatus === 'awaiting' || m.ownResult) && (
        <div className="mt-2">
          {/* opened anew when his result or the source's changes */}
          <Result key={`${m.ownResult ? 'own' : 'none'}-${m.homeScore}-${m.awayScore}`} m={m} busy={busy} run={run} />
        </div>
      )}
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <select
          aria-label={`القناة: ${label}`}
          className={`${input} h-9 text-sm`}
          disabled={busy}
          value={m.channelOverrideId === null ? '' : String(m.channelOverrideId)}
          onChange={(e) => put({ channelOverrideId: e.target.value === '' ? null : Number(e.target.value) }, 'حُفظت القناة.')}
        >
          <option value="">حسب القاعدة{ruleName ? `: ${ruleName}` : ' (لا قناة)'}</option>
          <option value="0">بلا قناة</option>
          {v.channels.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
              {c.visible ? '' : ' (مخفية)'}
            </option>
          ))}
        </select>
        <button type="button" className={small} disabled={busy} onClick={() => put({ hidden: !m.hidden })}>
          {m.hidden ? 'إظهار' : 'إخفاء'}
        </button>
        {teams.length > 0 && (
          <button type="button" className={untranslated ? `${small} text-warn` : small} aria-expanded={naming} aria-label={`الأسماء العربية: ${label}`} onClick={() => setNaming((x) => !x)}>
            الأسماء العربية
            {untranslated > 0 && ` (${untranslated} بلا ترجمة)`}
          </button>
        )}
        {/* T129.5: open the match for predictions */}
        <MatchPredictButton matchId={m.id} />
        {m.manual && (
          <>
            <button type="button" className={small} disabled={busy} aria-expanded={editing} onClick={() => setEditing((x) => !x)}>
              تعديل
            </button>
            {confirm ? (
              <>
                <button type="button" className={danger} disabled={busy} onClick={() => run(() => adminApi.del(`/api/admin/matches/${m.id}`), 'حُذفت المباراة.')}>
                  تأكيد الحذف
                </button>
                <button type="button" className={small} onClick={() => setConfirm(false)}>
                  تراجع
                </button>
              </>
            ) : (
              <button type="button" className={small} disabled={busy} aria-label={`حذف: ${label}`} onClick={() => setConfirm(true)}>
                حذف
              </button>
            )}
          </>
        )}
      </div>
      {naming && teams.length > 0 && (
        <div className="mt-3 space-y-2 border-t border-line pt-3" role="group" aria-label={`الأسماء العربية لفريقَي المباراة: ${label}`}>
          <p className="text-xs text-faint">الاسم الذي تحفظه هنا يظهر للمشتركين في كل مباريات الفريق، المحفوظة والقادمة.</p>
          {teams.map(([source, ar, from]) => (
            <TeamName key={source} source={source} ar={ar} from={from} busy={busy} run={run} />
          ))}
        </div>
      )}
      {editing && (
        <ManualForm
          m={m}
          v={v}
          busy={busy}
          onCancel={() => setEditing(false)}
          onSave={(body, done) => {
            setEditing(false);
            if (Object.keys(body).length) put(body, done);
          }}
        />
      )}
    </li>
  );
}

const ARABIC = /[\u0600-\u06FF]/;
/** A source name that an Arabic name can be given to: not empty, not Arabic already. */
export const translatable = (source: string): boolean => source.trim() !== '' && !ARABIC.test(source);

function Team({ source, ar, onTranslate }: { source: string; ar: string | null; onTranslate: () => void }) {
  if (ar) return <span>{ar}</span>;
  if (!source.trim()) return <span className="text-muted">لم يُحدَّد</span>;
  return (
    <span>
      <span dir={translatable(source) ? 'ltr' : undefined}>{source}</span>
      {translatable(source) && (
        <button type="button" className="ms-1.5 rounded-full bg-warn/15 px-2 py-0.5 text-xs font-normal text-warn hover:bg-warn/25" aria-label={`ترجمة ${source}`} title="بلا اسم عربي: يظهر للمشتركين كما هو" onClick={onTranslate}>
          ترجمة
        </button>
      )}
    </span>
  );
}

const ORIGIN_NOTE: Record<NameOrigin, string> = { builtin: 'من القاموس المدمج', admin: 'من أسمائك' };

/** One team's Arabic name, to write or change (PUT /api/admin/name-map: for every match of the team). */
function TeamName({ source, ar, from, busy, run }: { source: string; ar: string | null; from: NameOrigin | null; busy: boolean; run: Run }) {
  const [value, setValue] = useState(ar ?? '');
  const next = value.trim();
  const changed = next !== '' && next !== (ar ?? '');
  return (
    <form
      className="flex flex-wrap items-center gap-2 text-sm"
      aria-label={`الاسم العربي لـ ${source}`}
      onSubmit={(e) => {
        e.preventDefault();
        if (changed) run(() => adminApi.put('/api/admin/name-map', { kind: 'team', source, nameAr: next }), `حُفظ: «${next}» في كل مباريات ${source}.`);
      }}
    >
      <span dir="ltr" className="min-w-0 flex-1 text-start [overflow-wrap:anywhere]">
        {source}
      </span>
      <span className={`text-xs ${from ? 'text-muted' : 'text-warn'}`}>{from ? ORIGIN_NOTE[from] : 'بلا اسم عربي'}</span>
      <input aria-label={`الاسم العربي لـ ${source}`} value={value} onChange={(e) => setValue(e.target.value)} placeholder="الاسم بالعربية" maxLength={100} className={`${input} h-9 w-44 text-sm`} />
      <button type="submit" className={changed ? primary : small} disabled={busy || !changed}>
        حفظ
      </button>
    </form>
  );
}

function ManualForm({ m, v, busy, onSave, onCancel }: { m?: AdminMatch; v: DayView; busy: boolean; onSave: (body: Record<string, unknown>, done: string) => void; onCancel?: () => void }) {
  const firstManual = v.competitions.find((c) => c.provider === 'manual') ?? v.competitions[0];
  const [competitionId, setCompetitionId] = useState(String(m?.competitionId ?? firstManual?.id ?? ''));
  const [home, setHome] = useState(m?.home ?? '');
  const [away, setAway] = useState(m?.away ?? '');
  const [day, setDay] = useState(m?.day ?? v.day);
  const [time, setTime] = useState(m?.time ?? '');
  const [status, setStatus] = useState<Status>(m?.status ?? 'scheduled');
  const [hs, setHs] = useState(m?.homeScore === null || m?.homeScore === undefined ? '' : String(m.homeScore));
  const [as, setAs] = useState(m?.awayScore === null || m?.awayScore === undefined ? '' : String(m.awayScore));
  const ready = competitionId !== '' && home.trim() !== '' && away.trim() !== '' && /^\d{4}-\d{2}-\d{2}$/.test(day) && /^\d{2}:\d{2}$/.test(time);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!ready) return;
    const num = (s: string) => (s.trim() === '' ? null : Number(s));
    const body: Record<string, unknown> = { competitionId: Number(competitionId), home: home.trim(), away: away.trim(), day, time, status, homeScore: num(hs), awayScore: num(as) };
    if (!m) return onSave(body, 'أُضيفت المباراة.');
    const before: Record<string, unknown> = { competitionId: m.competitionId, home: m.home, away: m.away, day: m.day, time: m.time, status: m.status, homeScore: m.homeScore, awayScore: m.awayScore };
    // only what changed: the server checks the rest as it is
    onSave(Object.fromEntries(Object.entries(body).filter(([k, x]) => x !== before[k])), 'حُفظ التعديل.');
  };

  return (
    <form className={m ? 'mt-3 space-y-3 border-t border-line pt-3' : 'space-y-3 rounded-card bg-surface p-4'} aria-label={m ? 'تعديل المباراة' : 'مباراة يدوية جديدة'} onSubmit={submit}>
      {!m && (
        <>
          <h2 className="font-bold">مباراة يدوية</h2>
          <p className="text-xs text-faint">لدوري روشن والبطولات العربية وكل ما لا يجلبه المصدر. «لم تبدأ» تظهر «جارية» من موعدها ساعتين ثم «انتهت»، إلا إن غيّرت الحالة بنفسك.</p>
        </>
      )}
      <div className="flex flex-wrap items-end gap-2">
        <select aria-label="البطولة" value={competitionId} onChange={(e) => setCompetitionId(e.target.value)} className={input}>
          {v.competitions.map((c) => (
            <option key={c.id} value={c.id}>
              {c.nameAr ?? c.name}
            </option>
          ))}
        </select>
        <input aria-label="صاحب الأرض" value={home} onChange={(e) => setHome(e.target.value)} placeholder="الهلال" maxLength={60} className={`${input} w-40`} />
        <input aria-label="الضيف" value={away} onChange={(e) => setAway(e.target.value)} placeholder="النصر" maxLength={60} className={`${input} w-40`} />
        <input type="date" aria-label="التاريخ (اليمن)" dir="ltr" value={day} onChange={(e) => setDay(e.target.value)} className={input} />
        <input type="time" aria-label="الوقت (اليمن)" dir="ltr" value={time} onChange={(e) => setTime(e.target.value)} className={input} />
      </div>
      <div className="flex flex-wrap items-end gap-2">
        <select aria-label="الحالة" value={status} onChange={(e) => setStatus(e.target.value as Status)} className={input}>
          {(Object.keys(STATUS_LABEL) as Status[]).map((s) => (
            <option key={s} value={s}>
              {STATUS_LABEL[s]}
            </option>
          ))}
        </select>
        <input aria-label="أهداف صاحب الأرض" type="number" min={0} max={99} dir="ltr" value={hs} onChange={(e) => setHs(e.target.value)} placeholder="-" className={`${input} w-20`} />
        <input aria-label="أهداف الضيف" type="number" min={0} max={99} dir="ltr" value={as} onChange={(e) => setAs(e.target.value)} placeholder="-" className={`${input} w-20`} />
        <button type="submit" className={primary} disabled={busy || !ready}>
          {m ? 'حفظ' : 'إضافة'}
        </button>
        {onCancel && (
          <button type="button" className={small} onClick={onCancel}>
            إلغاء
          </button>
        )}
      </div>
    </form>
  );
}

// ------------------------------------------------------------------ competitions and rules
function Setup({ v, busy, run }: { v: DayView; busy: boolean; run: Run }) {
  const comps = useQuery({ queryKey: [...KEY, 'competitions'], queryFn: () => adminApi.get<{ items: Competition[]; available: { code: string; name: string; nameAr: string }[] }>('/api/admin/competitions') });
  const rules = useQuery({ queryKey: [...KEY, 'rules'], queryFn: () => adminApi.get<{ items: Rule[] }>('/api/admin/match-rules') });
  const [code, setCode] = useState('');
  const [manualName, setManualName] = useState('');
  if (comps.isPending || rules.isPending) return <Spinner />;
  if (comps.isError) return <ErrorState error={comps.error} onRetry={() => void comps.refetch()} />;
  if (rules.isError) return <ErrorState error={rules.error} onRetry={() => void rules.refetch()} />;
  const items = comps.data.items;
  const available = comps.data.available;

  return (
    <div className="space-y-6">
      <Box title="البطولات" note="بالترتيب الذي تظهر به مباريات الساعة نفسها في الكارت. البطولة الموقوفة لا تظهر ولا تُجلب.">
        <ul className="space-y-2" aria-label="البطولات">
          {items.map((c, i) => (
            <CompetitionRow key={c.id} c={c} busy={busy} run={run} first={i === 0} last={i === items.length - 1} ids={items.map((x) => x.id)} rules={rules.data.items.filter((r) => r.competitionId === c.id)} channels={v.channels} />
          ))}
        </ul>
        <div className="flex flex-wrap items-center gap-2 border-t border-line pt-3">
          {available.length > 0 && (
            <>
              <select aria-label="بطولة من football-data.org" value={code} onChange={(e) => setCode(e.target.value)} className={input}>
                <option value="">بطولة أخرى من football-data.org…</option>
                {available.map((a) => (
                  <option key={a.code} value={a.code}>
                    {a.nameAr} ({a.name})
                  </option>
                ))}
              </select>
              <button type="button" className={small} disabled={busy || !code} onClick={() => (run(() => adminApi.post('/api/admin/competitions', { provider: 'football-data', providerCode: code }), 'أُضيفت البطولة.'), setCode(''))}>
                إضافة
              </button>
            </>
          )}
          <input aria-label="اسم بطولة يدوية" value={manualName} onChange={(e) => setManualName(e.target.value)} placeholder="بطولة يدوية: كأس الملك…" maxLength={100} className={`${input} min-w-0 flex-1`} />
          <button
            type="button"
            className={small}
            disabled={busy || !manualName.trim()}
            onClick={() => (run(() => adminApi.post('/api/admin/competitions', { provider: 'manual', name: manualName.trim() }), 'أُضيفت البطولة.'), setManualName(''))}
          >
            إضافة يدوية
          </button>
        </div>
      </Box>
    </div>
  );
}

function Box({ title, note, children }: { title: string; note?: string; children: ReactNode }) {
  return (
    <section className="space-y-3 rounded-card bg-surface p-4" aria-label={title}>
      <h2 className="font-bold">{title}</h2>
      {note && <p className="text-sm text-muted">{note}</p>}
      {children}
    </section>
  );
}

function CompetitionRow({ c, busy, run, first, last, ids, rules, channels }: { c: Competition; busy: boolean; run: Run; first: boolean; last: boolean; ids: number[]; rules: Rule[]; channels: DayView['channels'] }) {
  const [confirm, setConfirm] = useState(false);
  const [channelId, setChannelId] = useState('');
  const name = c.nameAr ?? c.name;
  const chName = (id: number) => channels.find((x) => x.id === id)?.name ?? `قناة ${id}`;
  const used = new Set(rules.map((r) => r.channelId));
  return (
    <li className={`rounded-card border border-line p-3 ${c.enabled ? '' : 'opacity-60'}`} aria-label={name}>
      <div className="flex flex-wrap items-center gap-2">
        <div className="min-w-0 flex-1">
          <p className="font-medium">{name}</p>
          <p className="text-xs text-muted">
            {c.provider === 'manual' ? 'يدوية' : `football-data.org · ${c.providerCode}`}
            {c.nameAr && c.provider !== 'manual' ? ` · ${c.name}` : ''}
            {!c.nameAr && c.provider !== 'manual' ? ' · بلا اسم عربي' : ''}
          </p>
        </div>
        <button type="button" className={small} disabled={busy || first} aria-label={`تقديم: ${name}`} onClick={() => run(() => adminApi.put('/api/admin/competitions/order', { ids: moveId(ids, c.id, -1) }))}>
          ↑
        </button>
        <button type="button" className={small} disabled={busy || last} aria-label={`تأخير: ${name}`} onClick={() => run(() => adminApi.put('/api/admin/competitions/order', { ids: moveId(ids, c.id, 1) }))}>
          ↓
        </button>
        <button type="button" className={small} disabled={busy} onClick={() => run(() => adminApi.put(`/api/admin/competitions/${c.id}`, { enabled: !c.enabled }))}>
          {c.enabled ? 'إيقاف' : 'تشغيل'}
        </button>
        {confirm ? (
          <>
            <button type="button" className={danger} disabled={busy} onClick={() => run(() => adminApi.del(`/api/admin/competitions/${c.id}`), 'حُذفت البطولة ومبارياتها وقواعدها.')}>
              تأكيد الحذف
            </button>
            <button type="button" className={small} onClick={() => setConfirm(false)}>
              تراجع
            </button>
          </>
        ) : (
          <button type="button" className={small} disabled={busy} aria-label={`حذف: ${name}`} onClick={() => setConfirm(true)}>
            حذف
          </button>
        )}
      </div>
      {confirm && <p className="mt-2 text-xs text-danger">تُحذف معها مبارياتها وقواعد قنواتها.</p>}
      <div className="mt-3 space-y-2 border-t border-line pt-2">
        <p className="text-xs text-muted">القنوات الناقلة (الأعلى أولوية أولاً؛ القناة المخفية تُتخطى إلى التالية):</p>
        {rules.length === 0 && <p className="text-sm text-faint">لا قاعدة: مبارياتها بلا قناة إلا ما تختاره لكل مباراة.</p>}
        <ul className="space-y-1">
          {rules.map((r) => (
            <RuleRow key={r.id} r={r} label={`${name} ← ${chName(r.channelId)}`} channel={chName(r.channelId)} busy={busy} run={run} />
          ))}
        </ul>
        <div className="flex flex-wrap items-center gap-2">
          <select aria-label={`قناة ناقلة لـ ${name}`} value={channelId} onChange={(e) => setChannelId(e.target.value)} className={`${input} h-9 text-sm`}>
            <option value="">أضف قناة ناقلة…</option>
            {channels
              .filter((ch) => !used.has(ch.id))
              .map((ch) => (
                <option key={ch.id} value={ch.id}>
                  {ch.name}
                  {ch.visible ? '' : ' (مخفية)'}
                </option>
              ))}
          </select>
          <button
            type="button"
            className={small}
            disabled={busy || !channelId}
            onClick={() => (run(() => adminApi.post('/api/admin/match-rules', { competitionId: c.id, channelId: Number(channelId), priority: rules.length ? Math.min(...rules.map((x) => x.priority)) - 1 : 0 }), 'أُضيفت القاعدة.'), setChannelId(''))}
          >
            إضافة
          </button>
        </div>
      </div>
    </li>
  );
}

function RuleRow({ r, label, channel, busy, run }: { r: Rule; label: string; channel: string; busy: boolean; run: Run }) {
  const [priority, setPriority] = useState(String(r.priority));
  const changed = priority.trim() !== '' && Number(priority) !== r.priority && Number.isInteger(Number(priority));
  return (
    <li className={`flex flex-wrap items-center gap-2 text-sm ${r.active ? '' : 'opacity-60'}`} aria-label={label}>
      <span className="min-w-0 flex-1">{channel}</span>
      <label className="flex items-center gap-1 text-xs text-muted">
        الأولوية
        <input aria-label={`الأولوية: ${label}`} type="number" min={-100} max={100} dir="ltr" value={priority} onChange={(e) => setPriority(e.target.value)} className={`${input} h-8 w-16 text-sm`} />
      </label>
      {changed && (
        <button type="button" className={small} disabled={busy} onClick={() => run(() => adminApi.put(`/api/admin/match-rules/${r.id}`, { priority: Number(priority) }), 'حُفظت الأولوية.')}>
          حفظ
        </button>
      )}
      <button type="button" className={small} disabled={busy} onClick={() => run(() => adminApi.put(`/api/admin/match-rules/${r.id}`, { active: !r.active }))}>
        {r.active ? 'إيقاف' : 'تشغيل'}
      </button>
      <button type="button" className={small} disabled={busy} aria-label={`حذف القاعدة: ${label}`} onClick={() => run(() => adminApi.del(`/api/admin/match-rules/${r.id}`), 'حُذفت القاعدة.')}>
        حذف
      </button>
    </li>
  );
}

// ------------------------------------------------------------------ the dictionary
const KIND_LABEL = { team: 'فريق', competition: 'بطولة' } as const;

function Names({ missing, busy, run }: { missing: DayView['missing']; busy: boolean; run: Run }) {
  const q = useQuery({ queryKey: [...KEY, 'names'], queryFn: () => adminApi.get<{ items: NameEntry[]; builtin: BuiltinEntry[] }>('/api/admin/name-map') });
  const [filter, setFilter] = useState('');
  const [kind, setKind] = useState<NameEntry['kind']>('team');
  const [source, setSource] = useState('');
  const [nameAr, setNameAr] = useState('');
  if (q.isPending) return <Spinner />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const f = filter.trim().toLowerCase();
  const shown = q.data.items.filter((i) => !f || i.source.toLowerCase().includes(f) || i.nameAr.includes(filter.trim()));
  const waiting: [NameEntry['kind'], string][] = [...missing.competition.map((s): [NameEntry['kind'], string] => ['competition', s]), ...missing.team.map((s): [NameEntry['kind'], string] => ['team', s])];

  return (
    <div className="space-y-6">
      <Box title={`أسماء بلا ترجمة (${waiting.length})`} note="أسماء من المصدر لا يعرفها القاموس المدمج ولم تعطها اسماً عربياً بعد، فتظهر للمشتركين كما هي. اكتب الاسم مرة واحدة فيظهر به في كل مباريات الفريق. الحروف الكبيرة والصغيرة سواء.">
        {waiting.length === 0 ? (
          <p className="text-sm text-muted">كل الأسماء لها اسم عربي.</p>
        ) : (
          <ul className="space-y-2" aria-label="أسماء بلا ترجمة">
            {waiting.map(([k, s]) => (
              <Missing key={`${k}:${s}`} kind={k} source={s} busy={busy} run={run} />
            ))}
          </ul>
        )}
      </Box>
      <Box title={`أسماؤك (${q.data.items.length})`} note="ما أضفته أو عدّلته أنت. اسمك يسبق القاموس المدمج دائماً، وحذفه يعيد الاسم المدمج إن وُجد.">
        <form
          className="flex flex-wrap items-center gap-2"
          aria-label="اسم جديد"
          onSubmit={(e) => {
            e.preventDefault();
            if (!source.trim() || !nameAr.trim()) return;
            run(() => adminApi.post('/api/admin/name-map', { kind, source: source.trim(), nameAr: nameAr.trim() }), 'أُضيف الاسم.');
            setSource('');
            setNameAr('');
          }}
        >
          <select aria-label="النوع" value={kind} onChange={(e) => setKind(e.target.value as NameEntry['kind'])} className={input}>
            <option value="team">فريق</option>
            <option value="competition">بطولة</option>
          </select>
          <input aria-label="الاسم في المصدر" dir="ltr" value={source} onChange={(e) => setSource(e.target.value)} placeholder="Real Madrid" maxLength={100} className={`${input} w-44`} />
          <input aria-label="الاسم العربي" value={nameAr} onChange={(e) => setNameAr(e.target.value)} placeholder="ريال مدريد" maxLength={100} className={`${input} w-44`} />
          <button type="submit" className={small} disabled={busy || !source.trim() || !nameAr.trim()}>
            إضافة
          </button>
        </form>
        <input aria-label="بحث في أسمائك" value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="بحث…" className={`${input} w-full`} />
        <ul className="space-y-1" aria-label="أسماؤك">
          {shown.map((n) => (
            <NameRow key={n.id} n={n} busy={busy} run={run} />
          ))}
        </ul>
      </Box>
      <Builtin entries={q.data.builtin} busy={busy} run={run} />
    </div>
  );
}

/** Shown of a search of the built-in dictionary before "narrow the search". */
export const BUILTIN_SHOWN = 30;

/** The built-in dictionary's entries a search finds: by the English spelling (case ignored) or by
 *  the Arabic name, the one shown or the built-in one under it. Nothing for less than two letters. */
export function searchBuiltin(entries: readonly BuiltinEntry[], query: string): BuiltinEntry[] {
  const q = query.trim();
  if (q.length < 2) return [];
  const lower = q.toLowerCase();
  return entries.filter((e) => e.source.toLowerCase().includes(lower) || e.nameAr.includes(q) || (e.original ?? '').includes(q));
}

function Builtin({ entries, busy, run }: { entries: BuiltinEntry[]; busy: boolean; run: Run }) {
  const [query, setQuery] = useState('');
  const teams = entries.filter((e) => e.kind === 'team').length;
  const found = searchBuiltin(entries, query);
  return (
    <Box
      title="القاموس المدمج"
      note={`يأتي مع البوابة: ${count(teams)} من الأندية والمنتخبات و${count(entries.length - teams)} من البطولات تظهر بالعربية تلقائياً، بلا إنترنت وبلا إعداد. ابحث عن اسم لتراه أو تغيّره؛ ما تغيّره يُحفظ في «أسماؤك».`}
    >
      <input aria-label="بحث في القاموس المدمج" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Liverpool أو ليفربول…" className={`${input} w-full`} />
      {query.trim().length >= 2 && found.length === 0 && <p className="text-sm text-muted">ليس في القاموس المدمج. إن ظهر في مباراة فسمِّه من «أسماء بلا ترجمة» أو من صف المباراة.</p>}
      {found.length > 0 && (
        <ul className="space-y-1" aria-label="القاموس المدمج">
          {found.slice(0, BUILTIN_SHOWN).map((e) => (
            <BuiltinRow key={`${e.kind}:${e.source}:${e.nameAr}`} e={e} busy={busy} run={run} />
          ))}
        </ul>
      )}
      {found.length > BUILTIN_SHOWN && <p className="text-xs text-faint">و{count(found.length - BUILTIN_SHOWN)} غيرها: ضيّق البحث.</p>}
    </Box>
  );
}

function BuiltinRow({ e, busy, run }: { e: BuiltinEntry; busy: boolean; run: Run }) {
  const [ar, setAr] = useState(e.nameAr);
  const next = ar.trim();
  const changed = next !== '' && next !== e.nameAr;
  return (
    <li className="flex flex-wrap items-center gap-2 border-b border-line py-1.5 text-sm" aria-label={e.source}>
      <span className="w-12 text-xs text-muted">{KIND_LABEL[e.kind]}</span>
      <span dir="ltr" className="min-w-0 flex-1 text-start">
        {e.source}
      </span>
      {e.original !== null && <span className="text-xs text-muted">عدّلته (الأصل: {e.original})</span>}
      <input aria-label={`الاسم العربي لـ ${e.source}`} value={ar} onChange={(ev) => setAr(ev.target.value)} maxLength={100} className={`${input} h-8 w-44 text-sm`} />
      {changed && (
        <button type="button" className={small} disabled={busy} onClick={() => run(() => adminApi.put('/api/admin/name-map', { kind: e.kind, source: e.source, nameAr: next }), `حُفظ: «${next}».`)}>
          حفظ
        </button>
      )}
    </li>
  );
}

function Missing({ kind, source, busy, run }: { kind: NameEntry['kind']; source: string; busy: boolean; run: Run }) {
  const [ar, setAr] = useState('');
  return (
    <li className="flex flex-wrap items-center gap-2" aria-label={source}>
      <span className="w-12 text-xs text-muted">{KIND_LABEL[kind]}</span>
      <span dir="ltr" className="min-w-0 flex-1 text-start">
        {source}
      </span>
      <input aria-label={`الاسم العربي لـ ${source}`} value={ar} onChange={(e) => setAr(e.target.value)} maxLength={100} className={`${input} h-9 w-44 text-sm`} />
      <button type="button" className={small} disabled={busy || !ar.trim()} onClick={() => run(() => adminApi.post('/api/admin/name-map', { kind, source, nameAr: ar.trim() }), `أُضيف: ${ar.trim()}`)}>
        حفظ
      </button>
    </li>
  );
}

function NameRow({ n, busy, run }: { n: NameEntry; busy: boolean; run: Run }) {
  const [ar, setAr] = useState(n.nameAr);
  const changed = ar.trim() !== '' && ar.trim() !== n.nameAr;
  return (
    <li className="flex flex-wrap items-center gap-2 border-b border-line py-1.5 text-sm" aria-label={n.source}>
      <span className="w-12 text-xs text-muted">{KIND_LABEL[n.kind]}</span>
      <span dir="ltr" className="min-w-0 flex-1 text-start">
        {n.source}
      </span>
      <input aria-label={`الاسم العربي لـ ${n.source}`} value={ar} onChange={(e) => setAr(e.target.value)} maxLength={100} className={`${input} h-8 w-44 text-sm`} />
      {changed && (
        <button type="button" className={small} disabled={busy} onClick={() => run(() => adminApi.put(`/api/admin/name-map/${n.id}`, { nameAr: ar.trim() }), 'حُفظ الاسم.')}>
          حفظ
        </button>
      )}
      <button type="button" className={small} disabled={busy} aria-label={`حذف: ${n.source}`} onClick={() => run(() => adminApi.del(`/api/admin/name-map/${n.id}`), 'حُذف الاسم.')}>
        حذف
      </button>
    </li>
  );
}

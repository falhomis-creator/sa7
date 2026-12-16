// T129.2 — "الكروت المجانية" in /admin (FR-1612; contract 6.11; decision ق-11).
//
// The owner's page for the network cards the portal gives away:
//   نظرة عامة        what is free, held for matches, given today and in all; each pool's stock
//   الفئات والرفع    the pools (name, order, archive), a .txt file of cards looked at first and then
//                    saved into a pool, and the uploads with a way to take a wrong one back
//   طرق التوزيع      each way of giving cards out, its switch, its pool and its settings: the lucky
//                    hour (T129.3), the hidden treasure (T129.4), the match prediction's switch (T129.5)
//   التوقعات         T129.5: the matches opened for predictions (CardRounds.tsx)
//   القرعة           T141.2: the raffles, once or daily, and their rounds (CardRaffles.tsx)
//   الإعدادات        the day's cap, and one card per person: on or off, the days, and whether a
//                    person is the device or the address, or the device alone
//   سجل الفائزين     who got which card, how, when and from which address; and "where is this card"
// The one switch of the whole system is above the tabs.
//
// The lucky hour gives cards since T129.3, the hidden treasure since T129.4, the match prediction
// since T129.5.
// A card's number is shown left to right, never sent in an address, and the tab is in the address
// so a reload keeps it.

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useId, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import { useSearchParams } from 'react-router';
import { ErrorState, Spinner } from '../app/states';
import { ApiError } from '../lib/api';
import { count, counted, type CountForms } from '../lib/format';
import { clock12, whenText } from '../lib/cardTime';
import { adminApi } from './api';
import { RaffleCard, raffleRule, RaffleTab, type RaffleSummary } from './CardRaffles';
import { PredictCard, PredictionsTab, predictRule, type PredictAdmin } from './CardRounds';
import { CARD, CARDS, CARDS_OBJ, chip, Code, CopyCode, DEVICE, INPUT, KEY, MAIN, OVERVIEW_KEY, Problem, said, SOFT } from './cardsUi';

// ---- what the backend answers (contract 6.11) ----
export interface Pool {
  id: number;
  name: string;
  sortOrder: number;
  archived: boolean;
  available: number;
  reserved: number;
  won: number;
  createdAt: number;
}
export type RepeatBy = 'either' | 'device';
export interface CardSettings {
  enabled: boolean;
  dailyCap: number;
  repeatBlock: boolean;
  repeatDays: number;
  repeatBy: RepeatBy;
}
export interface LuckySettings {
  enabled: boolean;
  start: string;
  count: number;
  minutes: number;
  poolId: number | null;
}
export type LuckyProblem = 'system_off' | 'off' | 'no_pool' | 'pool_gone' | 'pool_archived';
export interface LuckyAdmin {
  settings: LuckySettings;
  pool: { id: number; name: string; available: number; archived: boolean } | null;
  problem: LuckyProblem | null;
  /** The hour as a phone sees it (contract 3.12), with nobody's card. */
  state: { status: 'hidden'; now: string } | { status: 'waiting' | 'open' | 'ended'; now: string; startAt: string; endAt: string; given: number; remaining: number; count: number; endedBy: 'sold_out' | 'daily_cap' | null; previous: { startAt: string; given: number } | null };
  window: { startAt: string; endAt: string; open: boolean };
}
export interface TreasureSettings {
  enabled: boolean;
  /** «مدة المشاهدة» (T130, ق-11.62). */
  seconds: number;
  chance: number;
  daily: number;
  poolId: number | null;
  /** T130: downloaders left out (ق-11.66), and the owner's two texts (ق-11.70). */
  dlBlock: boolean;
  dlGb: number;
  dlHours: number;
  note: string;
  dlNote: string;
}
export interface TreasureAdmin {
  settings: TreasureSettings;
  pool: { id: number; name: string; available: number; archived: boolean } | null;
  problem: LuckyProblem | null;
  givenToday: number;
  stopped: 'stock' | 'daily_cap' | 'share' | null;
  /** T130 (ق-11.77): left out now for downloading. */
  excluded: { devices: number; addresses: number };
}
export interface Overview {
  today: string;
  totals: { available: number; reserved: number; wonToday: number; wonTotal: number };
  pools: Pool[];
  settings: CardSettings;
  lucky: LuckyAdmin;
  treasure: TreasureAdmin;
  /** T129.5 */
  predict: PredictAdmin;
  /** T141.2 */
  raffle: RaffleSummary;
}
export interface Batch {
  id: number;
  pool: { id: number; name: string } | null;
  roundId: number | null;
  /** T141: the raffle's round the cards were pasted for. */
  raffleRoundId?: number | null;
  label: string | null;
  fileName: string | null;
  lines: number;
  added: number;
  duplicates: number;
  invalid: number;
  createdAt: number;
  createdBy: string | null;
  available: number;
  reserved: number;
  won: number;
  removed: number;
}
export interface UploadResult {
  committed: boolean;
  lines: number;
  fresh: number;
  duplicates: { inFile: number; existing: number; samples: string[] };
  invalid: { count: number; samples: { line: number; text: string }[] };
  batch: Batch | null;
}
export type Method = 'lucky' | 'treasure' | 'prediction' | 'raffle';
export interface WinRow {
  id: number;
  code: string;
  pool: { id: number; name: string } | null;
  method: Method;
  roundId: number | null;
  /** T129.5: the match of a prediction's card, «الهلال × النصر». */
  match: string | null;
  /** T141: the raffle of a raffle's card, by the name the owner gave it. */
  raffle?: string | null;
  ip: string;
  device: string;
  deviceTag: string | null;
  wonAt: number;
}
export interface WinsData {
  items: WinRow[];
  total: number;
  offset: number;
  limit: number;
}
export interface CardInfo {
  code: string;
  status: 'available' | 'reserved' | 'won';
  pool: { id: number; name: string } | null;
  roundId: number | null;
  /** T129.5: the match it is held or was pasted for. */
  match: string | null;
  /** T141: the raffle it is held or was pasted for. */
  raffle?: string | null;
  batch: { id: number; label: string | null; fileName: string | null; createdAt: number };
  win: WinRow | null;
}

// ---- words ----
/** After «من» («من سطرين»، «من 5 أسطر»). */
const LINES_GEN: CountForms = { none: 'لا أسطر', one: 'سطر واحد', two: 'سطرين', few: 'أسطر', many: 'سطراً', unit: 'سطر' };
export const METHOD: Record<Method, string> = { lucky: 'ساعة الحظ', treasure: 'هدية المشاهدة', prediction: 'توقّع المباراة', raffle: 'القرعة' };
const STATUS: Record<CardInfo['status'], string> = { available: 'متاح، لم يُصرف', reserved: 'محجوز لمباراة', won: 'مصروف' };
/** A card that is no pool's: a match's own, or a raffle's own (T141). */
const ownOf = (c: { raffle?: string | null }): string => (c.raffle != null ? 'خاص بقرعة' : 'خاص بمباراة');
export const TABS = [
  { value: 'overview', label: 'نظرة عامة' },
  { value: 'pools', label: 'الفئات والرفع' },
  { value: 'methods', label: 'طرق التوزيع' },
  { value: 'predictions', label: 'التوقعات' },
  { value: 'raffle', label: 'القرعة' },
  { value: 'settings', label: 'الإعدادات' },
  { value: 'wins', label: 'سجل الفائزين' },
] as const;
type Tab = (typeof TABS)[number]['value'];
/** What one upload may hold (the backend's limits, said before the file is sent). */
export const FILE_MAX_CARDS = 20_000;
/** A file is not even read past this: a cards file of the largest upload is far below it, in any encoding. */
export const FILE_READ_MAX = 8 * 1024 * 1024;
/** The whole request as it leaves the browser: nginx takes 1 MB (client_max_body_size 1m); a little room kept. */
export const BODY_MAX_BYTES = 1_040_000;
export const WINS_PAGE = 50;
const TOO_LARGE = `الملف أكبر مما يُرفع مرة واحدة: حتى ${count(FILE_MAX_CARDS)} كرت ونحو 1 ميجابايت. قسّمه إلى ملفين.`;


const when = (s: number): string => new Date(s * 1000).toLocaleString('ar', { timeZone: 'Asia/Aden', numberingSystem: 'latn', day: 'numeric', month: 'long', hour: 'numeric', minute: '2-digit' });

/**
 * A cards file as text. Windows editors save "Unicode" files as UTF-16: read as UTF-8 every card
 * would come out broken, so the first bytes say which it is. UTF-8 with or without its mark otherwise.
 */
export function decodeCards(bytes: Uint8Array): string {
  const as = (label: string) => new TextDecoder(label).decode(bytes);
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return as('utf-16le');
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return as('utf-16be');
  // No mark. Cards are Latin letters and digits: in UTF-16 one byte of every two is empty, on the
  // same side all along. In UTF-8 no byte is empty.
  // the first 64 bytes at most, an even number of them (a file cut short ends on half a letter)
  const head = bytes.subarray(0, Math.min(bytes.length, 64) & ~1);
  if (head.length >= 4) {
    let even = 0;
    let odd = 0;
    head.forEach((b, i) => {
      if (b === 0) {
        if (i % 2) odd++;
        else even++;
      }
    });
    if (odd === head.length / 2) return as('utf-16le');
    if (even === head.length / 2) return as('utf-16be');
  }
  return as('utf-8');
}

/** The text that is sent: the line endings of any system as one, so the request is as small as it can be. The backend counts lines the same way. */
export const sendable = (text: string): string => text.replace(/\r\n?/g, '\n');

/** The size of an upload's request as the browser sends it. */
export const bodyBytes = (body: unknown): number => new TextEncoder().encode(JSON.stringify(body)).length;

// Every table sits in a box that scrolls sideways on a phone. The box is "relative": a label kept
// for screen readers only (sr-only, absolutely placed) would otherwise escape it and widen the whole
// page to the left (found in Chrome at 390px, T129.2).

// ---------------------------------------------------------------- the one switch, above the tabs
function MainSwitch({ settings }: { settings: CardSettings }) {
  const qc = useQueryClient();
  const save = useMutation({
    mutationFn: (enabled: boolean) => adminApi.put('/api/admin/settings', { changes: { 'cards.enabled': enabled } }),
    onSettled: () => void qc.invalidateQueries({ queryKey: KEY }),
  });
  const on = settings.enabled;
  return (
    <section aria-labelledby="cards-switch" className={`${CARD} space-y-2`}>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <h2 id="cards-switch" className="font-medium">
          نظام الكروت المجانية: <span className={on ? 'text-ok' : 'text-muted'}>{on ? 'يعمل' : 'موقوف'}</span>
        </h2>
        <button type="button" role="switch" aria-checked={on} aria-label="تشغيل نظام الكروت المجانية" disabled={save.isPending} onClick={() => save.mutate(!on)} className={`ms-auto ${on ? SOFT : MAIN}`}>
          {on ? 'إيقاف' : 'تشغيل'}
        </button>
      </div>
      <p className="text-sm text-muted">
        {on ? 'الزر العام مفتوح: تعمل كل طريقة توزيع شغّلتها في «طرق التوزيع».' : 'وهو موقوف لا يظهر للمشتركين شيء، ولا يُصرف كرت، ولو كانت طريقة توزيع مشغّلة.'}
      </p>
      {save.isError && <Problem>{said(save.error, 'تعذّر الحفظ، حاول مرة أخرى.')}</Problem>}
    </section>
  );
}

// ---------------------------------------------------------------- نظرة عامة
function Tile({ label, value, note }: { label: string; value: number; note?: string }) {
  return (
    <div className={`${CARD} min-w-36 flex-1`}>
      <p className="text-sm text-muted">{label}</p>
      <p className="text-2xl font-bold">{count(value)}</p>
      {note && <p className="text-xs text-faint">{note}</p>}
    </div>
  );
}

/** «كل يوم»، «كل يومين»، «كل 7 أيام»، «كل 30 يوماً». */
export const everyDays = (n: number): string => (n === 1 ? 'يوم' : n === 2 ? 'يومين' : n % 100 >= 3 && n % 100 <= 10 ? `${count(n)} أيام` : n % 100 <= 2 ? `${count(n)} يوم` : `${count(n)} يوماً`);

/** The general rules in one line each, as they stand now. */
export function rulesText(s: CardSettings): string[] {
  return [
    s.dailyCap === 0 ? 'السقف اليومي: مفتوح، بلا حد.' : `السقف اليومي: ${counted(s.dailyCap, CARDS)} في اليوم من ساعة الحظ وهدية المشاهدة والقرعة معاً.`,
    s.repeatBlock
      ? `منع التكرار: كرت واحد كل ${everyDays(s.repeatDays)} ${s.repeatBy === 'either' ? 'للجهاز أو العنوان، أيهما طابق' : 'للجهاز فقط'}.`
      : 'منع التكرار: معطَّل (يبقى كرت واحد للشخص في ساعة الحظ الواحدة).',
  ];
}

function OverviewTab({ data, go }: { data: Overview; go: (tab: Tab) => void }) {
  const t = data.totals;
  const active = data.pools.filter((p) => !p.archived);
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap gap-3" role="group" aria-label="الأرقام">
        <Tile label="المتاح" value={t.available} note="في الفئات غير المؤرشفة" />
        <Tile label="محجوز لمباريات وقرعات" value={t.reserved} />
        <Tile label="المصروف اليوم" value={t.wonToday} />
        <Tile label="إجمالي المصروف" value={t.wonTotal} />
      </div>
      <section aria-labelledby="cards-stock" className="space-y-2">
        <h2 id="cards-stock" className="font-medium">
          رصيد الفئات
        </h2>
        {data.pools.length === 0 ? (
          <p className={`${CARD} text-sm text-muted`}>
            لا فئات بعد. أنشئ فئة («عادي 200» مثلاً) وارفع كروتها من{' '}
            <button type="button" onClick={() => go('pools')} className="text-accent underline underline-offset-4">
              الفئات والرفع
            </button>
            .
          </p>
        ) : (
          <div className="relative overflow-x-auto rounded-card border border-line">
            <table className="w-full text-sm">
              <thead className="bg-surface-2 text-start text-xs text-muted">
                <tr>
                  <th scope="col" className="px-3 py-2 text-start font-normal">الفئة</th>
                  <th scope="col" className="px-3 py-2 text-start font-normal">متاح</th>
                  <th scope="col" className="px-3 py-2 text-start font-normal">محجوز</th>
                  <th scope="col" className="px-3 py-2 text-start font-normal">مصروف</th>
                </tr>
              </thead>
              <tbody>
                {data.pools.map((p) => (
                  <tr key={p.id} className="border-t border-line">
                    <th scope="row" className="px-3 py-2 text-start font-medium">
                      {p.name}
                      {p.archived && <span className="ms-2 rounded bg-surface-2 px-1.5 py-0.5 text-xs font-normal text-muted">مؤرشفة</span>}
                      {!p.archived && p.available === 0 && <span className="ms-2 rounded bg-surface-2 px-1.5 py-0.5 text-xs font-normal text-danger">فارغة</span>}
                    </th>
                    <td className="px-3 py-2">{count(p.available)}</td>
                    <td className="px-3 py-2">{count(p.reserved)}</td>
                    <td className="px-3 py-2">{count(p.won)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {data.pools.length > 0 && active.length === 0 && <p className="text-sm text-danger">كل الفئات مؤرشفة: لا فئة يُسحب منها.</p>}
      </section>
      <section aria-labelledby="cards-rules" className={`${CARD} space-y-1`}>
        <h2 id="cards-rules" className="font-medium">
          القواعد العامة
        </h2>
        {[luckyRule(data.lucky), treasureRule(data.treasure), predictRule(data.predict), raffleRule(data.raffle), ...rulesText(data.settings)].map((line) => (
          <p key={line} className="text-sm text-muted">
            {line}
          </p>
        ))}
        <button type="button" onClick={() => go('settings')} className="text-sm text-accent underline underline-offset-4">
          تعديل الإعدادات
        </button>
      </section>
    </div>
  );
}

// ---------------------------------------------------------------- الفئات
function PoolRow({ pool, first, last, move, moving }: { pool: Pool; first: boolean; last: boolean; move: (by: -1 | 1) => void; moving: boolean }) {
  const qc = useQueryClient();
  const [name, setName] = useState<string | null>(null);
  const done = () => void qc.invalidateQueries({ queryKey: KEY });
  const change = useMutation({
    mutationFn: (body: { name?: string; archived?: boolean }) => adminApi.put<Pool>(`/api/admin/cards/pools/${pool.id}`, body),
    onSuccess: () => setName(null),
    onSettled: done,
  });
  const remove = useMutation({ mutationFn: () => adminApi.del(`/api/admin/cards/pools/${pool.id}`), onSettled: done });
  const empty = pool.available + pool.reserved + pool.won === 0;
  const rename = (e: FormEvent) => {
    e.preventDefault();
    if (name !== null && name.trim()) change.mutate({ name });
  };
  return (
    <li className={`${CARD} space-y-2`} aria-label={pool.name}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        {name === null ? (
          <p className="font-medium">
            {pool.name}
            {pool.archived && <span className="ms-2 rounded bg-surface-2 px-1.5 py-0.5 text-xs font-normal text-muted">مؤرشفة</span>}
          </p>
        ) : (
          <form onSubmit={rename} className="flex flex-wrap items-center gap-2">
            <input value={name} onChange={(e) => setName(e.target.value)} aria-label={`الاسم الجديد للفئة ${pool.name}`} maxLength={60} className={`${INPUT} w-56 max-w-full`} autoFocus />
            <button type="submit" disabled={change.isPending || !name.trim()} className={MAIN}>
              حفظ الاسم
            </button>
            <button type="button" onClick={() => setName(null)} className={SOFT}>
              إلغاء
            </button>
          </form>
        )}
        <p className="text-sm text-muted">
          متاح {count(pool.available)} · محجوز {count(pool.reserved)} · مصروف {count(pool.won)}
        </p>
        <div className="ms-auto flex flex-wrap gap-2">
          <button type="button" disabled={first || moving} onClick={() => move(-1)} aria-label={`رفع الفئة ${pool.name} في الترتيب`} className={SOFT}>
            ↑
          </button>
          <button type="button" disabled={last || moving} onClick={() => move(1)} aria-label={`إنزال الفئة ${pool.name} في الترتيب`} className={SOFT}>
            ↓
          </button>
          {name === null && (
            <button type="button" onClick={() => setName(pool.name)} className={SOFT}>
              تسمية
            </button>
          )}
          <button type="button" disabled={change.isPending} onClick={() => change.mutate({ archived: !pool.archived })} className={SOFT}>
            {pool.archived ? 'إعادة من الأرشيف' : 'أرشفة'}
          </button>
          {empty && (
            <button type="button" disabled={remove.isPending} onClick={() => remove.mutate()} className={SOFT}>
              حذف
            </button>
          )}
        </div>
      </div>
      {pool.archived && <p className="text-xs text-faint">مؤرشفة: لا يُرفع إليها ولا يُسحب منها، وكروتها باقية.</p>}
      {change.isError && <Problem>{said(change.error, 'تعذّر الحفظ.')}</Problem>}
      {remove.isError && <Problem>{said(remove.error, 'تعذّر الحذف.')}</Problem>}
    </li>
  );
}

function PoolsList({ pools }: { pools: Pool[] }) {
  const qc = useQueryClient();
  const [name, setName] = useState('');
  const done = () => void qc.invalidateQueries({ queryKey: KEY });
  const create = useMutation({
    mutationFn: () => adminApi.post<Pool>('/api/admin/cards/pools', { name }),
    onSuccess: () => setName(''),
    onSettled: done,
  });
  const order = useMutation({ mutationFn: (ids: number[]) => adminApi.put('/api/admin/cards/pools/order', { ids }), onSettled: done });
  // the server lists the archived ones last; the order sent keeps every pool, as it asks
  const move = (i: number, by: -1 | 1) => {
    const ids = pools.map((p) => p.id);
    const j = i + by;
    [ids[i], ids[j]] = [ids[j] as number, ids[i] as number];
    order.mutate(ids);
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (name.trim()) create.mutate();
  };
  return (
    <section aria-labelledby="cards-pools" className="space-y-3">
      <h2 id="cards-pools" className="font-medium">
        الفئات
      </h2>
      <form onSubmit={submit} className="flex flex-wrap items-center gap-2">
        <input value={name} onChange={(e) => setName(e.target.value)} aria-label="اسم فئة جديدة" placeholder="عادي 200" maxLength={60} className={`${INPUT} w-56 max-w-full`} />
        <button type="submit" disabled={create.isPending || !name.trim()} className={MAIN}>
          أنشئ الفئة
        </button>
      </form>
      {create.isError && <Problem>{said(create.error, 'تعذّر إنشاء الفئة.')}</Problem>}
      {order.isError && <Problem>{said(order.error, 'تعذّر حفظ الترتيب.')}</Problem>}
      {pools.length === 0 ? (
        <p className="text-sm text-muted">لا فئات بعد. الفئة تجمع كروتاً من نوع واحد، ولكل طريقة توزيع تختار الفئة التي تسحب منها.</p>
      ) : (
        <ul className="space-y-2" aria-label="الفئات">
          {pools.map((p, i) => (
            <PoolRow key={p.id} pool={p} first={i === 0} last={i === pools.length - 1} move={(by) => move(i, by)} moving={order.isPending} />
          ))}
        </ul>
      )}
    </section>
  );
}

// ---------------------------------------------------------------- الرفع
interface Picked {
  name: string;
  text: string;
}

/** What the look found, in the owner's words. */
function Found({ r }: { r: UploadResult }) {
  const d = r.duplicates;
  return (
    <div className="space-y-2 text-sm" role="status" aria-label="نتيجة فحص الملف">
      <p>
        <strong>جديد {count(r.fresh)}</strong> · مكرر داخل الملف {count(d.inFile)} · رُفع من قبل {count(d.existing)} · غير صالح {count(r.invalid.count)}
        <span className="text-muted"> (من {counted(r.lines, LINES_GEN)})</span>
      </p>
      {d.existing > 0 && (
        <p className="text-muted">
          رُفعت من قبل، ولن تُضاف{d.existing > d.samples.length ? ` (أول ${count(d.samples.length)})` : ''}:{' '}
          {d.samples.map((c, i) => (
            <span key={c}>
              {i > 0 && '، '}
              <Code>{c}</Code>
            </span>
          ))}
        </p>
      )}
      {r.invalid.count > 0 && (
        <div className="text-muted">
          <p>أسطر ليست كروتاً (الكرت 3 إلى 64 حرفاً لاتينياً أو رقماً، بلا مسافة){r.invalid.count > r.invalid.samples.length ? `، أول ${count(r.invalid.samples.length)}` : ''}:</p>
          <ul className="list-inside list-disc">
            {r.invalid.samples.map((s) => (
              <li key={s.line}>
                السطر {count(s.line)}: <bdi className="font-mono">{s.text}</bdi>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

function uploadProblem(e: unknown): string {
  if (!(e instanceof ApiError)) return 'تعذّر رفع الملف، حاول مرة أخرى.';
  if (e.status === 413) return TOO_LARGE;
  const text = e.details && typeof e.details === 'object' ? (e.details as Record<string, string>).text : undefined;
  if (text?.startsWith('no card')) return 'لا كرت في هذا الملف. اكتب كل كرت في سطر.';
  if (text?.includes('cards at most') || text?.includes('Too big')) return TOO_LARGE;
  return e.message;
}

function UploadBox({ pools }: { pools: Pool[] }) {
  const qc = useQueryClient();
  const open = pools.filter((p) => !p.archived);
  const [poolId, setPoolId] = useState<number | null>(null);
  const [label, setLabel] = useState('');
  const [file, setFile] = useState<Picked | null>(null);
  const [local, setLocal] = useState<string | null>(null);
  const [saved, setSaved] = useState<{ added: number; pool: string } | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const ids = { pool: useId(), file: useId(), label: useId() };
  const chosen = open.find((p) => p.id === poolId) ?? (open.length === 1 ? open[0] : undefined);

  const send = (commit: boolean, f: Picked, pool: number) =>
    adminApi.post<UploadResult>('/api/admin/cards/upload', { poolId: pool, text: f.text, fileName: f.name, label: label.trim() || null, commit }, { timeoutMs: 60_000 });
  const look = useMutation({ mutationFn: (v: { f: Picked; pool: number }) => send(false, v.f, v.pool) });
  const save = useMutation({
    mutationFn: (v: { f: Picked; pool: number }) => send(true, v.f, v.pool),
    onSuccess: (r) => {
      setSaved({ added: r.fresh, pool: r.batch?.pool?.name ?? '' });
      setFile(null);
      setLabel('');
      look.reset();
      if (input.current) input.current.value = '';
    },
    onSettled: () => void qc.invalidateQueries({ queryKey: KEY }),
  });

  const pick = async (e: ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    setSaved(null);
    setLocal(null);
    look.reset();
    save.reset();
    if (!f) return setFile(null);
    if (f.size > FILE_READ_MAX) {
      setFile(null);
      return setLocal(TOO_LARGE);
    }
    const picked = { name: f.name, text: sendable(decodeCards(new Uint8Array(await f.arrayBuffer()))) };
    // what nginx would refuse is said here, before anything is sent
    if (bodyBytes({ poolId: 0, text: picked.text, fileName: picked.name, label: label.trim() || null, commit: false }) > BODY_MAX_BYTES) {
      setFile(null);
      return setLocal(TOO_LARGE);
    }
    setFile(picked);
    if (chosen) look.mutate({ f: picked, pool: chosen.id });
  };
  const choosePool = (id: number | null) => {
    setPoolId(id);
    save.reset();
    const p = open.find((x) => x.id === id);
    if (file && p) look.mutate({ f: file, pool: p.id });
    else look.reset();
  };

  const r = look.data;
  return (
    <section aria-labelledby="cards-upload" className={`${CARD} space-y-3`}>
      <h2 id="cards-upload" className="font-medium">
        رفع كروت
      </h2>
      {open.length === 0 ? (
        <p className="text-sm text-muted">أنشئ فئة أولاً (أو أعد واحدة من الأرشيف)، ثم ارفع إليها.</p>
      ) : (
        <>
          <p className="text-sm text-muted">ملف نصي (.txt)، كرت في كل سطر. يُفحص أولاً، ولا يُحفظ شيء حتى تضغط «أضف». الكرت الذي رُفع من قبل لا يدخل مرتين، في أي فئة.</p>
          <div className="flex flex-wrap items-end gap-3">
            <div className="flex flex-col gap-1">
              <label htmlFor={ids.pool} className="text-xs text-muted">
                الفئة
              </label>
              <select id={ids.pool} value={chosen?.id ?? ''} onChange={(e) => choosePool(e.target.value ? Number(e.target.value) : null)} className={INPUT}>
                {open.length > 1 && <option value="">اختر الفئة</option>}
                {open.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex min-w-0 max-w-full flex-col gap-1">
              <label htmlFor={ids.file} className="text-xs text-muted">
                ملف الكروت
              </label>
              {/* the browser's own picker has a fixed width and its own words: it may shrink with the phone */}
              <input id={ids.file} ref={input} type="file" accept=".txt,text/plain" onChange={(e) => void pick(e)} className="w-full max-w-full min-w-0 text-sm" />
            </div>
            <div className="flex min-w-0 max-w-full flex-col gap-1">
              <label htmlFor={ids.label} className="text-xs text-muted">
                وصف الدفعة (اختياري)
              </label>
              <input id={ids.label} value={label} onChange={(e) => setLabel(e.target.value)} placeholder="كرت 200 ريال" maxLength={120} className={`${INPUT} w-56 max-w-full`} />
            </div>
          </div>
          {file && !chosen && <p className="text-sm text-muted">اختر الفئة ليُفحص الملف.</p>}
          {local && <Problem>{local}</Problem>}
          {look.isPending && <Spinner label="يُفحص الملف…" />}
          {look.isError && <Problem>{uploadProblem(look.error)}</Problem>}
          {r && file && chosen && (
            <>
              <Found r={r} />
              {r.fresh > 0 ? (
                <button type="button" disabled={save.isPending} onClick={() => save.mutate({ f: file, pool: chosen.id })} className={MAIN}>
                  {save.isPending ? 'يُحفظ…' : `أضف ${counted(r.fresh, CARDS_OBJ)} إلى «${chosen.name}»`}
                </button>
              ) : (
                <p className="text-sm text-danger">لا كرت جديداً في هذا الملف: لا شيء يُضاف.</p>
              )}
            </>
          )}
          {save.isError && <Problem>{uploadProblem(save.error)}</Problem>}
          {saved && (
            <p role="status" className="text-sm text-ok">
              أُضيف {counted(saved.added, CARDS)} إلى «{saved.pool}».
            </p>
          )}
        </>
      )}
    </section>
  );
}

// ---------------------------------------------------------------- الدفعات
function BatchRow({ b }: { b: Batch }) {
  const qc = useQueryClient();
  const [asking, setAsking] = useState(false);
  const take = useMutation({
    mutationFn: () => adminApi.del<{ removed: number }>(`/api/admin/cards/batches/${b.id}/available`),
    onSuccess: () => setAsking(false),
    onSettled: () => void qc.invalidateQueries({ queryKey: KEY }),
  });
  return (
    <tr className="border-t border-line align-top">
      <td className="px-3 py-2 whitespace-nowrap">{when(b.createdAt)}</td>
      <td className="min-w-44 px-3 py-2">
        <p className="font-medium">{b.pool?.name ?? (b.raffleRoundId != null ? 'كروت خاصة بقرعة' : 'كروت خاصة بمباراة')}</p>
        {b.label && <p className="text-muted">{b.label}</p>}
        {b.fileName && (
          <p className="text-xs text-faint">
            <bdi>{b.fileName}</bdi>
            {b.createdBy && <> · {b.createdBy}</>}
          </p>
        )}
      </td>
      <td className="px-3 py-2 whitespace-nowrap">
        جديد {count(b.added)}
        <span className="text-muted">
          {' '}
          · مكرر {count(b.duplicates)} · غير صالح {count(b.invalid)}
        </span>
      </td>
      <td className="px-3 py-2 whitespace-nowrap">
        متاح {count(b.available)} · مصروف {count(b.won)}
        {b.reserved > 0 && <> · محجوز {count(b.reserved)}</>}
        {b.removed > 0 && <span className="text-muted"> · استُردّ {count(b.removed)}</span>}
      </td>
      <td className="px-3 py-2">
        {b.pool && b.available > 0 && !asking && (
          <button type="button" onClick={() => setAsking(true)} aria-label={`استرداد المتاح من دفعة ${when(b.createdAt)}`} className={SOFT}>
            استرداد المتاح
          </button>
        )}
        {asking && (
          <div className="space-y-1.5">
            <p className="text-xs">
              الكروت التي لم تُصرف من هذه الدفعة ({count(b.available)}) تُحذف، ويمكن رفعها من جديد. المصروف والمحجوز يبقيان.
            </p>
            <div className="flex gap-2">
              <button type="button" disabled={take.isPending} onClick={() => take.mutate()} className={SOFT}>
                نعم، استردّها
              </button>
              <button type="button" onClick={() => setAsking(false)} className={SOFT}>
                إلغاء
              </button>
            </div>
          </div>
        )}
        {take.isError && <Problem>{said(take.error, 'تعذّر الاسترداد.')}</Problem>}
      </td>
    </tr>
  );
}

function Batches() {
  const q = useQuery({ queryKey: [...KEY, 'batches'], queryFn: () => adminApi.get<{ items: Batch[] }>('/api/admin/cards/batches'), staleTime: 0 });
  return (
    <section aria-labelledby="cards-batches" className="space-y-2">
      <h2 id="cards-batches" className="font-medium">
        سجل الدفعات
      </h2>
      {q.isPending ? (
        <Spinner />
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      ) : q.data.items.length === 0 ? (
        <p className="text-sm text-muted">لم يُرفع شيء بعد.</p>
      ) : (
        <div className="relative overflow-x-auto rounded-card border border-line">
          <table className="w-full text-sm">
            <thead className="bg-surface-2 text-xs text-muted">
              <tr>
                <th scope="col" className="px-3 py-2 text-start font-normal">متى</th>
                <th scope="col" className="px-3 py-2 text-start font-normal">الفئة والوصف</th>
                <th scope="col" className="px-3 py-2 text-start font-normal">ما في الملف</th>
                <th scope="col" className="px-3 py-2 text-start font-normal">كروتها الآن</th>
                <th scope="col" className="px-3 py-2 text-start font-normal">
                  <span className="sr-only">إجراء</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {q.data.items.map((b) => (
                <BatchRow key={b.id} b={b} />
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

// ---------------------------------------------------------------- طرق التوزيع
const MINUTES_WORDS: CountForms = { none: '', one: 'دقيقة', two: 'دقيقتين', few: 'دقائق', many: 'دقيقة', unit: 'دقيقة' };

/** Why subscribers do not see the hour, in the owner's words (ق-11.36). */
export function luckyProblemText(l: LuckyAdmin): string | null {
  const name = l.pool ? `«${l.pool.name}»` : '';
  switch (l.problem) {
    case 'system_off':
      return 'الزر العام موقوف: لا يرى المشتركون ساعة الحظ حتى تشغّله من أعلى الصفحة.';
    case 'off':
      return 'ساعة الحظ موقوفة: لا يراها المشتركون.';
    case 'no_pool':
      return 'اختر الفئة التي تُسحب منها الكروت: بلا فئة لا يراها المشتركون.';
    case 'pool_gone':
      return 'الفئة المختارة حُذفت: اختر غيرها.';
    case 'pool_archived':
      return `الفئة ${name} مؤرشفة: أعدها من الأرشيف أو اختر غيرها.`;
    default:
      return null;
  }
}

/** What the owner should know of the pool even while the hour is offered. */
export function luckyStockText(l: LuckyAdmin): string | null {
  if (l.problem || !l.pool) return null;
  if (l.pool.available === 0) return `الفئة «${l.pool.name}» فارغة: ستظهر الساعة للمشتركين ثم «نفدت الكروت». ارفع إليها كروتاً.`;
  if (l.pool.available < l.settings.count) return `في الفئة «${l.pool.name}» ${counted(l.pool.available, CARDS)} فقط، أقل من عدد الساعة (${count(l.settings.count)}).`;
  return null;
}

/** The hour as it stands now, in one line. */
export function luckyNowText(l: LuckyAdmin, nowMs: number = Date.parse(l.state.now)): string {
  const s = l.state;
  if (s.status === 'open') return `مفتوحة الآن: صُرف ${count(s.given)} من ${count(s.count)}، وتنتهي ${whenText(s.endAt, nowMs)}.`;
  if (s.status === 'ended') return `انتهت كروت هذه الساعة (${s.endedBy === 'daily_cap' ? 'بلغ السقف اليومي' : 'نفدت'}): صُرف ${count(s.given)} من ${count(s.count)}.`;
  if (s.status === 'waiting') return `${s.previous ? `ساعة اليوم انتهت وصُرف فيها ${count(s.previous.given)}. ` : ''}تفتح ${whenText(s.startAt, nowMs)}.`;
  return `لو كانت تعمل: ${l.window.open ? 'مفتوحة الآن حتى' : 'تفتح'} ${whenText(l.window.open ? l.window.endAt : l.window.startAt, nowMs)}.`;
}

/** The overview's line for the lucky hour. */
export function luckyRule(l: LuckyAdmin): string {
  const s = l.settings;
  if (!s.enabled) return 'ساعة الحظ: موقوفة.';
  return `ساعة الحظ: كل يوم ${clock12(s.start)} لمدة ${counted(s.minutes, MINUTES_WORDS)}، ${counted(s.count, CARDS)}${l.pool ? ` من «${l.pool.name}»` : '، بلا فئة'}.`;
}

function LuckyCard({ lucky, pools }: { lucky: LuckyAdmin; pools: Pool[] }) {
  const qc = useQueryClient();
  const s = lucky.settings;
  const [on, setOn] = useState(s.enabled);
  const [start, setStart] = useState(s.start);
  const [minutes, setMinutes] = useState(String(s.minutes));
  const [cnt, setCnt] = useState(String(s.count));
  const [pool, setPool] = useState<string>(s.poolId === null ? '' : String(s.poolId));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [ok, setOk] = useState(false);
  const ids = { start: useId(), minutes: useId(), count: useId(), pool: useId() };

  const whole = (v: string, min: number, max: number): number | null => (/^\d{1,6}$/.test(v.trim()) && Number(v) >= min && Number(v) <= max ? Number(v) : null);
  const minutesValue = whole(minutes, 5, 720);
  const countValue = whole(cnt, 1, 10_000);
  const startOk = /^([01]\d|2[0-3]):[0-5]\d$/.test(start);
  const bad = { minutes: minutesValue === null, count: countValue === null, start: !startOk };
  const changes: Record<string, unknown> = {};
  if (on !== s.enabled) changes['cards.lucky.enabled'] = on;
  if (startOk && start !== s.start) changes['cards.lucky.start'] = start;
  if (minutesValue !== null && minutesValue !== s.minutes) changes['cards.lucky.minutes'] = minutesValue;
  if (countValue !== null && countValue !== s.count) changes['cards.lucky.count'] = countValue;
  if (pool !== '' && Number(pool) !== s.poolId) changes['cards.lucky.pool'] = Number(pool);
  // the pools to choose from: those in use, and the one chosen now even if it was archived since
  const choices = pools.filter((p) => !p.archived || p.id === s.poolId);

  const save = useMutation({
    mutationFn: () => adminApi.put('/api/admin/settings', { changes }),
    onSuccess: () => {
      setErrors({});
      setOk(true);
      void qc.invalidateQueries({ queryKey: KEY });
    },
    onError: (e) => {
      setOk(false);
      setErrors(e instanceof ApiError && e.details && typeof e.details === 'object' ? (e.details as Record<string, string>) : { '': said(e, 'تعذّر الحفظ، حاول مرة أخرى.') });
    },
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setOk(false);
    if (!bad.minutes && !bad.count && !bad.start && Object.keys(changes).length) save.mutate();
  };
  const problem = luckyProblemText(lucky);
  const stockNote = luckyStockText(lucky);

  return (
    <form onSubmit={submit} onChange={() => setOk(false)} aria-label="ساعة الحظ" className={`${CARD} space-y-4`}>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <h2 className="font-medium">ساعة الحظ</h2>
        <label className="ms-auto flex items-center gap-2 text-sm">
          <input type="checkbox" checked={on} onChange={(e) => setOn(e.target.checked)} />
          تشغيل ساعة الحظ
        </label>
      </div>
      <p className="text-sm text-muted">كل يوم في موعدك تظهر للمشتركين في الرئيسية ساعة بعدّاد تنازلي، وعند الصفر «اسحب كرتك الآن» لأسرعهم، حتى ينفد عددها أو تنتهي مدتها.</p>
      <p role="status" className="text-sm" aria-label="حال ساعة الحظ">
        {luckyNowText(lucky)}
      </p>
      {problem && <p className="text-sm text-warn">{problem}</p>}
      {stockNote && <p className="text-sm text-warn">{stockNote}</p>}

      <div className="flex flex-wrap items-end gap-3">
        <div className="flex min-w-0 flex-col gap-1">
          <label htmlFor={ids.start} className="text-xs text-muted">
            موعد البدء (بتوقيت اليمن)
          </label>
          <input id={ids.start} type="time" value={start} onChange={(e) => setStart(e.target.value)} aria-invalid={bad.start} className={`${INPUT} w-36 max-w-full`} />
        </div>
        <div className="flex min-w-0 flex-col gap-1">
          <label htmlFor={ids.minutes} className="text-xs text-muted">
            المدة بالدقائق
          </label>
          <input id={ids.minutes} inputMode="numeric" value={minutes} onChange={(e) => setMinutes(e.target.value)} aria-invalid={bad.minutes} className={`${INPUT} w-24 max-w-full`} />
        </div>
        <div className="flex min-w-0 flex-col gap-1">
          <label htmlFor={ids.count} className="text-xs text-muted">
            عدد الكروت في الساعة
          </label>
          <input id={ids.count} inputMode="numeric" value={cnt} onChange={(e) => setCnt(e.target.value)} aria-invalid={bad.count} className={`${INPUT} w-24 max-w-full`} />
        </div>
        <div className="flex min-w-0 max-w-full flex-col gap-1">
          <label htmlFor={ids.pool} className="text-xs text-muted">
            الفئة التي تُسحب منها
          </label>
          <select id={ids.pool} value={pool} onChange={(e) => setPool(e.target.value)} className={`${INPUT} max-w-full`}>
            {s.poolId === null && <option value="">اختر الفئة</option>}
            {lucky.problem === 'pool_gone' && <option value="">الفئة المختارة حُذفت</option>}
            {choices.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name} ({count(p.available)} متاح){p.archived ? ' · مؤرشفة' : ''}
              </option>
            ))}
          </select>
        </div>
      </div>
      {bad.start && <Problem>اكتب الموعد ساعةً ودقيقة.</Problem>}
      {bad.minutes && <Problem>المدة عدد صحيح من 5 إلى 720 دقيقة.</Problem>}
      {bad.count && <Problem>العدد صحيح من 1 إلى 10,000.</Problem>}
      {Object.entries(errors).map(([k, v]) => (
        <Problem key={k}>{k === '' ? v : `القيمة مرفوضة (${k}): ${v}`}</Problem>
      ))}
      <div className="flex flex-wrap items-center gap-3">
        <button type="submit" disabled={save.isPending || bad.minutes || bad.count || bad.start || Object.keys(changes).length === 0} className={MAIN}>
          {save.isPending ? 'يُحفظ…' : 'حفظ ساعة الحظ'}
        </button>
        {ok && (
          <span role="status" className="text-sm text-ok">
            حُفظت. الموعد الجديد يسري من الساعة التالية.
          </span>
        )}
      </div>
    </form>
  );
}

// ---- the hidden treasure (T129.4; for watchers only, downloaders left out, the owner's texts: T130)
const SECONDS_GEN: CountForms = { none: '', one: 'ثانية واحدة', two: 'ثانيتين', few: 'ثوانٍ', many: 'ثانية', unit: 'ثانية' };
const HOURS_GEN: CountForms = { none: '', one: 'ساعة واحدة', two: 'ساعتين', few: 'ساعات', many: 'ساعة', unit: 'ساعة' };
const ADDRESSES: CountForms = { none: 'لا عناوين', one: 'عنوان واحد', two: 'عنوانان', few: 'عناوين', many: 'عنواناً', unit: 'عنوان' };
const DEVICES_N: CountForms = { none: 'لا أجهزة', one: 'جهاز واحد', two: 'جهازان', few: 'أجهزة', many: 'جهازاً', unit: 'جهاز' };
/** The owner's texts: up to this many characters (ق-11.70). */
export const NOTE_MAX = 300;
const chars = (t: string): number => [...t.trim()].length;

/** "دقيقتين" when the seconds are whole minutes, else "90 ثانية". */
export const watchTime = (seconds: number): string => (seconds % 60 === 0 ? counted(seconds / 60, MINUTES_WORDS) : counted(seconds, SECONDS_GEN));
/** "2 جيجابايت", "1.5 جيجابايت". */
const gb = (n: number): string => `${String(n)} جيجابايت`;
/** The downloaders' rule in one phrase. */
export const downloadRuleText = (s: TreasureSettings): string => `من حمّل أكثر من ${gb(s.dlGb)} في 24 ساعة يُستثنى ${counted(s.dlHours, HOURS_GEN)}`;

/** Why subscribers get no box, in the owner's words (ق-11.42). */
export function treasureProblemText(t: TreasureAdmin): string | null {
  const name = t.pool ? `«${t.pool.name}»` : '';
  switch (t.problem) {
    case 'system_off':
      return 'الزر العام موقوف: لا يرى المشتركون هدية المشاهدة حتى تشغّله من أعلى الصفحة.';
    case 'off':
      return 'هدية المشاهدة موقوفة: لا يراها المشتركون.';
    case 'no_pool':
      return 'اختر الفئة التي تُسحب منها الكروت: بلا فئة لا يراه المشتركون.';
    case 'pool_gone':
      return 'الفئة المختارة حُذفت: اختر غيرها.';
    case 'pool_archived':
      return `الفئة ${name} مؤرشفة: أعدها من الأرشيف أو اختر غيرها.`;
    default:
      return null;
  }
}

/** Why no box goes to anyone now, though the treasure is offered. */
export function treasureStoppedText(t: TreasureAdmin): string | null {
  if (t.problem) return null;
  if (t.stopped === 'stock') return `الفئة «${t.pool?.name ?? ''}» فارغة: لا صندوق لأحد حتى ترفع إليها كروتاً.`;
  if (t.stopped === 'daily_cap') return 'بلغ السقف اليومي: لا صناديق حتى منتصف الليل.';
  if (t.stopped === 'share') return 'بلغت حصة هدية المشاهدة اليومية: لا صناديق حتى منتصف الليل.';
  return null;
}

/** The overview's line for the treasure. */
export function treasureRule(t: TreasureAdmin): string {
  const s = t.settings;
  if (!s.enabled) return 'هدية المشاهدة: موقوفة.';
  const share = s.daily > 0 ? `، حتى ${counted(s.daily, CARDS)} في اليوم` : '';
  const dl = s.dlBlock ? `؛ ${downloadRuleText(s)}` : '';
  return `هدية المشاهدة: بعد ${watchTime(s.seconds)} من المشاهدة، احتمال ${count(s.chance)}%${share}${t.pool ? ` من «${t.pool.name}»` : '، بلا فئة'}${dl}.`;
}

function TreasureCard({ treasure, pools }: { treasure: TreasureAdmin; pools: Pool[] }) {
  const qc = useQueryClient();
  const s = treasure.settings;
  const [on, setOn] = useState(s.enabled);
  const [secs, setSecs] = useState(String(s.seconds));
  const [chance, setChance] = useState(String(s.chance));
  const [daily, setDaily] = useState(String(s.daily));
  const [pool, setPool] = useState<string>(s.poolId === null ? '' : String(s.poolId));
  const [dlOn, setDlOn] = useState(s.dlBlock);
  const [dlGb, setDlGb] = useState(String(s.dlGb));
  const [dlHours, setDlHours] = useState(String(s.dlHours));
  const [note, setNote] = useState(s.note);
  const [dlNote, setDlNote] = useState(s.dlNote);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [ok, setOk] = useState(false);
  const ids = { secs: useId(), chance: useId(), daily: useId(), pool: useId(), dlGb: useId(), dlHours: useId(), note: useId(), dlNote: useId() };

  const whole = (v: string, min: number, max: number): number | null => (/^\d{1,6}$/.test(v.trim()) && Number(v) >= min && Number(v) <= max ? Number(v) : null);
  /** 0.5 to 1000 in steps of 0.5 (ق-11.66). */
  const halves = (v: string): number | null => (/^\d{1,4}(\.\d{1,2})?$/.test(v.trim()) && Number.isInteger(Number(v) * 2) && Number(v) >= 0.5 && Number(v) <= 1000 ? Number(v) : null);
  const values = { secs: whole(secs, 10, 3600), chance: whole(chance, 1, 100), daily: whole(daily, 0, 100_000), dlGb: halves(dlGb), dlHours: whole(dlHours, 1, 168) };
  const bad = {
    secs: values.secs === null,
    chance: values.chance === null,
    daily: values.daily === null,
    dlGb: values.dlGb === null,
    dlHours: values.dlHours === null,
    note: chars(note) > NOTE_MAX,
    dlNote: chars(dlNote) > NOTE_MAX,
  };
  const changes: Record<string, unknown> = {};
  if (on !== s.enabled) changes['cards.treasure.enabled'] = on;
  if (values.secs !== null && values.secs !== s.seconds) changes['cards.treasure.seconds'] = values.secs;
  if (values.chance !== null && values.chance !== s.chance) changes['cards.treasure.chance'] = values.chance;
  if (values.daily !== null && values.daily !== s.daily) changes['cards.treasure.daily'] = values.daily;
  if (pool !== '' && Number(pool) !== s.poolId) changes['cards.treasure.pool'] = Number(pool);
  if (dlOn !== s.dlBlock) changes['cards.treasure.dl_block'] = dlOn;
  if (values.dlGb !== null && values.dlGb !== s.dlGb) changes['cards.treasure.dl_gb'] = values.dlGb;
  if (values.dlHours !== null && values.dlHours !== s.dlHours) changes['cards.treasure.dl_hours'] = values.dlHours;
  // the server keeps a text trimmed: spaces around it are no change
  if (note.trim() !== s.note) changes['cards.treasure.note'] = note;
  if (dlNote.trim() !== s.dlNote) changes['cards.treasure.dl_note'] = dlNote;
  const choices = pools.filter((p) => !p.archived || p.id === s.poolId);
  const anyBad = Object.values(bad).some(Boolean);

  const save = useMutation({
    mutationFn: () => adminApi.put('/api/admin/settings', { changes }),
    onSuccess: () => {
      setErrors({});
      setOk(true);
      void qc.invalidateQueries({ queryKey: KEY });
    },
    onError: (e) => {
      setOk(false);
      setErrors(e instanceof ApiError && e.details && typeof e.details === 'object' ? (e.details as Record<string, string>) : { '': said(e, 'تعذّر الحفظ، حاول مرة أخرى.') });
    },
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setOk(false);
    if (!anyBad && Object.keys(changes).length) save.mutate();
  };
  const problem = treasureProblemText(treasure);
  const stopped = treasureStoppedText(treasure);
  const field = (id: string, label: string, value: string, set: (v: string) => void, wrong: boolean, unit?: string, mode: 'numeric' | 'decimal' = 'numeric') => (
    <div className="flex min-w-0 flex-col gap-1">
      <label htmlFor={id} className="text-xs text-muted">
        {label}
      </label>
      <span className="flex items-center gap-1.5">
        <input id={id} inputMode={mode} value={value} onChange={(e) => set(e.target.value)} aria-invalid={wrong} className={`${INPUT} w-24 max-w-full`} />
        {unit && <span className="text-sm text-muted">{unit}</span>}
      </span>
    </div>
  );
  const text = (id: string, label: string, help: string, value: string, set: (v: string) => void, wrong: boolean) => (
    <div className="flex min-w-0 flex-col gap-1">
      <label htmlFor={id} className="text-xs text-muted">
        {label}
      </label>
      <textarea id={id} rows={3} value={value} onChange={(e) => set(e.target.value)} aria-invalid={wrong} aria-describedby={`${id}-n`} className={`${INPUT} w-full`} />
      <span id={`${id}-n`} className={`text-xs ${wrong ? 'text-danger' : 'text-muted'}`}>
        {help} <span dir="ltr">{chars(value)}/{NOTE_MAX}</span>
      </span>
    </div>
  );
  const watchedNow = values.secs !== null && values.secs >= 60 ? ` (${watchTime(values.secs)})` : '';

  return (
    <form onSubmit={submit} onChange={() => setOk(false)} aria-label="هدية المشاهدة" className={`${CARD} space-y-4`}>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <h2 className="font-medium">هدية المشاهدة</h2>
        <label className="ms-auto flex items-center gap-2 text-sm">
          <input type="checkbox" checked={on} onChange={(e) => setOn(e.target.checked)} />
          تشغيل هدية المشاهدة
        </label>
      </div>
      <p className="text-sm text-muted">
        للمشاهدين فقط: من شغّل فيلماً أو حلقة أو مقطعاً «مدة المشاهدة» (البث المباشر والصوتيات لا تُحتسب)، يسأل جواله السيرفر حين يخرج من المشغّل. السيرفر يتحقق من المشاهدة بنفسه، ثم يقرر باحتمالك: إن أصاب ظهر للمشترك صندوق هدية عائم، يفتحه خلال دقيقتين فيجد كرتاً. التصفح وحده لا يكفي.
      </p>
      <p role="status" aria-label="حال هدية المشاهدة" className="text-sm">
        صُرف اليوم من هدية المشاهدة: {count(treasure.givenToday)}.
        {s.dlBlock && ` المستثنون الآن لتحميلهم: ${counted(treasure.excluded.devices, DEVICES_N)} و${counted(treasure.excluded.addresses, ADDRESSES)}.`}
      </p>
      {problem && <p className="text-sm text-warn">{problem}</p>}
      {stopped && <p className="text-sm text-warn">{stopped}</p>}

      <div className="flex flex-wrap items-end gap-3">
        {field(ids.secs, 'مدة المشاهدة', secs, setSecs, bad.secs, `ثانية${watchedNow}`)}
        {field(ids.chance, 'احتمال الصندوق', chance, setChance, bad.chance, '%')}
        {field(ids.daily, 'حصة الهدية في اليوم (0 بلا حصة)', daily, setDaily, bad.daily, 'كرت')}
        <div className="flex min-w-0 max-w-full flex-col gap-1">
          <label htmlFor={ids.pool} className="text-xs text-muted">
            الفئة التي تُسحب منها
          </label>
          <select id={ids.pool} value={pool} onChange={(e) => setPool(e.target.value)} className={`${INPUT} max-w-full`}>
            {s.poolId === null && <option value="">اختر الفئة</option>}
            {treasure.problem === 'pool_gone' && <option value="">الفئة المختارة حُذفت</option>}
            {choices.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name} ({count(p.available)} متاح){p.archived ? ' · مؤرشفة' : ''}
              </option>
            ))}
          </select>
        </div>
      </div>

      <fieldset className="space-y-3 rounded-lg border border-line p-3">
        <legend className="px-1 text-sm font-medium">المحمّلون</legend>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={dlOn} onChange={(e) => setDlOn(e.target.checked)} />
          استثناء من يحمّل كثيراً من هدية المشاهدة
        </label>
        <p className="text-xs text-muted">جهاز أو عنوان تجاوز تحميله عبر البوابة الحد في أي 24 ساعة متتالية لا يُعطى صندوقاً طوال المدة، ويرى رسالتك. يُحسب في السيرفر بقاعدة «الجهاز أو العنوان» أو «الجهاز فقط» من الإعدادات.</p>
        <div className="flex flex-wrap items-end gap-3">
          {field(ids.dlGb, 'حد التحميل في 24 ساعة', dlGb, setDlGb, bad.dlGb, 'جيجابايت', 'decimal')}
          {field(ids.dlHours, 'مدة الاستثناء', dlHours, setDlHours, bad.dlHours, 'ساعة')}
        </div>
      </fieldset>

      <fieldset className="space-y-3 rounded-lg border border-line p-3">
        <legend className="px-1 text-sm font-medium">رسائل المشتركين</legend>
        {text(ids.note, 'شرح الهدية', 'يظهر في نافذة الصندوق وفي «كروتي». اتركه فارغاً فلا يظهر.', note, setNote, bad.note)}
        {text(ids.dlNote, 'رسالة الاستثناء', 'تظهر لمن استُثني لتحميله، عند خروجه من المشغّل وفي «كروتي»، ومعها متى تعود الهدية.', dlNote, setDlNote, bad.dlNote)}
      </fieldset>

      {bad.secs && <Problem>مدة المشاهدة صحيحة من 10 إلى 3600 ثانية.</Problem>}
      {bad.chance && <Problem>الاحتمال صحيح من 1 إلى 100.</Problem>}
      {bad.daily && <Problem>الحصة صحيحة من 0 إلى 100,000.</Problem>}
      {bad.dlGb && <Problem>حد التحميل من 0.5 إلى 1000 جيجابايت، بخطوات نصف جيجا (2 أو 2.5).</Problem>}
      {bad.dlHours && <Problem>مدة الاستثناء صحيحة من 1 إلى 168 ساعة.</Problem>}
      {(bad.note || bad.dlNote) && <Problem>الرسالة حتى {count(NOTE_MAX)} حرف.</Problem>}
      {Object.entries(errors).map(([k, v]) => (
        <Problem key={k}>{k === '' ? v : `القيمة مرفوضة (${k}): ${v}`}</Problem>
      ))}
      <div className="flex flex-wrap items-center gap-3">
        <button type="submit" disabled={save.isPending || anyBad || Object.keys(changes).length === 0} className={MAIN}>
          {save.isPending ? 'يُحفظ…' : 'حفظ هدية المشاهدة'}
        </button>
        {ok && (
          <span role="status" className="text-sm text-ok">
            حُفظ. يسري من الرمية التالية.
          </span>
        )}
      </div>
    </form>
  );
}

function MethodsTab({ data, go, goRaffle }: { data: Overview; go: () => void; goRaffle: () => void }) {
  // keyed by what is saved: after a save the form starts again from the stored values
  const k = JSON.stringify(data.lucky.settings);
  return (
    <div className="space-y-4">
      <LuckyCard key={k} lucky={data.lucky} pools={data.pools} />
      <TreasureCard key={JSON.stringify(data.treasure.settings)} treasure={data.treasure} pools={data.pools} />
      <PredictCard predict={data.predict} go={go} />
      <RaffleCard raffle={data.raffle} go={goRaffle} />
    </div>
  );
}

// ---------------------------------------------------------------- الإعدادات
function SettingsForm({ initial }: { initial: CardSettings }) {
  const qc = useQueryClient();
  const [capOn, setCapOn] = useState(initial.dailyCap > 0);
  const [cap, setCap] = useState(String(initial.dailyCap > 0 ? initial.dailyCap : 20));
  const [block, setBlock] = useState(initial.repeatBlock);
  const [days, setDays] = useState(String(initial.repeatDays));
  const [by, setBy] = useState<RepeatBy>(initial.repeatBy);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [ok, setOk] = useState(false);
  const ids = { cap: useId(), days: useId() };

  const whole = (v: string, min: number, max: number): number | null => (/^\d{1,6}$/.test(v.trim()) && Number(v) >= min && Number(v) <= max ? Number(v) : null);
  const capValue = capOn ? whole(cap, 1, 100_000) : 0;
  const daysValue = whole(days, 1, 365);
  const changes: Record<string, unknown> = {};
  if (capValue !== null && capValue !== initial.dailyCap) changes['cards.daily_cap'] = capValue;
  if (block !== initial.repeatBlock) changes['cards.repeat_block'] = block;
  if (daysValue !== null && daysValue !== initial.repeatDays) changes['cards.repeat_days'] = daysValue;
  if (by !== initial.repeatBy) changes['cards.repeat_by'] = by;
  const bad = { cap: capValue === null, days: block && daysValue === null };

  const save = useMutation({
    mutationFn: () => adminApi.put('/api/admin/settings', { changes }),
    onSuccess: () => {
      setErrors({});
      setOk(true);
      void qc.invalidateQueries({ queryKey: KEY });
    },
    onError: (e) => {
      setOk(false);
      setErrors(e instanceof ApiError && e.details && typeof e.details === 'object' ? (e.details as Record<string, string>) : { '': said(e, 'تعذّر الحفظ، حاول مرة أخرى.') });
    },
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setOk(false);
    if (!bad.cap && !bad.days && Object.keys(changes).length) save.mutate();
  };
  const touched = () => setOk(false);

  return (
    <form onSubmit={submit} onChange={touched} className="space-y-5" aria-label="الإعدادات العامة للكروت">
      <fieldset className={`${CARD} space-y-3`}>
        <legend className="px-1 font-medium">السقف اليومي</legend>
        <p className="text-sm text-muted">أقصى ما تصرفه ساعة الحظ وهدية المشاهدة والقرعة معاً في اليوم الواحد (بتوقيت اليمن). جائزة القرعة تُحجز منه من لحظة فتح جولتها، في يوم إغلاقها. كروت توقّع المباراة خارجه: عددها تحدده لكل مباراة.</p>
        <label className="flex items-center gap-2 text-sm">
          <input type="radio" name="cap" checked={!capOn} onChange={() => setCapOn(false)} />
          مفتوح، بلا سقف
        </label>
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <label className="flex items-center gap-2">
            <input type="radio" name="cap" checked={capOn} onChange={() => setCapOn(true)} />
            لا يُصرف في اليوم أكثر من
          </label>
          <input id={ids.cap} inputMode="numeric" value={cap} disabled={!capOn} onChange={(e) => setCap(e.target.value)} aria-label="السقف اليومي بعدد الكروت" aria-invalid={capOn && bad.cap} className={`${INPUT} w-24 disabled:opacity-50`} />
          <span>كرت</span>
        </div>
        {capOn && bad.cap && <Problem>عدد صحيح من 1 إلى 100,000.</Problem>}
        {errors['cards.daily_cap'] && <Problem>القيمة مرفوضة: {errors['cards.daily_cap']}</Problem>}
      </fieldset>

      <fieldset className={`${CARD} space-y-3`}>
        <legend className="px-1 font-medium">منع تكرار السحب</legend>
        <p className="text-sm text-muted">من أخذ كرتاً من ساعة الحظ أو هدية المشاهدة أو القرعة لا يأخذ غيره منها قبل انقضاء المدة، وإن عاد خلالها رأى كرته السابق. كروت توقّع المباراة خارج هذه القاعدة.</p>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={block} onChange={(e) => setBlock(e.target.checked)} />
          منع التكرار مفعّل
        </label>
        <div className={`space-y-3 ${block ? '' : 'opacity-50'}`}>
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <label htmlFor={ids.days}>كرت واحد كل</label>
            <input id={ids.days} inputMode="numeric" value={days} disabled={!block} onChange={(e) => setDays(e.target.value)} aria-invalid={bad.days} className={`${INPUT} w-20`} />
            <span>يوماً</span>
          </div>
          {bad.days && <Problem>عدد صحيح من 1 إلى 365.</Problem>}
          {errors['cards.repeat_days'] && <Problem>القيمة مرفوضة: {errors['cards.repeat_days']}</Problem>}
          <div className="space-y-2 text-sm" role="radiogroup" aria-label="بماذا يُعرف الشخص">
            <p>بماذا يُعرف الشخص:</p>
            <label className="flex items-start gap-2">
              <input type="radio" name="by" className="mt-1" checked={by === 'either'} disabled={!block} onChange={() => setBy('either')} />
              <span>
                الجهاز أو العنوان، أيهما طابق
                <span className="block text-xs text-muted">الأشد: يُمنع الجهاز نفسه ولو تغيّر عنوانه، والعنوان نفسه ولو مُسحت بيانات المتصفح. إن أعطى الهوتسبوت العنوان لمشترك آخر خلال المدة مُنع هو أيضاً.</span>
              </span>
            </label>
            <label className="flex items-start gap-2">
              <input type="radio" name="by" className="mt-1" checked={by === 'device'} disabled={!block} onChange={() => setBy('device')} />
              <span>
                الجهاز فقط
                <span className="block text-xs text-muted">لشبكة تتغيّر فيها عناوين الهوتسبوت. من يمسح بيانات متصفحه يُعدّ جهازاً جديداً.</span>
              </span>
            </label>
          </div>
        </div>
        {!block && <p className="text-sm text-muted">وهو معطَّل يبقى حد واحد: كرت للشخص في ساعة الحظ الواحدة.</p>}
      </fieldset>

      <div className="flex flex-wrap items-center gap-3">
        <button type="submit" disabled={save.isPending || bad.cap || bad.days || Object.keys(changes).length === 0} className={MAIN}>
          {save.isPending ? 'يُحفظ…' : 'حفظ الإعدادات'}
        </button>
        {ok && (
          <span role="status" className="text-sm text-ok">
            حُفظت، وتسري من السحب التالي.
          </span>
        )}
        {errors[''] && <Problem>{errors['']}</Problem>}
      </div>
      <p className="text-xs text-faint">إعدادات كل طريقة توزيع (وقت ساعة الحظ وعددها، شروط هدية المشاهدة، مباريات التوقع) وفئتها تأتي مع الطريقة نفسها في الأجزاء التالية.</p>
    </form>
  );
}

// ---------------------------------------------------------------- سجل الفائزين
function WinsTable({ items }: { items: WinRow[] }) {
  return (
    <div className="relative overflow-x-auto rounded-card border border-line">
      <table className="w-full text-sm">
        <thead className="bg-surface-2 text-xs text-muted">
          <tr>
            <th scope="col" className="px-3 py-2 text-start font-normal">رقم الكرت</th>
            <th scope="col" className="px-3 py-2 text-start font-normal">الفئة</th>
            <th scope="col" className="px-3 py-2 text-start font-normal">طريقة الربح</th>
            <th scope="col" className="px-3 py-2 text-start font-normal">الوقت</th>
            <th scope="col" className="px-3 py-2 text-start font-normal">العنوان (IP)</th>
            <th scope="col" className="px-3 py-2 text-start font-normal">الجهاز</th>
          </tr>
        </thead>
        <tbody>
          {items.map((w) => (
            <tr key={w.id} className="border-t border-line">
              <td className="px-3 py-2 whitespace-nowrap">
                <Code>{w.code}</Code> <CopyCode code={w.code} />
              </td>
              <td className="px-3 py-2 whitespace-nowrap">{w.pool?.name ?? ownOf(w)}</td>
              <td className="px-3 py-2 whitespace-nowrap">
                {METHOD[w.method]}
                {w.match && <span className="block text-xs text-muted">{w.match}</span>}
                {w.raffle && <span className="block text-xs text-muted">{w.raffle}</span>}
              </td>
              <td className="px-3 py-2 whitespace-nowrap">{when(w.wonAt)}</td>
              <td className="px-3 py-2">
                <span dir="ltr">{w.ip}</span>
              </td>
              <td className="px-3 py-2 whitespace-nowrap">
                {DEVICE[w.device] ?? w.device}
                {w.deviceTag && (
                  <span dir="ltr" title="أول حروف معرّف المتصفح: يفرّق بين جوالين على عنوان واحد" className="ms-1.5 rounded bg-surface-2 px-1.5 py-0.5 font-mono text-xs text-muted">
                    {w.deviceTag}
                  </span>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function FindCard() {
  const [code, setCode] = useState('');
  const find = useMutation({ mutationFn: () => adminApi.post<CardInfo>('/api/admin/cards/find', { code: code.trim() }) });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (code.trim()) find.mutate();
  };
  const c = find.data;
  return (
    <section aria-labelledby="cards-find" className={`${CARD} space-y-3`}>
      <h2 id="cards-find" className="font-medium">
        أين هذا الكرت؟
      </h2>
      <p className="text-sm text-muted">لمشترك يقول إن كرته لم يعمل: اكتب الرقم كما هو لترى فئته، وهل صُرف، ولمن.</p>
      <form onSubmit={submit} className="flex flex-wrap items-center gap-2">
        <input value={code} onChange={(e) => setCode(e.target.value)} dir="ltr" aria-label="رقم الكرت" maxLength={64} autoComplete="off" className={`${INPUT} w-56 max-w-full font-mono`} />
        <button type="submit" disabled={find.isPending || !code.trim()} className={MAIN}>
          ابحث
        </button>
      </form>
      {find.isError && <Problem>{find.error instanceof ApiError && find.error.code === 'VALIDATION' ? 'هذا ليس رقم كرت: 3 إلى 64 حرفاً لاتينياً أو رقماً، بلا مسافة.' : said(find.error, 'تعذّر البحث.')}</Problem>}
      {c && !find.isError && (
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm" aria-label="حالة الكرت">
          <dt className="text-muted">الكرت</dt>
          <dd>
            <Code>{c.code}</Code>
          </dd>
          <dt className="text-muted">الحالة</dt>
          <dd className="font-medium">
            {c.status === 'reserved' && c.raffle != null ? 'محجوز لقرعة' : STATUS[c.status]}
            {c.match && <span className="font-normal text-muted"> · {c.match}</span>}
            {c.raffle && <span className="font-normal text-muted"> · {c.raffle}</span>}
          </dd>
          <dt className="text-muted">الفئة</dt>
          <dd>{c.pool?.name ?? ownOf(c)}</dd>
          <dt className="text-muted">الدفعة</dt>
          <dd>
            رُفعت {when(c.batch.createdAt)}
            {c.batch.label && <> · {c.batch.label}</>}
            {c.batch.fileName && (
              <>
                {' '}
                · <bdi>{c.batch.fileName}</bdi>
              </>
            )}
          </dd>
          {c.win && (
            <>
              <dt className="text-muted">صُرف</dt>
              <dd>
                {when(c.win.wonAt)} · {METHOD[c.win.method]} · <span dir="ltr">{c.win.ip}</span> · {DEVICE[c.win.device] ?? c.win.device}
              </dd>
            </>
          )}
        </dl>
      )}
    </section>
  );
}

function WinsTab({ pools, params, change }: { pools: Pool[]; params: URLSearchParams; change: (next: Record<string, string | null>, keepPage?: boolean) => void }) {
  const day = params.get('day') ?? '';
  const method = params.get('method') ?? '';
  const pool = params.get('pool') ?? '';
  const ip = params.get('ip') ?? '';
  const offset = /^\d{1,9}$/.test(params.get('offset') ?? '') ? Number(params.get('offset')) : 0;
  const [ipDraft, setIpDraft] = useState(ip);
  const query = { ...(day && { day }), ...(method && { method }), ...(pool && { pool }), ...(ip && { ip }), offset, limit: WINS_PAGE };
  const q = useQuery({ queryKey: [...KEY, 'wins', query], queryFn: () => adminApi.get<WinsData>('/api/admin/cards/wins', { query }), staleTime: 0, placeholderData: (prev) => prev });
  const filtered = Boolean(day || method || pool || ip);
  const ids = { day: useId(), method: useId(), pool: useId(), ip: useId() };
  const d = q.data;
  return (
    <div className="space-y-5">
      <FindCard />
      <section aria-labelledby="cards-wins" className="space-y-3">
        <h2 id="cards-wins" className="font-medium">
          سجل الفائزين
        </h2>
        <form
          className="flex flex-wrap items-end gap-3"
          aria-label="تصفية السجل"
          onSubmit={(e) => {
            e.preventDefault();
            change({ ip: ipDraft.trim() || null });
          }}
        >
          <div className="flex flex-col gap-1">
            <label htmlFor={ids.day} className="text-xs text-muted">
              اليوم
            </label>
            <input id={ids.day} type="date" value={day} onChange={(e) => change({ day: e.target.value || null })} className={INPUT} />
          </div>
          <div className="flex flex-col gap-1">
            <label htmlFor={ids.method} className="text-xs text-muted">
              الطريقة
            </label>
            <select id={ids.method} value={method} onChange={(e) => change({ method: e.target.value || null })} className={INPUT}>
              <option value="">كل الطرق</option>
              {(Object.keys(METHOD) as Method[]).map((m) => (
                <option key={m} value={m}>
                  {METHOD[m]}
                </option>
              ))}
            </select>
          </div>
          <div className="flex flex-col gap-1">
            <label htmlFor={ids.pool} className="text-xs text-muted">
              الفئة
            </label>
            <select id={ids.pool} value={pool} onChange={(e) => change({ pool: e.target.value || null })} className={INPUT}>
              <option value="">كل الفئات</option>
              {pools.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </div>
          <div className="flex flex-col gap-1">
            <label htmlFor={ids.ip} className="text-xs text-muted">
              العنوان (IP)
            </label>
            <input id={ids.ip} dir="ltr" value={ipDraft} onChange={(e) => setIpDraft(e.target.value)} placeholder="10.9.67.3" maxLength={45} className={`${INPUT} w-36`} />
          </div>
          <button type="submit" className={SOFT}>
            بحث بالعنوان
          </button>
          {filtered && (
            <button
              type="button"
              onClick={() => {
                setIpDraft('');
                change({ day: null, method: null, pool: null, ip: null });
              }}
              className={SOFT}
            >
              كل السجل
            </button>
          )}
        </form>
        {q.isPending ? (
          <Spinner />
        ) : q.isError ? (
          q.error instanceof ApiError && q.error.code === 'VALIDATION' ? (
            <Problem>قيمة في التصفية غير صالحة (العنوان يُكتب أرقاماً ونقاطاً).</Problem>
          ) : (
            <ErrorState error={q.error} onRetry={() => void q.refetch()} />
          )
        ) : d && d.items.length === 0 ? (
          <p className="text-sm text-muted">{filtered ? 'لا فائز يطابق هذه التصفية.' : 'لم يُصرف أي كرت بعد.'}</p>
        ) : (
          d && (
            <>
              <p className="text-sm text-muted" role="status">
                {filtered ? 'يطابق التصفية' : 'المصروف'}: {count(d.total)}
                {d.total > d.items.length && ` · المعروض ${count(d.offset + 1)} إلى ${count(d.offset + d.items.length)}`}
              </p>
              <WinsTable items={d.items} />
              {d.total > WINS_PAGE && (
                <div className="flex gap-2">
                  <button type="button" disabled={d.offset === 0} onClick={() => change({ offset: d.offset - WINS_PAGE > 0 ? String(d.offset - WINS_PAGE) : null }, true)} className={SOFT}>
                    الأحدث
                  </button>
                  <button type="button" disabled={d.offset + d.items.length >= d.total} onClick={() => change({ offset: String(d.offset + WINS_PAGE) }, true)} className={SOFT}>
                    الأقدم
                  </button>
                </div>
              )}
            </>
          )
        )}
      </section>
    </div>
  );
}

// ---------------------------------------------------------------- the page
export default function Cards() {
  const [params, setParams] = useSearchParams();
  const tab: Tab = TABS.find((t) => t.value === params.get('tab'))?.value ?? 'overview';
  const change = (next: Record<string, string | null>, keepPage = false) => {
    const p = new URLSearchParams(params);
    for (const [k, v] of Object.entries(next)) {
      if (v === null || v === '') p.delete(k);
      else p.set(k, v);
    }
    if (!keepPage) p.delete('offset');
    setParams(p, { replace: true });
  };
  // another tab: its own filters do not follow
  const go = (t: Tab) => setParams(t === 'overview' ? {} : { tab: t }, { replace: true });
  const q = useQuery({ queryKey: OVERVIEW_KEY, queryFn: () => adminApi.get<Overview>('/api/admin/cards'), staleTime: 0, refetchInterval: 30_000 });

  return (
    <section className="space-y-5">
      <header className="space-y-1">
        <h1 className="text-xl font-bold">الكروت المجانية</h1>
        <p className="text-sm text-muted">كروت شبكتك التي توزّعها البوابة على المشتركين: ارفعها في فئات، وحدّد السقف ومنع التكرار، وتابع من أخذ ماذا.</p>
      </header>
      {q.isPending ? (
        <Spinner />
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      ) : (
        <>
          <MainSwitch settings={q.data.settings} />
          <div className="flex flex-wrap gap-2" role="group" aria-label="أقسام الصفحة">
            {TABS.map((t) => (
              <button key={t.value} type="button" aria-pressed={tab === t.value} onClick={() => go(t.value)} className={chip(tab === t.value)}>
                {t.label}
              </button>
            ))}
          </div>
          {tab === 'overview' && <OverviewTab data={q.data} go={go} />}
          {tab === 'pools' && (
            <div className="space-y-5">
              <PoolsList pools={q.data.pools} />
              <UploadBox pools={q.data.pools} />
              <Batches />
            </div>
          )}
          {tab === 'methods' && <MethodsTab data={q.data} go={() => go('predictions')} goRaffle={() => go('raffle')} />}
          {tab === 'predictions' && <PredictionsTab pools={q.data.pools} predict={q.data.predict} />}
          {tab === 'raffle' && <RaffleTab pools={q.data.pools} />}
          {tab === 'settings' && <SettingsForm initial={q.data.settings} />}
          {tab === 'wins' && <WinsTab pools={q.data.pools} params={params} change={change} />}
        </>
      )}
    </section>
  );
}

// T135.1 — «نافذة الهوتسبوت» (FR-1617; contract 6.12; decision ق-12): what the MikroTik's sign-in
// pages show around the card (a thin line in login.html, the window after the card is accepted in
// alogin.html, a line in status.html), read from the public file the backend writes.
//
// The switch (hotspot.promo.enabled): off, the pages show nothing at all. The general text
// (hotspot.promo.note, 0-200 characters): the window's line above the portal's link. The hours
// before the window shows the same offer again on the same phone (hotspot.promo.cap_hours; 0: every
// sign-in). Then what the pages are told now, as the file says it within seconds: each match open
// for predictions with its text, or the portal's link alone. Saved like every setting (PUT
// /api/admin/settings); the file follows at once.

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useId, useState } from 'react';
import { ApiError } from '../lib/api';
import { adminApi, ADMIN_KEY } from './api';

export interface PromoItem {
  key: string;
  kind: string;
  where: string[];
  title: string;
  sub: string;
  body: string | null;
  until: number;
  countdownTo: number;
  cap: number;
  cta: { label: string; path: string };
}
export interface HotspotAdmin {
  promo: { v: number; ttl: number; on: boolean; note: string | null; items: PromoItem[] };
  settings: { enabled: boolean; note: string; capHours: number };
  path: string;
  file: { file: string; writtenAt: string | null; builtAt: string | null; error: string | null } | null;
}

export const HOTSPOT_KEY = [ADMIN_KEY, 'hotspot'] as const;
/** The registry's limits (backend settings/registry.ts). */
export const NOTE_MAX = 200;
export const CAP_MAX = 72;

const CARD = 'rounded-card border border-line bg-surface px-4 py-3';
const MAIN = 'rounded-full bg-accent px-4 py-1.5 text-sm font-medium text-accent-ink disabled:opacity-50';
const SOFT = 'rounded-full bg-surface-2 px-3 py-1 text-xs hover:bg-line disabled:opacity-50';
const INPUT = 'rounded-lg border border-line bg-surface-2 px-3 py-1.5 text-sm';
const chars = (t: string): number => [...t.trim()].length;
const whole = (v: string, min: number, max: number): number | null => (/^\d{1,3}$/.test(v.trim()) && Number(v) >= min && Number(v) <= max ? Number(v) : null);
const said = (e: unknown, fallback: string): string => (e instanceof ApiError ? e.message : fallback);
/** «9 ديسمبر، 9:00 م» on the Yemen clock. */
const yemen = (iso: string): string =>
  new Date(iso).toLocaleString('ar', { timeZone: 'Asia/Aden', numberingSystem: 'latn', day: 'numeric', month: 'long', hour: 'numeric', minute: '2-digit' });

export default function Hotspot() {
  const q = useQuery({ queryKey: HOTSPOT_KEY, queryFn: () => adminApi.get<HotspotAdmin>('/api/admin/hotspot'), refetchInterval: 15_000 });
  if (q.isPending) return <p className="text-sm text-muted">يُحمَّل…</p>;
  if (q.isError) return <p className="text-sm text-danger">{said(q.error, 'تعذّر تحميل الصفحة، حاول مرة أخرى.')}</p>;
  const d = q.data;
  return (
    <div className="space-y-4">
      <p className="text-sm text-muted">
        ما تعرضه صفحات دخول الهوتسبوت في الميكروتك حول الكرت: شريط خفيف في صفحة الدخول، ونافذة بعد قبول الكرت فيها توقّع المباراة المفتوح ورابط الاستراحة، وشريط في صفحة الحالة. إن لم يكن توقّع مفتوح، أو تعذّر الوصول إلى الاستراحة خلال ثانية ونصف، تظهر النافذة برابط الاستراحة وحده، ولا يتأخر دخول المشترك للإنترنت أبداً.
      </p>
      <Settings s={d.settings} />
      <Now d={d} />
    </div>
  );
}

function Settings({ s }: { s: HotspotAdmin['settings'] }) {
  const qc = useQueryClient();
  const noteId = useId();
  const capId = useId();
  const [note, setNote] = useState(s.note);
  const [cap, setCap] = useState(String(s.capHours));
  const [ok, setOk] = useState(false);
  const n = whole(cap, 0, CAP_MAX);
  const toggle = useMutation({
    mutationFn: () => adminApi.put('/api/admin/settings', { changes: { 'hotspot.promo.enabled': !s.enabled } }),
    onSettled: () => void qc.invalidateQueries({ queryKey: HOTSPOT_KEY }),
  });
  const save = useMutation({
    mutationFn: () => adminApi.put('/api/admin/settings', { changes: { 'hotspot.promo.note': note, 'hotspot.promo.cap_hours': n } }),
    onSuccess: () => {
      setOk(true);
      // as the server keeps it
      setNote(note.trim());
      void qc.invalidateQueries({ queryKey: HOTSPOT_KEY });
    },
  });
  // the server keeps a text trimmed: spaces around it are no change
  const changed = note.trim() !== s.note || n !== s.capHours;
  const tooLong = chars(note) > NOTE_MAX;
  return (
    <section aria-labelledby="hs-settings" className={`${CARD} space-y-3`}>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <h2 id="hs-settings" className="font-medium">
          نافذة الهوتسبوت
        </h2>
        <span className={`text-sm ${s.enabled ? 'text-ok' : 'text-warn'}`}>{s.enabled ? 'تعمل' : 'موقوفة: لا تعرض صفحات الدخول شيئاً'}</span>
        <button
          type="button"
          role="switch"
          aria-checked={s.enabled}
          aria-label="تشغيل نافذة الهوتسبوت"
          disabled={toggle.isPending}
          onClick={() => toggle.mutate()}
          className={`ms-auto ${s.enabled ? SOFT : MAIN}`}
        >
          {s.enabled ? 'إيقاف' : 'تشغيل'}
        </button>
      </div>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (changed && !tooLong && n !== null && !save.isPending) save.mutate();
        }}
        onChange={() => setOk(false)}
        className="space-y-3"
      >
        <div className="flex min-w-0 flex-col gap-1">
          <label htmlFor={noteId} className="text-xs text-muted">
            النص العام في النافذة
          </label>
          <textarea id={noteId} rows={2} value={note} onChange={(e) => setNote(e.target.value)} aria-invalid={tooLong} aria-describedby={`${noteId}-n`} className={`${INPUT} w-full`} />
          <span id={`${noteId}-n`} className={`text-xs ${tooLong ? 'text-danger' : 'text-muted'}`}>
            يظهر فوق رابط الاستراحة في النافذة، مع التوقع أو بدونه. فارغ: لا شيء. <span dir="ltr">{chars(note)}/{NOTE_MAX}</span>
          </span>
        </div>
        <div className="flex min-w-0 flex-col gap-1">
          <label htmlFor={capId} className="text-xs text-muted">
            لا يُعاد عرض التوقع نفسه في النافذة على الجوال نفسه قبل (ساعات)
          </label>
          <input id={capId} inputMode="numeric" value={cap} onChange={(e) => setCap(e.target.value)} aria-invalid={n === null} className={`${INPUT} w-24`} />
          <span className="text-xs text-muted">0: في كل دخول. بعد عرضه تظهر النافذة برابط الاستراحة ونصك فقط حتى تمر المدة، ويبقى الشريطان في صفحتي الدخول والحالة.</span>
          {n === null && <p className="text-sm text-danger">{`المدة عدد صحيح من 0 إلى ${CAP_MAX} ساعة.`}</p>}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button type="submit" disabled={!changed || tooLong || n === null || save.isPending} className={MAIN}>
            {save.isPending ? 'يُحفظ…' : 'احفظ'}
          </button>
          {ok && (
            <span role="status" className="text-sm text-ok">
              حُفظ.
            </span>
          )}
        </div>
      </form>
      {(toggle.isError || save.isError) && <p className="text-sm text-danger">{said(toggle.error ?? save.error, 'تعذّر الحفظ، حاول مرة أخرى.')}</p>}
    </section>
  );
}

function Now({ d }: { d: HotspotAdmin }) {
  const p = d.promo;
  return (
    <section aria-labelledby="hs-now" className={`${CARD} space-y-3`}>
      <h2 id="hs-now" className="font-medium">
        ما تراه صفحات الدخول الآن
      </h2>
      {!p.on ? (
        <p className="text-sm text-warn">لا شيء: النافذة موقوفة، أو الاستراحة في وضع الصيانة.</p>
      ) : (
        <>
          {p.note && <p className="whitespace-pre-line text-sm">{p.note}</p>}
          {p.items.length === 0 ? (
            <p className="text-sm text-muted">لا توقّع مفتوح الآن: تظهر النافذة برابط الاستراحة ونصك فقط. يظهر التوقع هنا وحده حين تفتح مباراة للتوقع في «الكروت المجانية».</p>
          ) : (
            <ul aria-label="العروض" className="space-y-2">
              {p.items.map((x) => (
                <li key={x.key} className="space-y-1 rounded-xl border border-line bg-surface-2 p-3">
                  <p className="font-bold">{x.title}</p>
                  <p className="text-xs text-muted">{x.sub}</p>
                  {x.body && <p className="whitespace-pre-line text-sm">{x.body}</p>}
                  <p className="text-xs text-muted">يختفي عند الصافرة · زر «{x.cta.label}» يفتح بطاقة «توقّع واربح» في الاستراحة</p>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
      <div className="space-y-1 border-t border-line pt-3 text-xs text-muted">
        <p>
          تقرؤه صفحات الميكروتك من <span dir="ltr">{d.path}</span> على عنوان الاستراحة، ويُحدَّث خلال ثوانٍ من أي تغيير، ولا يذكر عدد المتوقعين ولا الكروت ولا طريقة التوزيع.
        </p>
        {d.file === null ? (
          <p className="text-warn">هذه الخلفية لا تكتب الملف.</p>
        ) : d.file.error ? (
          <p role="alert" className="text-danger">
            تعذّرت كتابة الملف: <span dir="ltr">{d.file.error}</span>
          </p>
        ) : (
          <p>آخر تغيير للملف: {d.file.writtenAt ? yemen(d.file.writtenAt) : 'لم يُكتب بعد'}</p>
        )}
      </div>
    </section>
  );
}

// Decision ق-05 — "ربط ومزامنة" and "مزامنة مكتبة" on the page of NAS folders (contract 6.8).
//
// For the person who put a new folder on the NAS and is not a technician:
//   - LinkControl   on a folder no library holds: the one library it may go to (or a choice when
//                   nothing suggests one), a button, and one more press to confirm. What the
//                   backend's guards refuse comes back as a plain Arabic sentence.
//   - OpRunning     the operation that runs now, step by step
//   - OpResult      the proof: was the folder added, how many of its files reached the portal
//                   ("12 من 12 ملف"), and the titles that showed up, each a link to its page
//   - SyncBox       "مزامنة مكتبة" for a folder put inside a folder a library already holds: the
//                   whole library, or (ق-05.14) one folder of it alone, picked from the library's
//                   own folders or typed
//   - RecentOps     the last operations, each with its proof
// The page never creates a library and nothing is ever written to the NAS.

import { useQuery } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { ApiError } from '../lib/api';
import { count, counted, FILES, FOLDERS, TITLES } from '../lib/format';
import { ADMIN_KEY, adminApi } from './api';

export interface LinkInfo {
  /** The plan decided its library: this one and no other. */
  library: string | null;
  /** The plan does not name it: the person chooses among every library. */
  choose: boolean;
  /** The libraries of the folders beside it: listed first and marked, never binding (ق-05.11). */
  near: string[];
  /** Why this folder is not linked from here at all. */
  refused: string | null;
}
export interface LibraryRef {
  sectionId: number;
  name: string;
  kind: string;
}
export interface TitleRef {
  id: string;
  name: string;
  kind: string;
}
export interface LinkProof {
  added: boolean;
  scan: 'library' | 'all';
  nasFiles: number;
  nasCounted: boolean;
  portalFiles: number;
  missingCount: number;
  missing: string[];
  titleCount: number;
  titles: TitleRef[];
  // The three below are absent in operations kept from before they existed (2026-12-06).
  /** ق-05.12: the year folders inside it that were added one by one; null: the folder itself. */
  each?: string[] | null;
  notAdded?: string[];
  /** ق-05.13: written into the libraries plan, there already, or not written. */
  plan?: 'recorded' | 'already' | 'failed' | null;
  visible: boolean;
}
export interface SyncProof {
  newTitleCount: number;
  newTitles: TitleRef[];
  newFiles: number;
  notShownCount: number;
  notShown: { name: string; path: string; library: string; files: number }[];
  checkedAll: boolean;
}
/** ق-05.14: one folder inside a library, read by Jellyfin alone. */
export interface FolderProof {
  folder: true;
  nasFiles: number;
  nasCounted: boolean;
  portalBefore: number;
  portalFiles: number;
  missingCount: number;
  missing: string[];
  titleCount: number;
  titles: TitleRef[];
  waitedS: number;
  delayS: number;
  complete: boolean;
}
/** What GET /api/admin/nas-folders/browse answers: the folders to pick from. */
export interface Browse {
  sectionId: number;
  library: string;
  path: string | null;
  parent: string | null;
  atTop: boolean;
  folders: { name: string; path: string }[];
}
export type OpStatus = 'running' | 'ok' | 'partial' | 'failed' | 'interrupted';
export interface NasOp {
  id: number;
  kind: 'link' | 'sync';
  status: OpStatus;
  step: 'add' | 'scan' | 'scan_all' | 'verify' | 'done';
  folder: { id: number | null; path: string; name: string } | null;
  library: string | null;
  sectionId: number | null;
  message: string | null;
  scanProgress: number | null;
  scanPhase: 'scan' | 'sync' | null;
  /** While a folder sync waits for Jellyfin: the folder's files in the catalogue so far. */
  folderProgress?: { portalFiles: number; nasFiles: number | null; delayS: number } | null;
  result: LinkProof | SyncProof | FolderProof | null;
  startedAt: string;
  finishedAt: string | null;
  startedBy: string | null;
}
export interface Linking {
  libraries: LibraryRef[];
  running: NasOp | null;
  recent: NasOp[];
}

const isLinkProof = (r: LinkProof | SyncProof | FolderProof): r is LinkProof => 'added' in r;
const isFolderProof = (r: LinkProof | SyncProof | FolderProof): r is FolderProof => 'folder' in r;
const stamp = (iso: string): string => new Date(Date.parse(iso) + 3 * 3600_000).toISOString().slice(0, 16).replace('T', ' ');
const ltrPath = (path: string): ReactNode => (
  <span dir="ltr" className="break-all text-xs">
    {path.split(/([\\/]+)/).map((part, i) => (i % 2 ? part : <bdi key={i}>{part}</bdi>))}
  </span>
);
/** What an operation is about, in a few words. */
export const opTitle = (op: Pick<NasOp, 'kind' | 'folder' | 'library'>): string =>
  op.kind === 'link'
    ? `ربط «${op.folder?.name ?? ''}» بمكتبة «${op.library ?? ''}»`
    : op.folder
      ? `مزامنة مجلد «${op.folder.name}» وحده من مكتبة «${op.library ?? ''}»`
      : op.library
        ? `مزامنة مكتبة «${op.library}»`
        : 'مزامنة كل المكتبات';

export const STATUS_TEXT: Record<OpStatus, string> = { running: 'جارية', ok: 'تمّت', partial: 'تمّت وفيها نقص', failed: 'لم تنجح', interrupted: 'قُطعت' };
const STATUS_CLASS: Record<OpStatus, string> = { running: 'text-accent', ok: 'text-ok', partial: 'text-warn', failed: 'text-danger', interrupted: 'text-warn' };
const BOX_CLASS: Record<OpStatus, string> = {
  running: 'border-accent/50 bg-accent/5',
  ok: 'border-ok/50 bg-ok/5',
  partial: 'border-warn/50 bg-warn/5',
  failed: 'border-danger/50 bg-danger/5',
  interrupted: 'border-warn/50 bg-warn/5',
};

// ------------------------------------------------------------------ the button on a folder

/** What a library holds, beside its name in the list: the mistake to avoid is a series put among films. */
export const KIND_TEXT: Record<string, string> = { series: 'مسلسلات', movies: 'أفلام', clips: 'مقاطع', audio: 'صوتيات' };
const optionText = (l: LibraryRef): string => (KIND_TEXT[l.kind] ? `${l.name} (${KIND_TEXT[l.kind]})` : l.name);

/** "ربط ومزامنة" for one folder. `busy`: an operation runs, or a request is on its way. */
export function LinkControl(p: { folder: { id: number; name: string }; link: LinkInfo | null; libraries: LibraryRef[]; busy: boolean; onLink: (folderId: number, library: string | undefined) => void }) {
  const { link } = p;
  // the neighbours that exist as libraries, first; one neighbour alone is offered already chosen
  const near = p.libraries.filter((l) => link?.near.includes(l.name));
  const others = p.libraries.filter((l) => !link?.near.includes(l.name));
  const [chosen, setChosen] = useState(near.length === 1 ? (near[0] as LibraryRef).name : '');
  const [asking, setAsking] = useState(false);
  if (!link) return null;
  if (link.refused) return <p className="text-sm text-muted">لا يُربط من هنا: {link.refused}</p>;
  const library = link.library ?? chosen;
  const selectId = `nas-link-library-${p.folder.id}`;
  const farFromNeighbours = link.library === null && near.length > 0 && !near.some((l) => l.name === library);

  if (asking && library) {
    return (
      <div role="group" aria-label={`تأكيد ربط ${p.folder.name}`} className="space-y-2 rounded-lg border border-accent/50 bg-bg p-3 text-sm">
        <p>
          سيُضاف مجلد «<bdi>{p.folder.name}</bdi>» إلى مكتبة «{library}» ويُسجَّل في خطة المكتبات، ثم تُفحص هذه المكتبة وتُزامَن البوابة، ويُعرض لك ما ظهر. لا شيء يُكتب على الـ <span dir="ltr">NAS</span>.
        </p>
        {p.libraries.find((l) => l.name === library)?.kind === 'series' && <p className="text-muted">إن كان فيه مجلدات سنوات (2023، 2024…) أُضيف كل مجلد سنة وحده، حتى لا تظهر السنة مسلسلاً.</p>}
        {farFromNeighbours && (
          <p className="text-warn">
            تنبيه: المجلدات التي بجانبه تتبع {near.map((l) => `«${l.name}»`).join(' و')}، لا «{library}». تأكد أن «{library}» هي مكتبته قبل التأكيد.
          </p>
        )}
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            disabled={p.busy}
            onClick={() => {
              setAsking(false);
              p.onLink(p.folder.id, link.library === null ? library : undefined);
            }}
            className="rounded-full bg-accent px-4 py-1.5 font-medium text-accent-ink disabled:opacity-60"
          >
            تأكيد الربط
          </button>
          <button type="button" onClick={() => setAsking(false)} className="rounded-full bg-surface-2 px-4 py-1.5">
            إلغاء
          </button>
        </div>
      </div>
    );
  }
  return (
    <div className="flex flex-wrap items-center gap-2 text-sm">
      {link.library !== null ? (
        <span>يُربط بمكتبة «{link.library}»</span>
      ) : (
        <>
          <label htmlFor={selectId}>مكتبته:</label>
          <select id={selectId} value={chosen} onChange={(e) => setChosen(e.target.value)} className="max-w-full rounded-lg border border-line bg-bg px-2 py-1.5">
            <option value="">اختر…</option>
            {near.length > 0 ? (
              <>
                <optgroup label="مكتبات المجلدات المجاورة">
                  {near.map((l) => (
                    <option key={l.name} value={l.name}>
                      {optionText(l)}
                    </option>
                  ))}
                </optgroup>
                <optgroup label="كل المكتبات الأخرى">
                  {others.map((l) => (
                    <option key={l.name} value={l.name}>
                      {optionText(l)}
                    </option>
                  ))}
                </optgroup>
              </>
            ) : (
              others.map((l) => (
                <option key={l.name} value={l.name}>
                  {optionText(l)}
                </option>
              ))
            )}
          </select>
        </>
      )}
      <button
        type="button"
        disabled={p.busy || !library}
        onClick={() => setAsking(true)}
        aria-label={`ربط ومزامنة: ${p.folder.name}`}
        className="rounded-full bg-accent px-4 py-1.5 font-medium text-accent-ink disabled:opacity-60"
      >
        ربط ومزامنة
      </button>
    </div>
  );
}

// ------------------------------------------------------------------ the operation that runs

type StepState = 'done' | 'now' | 'next';
function Step({ state, children }: { state: StepState; children: ReactNode }) {
  return (
    <li className={`flex items-baseline gap-2 ${state === 'next' ? 'text-faint' : ''}`}>
      <span aria-hidden="true" className={`w-4 shrink-0 text-center ${state === 'done' ? 'text-ok' : state === 'now' ? 'text-accent' : ''}`}>
        {state === 'done' ? '✓' : state === 'now' ? '●' : '○'}
      </span>
      <span className={state === 'now' ? 'font-medium' : ''}>
        {children}
        <span className="sr-only">{state === 'done' ? ' (انتهت)' : state === 'now' ? ' (الآن)' : ' (لم تبدأ)'}</span>
      </span>
    </li>
  );
}

/** Brings a box that just appeared to where the person looks (the button pressed may be far down the page). */
export const intoView = (el: HTMLElement | null): void => el?.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' });

/** The steps of a running operation, with Jellyfin's own progress while it scans. */
export function OpRunning({ op }: { op: NasOp }) {
  if (op.kind === 'sync' && op.folder) return <FolderRunning op={op} />;
  const order: NasOp['step'][] = op.kind === 'link' ? ['add', 'scan', 'verify'] : ['scan', 'verify'];
  // "scan_all" is the scan step again, of every library
  const step = op.step === 'scan_all' ? 'scan' : op.step;
  const at = order.indexOf(step);
  const state = (s: NasOp['step']): StepState => (order.indexOf(s) < at ? 'done' : s === step ? 'now' : 'next');
  const all = op.step === 'scan_all' || (op.kind === 'sync' && op.library === null);
  const scanning = state('scan') === 'now';
  // left to right by itself: inside the Arabic line the sign would jump before the number
  const progress = scanning && op.scanPhase === 'scan' && op.scanProgress !== null ? (
      <>
        {' '}
        <bdi dir="ltr">{Math.floor(op.scanProgress)}%</bdi>
      </>
    ) : null;
  return (
    <section ref={intoView} aria-labelledby="nas-op-running" className={`space-y-3 rounded-card border p-4 text-sm ${BOX_CLASS.running}`}>
      <h2 id="nas-op-running" className="font-medium">
        جارٍ الآن: {opTitle(op)}
      </h2>
      <ol role="status" className="space-y-1">
        {op.kind === 'link' && <Step state={state('add')}>إضافة المسار إلى المكتبة في Jellyfin</Step>}
        <Step state={scanning && op.scanPhase === 'sync' ? 'done' : state('scan')}>
          {all ? 'Jellyfin يفحص كل المكتبات' : `Jellyfin يفحص مكتبة «${op.library ?? ''}»`}
          {progress}
        </Step>
        <Step state={scanning ? (op.scanPhase === 'sync' ? 'now' : 'next') : state('scan')}>مزامنة البوابة</Step>
        <Step state={state('verify')}>التحقق: عدّ ما ظهر في البوابة</Step>
      </ol>
      {op.kind === 'link' && op.step === 'scan_all' && <p className="text-muted">فحص المكتبة وحدها لم يقرأ المجلد الجديد، فيُفحص الآن كل المكتبات مرة واحدة. قد يطول.</p>}
      <p className="text-xs text-muted">يمكنك ترك الصفحة؛ العملية تكمل على السيرفر والنتيجة تبقى هنا.</p>
    </section>
  );
}

/** ق-05.14: a folder sync has no progress from Jellyfin; the files arriving in the portal are the progress. */
function FolderRunning({ op }: { op: NasOp }) {
  const verifying = op.step === 'verify';
  const live = op.folderProgress ?? null;
  return (
    <section ref={intoView} aria-labelledby="nas-op-running" className={`space-y-3 rounded-card border p-4 text-sm ${BOX_CLASS.running}`}>
      <h2 id="nas-op-running" className="font-medium">
        جارٍ الآن: {opTitle(op)}
      </h2>
      <ol role="status" className="space-y-1">
        <Step state="done">إبلاغ Jellyfin بالمجلد</Step>
        <Step state={verifying ? 'done' : 'now'}>
          Jellyfin يقرأ هذا المجلد وحده، والبوابة تجلب ما قرأه
          {live && (
            <>
              : ظهر <bdi dir="ltr">{count(live.portalFiles)}</bdi>
              {live.nasFiles !== null && (
                <>
                  {' '}
                  من <bdi dir="ltr">{count(live.nasFiles)}</bdi>
                </>
              )}{' '}
              ملف
            </>
          )}
        </Step>
        <Step state={verifying ? 'now' : 'next'}>التحقق: عدّ ما ظهر في البوابة</Step>
      </ol>
      <p className="text-muted">
        Jellyfin ينتظر {live ? count(live.delayS) : 'نحو 60'} ثانية قبل أن يبدأ القراءة، ولا يُعلن انتهاءها: ننتظر حتى تظهر ملفات المجلد كلها، أو حتى يتوقف وصول الجديد. المكتبة نفسها لا تُفحص.
      </p>
      <p className="text-xs text-muted">يمكنك ترك الصفحة؛ العملية تكمل على السيرفر والنتيجة تبقى هنا.</p>
    </section>
  );
}

// ------------------------------------------------------------------ the proof

function Proof({ ok, children }: { ok: boolean | 'warn'; children: ReactNode }) {
  return (
    <li className="flex items-baseline gap-2">
      <span aria-hidden="true" className={`w-4 shrink-0 text-center font-bold ${ok === true ? 'text-ok' : ok === 'warn' ? 'text-warn' : 'text-danger'}`}>
        {ok === true ? '✓' : ok === 'warn' ? '!' : '✗'}
      </span>
      <div className="min-w-0 flex-1">{children}</div>
    </li>
  );
}

function TitleLinks({ titles, total }: { titles: TitleRef[]; total: number }) {
  return (
    <>
      <ul className="mt-1 flex flex-wrap gap-x-4 gap-y-1">
        {titles.map((t) => (
          <li key={t.id}>
            <a href={`/title/${encodeURIComponent(t.id)}`} target="_blank" rel="noreferrer" className="text-accent underline underline-offset-4">
              <bdi>{t.name}</bdi>
            </a>
          </li>
        ))}
      </ul>
      {total > titles.length && <p className="mt-1 text-xs text-faint">وغيرها: {count(total - titles.length)}.</p>}
    </>
  );
}

/** "12 من 12 ملف"; "+" when the count on the NAS stopped at its ceiling. */
export const filesOutOf = (p: Pick<LinkProof, 'portalFiles' | 'nasFiles' | 'nasCounted'>): string => `${count(p.portalFiles)} من ${p.nasCounted ? '' : 'أكثر من '}${count(p.nasFiles)} ملف`;

function LinkProofList({ op, proof }: { op: NasOp; proof: LinkProof }) {
  const allFiles = proof.nasCounted && proof.missingCount === 0 && proof.portalFiles > 0;
  const each = proof.each ?? null;
  const notAdded = proof.notAdded ?? [];
  return (
    <ul className="space-y-2">
      <Proof ok={proof.added ? true : each && notAdded.length < each.length ? 'warn' : false}>
        {each ? (
          <>
            المجلد فيه مجلدات سنوات، فأُضيف كل مجلد منها مساراً في مكتبة «{op.library ?? ''}» في Jellyfin: {each.filter((n) => !notAdded.includes(n)).length === 0
              ? 'لا شيء'
              : each
                  .filter((n) => !notAdded.includes(n))
                  .map((n, i) => (
                    // each name by itself: one may be "folder\\year", left to right inside the Arabic line
                    <span key={n}>
                      {i > 0 && '، '}
                      <bdi>{n}</bdi>
                    </span>
                  ))}
            .
            {notAdded.length > 0 && (
              <span className="block text-danger">
                لم يُضف: <bdi>{notAdded.join('، ')}</bdi>.
              </span>
            )}
          </>
        ) : proof.added ? (
          `المسار أُضيف إلى مكتبة «${op.library ?? ''}» في Jellyfin.`
        ) : (
          `المسار ليس بين مسارات مكتبة «${op.library ?? ''}» في Jellyfin.`
        )}
        {proof.plan === 'recorded' && <span className="block text-xs text-muted">سُجّل في خطة المكتبات: ما يوضع بجانبه لاحقاً يتبع المكتبة نفسها.</span>}
        {proof.plan === 'already' && <span className="block text-xs text-muted">خطة المكتبات تسمّيه لهذه المكتبة أصلاً.</span>}
        {proof.plan === 'failed' && <span className="block text-xs text-warn">تعذّر تسجيله في خطة المكتبات. أبلغ المدير.</span>}
      </Proof>
      <Proof ok={allFiles ? true : proof.portalFiles > 0 ? 'warn' : false}>
        ظهر في البوابة <strong>{filesOutOf(proof)}</strong> موجود في المجلد على الـ <span dir="ltr">NAS</span>.
        {proof.scan === 'all' && <span className="block text-xs text-muted">احتاج الأمر فحص كل المكتبات: فحص المكتبة وحدها لم يقرأ المجلد الجديد.</span>}
        {proof.missingCount > 0 && (
          <div className="mt-1">
            <p className="text-xs text-muted">لم يظهر ({count(proof.missingCount)}):</p>
            <ul dir="ltr" className="text-start text-xs">
              {proof.missing.map((m) => (
                <li key={m}>
                  <bdi>{m}</bdi>
                </li>
              ))}
            </ul>
            {proof.missingCount > proof.missing.length && <p className="text-xs text-faint">وغيرها: {count(proof.missingCount - proof.missing.length)}.</p>}
          </div>
        )}
      </Proof>
      <Proof ok={proof.titleCount > 0 ? (proof.visible ? true : 'warn') : false}>
        {proof.titleCount > 0 ? <>الأعمال التي ظهرت ({counted(proof.titleCount, TITLES)}):</> : 'لم يظهر أي عمل من هذا المجلد.'}
        <TitleLinks titles={proof.titles} total={proof.titleCount} />
        {proof.titleCount > 0 && !proof.visible && <span className="block text-xs text-warn">القسم غير ظاهر للمشتركين بعد: فعّله من صفحة «الأقسام».</span>}
      </Proof>
    </ul>
  );
}

function SyncProofList({ proof }: { proof: SyncProof }) {
  return (
    <ul className="space-y-2">
      <Proof ok={true}>
        {proof.newTitleCount > 0 ? <>أعمال جديدة ظهرت ({counted(proof.newTitleCount, TITLES)}):</> : 'لا عمل جديد.'}
        <TitleLinks titles={proof.newTitles} total={proof.newTitleCount} />
        {proof.newFiles > 0 && <span className="block text-xs text-muted">ملفات جديدة في الفهرس: {counted(proof.newFiles, FILES)}.</span>}
      </Proof>
      <Proof ok={proof.notShownCount === 0 && proof.checkedAll ? true : 'warn'}>
        {proof.notShownCount === 0 ? (
          proof.checkedAll ? 'كل مجلد فيه ملفات داخل مسارات المكتبة ظهر له عمل.' : 'لم يُكمَل النظر في مجلدات المكتبة (كثيرة، أو لم يجب الـ NAS).'
        ) : (
          <>
            مجلدات فيها ملفات ولم يظهر لها عمل ({counted(proof.notShownCount, FOLDERS)}):
            <ul className="mt-1 space-y-1">
              {proof.notShown.map((f) => (
                <li key={f.path}>
                  <bdi className="font-medium">{f.name}</bdi> <span className="text-xs text-muted">({counted(f.files, FILES)}، مكتبة «{f.library}»)</span>
                  <span className="block text-start">{ltrPath(f.path)}</span>
                </li>
              ))}
            </ul>
            {proof.notShownCount > proof.notShown.length && <p className="mt-1 text-xs text-faint">وغيرها: {count(proof.notShownCount - proof.notShown.length)}.</p>}
            <p className="mt-1 text-xs text-muted">الأغلب أن Jellyfin لم يتعرّف على أسمائها أو ترتيبها. راجع ترتيب المجلد، أو أبلغ المدير.</p>
          </>
        )}
      </Proof>
    </ul>
  );
}

function FolderProofList({ proof }: { proof: FolderProof }) {
  const all = proof.complete && proof.missingCount === 0;
  const fresh = proof.portalFiles - proof.portalBefore;
  return (
    <ul className="space-y-2">
      <Proof ok={all ? true : fresh > 0 ? 'warn' : false}>
        ظهر في البوابة <strong>{filesOutOf(proof)}</strong> موجود في هذا المجلد على الـ <span dir="ltr">NAS</span>.
        <span className="block text-xs text-muted">
          {fresh > 0 ? `الجديد في هذه العملية: ${count(fresh)}` : 'لا جديد في هذه العملية'}
          {proof.portalBefore > 0 && `؛ كان ظاهراً قبلها: ${count(proof.portalBefore)}`}.
        </span>
        {proof.missingCount > 0 && (
          <div className="mt-1">
            <p className="text-xs text-muted">لم يظهر ({count(proof.missingCount)}):</p>
            <ul dir="ltr" className="text-start text-xs">
              {proof.missing.map((m) => (
                <li key={m}>
                  <bdi>{m}</bdi>
                </li>
              ))}
            </ul>
            {proof.missingCount > proof.missing.length && <p className="text-xs text-faint">وغيرها: {count(proof.missingCount - proof.missing.length)}.</p>}
          </div>
        )}
      </Proof>
      <Proof ok={proof.titleCount > 0}>
        {proof.titleCount > 0 ? <>أعمال هذا المجلد في البوابة ({counted(proof.titleCount, TITLES)}):</> : 'لا عمل في البوابة من هذا المجلد.'}
        <TitleLinks titles={proof.titles} total={proof.titleCount} />
      </Proof>
      <li className="text-xs text-faint">
        المكتبة نفسها لم تُفحص. مدة الانتظار {count(proof.waitedS)} ثانية (منها {count(proof.delayS)} يتعمّدها Jellyfin قبل القراءة).
        {!proof.complete && ' انتهى الانتظار لأن الجديد توقف عن الوصول، لا لأن كل الملفات ظهرت.'}
      </li>
    </ul>
  );
}

/** A finished operation: its verdict, the backend's sentence, and the proof. */
export function OpResult({ op, titled = true }: { op: NasOp; titled?: boolean }) {
  return (
    <div className={`space-y-3 rounded-card border p-4 text-sm ${BOX_CLASS[op.status]}`}>
      {titled && (
        <p className="font-medium">
          {opTitle(op)}: <span className={STATUS_CLASS[op.status]}>{STATUS_TEXT[op.status]}</span>
        </p>
      )}
      {op.message && <p>{op.message}</p>}
      {op.result && (isLinkProof(op.result) ? <LinkProofList op={op} proof={op.result} /> : isFolderProof(op.result) ? <FolderProofList proof={op.result} /> : <SyncProofList proof={op.result} />)}
      {op.folder && <p className="text-start">{ltrPath(op.folder.path)}</p>}
      <p className="text-xs text-faint">
        <bdi dir="ltr">{stamp(op.finishedAt ?? op.startedAt)}</bdi>
        {op.startedBy && (
          <>
            {' · '}
            <bdi>{op.startedBy}</bdi>
          </>
        )}
      </p>
    </div>
  );
}

// ------------------------------------------------------------------ "مزامنة مكتبة"

/** ق-05.14: the folders of one library, to walk down to the folder to sync; or its address typed. */
function FolderPicker(p: { sectionId: number; picked: string | null; onPick: (path: string | null) => void; typed: string; onType: (text: string) => void }) {
  const q = useQuery<Browse>({
    queryKey: [...ADMIN_KEY, 'nas-browse', p.sectionId, p.picked],
    queryFn: ({ signal }) => adminApi.get<Browse>(`/api/admin/nas-folders/browse?sectionId=${p.sectionId}${p.picked === null ? '' : `&path=${encodeURIComponent(p.picked)}`}`, { signal }),
    retry: false,
  });
  const d = q.data;
  return (
    <div className="space-y-2 rounded-lg border border-line bg-bg p-3">
      <p className="flex flex-wrap items-center gap-2">
        <span className="text-muted">المجلد المختار:</span>
        {p.picked === null ? <span>لم يُختر بعد. اختر من مجلدات المكتبة:</span> : ltrPath(p.picked)}
        {p.picked !== null && (
          <button type="button" onClick={() => p.onPick(d?.parent ?? null)} className="rounded-full bg-surface-2 px-3 py-1 text-xs">
            رجوع
          </button>
        )}
      </p>
      {q.isPending ? (
        <p className="text-muted">جارٍ قراءة المجلدات…</p>
      ) : q.isError ? (
        <p role="alert" className="text-danger">
          {q.error instanceof ApiError ? q.error.message : 'تعذّرت قراءة المجلدات.'}
        </p>
      ) : d && d.folders.length > 0 ? (
        <>
          {!d.atTop && <p className="text-xs text-muted">ما بداخله (اضغط للدخول، أو اضغط «مزامنة هذا المجلد فقط» للمجلد المختار كله):</p>}
          <ul aria-label={d.atTop ? 'مجلدات المكتبة' : 'المجلدات بداخله'} className="flex max-h-56 flex-wrap gap-2 overflow-y-auto">
            {d.folders.map((f) => (
              <li key={f.path}>
                <button type="button" onClick={() => p.onPick(f.path)} className="rounded-lg border border-line bg-surface px-3 py-1.5 text-start hover:border-accent">
                  <bdi>{f.name}</bdi>
                </button>
              </li>
            ))}
          </ul>
        </>
      ) : (
        <p className="text-xs text-muted">لا مجلدات بداخله.</p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <label htmlFor="nas-sync-typed" className="text-muted">
          أو اكتب المسار أو الصقه:
        </label>
        <input
          id="nas-sync-typed"
          dir="ltr"
          value={p.typed}
          onChange={(e) => p.onType(e.target.value)}
          placeholder={'\\\\192.168.50.233\\sa7-08\\…\\2026'}
          className="min-w-0 flex-1 rounded-lg border border-line bg-surface px-2 py-1.5 text-start"
        />
      </div>
      <p className="text-xs text-faint">يُقبل العنوان كاملاً، أو جزء منه يبدأ باسم مجلد في المكتبة (مثل: المسلسلات العربية/2026/اسم المسلسل).</p>
    </div>
  );
}

/**
 * For a folder put inside a folder a library already holds: scan that library (or all) and sync;
 * or (ق-05.14) one folder of it alone, which Jellyfin reads by itself without scanning the library.
 */
export function SyncBox(p: { libraries: LibraryRef[]; busy: boolean; onSync: (sectionId: number | null) => void; onSyncFolder?: (sectionId: number, path: string) => void }) {
  const [chosen, setChosen] = useState('');
  const [whole, setWhole] = useState(true);
  const [picked, setPicked] = useState<string | null>(null);
  const [typed, setTyped] = useState('');
  const sectionId = chosen === '' || chosen === 'all' ? null : Number(chosen);
  const folderMode = !whole && sectionId !== null && p.onSyncFolder !== undefined;
  const target = typed.trim() || picked;
  return (
    <section aria-labelledby="nas-sync" className="space-y-3 rounded-card border border-line bg-surface p-4 text-sm">
      <h2 id="nas-sync" className="font-medium">
        مزامنة مكتبة
      </h2>
      <p className="text-muted">
        وضعتَ مجلداً داخل مسار مكتبة مربوطة أصلاً (مسلسل جديد داخل مجلد سنته مثلاً)؟ اختر مكتبته. «المكتبة كلها» تفحص المكتبة ثم تزامنها؛ و«مجلد منها فقط» يجعل Jellyfin يقرأ ذلك المجلد وحده، وهو أسرع في المكتبات الكبيرة.
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <label htmlFor="nas-sync-library">المكتبة</label>
        <select
          id="nas-sync-library"
          value={chosen}
          onChange={(e) => {
            setChosen(e.target.value);
            setPicked(null);
            setTyped('');
          }}
          className="rounded-lg border border-line bg-bg px-2 py-1.5"
        >
          <option value="">اختر…</option>
          {p.libraries.map((l) => (
            <option key={l.sectionId} value={String(l.sectionId)}>
              {l.name}
            </option>
          ))}
          <option value="all">كل المكتبات (أطول)</option>
        </select>
        {p.onSyncFolder && sectionId !== null && (
          <fieldset className="flex flex-wrap items-center gap-3">
            <legend className="sr-only">ماذا يُزامَن</legend>
            <label className="flex items-center gap-1">
              <input type="radio" name="nas-sync-what" checked={whole} onChange={() => setWhole(true)} /> المكتبة كلها
            </label>
            <label className="flex items-center gap-1">
              <input type="radio" name="nas-sync-what" checked={!whole} onChange={() => setWhole(false)} /> مجلد منها فقط
            </label>
          </fieldset>
        )}
      </div>
      {folderMode && <FolderPicker sectionId={sectionId} picked={picked} onPick={setPicked} typed={typed} onType={setTyped} />}
      {folderMode ? (
        <button type="button" disabled={p.busy || !target} onClick={() => p.onSyncFolder?.(sectionId, target as string)} className="rounded-full bg-accent px-4 py-1.5 font-medium text-accent-ink disabled:opacity-60">
          مزامنة هذا المجلد فقط
        </button>
      ) : (
        <button type="button" disabled={p.busy || chosen === ''} onClick={() => p.onSync(chosen === 'all' ? null : Number(chosen))} className="rounded-full bg-accent px-4 py-1.5 font-medium text-accent-ink disabled:opacity-60">
          مزامنة
        </button>
      )}
    </section>
  );
}

// ------------------------------------------------------------------ the last operations

/** The operation that just ended, where the person is looking: at the top, in place of its steps. */
export function OpDone({ op }: { op: NasOp }) {
  return (
    <section aria-labelledby="nas-op-done" className="space-y-2">
      <h2 id="nas-op-done" className="font-medium">
        نتيجة العملية
      </h2>
      <OpResult op={op} />
    </section>
  );
}

/** The last operations: the newest open as a card, the older ones folded. */
export function RecentOps({ ops }: { ops: NasOp[] }) {
  const [first, ...older] = ops;
  if (!first) return null;
  return (
    <section aria-labelledby="nas-ops" className="space-y-3">
      <h2 id="nas-ops" className="font-medium">
        آخر العمليات
      </h2>
      <OpResult op={first} />
      {older.length > 0 && (
        <ul className="space-y-2">
          {older.map((op) => (
            <li key={op.id}>
              <details className="rounded-card border border-line bg-surface">
                <summary className="cursor-pointer px-4 py-2 text-sm">
                  {opTitle(op)}: <span className={STATUS_CLASS[op.status]}>{STATUS_TEXT[op.status]}</span>{' '}
                  <bdi dir="ltr" className="text-xs text-faint">
                    {stamp(op.finishedAt ?? op.startedAt)}
                  </bdi>
                </summary>
                <div className="p-2">
                  <OpResult op={op} titled={false} />
                </div>
              </details>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

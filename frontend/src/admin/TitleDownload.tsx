// T109 — The download permission of one title (FR-1503, third level; contract 6.6), inside the
// correction of a title (Reports.tsx, TitleFix).
//
// A title follows its section, or is on or off ("مخفي": no button) by itself, in either direction.
// For a series that is the setting of all its episodes, and under it each episode may differ: follow
// the series, on, or off. Beside every choice, what the subscriber gets now; and when a title that
// is on still has no button, why (not seen by the subscribers, or its file is not on the NAS).
//
// T110 (FR-1504): the speed policy of the title, and of one episode at a time ("السرعة" opens it):
// follow the level above, a fixed speed, or a share of the length; with what applies now, where it
// comes from, and the real numbers of the file as the server computed them (speed and time).

import { useState } from 'react';
import { counted, EPISODES } from '../lib/format';
import { adminApi } from './api';
import { choiceOf, draftOf, effectiveText, measuredText, RateField, sameChoice, type EffectiveRate, type RateChoice } from './DownloadRate';
import type { DownloadChoice } from './Sections';

export type DownloadBlock = 'hidden' | 'no_file' | null;
export interface TitleDownloadState {
  own: DownloadChoice;
  /** What it takes from its section. */
  inherited: boolean;
  /** What the subscriber gets now (a series: what an episode that follows it gets). */
  effective: boolean;
  blocked: DownloadBlock;
}
export interface AdminRate {
  own: RateChoice;
  effective: EffectiveRate;
  /** One download of the first file, as the server computed it; null: no cap, a series, or nothing to measure. */
  bytesPerSecond: number | null;
  seconds: number | null;
}
export interface AdminEpisode {
  id: string;
  seasonNumber: number | null;
  number: number | null;
  name: string;
  download: { own: DownloadChoice; effective: boolean; blocked: DownloadBlock };
  downloadRate: AdminRate;
}

type Run = (fn: () => Promise<unknown>, done?: string) => void;
const select = 'h-10 rounded-lg border border-line bg-surface px-3 text-ink focus:border-accent focus:outline-none';

/** "م1 ح4 · الحلقة 4", or the name alone when the numbers are not known. */
export function episodeLabel(e: Pick<AdminEpisode, 'seasonNumber' | 'number' | 'name'>): string {
  const n = `${e.seasonNumber !== null ? `م${e.seasonNumber} ` : ''}${e.number !== null ? `ح${e.number}` : ''}`.trim();
  return n ? `${n} · ${e.name}` : e.name;
}

const WHY: Record<Exclude<DownloadBlock, null>, string> = { hidden: 'غير ظاهر للمشتركين', no_file: 'ملفه ليس على الـ NAS' };

/** What the subscriber gets now, in a line; and why not, when the settings say yes and something no setting can lift says no. */
export function downloadResult(series: boolean, d: TitleDownloadState): string {
  const why = d.blocked !== null && (d.own === 'inherit' ? d.inherited : d.own === 'on') ? WHY[d.blocked] : null;
  if (series) return d.effective ? 'حلقاته تُحمَّل، إلا ما استثنيته منها.' : why ? `لا تُحمَّل حلقاته: ${why}.` : 'حلقاته لا تُحمَّل، إلا ما فعّلته منها.';
  return d.effective ? 'زر «تحميل» ظاهر للمشتركين.' : why ? `لا زر تحميل: ${why}.` : 'لا زر تحميل.';
}

/**
 * The speed policy of one level with its own "حفظ السرعة": the fields are typed, so nothing is sent
 * before the button. Starts again from the saved value whenever the server's answer changes it.
 */
function RateForm({ label, inheritLabel, own, rate, busy, onSave }: { label: string; inheritLabel: string; own: 'title' | 'episode'; rate: AdminRate; busy: boolean; onSave: (c: RateChoice) => void }) {
  const [draft, setDraft] = useState(() => draftOf(rate.own));
  const choice = choiceOf(draft);
  const changed = choice.ok && !sameChoice(choice.choice, rate.own);
  const measured = measuredText(rate.bytesPerSecond, rate.seconds);
  return (
    <form
      aria-label={label}
      className="space-y-1"
      onSubmit={(e) => {
        e.preventDefault();
        if (choice.ok && changed) onSave(choice.choice);
      }}
    >
      <span className="flex flex-wrap items-center gap-2">
        <RateField label={label} inheritLabel={inheritLabel} draft={draft} onChange={setDraft} disabled={busy} />
        <button type="submit" disabled={busy || !changed} className="rounded-full bg-surface-2 px-3 py-1 text-sm hover:bg-line disabled:opacity-40">
          حفظ السرعة
        </button>
      </span>
      {choice.ok ? (
        <p className="text-muted" data-testid="rate-now">
          {effectiveText(rate.effective, own)}
          {measured ? ` · ${measured}` : ''}
          {changed ? ' · لم يُحفظ التغيير بعد' : ''}
        </p>
      ) : (
        <p className="text-danger" role="alert">
          {choice.why}
        </p>
      )}
    </form>
  );
}

export function TitleDownload({ id, name, series, download, downloadRate, episodes, busy, run }: {
  id: string; name: string; series: boolean; download: TitleDownloadState; downloadRate: AdminRate; episodes: AdminEpisode[]; busy: boolean; run: Run;
}) {
  const [speedOf, setSpeedOf] = useState<string | null>(null);
  const save = (d: DownloadChoice) => run(() => adminApi.put(`/api/admin/titles/${id}/override`, { download: d }), `حُفظ إعداد التحميل لـ«${name}».`);
  const saveEpisode = (e: AdminEpisode, d: DownloadChoice) => run(() => adminApi.put(`/api/admin/episodes/${e.id}/download`, { download: d }), `حُفظ إعداد التحميل لـ«${episodeLabel(e)}».`);
  const saveRate = (c: RateChoice) => run(() => adminApi.put(`/api/admin/titles/${id}/override`, { downloadRate: c }), `حُفظت سرعة التحميل لـ«${name}».`);
  const saveEpisodeRate = (e: AdminEpisode, c: RateChoice) => run(() => adminApi.put(`/api/admin/episodes/${e.id}/download`, { downloadRate: c }), `حُفظت سرعة التحميل لـ«${episodeLabel(e)}».`);
  const differing = episodes.filter((e) => e.download.own !== 'inherit' || e.downloadRate.own.mode !== 'inherit').length;
  return (
    <div className="space-y-2 border-t border-line pt-3" role="group" aria-label={`تحميل «${name}»`}>
      <label className="flex flex-wrap items-center gap-2">
        <span className="text-muted">التحميل:</span>
        <select aria-label="التحميل" value={download.own} disabled={busy} onChange={(e) => save(e.target.value as DownloadChoice)} className={select}>
          <option value="inherit">يتبع القسم ({download.inherited ? 'مفعّل' : 'موقوف'})</option>
          <option value="on">مفعّل</option>
          <option value="off">مخفي</option>
        </select>
        <span data-testid="title-download-result" className={download.effective ? 'text-ok' : 'text-muted'}>
          {downloadResult(series, download)}
        </span>
      </label>
      <div className="flex flex-wrap items-start gap-2">
        <span className="pt-2 text-muted">السرعة:</span>
        {/* the key: a fresh form for another title, and whenever the saved policy changes */}
        <RateForm key={`${id}:${JSON.stringify(downloadRate.own)}`} label={`سرعة تحميل «${name}»`} inheritLabel="يتبع القسم" own="title" rate={downloadRate} busy={busy} onSave={saveRate} />
      </div>
      {episodes.length > 0 && (
        <details>
          <summary className="cursor-pointer text-muted">
            حلقة بعينها تخالف المسلسل ({counted(episodes.length, EPISODES)}
            {differing > 0 ? `، منها ${differing} بإعداد خاص` : ''})
          </summary>
          <ul className="mt-2 max-h-80 space-y-1 overflow-y-auto" aria-label={`حلقات «${name}»`}>
            {episodes.map((e) => {
              const label = episodeLabel(e);
              const d = e.download;
              return (
                <li key={e.id} aria-label={label} className="space-y-1 rounded-lg bg-surface-2 px-2 py-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="min-w-0 flex-1 truncate">{label}</span>
                    <span className={`text-xs ${d.effective ? 'text-ok' : 'text-faint'}`}>
                      {d.effective ? 'تُحمَّل' : d.blocked === 'no_file' ? 'لا تُحمَّل: ملفها ليس على الـ NAS' : 'لا تُحمَّل'}
                    </span>
                    <select aria-label={`تحميل ${label}`} value={d.own} disabled={busy} onChange={(ev) => saveEpisode(e, ev.target.value as DownloadChoice)} className={`${select} h-8 text-sm`}>
                      <option value="inherit">تتبع المسلسل</option>
                      <option value="on">مفعّل</option>
                      <option value="off">مخفي</option>
                    </select>
                    <button
                      type="button"
                      aria-expanded={speedOf === e.id}
                      aria-label={`سرعة ${label}`}
                      onClick={() => setSpeedOf(speedOf === e.id ? null : e.id)}
                      className={`rounded-full px-3 py-1 text-xs ${e.downloadRate.own.mode === 'inherit' ? 'bg-surface hover:bg-line' : 'bg-accent/20 text-accent'}`}
                    >
                      {e.downloadRate.own.mode === 'inherit' ? 'السرعة' : 'سرعة خاصة'}
                    </button>
                  </div>
                  {speedOf === e.id && (
                    <RateForm key={`${e.id}:${JSON.stringify(e.downloadRate.own)}`} label={`سرعة تحميل ${label}`} inheritLabel="تتبع المسلسل" own="episode" rate={e.downloadRate} busy={busy} onSave={(c) => saveEpisodeRate(e, c)} />
                  )}
                </li>
              );
            })}
          </ul>
        </details>
      )}
    </div>
  );
}

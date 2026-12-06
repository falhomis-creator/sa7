// T050 — The title page (contract 3.5 and 3.7, FR-004): what a title is, and how to watch it.
//   film, clip, song  the play button (and the version when there are several), its sound and
//                     subtitle languages, and a word when it opens in VLC
//   series            its seasons, then the episodes of the chosen one, each with its own play
// "Play" opens /watch/{id}: the player (T053) lives there, so this page does not change with it.
// The chosen season and version are kept in the address, so the back button returns to them.
// T111 (FR-1501): beside "play", and at each episode, the "تحميل" button, only where the title or
// the episode says `download: true`. Where it says false nothing at all is drawn.
import { useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router';
import { BackIcon, PlayIcon } from '../app/icons';
import { EmptyState, ErrorState, Skeleton } from '../app/states';
import { DownloadButton } from '../components/DownloadButton';
import { FavoriteButton } from '../components/FavoriteButton';
import { ReportButton } from '../components/ReportSheet';
import { HIGH_BITRATE, HighBitrateMark, HighBitrateNote } from '../components/HighBitrate';
import { badgeText, VlcCone } from '../components/BadgeChips';
import { imageUrl, Poster } from '../components/Poster';
import { Years } from '../components/TitleCardView';
import { lastEpisode, progressOf } from '../device/store';
import { useDevice } from '../device/useDevice';
import { ApiError, api } from '../lib/api';
import { counted, duration, EPISODES, num, rating, SEASONS, yearSpan } from '../lib/format';
import type { EpisodeInfo, FileInfo, SeasonEpisodes, SeasonInfo, TitleDetail } from '../lib/types';
import { queueFromSection, useAudio, useAudioState } from '../player/AudioPlayer';

export const titleQuery = (id: string) => ({
  queryKey: ['title', id] as const,
  queryFn: ({ signal }: { signal: AbortSignal }) => api.get<TitleDetail>(`/api/titles/${encodeURIComponent(id)}`, { signal }),
});
export const seasonQuery = (id: string) => ({
  queryKey: ['season', id] as const,
  queryFn: ({ signal }: { signal: AbortSignal }) => api.get<SeasonEpisodes>(`/api/seasons/${encodeURIComponent(id)}/episodes`, { signal }),
});

const ID = /^[0-9a-f]{32}$/i;
export const watchPath = (itemId: string, sourceId?: string | null) => `/watch/${itemId}${sourceId ? `?source=${sourceId}` : ''}`;

/** The season shown first: the first numbered one, specials (season 0) only if there is nothing else. */
export function defaultSeason(seasons: SeasonInfo[]): SeasonInfo | undefined {
  return seasons.find((s) => s.number !== null && s.number > 0) ?? seasons[0];
}

/** "العربية، الإنجليزية" for a track list; image subtitles say they open in VLC (FR-107). */
export function trackList(tracks: { label: string; text?: boolean }[]): string {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const t of tracks) {
    const label = t.text === false ? `${t.label} (في VLC)` : t.label;
    if (!seen.has(label)) {
      seen.add(label);
      out.push(label);
    }
  }
  return out.join('، ');
}

export default function Title() {
  const { id = '' } = useParams();
  const valid = ID.test(id);
  const q = useQuery({ ...titleQuery(id), enabled: valid });

  if (!valid || (q.isError && q.error instanceof ApiError && q.error.code === 'NOT_FOUND')) {
    return (
      <>
        <BackButton />
        <EmptyState title="العمل غير موجود">ربما نُقل أو أخفاه المشرف. ابحث عنه باسمه أو ارجع إلى الرئيسية.</EmptyState>
      </>
    );
  }
  if (q.isPending) return <TitleSkeleton />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  return <TitleView t={q.data} />;
}

function BackButton() {
  const navigate = useNavigate();
  return (
    <button
      type="button"
      onClick={() => (window.history.length > 1 ? void navigate(-1) : void navigate('/'))}
      className="-ms-2 mb-2 inline-flex items-center gap-1 rounded-full px-2 py-1 text-sm text-muted hover:bg-surface-2 hover:text-ink"
    >
      <BackIcon className="size-4" />
      رجوع
    </button>
  );
}

function TitleSkeleton() {
  return (
    <div className="space-y-6" aria-busy="true">
      <div className="flex gap-4">
        <Skeleton className="aspect-[2/3] w-28 shrink-0 sm:w-44" />
        <div className="flex-1 space-y-3 pt-2">
          <Skeleton className="h-7 w-3/4" />
          <Skeleton className="h-4 w-1/2" />
          <Skeleton className="h-4 w-2/3" />
        </div>
      </div>
      <Skeleton className="h-12 w-full sm:w-56" />
      <Skeleton className="h-20 w-full" />
    </div>
  );
}

function TitleView({ t }: { t: TitleDetail }) {
  const [params, setParams] = useSearchParams();
  const years = yearSpan(t); // ق-08: "2024 – 2026" for a series with a later part
  const meta = [
    duration(t.runtimeS),
    t.officialRating ?? '',
    t.rating ? `★ ${rating(t.rating)}` : '',
    t.kind === 'series' && t.seasonCount ? counted(t.seasonCount, SEASONS) : '',
  ].filter(Boolean);
  const chips = badgeText(t.badges);

  return (
    <article className="space-y-6">
      {t.backdropTag && (
        <div className="relative -mx-4 -mt-4 mb-[-4.5rem] h-48 overflow-hidden sm:h-72" aria-hidden="true">
          <img
            src={imageUrl(t.id, 'Backdrop', 720, t.backdropTag)}
            srcSet={`${imageUrl(t.id, 'Backdrop', 720, t.backdropTag)} 720w, ${imageUrl(t.id, 'Backdrop', 1280, t.backdropTag)} 1280w`}
            sizes="100vw"
            alt=""
            className="size-full object-cover opacity-45"
          />
          <div className="absolute inset-0 bg-gradient-to-t from-bg via-bg/60 to-transparent" />
        </div>
      )}
      <div className="relative">
        <BackButton />
        <div className="flex gap-4 sm:gap-6">
          <div className="aspect-[2/3] w-28 shrink-0 overflow-hidden rounded-card bg-surface-2 ring-1 ring-line sm:w-44">
            <Poster id={t.id} tag={t.posterTag} name={t.name} sizes="(min-width: 640px) 176px, 112px" eager />
          </div>
          <div className="min-w-0 flex-1 space-y-2">
            <h1 className="text-xl font-bold leading-snug sm:text-3xl">{t.name}</h1>
            {t.originalTitle && (
              <p className="text-sm text-muted">
                <bdi>{t.originalTitle}</bdi>
              </p>
            )}
            {(years || meta.length > 0) && (
              <p className="text-sm text-muted">
                {years && <Years span={years} />}
                {years && meta.length > 0 ? ' · ' : ''}
                {meta.join(' · ')}
              </p>
            )}
            {(chips.length > 0 || t.genres.length > 0) && (
              <ul className="flex flex-wrap gap-1.5" aria-label="عن العمل">
                {chips.map((c) => (
                  <li key={c} className="rounded bg-surface-2 px-2 py-0.5 text-xs font-medium text-ink">
                    {c}
                  </li>
                ))}
                {t.genres.map((g) => (
                  <li key={g.id} className="rounded border border-line px-2 py-0.5 text-xs text-muted">
                    {g.label}
                  </li>
                ))}
              </ul>
            )}
            {(t.artist || t.album) && <p className="text-sm text-muted">{[t.artist, t.album].filter(Boolean).join(' · ')}</p>}
            <FavoriteButton titleId={t.id} />
          </div>
        </div>
      </div>

      {t.kind !== 'series' && <PlayArea t={t} source={params.get('source')} onSource={(s) => setParams(s ? { source: s } : {}, { replace: true })} />}

      {t.overview && <Overview text={t.overview} />}

      {t.kind === 'series' && <ContinueEpisode t={t} />}
      {t.kind === 'series' && <Seasons t={t} chosen={params.get('season')} onChoose={(s) => setParams({ season: s }, { replace: true })} />}

      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <p className="text-sm text-faint">
          من قسم{' '}
          <Link to={`/section/${t.section.id}`} className="text-muted underline-offset-4 hover:text-accent hover:underline">
            {t.section.name}
          </Link>
        </p>
        <ReportButton target={{ itemId: t.id, name: t.name, sourceId: t.kind === 'series' ? null : params.get('source') }} />
      </div>
    </article>
  );
}

/** "1080p · MKV"; the length too when the versions differ by more than two minutes (a cut, a director's version). */
export function versionLabel(f: FileInfo, all: FileInfo[]): string {
  const lengths = all.map((x) => x.durationS ?? 0);
  const differ = Math.max(...lengths) - Math.min(...lengths) > 120;
  return [f.quality, f.container?.toUpperCase(), differ ? duration(f.durationS) : ''].filter(Boolean).join(' · ') || 'نسخة';
}

function PlayArea({ t, source, onSource }: { t: TitleDetail; source: string | null; onSource: (s: string | null) => void }) {
  const qc = useQueryClient();
  if (t.files.length === 0) {
    return <EmptyState title="هذا العمل غير متاح حالياً">الملف غير موجود الآن. جرّب لاحقاً.</EmptyState>;
  }
  const file = t.files.find((f) => f.sourceId === source) ?? (t.files[0] as FileInfo);
  const chosen = t.files.length > 1 && file !== t.files[0] ? file.sourceId : null;
  return (
    <section className="space-y-3" aria-label="المشاهدة">
      <div className="flex flex-wrap items-center gap-3">
        {t.kind === 'audio' ? (
          <ListenButton t={t} />
        ) : (
          <Link
            to={watchPath(t.id, chosen)}
            className="flex w-full items-center justify-center gap-2 rounded-full bg-accent px-8 py-3 text-lg font-bold text-accent-ink hover:brightness-110 sm:inline-flex sm:w-auto"
          >
            <PlayIcon className="size-5" />
            تشغيل
          </Link>
        )}
        {t.download && (
          // the key: another version is another file, with its own answer
          <DownloadButton
            key={file.sourceId}
            itemId={t.id}
            sourceId={chosen}
            label={`تحميل ${t.name}`}
            sizeBytes={file.sizeBytes}
            onGone={() => void qc.invalidateQueries({ queryKey: titleQuery(t.id).queryKey })}
          />
        )}
      </div>
      {t.files.length > 1 && (
        <div role="group" aria-label="النسخة" className="flex flex-wrap gap-2">
          {t.files.map((f) => (
            <button
              key={f.sourceId}
              type="button"
              aria-pressed={f === file}
              onClick={() => onSource(f === t.files[0] ? null : f.sourceId)}
              className={`rounded-full px-3 py-1 text-sm ${f === file ? 'bg-surface-2 text-ink ring-1 ring-accent' : 'bg-surface text-muted ring-1 ring-line'}`}
            >
              {versionLabel(f, t.files)}
              {f.highBitrate && (
                <span className="ms-1.5">
                  <HighBitrateMark />
                </span>
              )}
            </button>
          ))}
        </div>
      )}
      {file.highBitrate && <HighBitrateNote lighter={lighterThan(t.files, onSource)} />}
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
        {file.audio.length > 0 && (
          <>
            <dt className="text-faint">الصوت</dt>
            <dd>{trackList(file.audio)}</dd>
          </>
        )}
        {file.subtitles.length > 0 && (
          <>
            <dt className="text-faint">الترجمة</dt>
            <dd>{trackList(file.subtitles)}</dd>
          </>
        )}
      </dl>
      {file.compat === 'vlc' && (
        <p className="flex items-center gap-2 text-sm text-muted">
          <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-[#f47b20]">
            <VlcCone className="size-4" />
          </span>
          صيغة هذا العمل قديمة، فيُفتح في تطبيق VLC على جوالك.
        </p>
      )}
    </section>
  );
}

/**
 * T057, FR-109: a song plays in the audio bar, which goes on with the screen off, not in /watch.
 * The playlist is its section as the subscriber saw it (player/AudioPlayer.tsx, queueFromSection).
 * The song already in the bar: the button pauses and resumes it.
 */
function ListenButton({ t }: { t: TitleDetail }) {
  const audio = useAudio();
  const state = useAudioState();
  const qc = useQueryClient();
  const current = state.items[state.index]?.id === t.id;
  const playing = current && state.playing;
  const start = () => {
    if (!audio) return;
    const q = queueFromSection(qc, t.sectionId, { id: t.id, name: t.name, sub: t.artist ?? t.section.name, posterTag: t.posterTag });
    audio.play(q.items, q.index, q.more);
  };
  // sent here by /watch (a shared link to a song): start it once, then forget the request
  const location = useLocation();
  const navigate = useNavigate();
  const sent = (location.state as { listen?: boolean } | null)?.listen === true;
  const done = useRef(false);
  useEffect(() => {
    if (!sent || done.current) return;
    done.current = true;
    start();
    void navigate(`${location.pathname}${location.search}`, { replace: true, state: null });
  });
  return (
    <button
      type="button"
      onClick={() => (current ? audio?.toggle() : start())}
      className="flex w-full items-center justify-center gap-2 rounded-full bg-accent px-8 py-3 text-lg font-bold text-accent-ink hover:brightness-110 sm:inline-flex sm:w-auto"
    >
      {playing ? (
        <svg viewBox="0 0 24 24" className="size-5" fill="currentColor" aria-hidden="true"><path d="M7 5h3.5v14H7zM13.5 5H17v14h-3.5z" /></svg>
      ) : (
        <PlayIcon className="size-5" />
      )}
      {playing ? 'إيقاف مؤقت' : 'استماع'}
    </button>
  );
}

/** FR-108: a version the speed ceiling is enough for, to offer instead of a heavy one. */
function lighterThan(files: FileInfo[], onSource: (s: string | null) => void): { label: string; choose: () => void } | undefined {
  const f = files.find((x) => !x.highBitrate);
  if (!f) return undefined;
  return { label: versionLabel(f, files), choose: () => onSource(f === files[0] ? null : f.sourceId) };
}

function Overview({ text }: { text: string }) {
  const long = text.length > 260;
  const [open, setOpen] = useState(false);
  return (
    <section aria-label="القصة" className="space-y-1">
      <p className={`leading-relaxed text-ink/90 ${long && !open ? 'line-clamp-4' : ''}`}>{text}</p>
      {long && (
        <button type="button" onClick={() => setOpen(!open)} className="text-sm font-medium text-accent">
          {open ? 'أقل' : 'المزيد'}
        </button>
      )}
    </section>
  );
}

/** More seasons than this are not looked through for the episode to continue: the list below is the way. */
export const CONTINUE_SEASONS_MAX = 30;

/**
 * T085, FR-505: "تابع الحلقة كذا". The phone keeps the episode to go on with (device/store.ts),
 * not its season, so the seasons' lists are looked through; they are the same cached lists the
 * page shows. Nothing kept, or an episode that is no longer there: no button.
 */
function ContinueEpisode({ t }: { t: TitleDetail }) {
  const last = useDevice(() => lastEpisode(t.id));
  const look = last !== null && t.seasons.length <= CONTINUE_SEASONS_MAX;
  const lists = useQueries({ queries: look ? t.seasons.map((s) => seasonQuery(s.id)) : [] });
  const episode = look ? lists.flatMap((l) => l.data?.items ?? []).find((e) => e.id === last) : undefined;
  if (!episode) return null;
  const season = t.seasons.find((s) => s.id === episode.seasonId);
  const place = progressOf(episode.id);
  const number = episodeTitle(episode).number;
  const what = [number ? `الحلقة ${number}` : episode.name, t.seasons.length > 1 && season ? season.name : ''].filter(Boolean).join(' · ');
  return (
    <Link to={watchPath(episode.id)} className="flex items-center gap-3 rounded-card bg-accent px-5 py-3 font-bold text-accent-ink" aria-label={`تابع ${what}`}>
      <PlayIcon className="size-5 shrink-0" />
      <span className="min-w-0 flex-1">
        <span className="block truncate">تابع {what}</span>
        {place && <span className="block text-sm font-normal opacity-80">من حيث توقفت، بعد {duration(place.pos)}</span>}
      </span>
    </Link>
  );
}

function Seasons({ t, chosen, onChoose }: { t: TitleDetail; chosen: string | null; onChoose: (id: string) => void }) {
  const season = t.seasons.find((s) => s.id === chosen) ?? defaultSeason(t.seasons);
  if (!season) return <EmptyState title="لا توجد حلقات بعد" />;
  return (
    <section aria-label="المواسم والحلقات" className="space-y-4">
      {t.seasons.length > 1 && (
        <div role="group" aria-label="الموسم" className="no-scrollbar -mx-4 flex gap-2 overflow-x-auto px-4">
          {t.seasons.map((s) => (
            <button
              key={s.id}
              type="button"
              aria-pressed={s.id === season.id}
              onClick={() => onChoose(s.id)}
              className={`shrink-0 rounded-full px-4 py-1.5 text-sm font-medium ${s.id === season.id ? 'bg-accent text-accent-ink' : 'bg-surface-2 text-muted hover:text-ink'}`}
            >
              {s.name}
            </button>
          ))}
        </div>
      )}
      <Episodes season={season} />
    </section>
  );
}

function Episodes({ season }: { season: SeasonInfo }) {
  const q = useQuery(seasonQuery(season.id));
  return (
    <div className="space-y-3">
      <h2 className="text-lg font-bold">
        {season.name} <span className="text-sm font-normal text-muted">· {counted(season.episodeCount, EPISODES)}</span>
      </h2>
      {q.isPending ? (
        <div className="space-y-3" aria-busy="true">
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} className="h-20 w-full" />
          ))}
        </div>
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      ) : q.data.items.length === 0 ? (
        <EmptyState title="لا توجد حلقات في هذا الموسم بعد" />
      ) : (
        <ol className="space-y-2">
          {q.data.items.map((e) => (
            <li key={e.id}>
              <EpisodeRow e={e} />
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

/** "الحلقة 4" (or "الحلقتان 4-5") unless the episode's own name already says it. */
export function episodeTitle(e: Pick<EpisodeInfo, 'number' | 'numberEnd' | 'name'>): { number: string; name: string | null } {
  const number = e.number === null ? '' : e.numberEnd && e.numberEnd > e.number ? `${num(e.number)}-${num(e.numberEnd)}` : num(e.number);
  // the portal names episodes "الحلقة 5", "الحلقتان 11 و12", "الحلقات 11 إلى 13" (T058c): the number already says it
  const generic = /^((الحلقة|حلقة|episode|ep\.?)\s*\d+|(الحلقتان|الحلقات)\s*\d+\s*(و|إلى)\s*\d+)$/i.test(e.name.trim()) || e.name.trim() === '';
  return { number, name: generic ? null : e.name };
}

/** The episode's picture, or its number when there is none or it fails to load. */
function EpisodeThumb({ id, tag, number }: { id: string; tag: string | null; number: string }) {
  const [failed, setFailed] = useState(false);
  if (!tag || failed) return <span className="flex size-full items-center justify-center text-2xl font-bold text-faint">{number}</span>;
  return (
    <img src={imageUrl(id, 'Primary', 320, tag)} alt="" loading="lazy" decoding="async" onError={() => setFailed(true)} className="size-full object-cover" />
  );
}

function EpisodeRow({ e }: { e: EpisodeInfo }) {
  const qc = useQueryClient();
  const { number, name } = episodeTitle(e);
  const label = [number ? `الحلقة ${number}` : '', name ?? '', duration(e.runtimeS), e.compat === 'vlc' ? 'يعمل في VLC' : '', e.highBitrate ? HIGH_BITRATE : '']
    .filter(Boolean)
    .join('، ');
  return (
    // the row plays; the download button is beside the link, not inside it
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-card bg-surface p-2 ring-1 ring-line hover:ring-accent/60">
      <Link to={watchPath(e.id)} aria-label={`تشغيل ${label}`} className="group flex min-w-0 flex-1 items-center gap-3">
        <div className="relative aspect-video w-28 shrink-0 overflow-hidden rounded-md bg-surface-2 sm:w-36">
          <EpisodeThumb id={e.id} tag={e.imageTag} number={number} />
          <span className="absolute inset-0 flex items-center justify-center bg-bg/30 opacity-0 transition-opacity group-hover:opacity-100">
            <PlayIcon className="size-8 text-ink" />
          </span>
        </div>
        <div className="min-w-0 flex-1">
          <p className="font-medium">
            {number && <span className="text-muted">الحلقة {number}</span>}
            {number && name && <span className="text-faint"> · </span>}
            {name && <span>{name}</span>}
          </p>
          <p className="flex items-center gap-2 text-xs text-muted">
            {duration(e.runtimeS)}
            {e.quality && e.quality !== 'SD' && <span dir="ltr">{e.quality}</span>}
            {e.compat === 'vlc' && (
              <span className="flex size-5 items-center justify-center rounded-full bg-[#f47b20]" title="يعمل في VLC">
                <VlcCone className="size-3.5" />
              </span>
            )}
            {e.highBitrate && <HighBitrateMark />}
          </p>
        </div>
      </Link>
      {e.download && (
        <DownloadButton
          compact
          itemId={e.id}
          label={`تحميل ${number ? `الحلقة ${number}` : e.name}`}
          onGone={() => void qc.invalidateQueries({ queryKey: seasonQuery(e.seasonId).queryKey })}
        />
      )}
    </div>
  );
}

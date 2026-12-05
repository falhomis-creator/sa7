// T053 — The player at /watch/{id}?source=&t= (contract 3.9, 3.10, 5.5; FR-102, FR-103, FR-107).
//
// The page asks POST /api/play/{id} with what this browser can play (T052) and shows the answer:
//   route a  the file itself in a <video>
//   route b  the HLS list: hls.js on Android and computers, the browser's own player on iPhones
//   route c  a sentence saying why, and VLC (T054): a phone is sent to VLC by itself (external.ts),
//            a computer gets the link to copy
//
//   - Text subtitles are <track>s of the video; switching between them, or to none, is local.
//     An image subtitle is marked "في VLC"; choosing it asks again and the answer is route c.
//   - Another sound track asks again from the same moment (contract 3.9: only route b can switch).
//   - A route b session is ended as soon as the player closes, the page closes, or another answer
//     replaces it (sendBeacon, contract 3.10), instead of waiting for the 90-second sweep.
//   - When playback breaks after it started (the address changed, the permission ran out, the
//     backend restarted and forgot the session: 403/404/410), the page asks again from where it
//     stopped, silently, up to twice in a row. A file that never started offers VLC instead of a
//     black screen (spec, edge cases).
//   - Phones may refuse to start with sound without a tap (iPhone): one button asks for it.
//   - FR-106: "افتح في VLC" on every page that plays asks for VLC once, from the same moment;
//     "شغّل دائماً في VLC على هذا الجهاز" saves the choice on the phone (device/store.ts), and every
//     request then asks for VLC first. Both have the way back to the browser.
//   - FR-207 (T062, harden.ts): no download button, no picture in picture, no long-press or
//     right-click menu, no remote playback; the file's address is never shown on the page (the
//     computer's VLC link in route c is the one exception, decided with T054).
//   - T096: "أبلغ عن مشكلة" under the player (with the route, the file and the minute), in route c,
//     and under an error that kept it from starting.
//   - Decision ق-04 (FR-507): what plays here, and what is sent to VLC, is written to the watch
//     history of this phone (device/store.ts), an episode with its season and episode numbers
//     (episodeNumbers.ts). A song is not: it belongs to the audio bar.
import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { duration } from '../lib/format';
import { clearProgress, noteExternal, noteWatched, playerPref, progressOf, saveProgress, setEpisodeNumbers, setLastEpisode, setPlayerPref, watchedOf } from '../device/store';
import { BackIcon, PlayIcon } from '../app/icons';
import { ErrorState, Skeleton, Spinner } from '../app/states';
import { HighBitrateNote } from '../components/HighBitrate';
import { ReportButton } from '../components/ReportSheet';
import type { Caps, PlayRequest, PlayResponse } from '../lib/types';
import { useAudio } from './AudioPlayer';
import { browserCaps } from './capabilities';
import { episodeNumbers } from './episodeNumbers';
import { copyText, openExternal } from './external';
import { NO_TOUCH_MENU, hardenedMediaProps, noMenu, refusePictureInPicture } from './harden';
import { NEXT_EPISODE_S, NextEpisode } from './NextEpisode';
import { externalReason, srclang, startPlay, stopPlay, streamStatus } from './play';

/** Silent renewals in a row before the page gives up and says so. */
export const MAX_RENEWALS = 2;
/** Playing this long after a renewal counts as working again. */
const RENEWAL_RESET_S = 30;
/** T085: the place is written to the phone this often while the picture moves. */
export const SAVE_EVERY_MS = 10_000;
/** How often the page looks whether the picture still moves. */
export const WATCH_MS = 5000;
/** Not moving this long while it should play: the page looks at the stream to learn why. */
export const STUCK_LOOK_MS = 15_000;
/** Not moving this long with a stream that answers: it is started again from the same second. */
export const STUCK_RENEW_MS = 60_000;
/** The permission is renewed this long before it ends. */
const RENEW_EARLY_S = 60;

const ID = /^[0-9a-f]{32}$/;
const startFrom = (t: string | null): number => {
  const n = Number(t);
  return Number.isInteger(n) && n > 0 && n <= 1_000_000 ? n : 0;
};

/** Why playback cannot go on, and what the page says. VLC is offered for the first two only: it would hit the same limit or stop. */
type Trouble = 'failed' | 'stopped' | 'busy' | 'down';
const TROUBLE: Record<Trouble, string> = {
  failed: 'لم يشتغل هذا العمل في متصفحك. جرّبه في VLC، أو حاول مرة أخرى.',
  stopped: 'توقف التشغيل أكثر من مرة. جرّبه في VLC، أو حاول مرة أخرى.',
  busy: 'هناك مشاهدات كثيرة من جهازك أو من شبكتك الآن. أغلق التشغيل في الصفحات الأخرى، ثم حاول مرة أخرى.',
  down: 'التشغيل متوقف مؤقتاً. حاول بعد قليل.',
};

type Ask = Pick<PlayRequest, 'audioIndex' | 'subtitleIndex' | 'prefer' | 'startS'> & { n: number };
/** The answer to one request (`for`); while `for` is not the current request, the page is loading. */
type Answer = { for: Ask; kind: 'error'; error: unknown } | { for: Ask; kind: 'ready'; play: PlayResponse };

/**
 * ق-04: the episode in the history gets its season and episode numbers, unless it has them. A film
 * has none. Asked once per episode that plays; an answer that comes after another episode took
 * its place in the history is dropped there (setEpisodeNumbers).
 */
function learnNumbers(qc: QueryClient, item: PlayResponse['item']): void {
  if (item.id === item.titleId) return;
  // the entry is this episode's by now (noteWatched and noteExternal come first): numbers there are its own
  if (watchedOf(item.titleId)?.episode !== undefined) return;
  void episodeNumbers(qc, item.titleId, item.id).then((n) => {
    if (n) setEpisodeNumbers(item.titleId, item.id, n);
  });
}

/** Shows the chosen text subtitle and hides the others (<track> elements become TextTracks). */
function showSubtitle(v: HTMLVideoElement | null, index: number): void {
  const list = v?.textTracks;
  if (!list) return;
  for (let i = 0; i < list.length; i++) {
    const t = list[i];
    if (t) t.mode = t.id === `sub-${index}` ? 'showing' : 'disabled';
  }
}

/** What the player does when playback breaks after it started: ask again (true) or give up (false). */
interface Recovery {
  renew(at: number): boolean;
  /** Playback reached `t` seconds: long enough after a renewal, the count starts again. */
  progress(t: number): void;
}

export default function Watch() {
  const { id = '' } = useParams();
  const [params] = useSearchParams();
  const raw = params.get('source');
  const sourceId = raw && ID.test(raw) ? raw : null;
  // A new title or version starts the player afresh.
  return <Player key={`${id}/${sourceId ?? ''}`} id={id} sourceId={sourceId} startS={startFrom(params.get('t'))} />;
}

function Player({ id, sourceId, startS }: { id: string; sourceId: string | null; startS: number }) {
  const caps = browserCaps();
  const [pref, setPref] = useState(playerPref);
  // T085, FR-501: without a moment in the address, the film goes on from where this phone left it
  const [resumedAt] = useState(() => (startS > 0 ? 0 : (progressOf(id)?.pos ?? 0)));
  const [ask, setAsk] = useState<Ask>(() => ({ audioIndex: null, subtitleIndex: null, prefer: pref === 'vlc' ? 'external' : 'auto', startS: startS || resumedAt, n: 0 }));
  const [answer, setAnswer] = useState<Answer | null>(null);
  const current = useRef<PlayResponse | null>(null);
  // Kept across answers: each renewal brings a new answer, and the count must survive it.
  const renewals = useRef({ count: 0, at: 0 });
  const [recovery] = useState<Recovery>(() => ({
    renew(at) {
      const r = renewals.current;
      if (r.count >= MAX_RENEWALS) return false;
      r.count += 1;
      r.at = at;
      setAsk((a) => ({ ...a, startS: Math.floor(at), n: a.n + 1 }));
      return true;
    },
    progress(t) {
      const r = renewals.current;
      if (r.count > 0 && t - r.at > RENEWAL_RESET_S) r.count = 0;
    },
  }));

  useEffect(() => {
    const ac = new AbortController();
    const body: PlayRequest = { sourceId, caps, prefer: ask.prefer, audioIndex: ask.audioIndex, subtitleIndex: ask.subtitleIndex, startS: ask.startS };
    startPlay(id, body, ac.signal).then(
      (play) => {
        if (ac.signal.aborted) return;
        // the new answer replaces the old one: its route b session is no longer wanted
        const old = current.current;
        if (old?.route === 'b' && old.playId !== play.playId) stopPlay(old.playId);
        current.current = play;
        setAnswer({ for: ask, kind: 'ready', play });
      },
      (error: unknown) => {
        if (!ac.signal.aborted) setAnswer({ for: ask, kind: 'error', error });
      },
    );
    return () => ac.abort();
  }, [id, sourceId, caps, ask]);

  // Closing the player or the page ends a route b session at once.
  useEffect(() => {
    const end = () => {
      const p = current.current;
      if (p?.route === 'b') stopPlay(p.playId);
      current.current = null;
    };
    window.addEventListener('pagehide', end);
    return () => {
      window.removeEventListener('pagehide', end);
      end();
    };
  }, []);

  const again = (more: Partial<Ask>) => setAsk((a) => ({ ...a, ...more, n: a.n + 1 }));
  /** "Always in VLC on this phone" on or off: saved, and the title asked for again that way. */
  const choosePref = (p: 'auto' | 'vlc', at: number) => {
    setPlayerPref(p);
    setPref(p);
    again({ prefer: p === 'vlc' ? 'external' : 'auto', startS: at });
  };

  const waiting = answer?.for !== ask;
  // The first answer, or a new try after an error: placeholders. Otherwise the last answer stays
  // on screen while the next one comes (a renewal, another sound): the same video element, so a
  // phone in full screen stays there.
  if (!answer || (waiting && answer.kind === 'error')) {
    return (
      <div className="space-y-4">
        <div className="relative -mx-4 sm:mx-0">
          <Skeleton className="aspect-video w-full !rounded-none sm:!rounded-card" />
          <div className="absolute inset-0 grid place-items-center">
            <Spinner label="جارٍ تجهيز التشغيل…" />
          </div>
        </div>
      </div>
    );
  }
  if (answer.kind === 'error')
    return (
      <div className="space-y-4">
        <ErrorState error={answer.error} onRetry={() => again({})} />
        {/* T096: what did not even start can be reported too */}
        <p className="text-center">
          <ReportButton target={{ itemId: id, name: 'هذا العمل', sourceId }} />
        </p>
      </div>
    );
  const shared = { caps, again, waiting, pref, choosePref, sourceId };
  // T057, FR-109: a song (a shared /watch link) belongs in the audio bar, which goes on with the screen off
  if (answer.play.route !== 'c' && answer.play.stream.mime.startsWith('audio/')) return <ToAudioBar titleId={answer.play.item.titleId} />;
  if (answer.play.route === 'c') return <External key={answer.play.playId} play={answer.play} {...shared} />;
  return <Watching play={answer.play} recovery={recovery} {...shared} resumedAt={resumedAt} />;
}

/** Hands a song to its title page, which starts it in the audio bar (Title.tsx, ListenButton). */
function ToAudioBar({ titleId }: { titleId: string }) {
  const navigate = useNavigate();
  useEffect(() => {
    void navigate(`/title/${titleId}`, { replace: true, state: { listen: true } });
  }, [navigate, titleId]);
  return <Spinner />;
}

interface Shared {
  caps: Caps;
  again: (more: Partial<Ask>) => void;
  waiting: boolean;
  pref: 'auto' | 'vlc';
  choosePref: (p: 'auto' | 'vlc', at: number) => void;
  /** The version asked for in the address, if any (a report says which file). */
  sourceId: string | null;
}

/** Route c: a phone is sent to VLC by itself; a computer gets the link to copy. */
function External({ play, caps, again, waiting, pref, choosePref, sourceId }: Shared & { play: PlayResponse }) {
  const back = wayBack(play.reasons);
  const phone = caps.device === 'android' || caps.device === 'ios';
  const [noApp, setNoApp] = useState(false);
  const [copied, setCopied] = useState<boolean | null>(null);
  // T088, FR-602: an episode goes to VLC as the rest of its season, so VLC goes on by itself
  const links = play.playlist ?? play.external;
  const episode = play.item.id !== play.item.titleId;
  const qc = useQueryClient();
  // ق-04: what is sent to VLC is in the history too, without a minute (a song is not)
  useEffect(() => {
    if (play.stream.mime.startsWith('audio/')) return;
    noteExternal(play.item.id, play.item.titleId);
    learnNumbers(qc, play.item);
  }, [qc, play.item, play.stream.mime]);
  // FR-504: the episode opened in VLC is the one to go on with; VLC keeps the minute itself
  const send = useCallback(() => {
    if (episode) setLastEpisode(play.item.titleId, play.item.id);
    return openExternal(links, caps.device, () => setNoApp(true));
  }, [episode, play.item.titleId, play.item.id, links, caps.device]);

  // Scenario 2: no extra step. The tap on "تشغيل" still counts as the subscriber's own gesture
  // for the moment the answer takes, so the phone lets the page open VLC.
  useEffect(() => {
    if (phone) send();
    // a computer cannot be sent to VLC, but the episode is still the one chosen
    else if (episode) setLastEpisode(play.item.titleId, play.item.id);
  }, [phone, send, episode, play.item.titleId, play.item.id]);

  const why = play.reasons.length === 1 && play.reasons[0] === 'prefer_external' && pref === 'vlc' ? 'اخترت تشغيل الأعمال في VLC على هذا الجهاز.' : externalReason(play.reasons);
  return (
    <div className="mx-auto max-w-lg space-y-5 py-6 text-center">
      <Heading play={play} />
      <p className="text-muted">{why}</p>
      {play.warnings.includes('high_bitrate') && (
        <div className="text-start">
          <HighBitrateNote />
        </div>
      )}
      {phone ? (
        <>
          <button
            type="button"
            onClick={() => {
              setNoApp(false);
              send();
            }}
            className="inline-flex items-center justify-center gap-2 rounded-full bg-accent px-8 py-3 text-lg font-bold text-accent-ink hover:brightness-110"
          >
            <PlayIcon className="size-5" />
            افتح في VLC
          </button>
          {noApp && (
            <p role="status" className="text-sm text-muted">
              لم يُفتح VLC؟ اضغط «افتح في VLC» مرة أخرى، وإن لم يكن مثبتاً على جهازك فثبّته أولاً.{' '}
              <Link to="/get-vlc" className="font-medium text-accent hover:underline">طريقة التثبيت</Link>
            </p>
          )}
        </>
      ) : (
        <div className="space-y-3 text-start">
          <p className="text-sm text-muted">
            انسخ الرابط وافتحه في VLC على الحاسوب: الوسائط ← فتح بث شبكي، ثم الصق الرابط.
            {play.playlist && ' فيه هذه الحلقة وما بعدها من الموسم.'}
          </p>
          <CopyField label={play.playlist ? 'رابط الحلقات لـ VLC' : 'رابط العمل لـ VLC'} value={links.url} />
          {links.subtitle && <CopyField label="رابط الترجمة" value={links.subtitle} />}
          <div className="flex justify-center">
            <button
              type="button"
              onClick={() => void copyText(links.url).then(setCopied)}
              className="rounded-full bg-accent px-6 py-2.5 font-bold text-accent-ink hover:brightness-110"
            >
              {copied ? 'نُسخ الرابط' : 'انسخ الرابط'}
            </button>
          </div>
          {copied === false && <p className="text-center text-sm text-muted">لم يُنسخ وحده: اضغط على الرابط وانسخه.</p>}
        </div>
      )}
      {back && (
        <div>
          <button type="button" disabled={waiting} onClick={() => again(back.ask)} className="rounded-full bg-surface-2 px-6 py-2.5 font-medium hover:bg-line disabled:opacity-50">
            {back.label}
          </button>
        </div>
      )}
      <div className="flex justify-center">
        <VlcSwitch on={pref === 'vlc'} disabled={waiting} onChange={(on) => choosePref(on ? 'vlc' : 'auto', play.item.startS)} />
      </div>
      <p>
        <ReportButton target={{ itemId: play.item.id, name: play.item.name, route: 'c', sourceId }} />
      </p>
    </div>
  );
}

function CopyField({ label, value }: { label: string; value: string }) {
  return (
    <input
      readOnly
      aria-label={label}
      value={value}
      dir="ltr"
      onFocus={(e) => e.currentTarget.select()}
      className="h-11 w-full rounded-card border border-line bg-surface px-3 text-sm text-ink"
    />
  );
}

/** FR-106: the preference saved on this phone. */
function VlcSwitch({ on, onChange, disabled = false }: { on: boolean; onChange: (on: boolean) => void; disabled?: boolean }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      disabled={disabled}
      onClick={() => onChange(!on)}
      className="inline-flex items-center gap-3 text-sm text-muted hover:text-ink disabled:opacity-50"
    >
      <span className={`relative h-6 w-11 shrink-0 rounded-full transition-colors ${on ? 'bg-accent' : 'bg-surface-2'}`} aria-hidden="true">
        <span className={`absolute top-1 size-4 rounded-full bg-white transition-all ${on ? 'end-1' : 'start-1'}`} />
      </span>
      شغّل دائماً في VLC على هذا الجهاز
    </button>
  );
}

/**
 * Route c that the browser could still play another way: the subscriber chose VLC, or only an
 * image subtitle stands in the way (the picture and sound play here without it).
 */
function wayBack(reasons: PlayResponse['reasons']): { label: string; ask: Partial<Ask> } | null {
  if (reasons.length === 1 && reasons[0] === 'prefer_external') return { label: 'شاهده هنا', ask: { prefer: 'auto' } };
  const onlySubtitles = reasons.includes('image_subtitles') && !reasons.some((r) => r === 'video_codec' || r === 'bit_depth' || r === 'unknown_streams');
  return onlySubtitles ? { label: 'شاهده هنا بلا ترجمة', ask: { subtitleIndex: -1, prefer: 'auto' } } : null;
}

function Heading({ play }: { play: PlayResponse }) {
  return (
    <div className="space-y-1">
      <h1 className="text-lg font-bold sm:text-xl">{play.item.name}</h1>
      <Link to={`/title/${play.item.titleId}`} className="inline-flex items-center gap-1 text-sm text-muted hover:text-ink">
        <BackIcon className="size-4" />
        صفحة العمل
      </Link>
    </div>
  );
}

function Watching({ play, caps, again, recovery, waiting, pref, choosePref, resumedAt, sourceId }: Shared & { play: PlayResponse; recovery: Recovery; resumedAt: number }) {
  const video = useRef<HTMLVideoElement>(null);
  const started = useRef(false);
  // a video starts: the audio playlist waits (T057)
  const audio = useAudio();
  useEffect(() => audio?.pause(), [audio]);
  const lastTime = useRef(play.item.startS);
  // ق-04: the film or the episode is written to the history once, when its picture first moves
  const qc = useQueryClient();
  const noted = useRef<string | null>(null);
  const watched = () => {
    if (noted.current === play.item.id) return;
    noted.current = play.item.id;
    noteWatched(play.item.id, play.item.titleId);
    learnNumbers(qc, play.item);
  };
  const [needsTap, setNeedsTap] = useState(false);
  const [trouble, setTrouble] = useState<Trouble | null>(null);
  const [subtitle, setSubtitle] = useState<number>(() => play.subtitles.find((s) => s.default && s.text)?.index ?? -1);
  const viaHlsJs = play.stream.type === 'hls' && caps.hls === 'mse';

  // A new answer in the same element: it has not started yet, and nothing is wrong with it so far.
  const [shownPlay, setShownPlay] = useState(play.playId);
  /** T087: where the episode stands toward its end, for "الحلقة التالية". */
  const [ending, setEnding] = useState<'no' | 'near' | 'ended'>('no');
  const navigate = useNavigate();
  const nextEpisodeId = play.next?.id ?? null;
  const goNext = useCallback(() => {
    // the episode replaces this one in the history: "back" leads to the series, not through its episodes
    if (nextEpisodeId) void navigate(`/watch/${nextEpisodeId}`, { replace: true });
  }, [navigate, nextEpisodeId]);
  if (shownPlay !== play.playId) {
    setShownPlay(play.playId);
    setTrouble(null);
    setNeedsTap(false);
    setEnding('no');
  }
  // Layout effects, not passive ones: they run inside the commit that puts the new stream in the
  // <video>, so no media event of the new stream can arrive before them. As passive effects they
  // ran a moment later, and an event in that moment was judged with the old stream's state (a
  // "playing" forgotten, or an error dropped as belonging to the stream before).
  useLayoutEffect(() => {
    started.current = false;
  }, [play.playId]);

  const now = () => Math.floor(video.current?.currentTime ?? lastTime.current);

  /** Playback broke, with the status of the stream when known: ask again from where it stopped, or say why. */
  const broken = useCallback(
    (status: number | null) => {
      const renew = () => {
        if (!recovery.renew(lastTime.current)) setTrouble('stopped');
      };
      if (status === 403 || status === 404 || status === 410) renew();
      else if (status === 429) setTrouble('busy');
      else if (status === 503) setTrouble('down');
      else if (!started.current) setTrouble('failed'); // the file is there: the browser cannot play it
      else renew();
    },
    [recovery],
  );
  /** The stream on screen now: a late answer about an older one is ignored. */
  const shownUrl = useRef(play.stream.url);
  useLayoutEffect(() => {
    shownUrl.current = play.stream.url;
  }, [play.stream.url]);
  /** The <video> failed: look at the stream to learn why. */
  const mediaFailed = useCallback(() => {
    const url = play.stream.url;
    void streamStatus(url).then((status) => {
      if (shownUrl.current === url) broken(status);
    });
  }, [play.stream.url, broken]);

  // ---- T085: the place is kept on this phone while the film plays (FR-501), never on the server
  const lastSaved = useRef(0);
  const nextId = play.next?.id ?? null;
  const keepPlace = useCallback(
    (t: number) => {
      const v = video.current;
      const length = v && Number.isFinite(v.duration) && v.duration > 0 ? v.duration : (play.item.durationS ?? 0);
      lastSaved.current = Date.now();
      const kept = saveProgress(play.item.id, play.item.titleId, t, length);
      // an episode watched to its end: the one after it is the one to go on with (FR-505)
      if (kept === 'finished' && nextId && play.item.id !== play.item.titleId) setLastEpisode(play.item.titleId, nextId);
    },
    [play.item.id, play.item.titleId, play.item.durationS, nextId],
  );
  // leaving the player, or the browser putting the page away: the last moment is written
  useEffect(() => {
    const leave = () => {
      if (started.current) keepPlace(lastTime.current);
    };
    window.addEventListener('pagehide', leave);
    return () => {
      window.removeEventListener('pagehide', leave);
      leave();
    };
  }, [keepPlace]);
  /** "أكملت من الدقيقة كذا": shown for half a minute, with the way back to the beginning. */
  const [resumeNote, setResumeNote] = useState(resumedAt > 0);
  useEffect(() => {
    if (!resumeNote) return undefined;
    const t = setTimeout(() => setResumeNote(false), 30_000);
    return () => clearTimeout(t);
  }, [resumeNote]);
  const fromTheBeginning = () => {
    clearProgress(play.item.id);
    lastTime.current = 0;
    if (video.current) video.current.currentTime = 0;
    setResumeNote(false);
  };

  // ---- The permission of the stream ends after some hours (contract 4.2). A film left paused
  // longer than that is asked for again before the browser meets the refusal: Safari was seen
  // asking an expired address again and again without telling the page (2026-12-02).
  const renewBy = useRef(0);
  useLayoutEffect(() => {
    renewBy.current = play.expiresInS && play.expiresInS > RENEW_EARLY_S ? Date.now() + (play.expiresInS - RENEW_EARLY_S) * 1000 : 0;
  }, [play.playId, play.expiresInS]);
  const renewIfDue = useCallback(() => {
    if (!renewBy.current || Date.now() < renewBy.current) return;
    renewBy.current = 0;
    broken(410);
  }, [broken]);

  // ---- A picture that stands still while it should play, and no error from the browser: the
  // page looks at the stream itself. A permission or session that is gone is renewed at once; a
  // stream that answers and still does not move for a minute is started again from that second.
  useEffect(() => {
    if (trouble || waiting) return undefined;
    let stuckMs = 0;
    let lastT = -1;
    let looking = false;
    const url = play.stream.url;
    const timer = setInterval(() => {
      const v = video.current;
      if (!v) return;
      if (!v.paused && !v.ended) renewIfDue();
      if (!started.current || v.paused || v.ended || v.currentTime !== lastT) {
        lastT = v.currentTime;
        stuckMs = 0;
        return;
      }
      stuckMs += WATCH_MS;
      if (looking || stuckMs % STUCK_LOOK_MS !== 0) return;
      looking = true;
      const stuckFor = stuckMs;
      void streamStatus(url).then((status) => {
        looking = false;
        if (shownUrl.current !== url || stuckMs < stuckFor) return; // another stream by now, or it moved again
        if (status === 403 || status === 404 || status === 410 || status === 429 || status === 503) broken(status);
        else if (status !== null && stuckFor >= STUCK_RENEW_MS) broken(null);
        // no answer at all: the phone is off the network; nothing to renew until it is back
      });
    }, WATCH_MS);
    return () => clearInterval(timer);
  }, [play.stream.url, trouble, waiting, broken, renewIfDue]);

  const start = useCallback(() => {
    const v = video.current;
    if (!v) return;
    v.play().then(
      () => setNeedsTap(false),
      (e: unknown) => {
        if (e instanceof DOMException && e.name === 'NotAllowedError') setNeedsTap(true);
      },
    );
  }, []);

  // hls.js (route b on Android and computers), loaded only when needed.
  useEffect(() => {
    const v = video.current;
    if (!viaHlsJs || !v) return;
    let hls: { destroy(): void } | null = null;
    let gone = false;
    void import('hls.js/light').then(({ default: Hls }) => {
      if (gone) return;
      const h = new Hls({ startPosition: play.item.startS, maxBufferLength: 30, backBufferLength: 30 });
      let mediaRetried = false;
      let given = false;
      const giveUp = (status: number | null) => {
        if (given) return; // several errors may come before the page moves on
        given = true;
        broken(status);
      };
      h.on(Hls.Events.ERROR, (_e, data) => {
        // 403, 404 or 410 from /s/: the permission or the route b session is gone (contract 4.2,
        // 5.2, 5.5). hls.js treats a missing segment as not fatal and goes on trying (seen in
        // Chrome), so the page asks again at once instead of letting the picture freeze.
        const code = data.response?.code ?? null;
        if (code === 403 || code === 404 || code === 410 || code === 429) return giveUp(code);
        if (!data.fatal) return; // hls.js retries these by itself
        if (data.type === Hls.ErrorTypes.MEDIA_ERROR && !mediaRetried) {
          mediaRetried = true;
          h.recoverMediaError();
          return;
        }
        giveUp(code);
      });
      h.loadSource(play.stream.url);
      h.attachMedia(v);
      hls = h;
    });
    return () => {
      gone = true;
      hls?.destroy();
    };
  }, [viaHlsJs, play.stream.url, play.item.startS, broken]);

  // Show the chosen text subtitle, hide the others.
  useEffect(() => showSubtitle(video.current, subtitle), [subtitle, play.playId]);

  // FR-207: picture in picture is left as soon as a browser enters it anyway. The video element is
  // made again after a trouble message, so the guard follows it.
  useEffect(() => {
    const v = video.current;
    return v && !trouble ? refusePictureInPicture(v) : undefined;
  }, [trouble]);

  const textSubs = play.subtitles.filter((s) => s.text && s.vtt);

  if (trouble) {
    return (
      <div className="mx-auto max-w-lg space-y-5 py-6 text-center" role="alert">
        <Heading play={play} />
        <p className="text-muted">{TROUBLE[trouble]}</p>
        {waiting ? (
          <Spinner />
        ) : (
          <div className="flex flex-wrap justify-center gap-3">
            {(trouble === 'failed' || trouble === 'stopped') && (
              <button type="button" onClick={() => again({ prefer: 'external', startS: now() })} className="rounded-full bg-accent px-6 py-2.5 font-bold text-accent-ink hover:brightness-110">
                افتح في VLC
              </button>
            )}
            <button type="button" onClick={() => again({ startS: now() })} className="rounded-full bg-surface-2 px-6 py-2.5 font-medium hover:bg-line">
              حاول مرة أخرى
            </button>
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className={`relative -mx-4 bg-black sm:mx-0 sm:overflow-hidden sm:rounded-card ${NO_TOUCH_MENU}`} onContextMenu={noMenu}>
        <video
          ref={video}
          src={viaHlsJs ? undefined : play.stream.url}
          controls
          {...hardenedMediaProps}
          playsInline
          preload="auto"
          aria-label={play.item.name}
          className="mx-auto aspect-video max-h-[75vh] w-full bg-black"
          onLoadedMetadata={() => {
            const v = video.current;
            if (v && !viaHlsJs && play.item.startS > 0 && v.currentTime < 1) v.currentTime = play.item.startS;
            start();
          }}
          onPlaying={() => {
            started.current = true;
            setNeedsTap(false);
            watched();
          }}
          onTimeUpdate={() => {
            const t = video.current?.currentTime ?? 0;
            lastTime.current = t;
            recovery.progress(t);
            if (started.current && Date.now() - lastSaved.current >= SAVE_EVERY_MS) keepPlace(t);
            if (nextEpisodeId) {
              const v = video.current;
              const length = v && Number.isFinite(v.duration) && v.duration > 0 ? v.duration : (play.item.durationS ?? 0);
              setEnding(length > 0 && length - t <= NEXT_EPISODE_S ? (v?.ended ? 'ended' : 'near') : 'no');
            }
          }}
          onPlay={renewIfDue}
          onPause={() => {
            if (started.current) keepPlace(video.current?.currentTime ?? lastTime.current);
          }}
          onEnded={() => {
            const v = video.current;
            if (v) keepPlace(Number.isFinite(v.duration) && v.duration > 0 ? v.duration : v.currentTime);
            if (nextEpisodeId) setEnding('ended');
          }}
          onError={mediaFailed}
        >
          {textSubs.map((s) => (
            <track key={s.index} id={`sub-${s.index}`} kind="subtitles" src={s.vtt ?? undefined} srcLang={srclang(s.lang)} label={s.label} default={s.index === subtitle} />
          ))}
        </video>
        {waiting && (
          <div className="pointer-events-none absolute inset-0 grid place-items-center bg-black/40">
            <Spinner label="جارٍ الاستئناف…" />
          </div>
        )}
        {needsTap && !waiting && (
          <button type="button" onClick={start} className="absolute inset-0 m-auto flex size-fit items-center gap-2 rounded-full bg-accent px-6 py-3 text-lg font-bold text-accent-ink shadow-lg">
            <PlayIcon className="size-5" />
            اضغط للتشغيل
          </button>
        )}
      </div>

      {play.next && ending !== 'no' && <NextEpisode key={`${play.next.id}/${ending}`} next={play.next} state={ending} onGo={goNext} />}
      <Heading play={play} />
      {resumeNote && (
        <p role="status" className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted">
          <span>تُكمل من حيث توقفت، بعد {duration(resumedAt)} من أوله.</span>
          <button type="button" onClick={fromTheBeginning} className="font-medium text-accent hover:underline">
            من البداية
          </button>
        </p>
      )}
      {play.warnings.includes('high_bitrate') && <HighBitrateNote />}

      {play.audio.length > 1 && (
        <Choices label="الصوت">
          {play.audio.map((a) => (
            <Choice key={a.index} on={a.selected} onClick={() => !a.selected && again({ audioIndex: a.index, startS: now() })}>
              {a.label}
            </Choice>
          ))}
        </Choices>
      )}

      {play.subtitles.length > 0 && (
        <Choices label="الترجمة">
          <Choice on={subtitle === -1} onClick={() => setSubtitle(-1)}>بلا ترجمة</Choice>
          {play.subtitles.map((s) =>
            s.text ? (
              <Choice key={s.index} on={subtitle === s.index} onClick={() => setSubtitle(s.index)}>{s.label}</Choice>
            ) : (
              <Choice key={s.index} on={false} onClick={() => again({ subtitleIndex: s.index, startS: now() })}>
                {s.label} <span className="text-faint">· في VLC</span>
              </Choice>
            ),
          )}
        </Choices>
      )}

      <div className="flex flex-wrap items-center gap-x-6 gap-y-3 border-t border-line pt-4 text-sm">
        <p className="text-muted">
          لا يشتغل جيداً على جهازك؟{' '}
          <button type="button" disabled={waiting} onClick={() => again({ prefer: 'external', startS: now() })} className="font-medium text-accent hover:underline disabled:opacity-50">
            افتح في VLC
          </button>
        </p>
        <VlcSwitch on={pref === 'vlc'} disabled={waiting} onChange={(on) => choosePref(on ? 'vlc' : 'auto', now())} />
        <ReportButton target={{ itemId: play.item.id, name: play.item.name, route: play.route, sourceId, position: now }} className="ms-auto" />
      </div>
    </div>
  );
}

function Choices({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <span className="me-1 text-sm text-muted">{label}</span>
      <div role="group" aria-label={label} className="flex flex-wrap gap-2">{children}</div>
    </div>
  );
}

function Choice({ on, onClick, children }: { on: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={onClick}
      className={`rounded-full px-4 py-1.5 text-sm font-medium transition-colors ${on ? 'bg-accent text-accent-ink' : 'bg-surface-2 text-muted hover:text-ink'}`}
    >
      {children}
    </button>
  );
}

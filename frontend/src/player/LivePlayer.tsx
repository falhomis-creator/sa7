// T082 — The player of a live channel (FR-1401, FR-1402, FR-1405, FR-1406; contract 4 and 5.7).
//
// The channel's playlist is played straight from nginx (or from its outside address): by the
// browser itself where it plays HLS (iPhone, Safari), by hls.js elsewhere. Nothing is asked from the
// backend to play, and nothing is kept there per viewer: hundreds on one channel cost the server
// what the files cost nginx (FR-1405). No permission, no connection limit (FR-1406).
//
// - The channels are one tap away under the picture, in the owner's order, with the one before and
//   the one after. Moving between them replaces the page in the history, so "back" leads to the
//   list of channels, not through every channel watched.
// - The channel opened is remembered on the phone; the list page offers it again (pages/Live.tsx).
// - "افتح في VLC" on every channel: a phone is sent to VLC, a computer gets the address to copy.
// - A channel that does not play says so, with a way to try again; the other channels stay there.
// - The guards of the film player (no download, no picture in picture, no casting: FR-207) are not
//   put here: a live channel is no file to keep, and a small window or the TV is how it is watched.
// - T104: a channel that starts (its picture plays, or VLC is opened with it) is told to the backend
//   once for the statistics (POST /api/events/view). Nothing waits for the answer or shows it.

import { useQuery } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { EmptyState, ErrorState, Spinner } from '../app/states';
import { setLastChannel } from '../device/store';
import { api } from '../lib/api';
import type { Caps, LiveChannel } from '../lib/types';
import { isStopped, liveQuery } from '../pages/Live';
import { useAudio } from './AudioPlayer';
import { browserCaps } from './capabilities';
import { copyText, openExternal } from './external';

/** The channel's address as VLC needs it, and the links that open VLC with it (formats of playback/external.ts, T010). */
export function vlcLinks(channel: Pick<LiveChannel, 'url' | 'name'>, origin: string): { url: string; android: string; ios: string; subtitle: null } {
  const u = new URL(channel.url, origin);
  const scheme = u.protocol.replace(':', '');
  const fallback = `${origin}/get-vlc`;
  const android =
    `intent://${u.host}${u.pathname}${u.search}#Intent;scheme=${scheme};type=video/*;package=org.videolan.vlc;` +
    `S.title=${encodeURIComponent(channel.name)};S.browser_fallback_url=${encodeURIComponent(fallback)};end`;
  return { url: u.href, android, ios: `vlc-x-callback://x-callback-url/stream?url=${encodeURIComponent(u.href)}`, subtitle: null };
}

/** T104: one viewing of a channel for the statistics (contract 3.12); the backend counts it once in 30 minutes. */
export function liveViewed(channelId: number): void {
  api.post('/api/events/view', { kind: 'live', channelId }).catch(() => undefined);
}

/** The channels before and after one, in the order of the list; none at the ends. */
export function neighbours(channels: LiveChannel[], id: number): { prev: LiveChannel | null; next: LiveChannel | null } {
  const i = channels.findIndex((c) => c.id === id);
  if (i < 0) return { prev: null, next: null };
  return { prev: channels[i - 1] ?? null, next: channels[i + 1] ?? null };
}

function Screen({ channel, caps }: { channel: LiveChannel; caps: Caps }) {
  const video = useRef<HTMLVideoElement>(null);
  const [failed, setFailed] = useState(false);
  const [needsTap, setNeedsTap] = useState(false);
  const viaHlsJs = caps.hls === 'mse';
  // once per channel opened (the Screen is new for every channel): pauses and "try again" are not new viewings
  const counted = useRef(false);
  const playing = () => {
    if (counted.current) return;
    counted.current = true;
    liveViewed(channel.id);
  };

  const start = useCallback(() => {
    const v = video.current;
    if (!v) return;
    v.play().then(
      () => setNeedsTap(false),
      (e: unknown) => {
        // the browser wants a tap before sound; anything else shows through the video's own error
        if (e instanceof DOMException && e.name === 'NotAllowedError') setNeedsTap(true);
      },
    );
  }, []);

  // hls.js where the browser does not play HLS by itself (Android, computers); loaded only then.
  useEffect(() => {
    const v = video.current;
    // after a failure there is no picture and what hls.js held is let go at once; "try again" puts
    // a new picture and this runs afresh
    if (!viaHlsJs || !v || failed) return;
    let hls: { destroy(): void } | null = null;
    let gone = false;
    void import('hls.js/light').then(({ default: Hls }) => {
      if (gone) return;
      const h = new Hls({ backBufferLength: 30 });
      let mediaRetried = false;
      h.on(Hls.Events.ERROR, (_e, data) => {
        if (!data.fatal) return; // hls.js gets over these by itself (a late segment, a slow moment)
        if (data.type === Hls.ErrorTypes.MEDIA_ERROR && !mediaRetried) {
          mediaRetried = true;
          h.recoverMediaError();
          return;
        }
        setFailed(true);
      });
      h.loadSource(channel.url);
      h.attachMedia(v);
      hls = h;
    });
    return () => {
      gone = true;
      hls?.destroy();
    };
  }, [viaHlsJs, channel.url, failed]);

  if (caps.hls === 'none') {
    return (
      <div className="grid aspect-video place-items-center rounded-card bg-surface-2 p-4 text-center text-muted" role="status">
        هذا المتصفح لا يشغّل البث المباشر. افتح القناة في VLC من الزر أدناه.
      </div>
    );
  }
  if (failed) {
    return (
      <div className="grid aspect-video place-items-center rounded-card bg-surface-2 p-4 text-center" role="alert">
        <div className="space-y-3">
          <p className="font-medium">{isStopped(channel) ? 'القناة متوقفة الآن.' : 'تعذّر تشغيل القناة.'}</p>
          <p className="text-sm text-muted">جرّب مرة أخرى بعد قليل، أو اختر قناة أخرى من الأسفل.</p>
          <button
            type="button"
            onClick={() => setFailed(false)}
            className="rounded-full bg-accent px-6 py-2 font-medium text-accent-ink"
          >
            حاول مرة أخرى
          </button>
        </div>
      </div>
    );
  }
  return (
    <div className="relative overflow-hidden rounded-card bg-black">
      <video
        ref={video}
        // the browser plays the playlist itself where it can; hls.js sets the source otherwise
        src={viaHlsJs ? undefined : channel.url}
        controls
        playsInline
        autoPlay
        className="aspect-video w-full"
        aria-label={channel.name}
        onCanPlay={start}
        onPlaying={playing}
        onError={() => setFailed(true)}
      />
      {needsTap && (
        <button type="button" onClick={start} className="absolute inset-0 grid place-items-center bg-black/60 text-lg font-bold text-white">
          اضغط للتشغيل
        </button>
      )}
    </div>
  );
}

function OpenInVlc({ channel, caps }: { channel: LiveChannel; caps: Caps }) {
  const links = vlcLinks(channel, window.location.origin);
  const phone = caps.device === 'android' || caps.device === 'ios';
  const [noApp, setNoApp] = useState(false);
  const [show, setShow] = useState(false);
  const [copied, setCopied] = useState<boolean | null>(null);
  return (
    <div className="space-y-2">
      <button
        type="button"
        onClick={() => {
          setNoApp(false);
          if (openExternal(links, caps.device, () => setNoApp(true)) === 'copy') setShow(true);
          else liveViewed(channel.id);
        }}
        className="rounded-full bg-surface-2 px-5 py-2 text-sm font-medium hover:bg-line"
      >
        افتح في VLC
      </button>
      {phone && noApp && (
        <p role="status" className="text-sm text-muted">
          لم يُفتح VLC؟ إن لم يكن مثبتاً على جهازك فثبّته أولاً.{' '}
          <Link to="/get-vlc" className="font-medium text-accent hover:underline">
            طريقة التثبيت
          </Link>
        </p>
      )}
      {show && (
        <div className="space-y-2">
          <p className="text-sm text-muted">انسخ الرابط وافتحه في VLC على الحاسوب: الوسائط ← فتح بث شبكي، ثم الصق الرابط.</p>
          <input readOnly aria-label="رابط القناة لـ VLC" value={links.url} dir="ltr" onFocus={(e) => e.currentTarget.select()} className="h-11 w-full rounded-card border border-line bg-surface px-3 text-sm text-ink" />
          <button type="button" onClick={() =>
              void copyText(links.url).then((ok) => {
                setCopied(ok);
                if (ok) liveViewed(channel.id);
              })
            } className="rounded-full bg-accent px-5 py-2 text-sm font-bold text-accent-ink">
            {copied ? 'نُسخ الرابط' : 'انسخ الرابط'}
          </button>
          {copied === false && <p className="text-sm text-muted">لم يُنسخ وحده: اضغط على الرابط وانسخه.</p>}
        </div>
      )}
    </div>
  );
}

export default function LivePlayer() {
  const { id: raw = '' } = useParams();
  const id = /^\d{1,9}$/.test(raw) ? Number(raw) : 0;
  const q = useQuery(liveQuery);
  const navigate = useNavigate();
  const caps = browserCaps();
  // a channel starts: the audio playlist waits, as for a film (T057)
  const audio = useAudio();
  useEffect(() => audio?.pause(), [audio]);

  const channel = q.data?.channels.find((c) => c.id === id) ?? null;
  useEffect(() => {
    if (channel) setLastChannel(channel.id);
  }, [channel]);

  if (q.isPending) return <Spinner />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  if (!channel) {
    return (
      <EmptyState title="هذه القناة غير موجودة">
        <Link to="/live" className="text-accent underline underline-offset-4">
          كل القنوات
        </Link>
      </EmptyState>
    );
  }

  const channels = q.data.channels;
  const { prev, next } = neighbours(channels, channel.id);
  const group = q.data.groups.find((g) => g.id === channel.groupId) ?? null;
  const go = (c: LiveChannel) => void navigate(`/live/${c.id}`, { replace: true });
  const step = 'rounded-full bg-surface-2 px-4 py-2 text-sm hover:bg-line disabled:opacity-40';

  return (
    <div className="mx-auto max-w-4xl space-y-4">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h1 className="text-xl font-bold">{channel.name}</h1>
        {group && <span className="text-sm text-muted">{group.name}</span>}
        <Link to={group ? `/live?g=${group.id}` : '/live'} className="ms-auto text-sm text-accent hover:underline">
          كل القنوات
        </Link>
      </div>

      {isStopped(channel) && (
        <p role="status" className="rounded-lg bg-warn/10 px-4 py-2 text-sm text-warn">
          هذه القناة متوقفة الآن حسب آخر فحص. قد تعود بعد قليل.
        </p>
      )}

      {/* a new channel is a new picture: nothing of the one before stays */}
      <Screen key={channel.id} channel={channel} caps={caps} />

      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex gap-2">
          <button type="button" className={step} disabled={!prev} onClick={() => prev && go(prev)} aria-label={prev ? `القناة السابقة: ${prev.name}` : 'القناة السابقة'}>
            السابقة
          </button>
          <button type="button" className={step} disabled={!next} onClick={() => next && go(next)} aria-label={next ? `القناة التالية: ${next.name}` : 'القناة التالية'}>
            التالية
          </button>
        </div>
        <OpenInVlc key={channel.id} channel={channel} caps={caps} />
      </div>

      {channels.length > 1 && (
        <nav aria-label="القنوات" className="-mx-4 flex gap-2 overflow-x-auto px-4 pb-1">
          {channels.map((c) => (
            <Link
              key={c.id}
              to={`/live/${c.id}`}
              replace
              aria-current={c.id === channel.id ? 'page' : undefined}
              className={`shrink-0 rounded-full px-4 py-2 text-sm ${c.id === channel.id ? 'bg-accent font-medium text-accent-ink' : 'bg-surface-2 hover:bg-line'} ${isStopped(c) ? 'opacity-60' : ''}`}
            >
              {c.name}
            </Link>
          ))}
        </nav>
      )}
    </div>
  );
}

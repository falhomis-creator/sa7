// T053 — Talking to the backend about playback (contract 3.9, 3.10).
import { deadline } from '../lib/abort';
import { api } from '../lib/api';
import type { PlayRequest, PlayResponse } from '../lib/types';

export function startPlay(id: string, body: PlayRequest, signal?: AbortSignal): Promise<PlayResponse> {
  return api.post<PlayResponse>(`/api/play/${encodeURIComponent(id)}`, body, { signal, timeoutMs: 20_000 });
}

/**
 * Ends a route b session at once instead of leaving it to the 90-second sweep (contract 3.10).
 * sendBeacon still gets through while the page is closing; it sends a string as text/plain,
 * which the backend accepts. Fire and forget: the answer is always 204.
 */
export function stopPlay(playId: string): void {
  const body = JSON.stringify({ playId });
  try {
    if (typeof navigator.sendBeacon === 'function' && navigator.sendBeacon('/api/play/stop', body)) return;
  } catch {
    // some browsers throw on a closing page; fall through
  }
  void fetch('/api/play/stop', { method: 'POST', body, keepalive: true, headers: { 'Content-Type': 'text/plain' } }).catch(() => undefined);
}

/**
 * The status of the stream itself, for a <video> that failed: the element never tells why, and
 * the answer decides what the page says (contract 5.2: 403/404/410 the permission or session is
 * gone, 429 too many connections, 503 maintenance or the NAS). null when nothing answered.
 */
export async function streamStatus(url: string): Promise<number | null> {
  const limit = deadline(5000); // not AbortSignal.timeout(): older phones do not have it
  try {
    const r = await fetch(url, { method: 'HEAD', cache: 'no-store', signal: limit.signal });
    return r.status;
  } catch {
    return null;
  } finally {
    limit.done();
  }
}

/** The subtitle languages of Jellyfin (ISO 639-2) as <track srclang> wants them (BCP 47). */
const TWO_LETTERS: Record<string, string> = {
  ara: 'ar', eng: 'en', fre: 'fr', fra: 'fr', ger: 'de', deu: 'de', spa: 'es', ita: 'it', tur: 'tr', per: 'fa', fas: 'fa',
  urd: 'ur', hin: 'hi', rus: 'ru', jpn: 'ja', kor: 'ko', chi: 'zh', zho: 'zh', por: 'pt', dut: 'nl', nld: 'nl', ind: 'id',
  may: 'ms', msa: 'ms', heb: 'he', gre: 'el', ell: 'el', swe: 'sv', pol: 'pl', ben: 'bn', tha: 'th', vie: 'vi',
};
export const srclang = (lang: string | null): string | undefined => (lang ? (TWO_LETTERS[lang.toLowerCase()] ?? lang.toLowerCase()) : undefined);

/** Why a title goes to VLC, in one sentence for the subscriber (route c, contract 3.9 reasons). */
export function externalReason(reasons: PlayResponse['reasons']): string {
  if (reasons.includes('prefer_external')) return 'اخترت فتح هذا العمل في VLC.';
  if (reasons.includes('image_subtitles')) return 'ترجمته صور لا يعرضها المتصفح، فيُفتح في VLC.';
  if (reasons.includes('remux_cap')) return 'التشغيل داخل البوابة مشغول الآن، فافتحه في VLC وسيعمل كما هو.';
  if (reasons.includes('unknown_streams')) return 'لم تُقرأ صيغة هذا العمل بعد، فيُفتح في VLC.';
  return 'صيغته لا يشغّلها متصفحك، فيُفتح في VLC على جهازك.';
}

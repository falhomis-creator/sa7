// Building the X-Accel-Redirect answer that hands a file to nginx (contract 5.3).
// Started in T029 for the self-check route (routes/probe.ts); US1 (T041) builds /s/ on top of it.

/** Content-Type by file extension (contract 5.3). nginx keeps the type the backend sends. */
const TYPES: Record<string, string> = {
  mp4: 'video/mp4',
  m4v: 'video/mp4',
  mkv: 'video/x-matroska',
  webm: 'video/webm',
  avi: 'video/x-msvideo',
  rm: 'application/vnd.rn-realmedia',
  rmvb: 'application/vnd.rn-realmedia',
  flv: 'video/x-flv',
  mpeg: 'video/mpeg',
  mpg: 'video/mpeg',
  ts: 'video/mp2t',
  wmv: 'video/x-ms-wmv',
  mov: 'video/quicktime',
  mp3: 'audio/mpeg',
  m4a: 'audio/mp4',
  aac: 'audio/mp4',
  vtt: 'text/vtt; charset=utf-8',
  srt: 'application/x-subrip; charset=utf-8',
};

export function contentTypeFor(fileName: string): string {
  const ext = /\.([A-Za-z0-9]+)$/.exec(fileName)?.[1]?.toLowerCase() ?? '';
  return TYPES[ext] ?? 'application/octet-stream';
}

/** Share names nginx accepts in /_nas/ (contract 5.3 rule 5). */
export const SHARE_NAME = /^[A-Za-z0-9._-]+$/;

/**
 * "\\192.168.50.233\sa7-02\الافلام\a b.mp4" -> { share: "sa7-02", parts: ["الافلام", "a b.mp4"] }.
 * null if the file is not on that NAS, the share name is not accepted, or a part is "." or "..".
 */
export function splitNasPath(nasPath: string, nasHost: string): { share: string; parts: string[] } | null {
  const p = nasPath.replace(/\\/g, '/');
  if (!p.startsWith('//')) return null;
  const [host, share, ...parts] = p.slice(2).split('/');
  if (!host || host.toLowerCase() !== nasHost.toLowerCase()) return null;
  if (!share || !SHARE_NAME.test(share)) return null;
  const clean = parts.filter((x) => x !== '');
  if (clean.length === 0 || clean.some((x) => x === '.' || x === '..')) return null;
  return { share, parts: clean };
}

/** Internal nginx path for a NAS file, each part percent-encoded (nginx decodes it again). */
export function nasAccelUri(nasPath: string, nasHost: string): string | null {
  const s = splitNasPath(nasPath, nasHost);
  return s ? `/_nas/${s.share}/${s.parts.map(encodeURIComponent).join('/')}` : null;
}

/** Internal nginx path for the original file through Jellyfin (files without a usable NAS path). */
export function jfStaticUri(itemId: string, sourceId: string): string {
  return `/_jf/Videos/${encodeURIComponent(itemId)}/stream?static=true&mediaSourceId=${encodeURIComponent(sourceId)}`;
}

export interface AccelAnswer {
  uri: string;
  /** Bytes per second; 0 = no cap. */
  rate: number;
  /** Bytes sent before the cap starts. */
  burst: number;
  contentType: string;
  /** Downloads only: file name for Content-Disposition. */
  downloadName?: string;
}

/** The headers of the empty 200 answer (contract 5.3). */
export function accelHeaders(a: AccelAnswer): Record<string, string> {
  const h: Record<string, string> = {
    'X-Accel-Redirect': a.uri,
    'X-Accel-Limit-Rate': String(Math.max(0, Math.floor(a.rate))),
    'X-Sa7-Burst': String(Math.max(0, Math.floor(a.burst))),
    'Content-Type': a.contentType,
    'Cache-Control': 'private',
  };
  if (a.downloadName !== undefined) h['Content-Disposition'] = `attachment; filename*=UTF-8''${encodeURIComponent(a.downloadName)}`;
  return h;
}

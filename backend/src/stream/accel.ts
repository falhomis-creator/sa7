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

/**
 * The same file for the "تحميل" button (T110): /_dln/ reads the NAS like /_nas/, but counts its
 * connections in its own zone (sa7_dl), so a download never takes a viewing's place nor the reverse.
 */
export function dlAccelUri(nasPath: string, nasHost: string): string | null {
  const s = splitNasPath(nasPath, nasHost);
  return s ? `/_dln/${s.share}/${s.parts.map(encodeURIComponent).join('/')}` : null;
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
  /** Downloads only: file name for Content-Disposition (downloadFileName() makes one a phone can save). */
  downloadName?: string;
}

/** The most characters of a title in the name a download is saved under (decision ر8). */
export const DOWNLOAD_NAME_CHARS = 120;
/**
 * The most UTF-8 bytes of that name, extension included. A phone's file system takes 255 bytes for
 * one name (Android, Linux), and an Arabic letter is two: 120 letters with ".mp4" are 244, and the
 * browser still adds its own while it downloads (".crdownload", " (1)", ".pending-<time>-"). Past
 * the limit each browser shortens the name its own way. 200 leaves it room.
 */
export const DOWNLOAD_NAME_BYTES = 200;

/** A character a name can carry: not a control character, and not half of a pair (a title cut by another program). */
export function printable(c: string): boolean {
  const cp = c.codePointAt(0) ?? 0;
  return cp > 31 && cp !== 127 && !(cp >= 0xd800 && cp <= 0xdfff);
}

/**
 * The start of a text, in whole characters: at most maxChars of them and maxBytes in UTF-8. Never
 * half of a pair (an emoji at the cut): encodeURIComponent refuses that, and the request with it.
 */
export function cutText(text: string, maxChars: number, maxBytes = Infinity): string {
  let out = '';
  let chars = 0;
  let bytes = 0;
  for (const c of text) {
    const size = Buffer.byteLength(c);
    if (chars + 1 > maxChars || bytes + size > maxBytes) break;
    out += c;
    chars += 1;
    bytes += size;
  }
  return out;
}

/**
 * "المسلسل - الحلقة 4.mkv": the title as the subscriber reads it, with the file's extension, as a
 * name any phone or computer can save. Characters no file system takes are dropped, never the
 * name of the file on the NAS (contract 2). Only the title is shortened: the extension is added
 * after the cut, whole, so a long title never loses it.
 */
export function downloadFileName(title: string, ext: string): string {
  const e = ext.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 5) || 'bin';
  const clean = [...title.normalize('NFC')]
    .filter(printable)
    .join('')
    .replace(/[/\\:*?"<>|]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+/, '');
  const base = cutText(clean, DOWNLOAD_NAME_CHARS, DOWNLOAD_NAME_BYTES - e.length - 1).trim() || 'video';
  return `${base}.${e}`;
}

/** RFC 5987 value: encodeURIComponent leaves ' ( ) * as they are, and a header parser may not. */
const headerValue = (s: string): string => encodeURIComponent(s).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

/** The headers of the empty 200 answer (contract 5.3). */
export function accelHeaders(a: AccelAnswer): Record<string, string> {
  const h: Record<string, string> = {
    'X-Accel-Redirect': a.uri,
    'X-Accel-Limit-Rate': String(Math.max(0, Math.floor(a.rate))),
    'X-Sa7-Burst': String(Math.max(0, Math.floor(a.burst))),
    'Content-Type': a.contentType,
    'Cache-Control': 'private',
  };
  if (a.downloadName !== undefined) h['Content-Disposition'] = `attachment; filename*=UTF-8''${headerValue(a.downloadName)}`;
  return h;
}

import { describe, expect, it } from 'vitest';
import { accelHeaders, contentTypeFor, cutText, dlAccelUri, DOWNLOAD_NAME_BYTES, DOWNLOAD_NAME_CHARS, downloadFileName, jfStaticUri, nasAccelUri, printable, splitNasPath } from '../../src/stream/accel.js';

const NAS = '192.168.50.233';

describe('contentTypeFor (contract 5.3)', () => {
  it.each([
    ['a.MP4', 'video/mp4'],
    ['a.mkv', 'video/x-matroska'],
    ['a.rmvb', 'application/vnd.rn-realmedia'],
    ['a.flv', 'video/x-flv'],
    ['a.srt', 'application/x-subrip; charset=utf-8'],
    ['a.vtt', 'text/vtt; charset=utf-8'],
    ['a.xyz', 'application/octet-stream'],
    ['noext', 'application/octet-stream'],
  ])('%s -> %s', (f, t) => expect(contentTypeFor(f)).toBe(t));
});

describe('NAS paths', () => {
  it('splits a UNC path into share and parts', () => {
    expect(splitNasPath('\\\\192.168.50.233\\sa7-02\\الافلام\\افلام انميشن\\فيلم 1.mp4', NAS)).toEqual({
      share: 'sa7-02',
      parts: ['الافلام', 'افلام انميشن', 'فيلم 1.mp4'],
    });
  });
  it.each([
    ['another server', '\\\\10.0.0.1\\sa7-02\\a.mp4'],
    ['a drive letter', 'Z:\\a.mp4'],
    ['a share with a space', '\\\\192.168.50.233\\my share\\a.mp4'],
    ['no file', '\\\\192.168.50.233\\sa7-02'],
    ['a parent part', '\\\\192.168.50.233\\sa7-02\\..\\a.mp4'],
  ])('refuses %s', (_w, p) => expect(splitNasPath(p, NAS)).toBeNull());

  it('percent-encodes each part, which nginx decodes again', () => {
    expect(nasAccelUri('\\\\192.168.50.233\\sa7-02\\أ ب\\100%+#.mp4', NAS)).toBe('/_nas/sa7-02/%D8%A3%20%D8%A8/100%25%2B%23.mp4');
  });
  it('builds the Jellyfin static stream path', () => {
    expect(jfStaticUri('a'.repeat(32), 'b'.repeat(32))).toBe(`/_jf/Videos/${'a'.repeat(32)}/stream?static=true&mediaSourceId=${'b'.repeat(32)}`);
  });
});

describe('accelHeaders', () => {
  it('sends the contract headers, whole numbers only', () => {
    expect(accelHeaders({ uri: '/_nas/s/a.mp4', rate: 262144.7, burst: -5, contentType: 'video/mp4' })).toEqual({
      'X-Accel-Redirect': '/_nas/s/a.mp4',
      'X-Accel-Limit-Rate': '262144',
      'X-Sa7-Burst': '0',
      'Content-Type': 'video/mp4',
      'Cache-Control': 'private',
    });
  });
  it('adds Content-Disposition for downloads', () => {
    const h = accelHeaders({ uri: '/_dln/s/a.mkv', rate: 1, burst: 0, contentType: 'video/x-matroska', downloadName: 'الرسالة 1.mkv' });
    expect(h['Content-Disposition']).toBe("attachment; filename*=UTF-8''%D8%A7%D9%84%D8%B1%D8%B3%D8%A7%D9%84%D8%A9%201.mkv");
    // the characters encodeURIComponent leaves as they are and a header parser may not take
    expect(accelHeaders({ uri: '/x', rate: 0, burst: 0, contentType: 'x/y', downloadName: "It's (2010).mkv" })['Content-Disposition']).toBe("attachment; filename*=UTF-8''It%27s%20%282010%29.mkv");
    // without a name: no header at all (viewing answers)
    expect(accelHeaders({ uri: '/x', rate: 0, burst: 0, contentType: 'x/y' })).not.toHaveProperty('Content-Disposition');
  });
  it('T110: the download path of a NAS file, in its own location', () => {
    expect(dlAccelUri('\\\\192.168.50.233\\sa7-02\\الافلام\\a b.mkv', '192.168.50.233')).toBe('/_dln/sa7-02/%D8%A7%D9%84%D8%A7%D9%81%D9%84%D8%A7%D9%85/a%20b.mkv');
    expect(dlAccelUri('\\\\10.0.0.9\\sa7-02\\a.mkv', '192.168.50.233')).toBeNull();
    expect(dlAccelUri('D:\\a.mkv', '192.168.50.233')).toBeNull();
  });
  it('T110: the name a download is saved under: the title, cleaned, with the file\'s extension', () => {
    expect(downloadFileName('باب الحارة - الحلقة 4', 'MKV')).toBe('باب الحارة - الحلقة 4.mkv');
    expect(downloadFileName('  A/B\\C: "D" <E> |F| ?*  ', 'mp4')).toBe('ABC D E F.mp4');
    expect(downloadFileName('...hidden', 'avi')).toBe('hidden.avi');
    expect(downloadFileName('tab\there\u0000', 'rmvb')).toBe('tabhere.rmvb');
    expect(downloadFileName('a   b', 'm p.4')).toBe('a b.mp4');
    expect(downloadFileName('///', '')).toBe('video.bin');
  });

  // The owner's report of 2026-12-04: a film with a long Arabic name saved without its extension on a phone.
  const bytes = (s: string) => Buffer.byteLength(s);
  const LONG = 'حصريا _ تحميل ومشاهدة اون لاين فيلم الأكشن والمغامرات والخيال العلمي الجزء الثالث مترجم للعربية بجودة عالية نسخة أصلية كاملة بدون حذف من موقع الأفلام العربية الأول';

  it('a long title: only the title is shortened, the extension comes after the cut, whole', () => {
    expect(DOWNLOAD_NAME_CHARS).toBe(120);
    expect(DOWNLOAD_NAME_BYTES).toBe(200);
    expect([...LONG].length).toBeGreaterThan(130);
    for (const ext of ['mp4', 'mkv', 'rmvb', 'ts', 'webm']) {
      const name = downloadFileName(LONG, ext);
      expect(name.endsWith(`.${ext}`), name).toBe(true);
      expect(LONG.startsWith(name.slice(0, -ext.length - 1)), name).toBe(true); // the start of the title, nothing else
      expect(bytes(name)).toBeLessThanOrEqual(200);
    }
    expect(downloadFileName(LONG, 'mp4').startsWith('حصريا _ تحميل ومشاهدة اون لاين')).toBe(true);
  });

  it('the limit is in bytes too: what a phone can store under one name, with room for the browser\'s own additions', () => {
    // Arabic letters are two bytes each: 98 of them and ".mkv" are 200 bytes
    expect(downloadFileName('ن'.repeat(300), 'mkv')).toBe(`${'ن'.repeat(98)}.mkv`);
    expect(bytes(downloadFileName('ن'.repeat(300), 'mkv'))).toBe(200);
    // a longer extension takes its bytes from the title, never the other way round
    expect(downloadFileName('ن'.repeat(300), 'rmvb')).toBe(`${'ن'.repeat(97)}.rmvb`);
    expect(downloadFileName('ن'.repeat(300), 'ts')).toBe(`${'ن'.repeat(98)}.ts`);
    // Latin letters are one byte: the 120 characters decide
    expect(downloadFileName('a'.repeat(300), 'mp4')).toBe(`${'a'.repeat(120)}.mp4`);
    // three bytes each (Chinese, or Arabic with marks): 65 and ".mp4" are 199
    expect(downloadFileName('中'.repeat(300), 'mp4')).toBe(`${'中'.repeat(65)}.mp4`);
    // a title that fits is left as it is
    expect(downloadFileName('ن'.repeat(98), 'mkv')).toBe(`${'ن'.repeat(98)}.mkv`);
    expect(downloadFileName('a'.repeat(120), 'mkv')).toBe(`${'a'.repeat(120)}.mkv`);
  });

  it('the cut never leaves half a character (an emoji is a pair), nor a space before the extension', () => {
    const film = '🎬';
    expect(film).toHaveLength(2);
    // the pair would sit across the 120th place: it is left out whole
    const name = downloadFileName(`${'a'.repeat(119)}${film}zz`, 'mp4');
    expect(name).toBe(`${'a'.repeat(119)}${film}.mp4`); // 120 characters: the emoji is one of them
    expect(() => encodeURIComponent(name)).not.toThrow();
    // across the byte limit (an emoji is four bytes): 97 letters are 194 bytes, the emoji does not fit in 196
    expect(downloadFileName(`${'ن'.repeat(97)}${film}`, 'mkv')).toBe(`${'ن'.repeat(97)}.mkv`);
    // half a pair in the title itself (cut by another program) is dropped, not sent
    const half = `فيلم ${film.slice(0, 1)} جميل ${film.slice(1)}`;
    expect(downloadFileName(half, 'mp4')).toBe('فيلم جميل.mp4');
    expect(() => accelHeaders({ uri: '/x', rate: 0, burst: 0, contentType: 'video/mp4', downloadName: downloadFileName(half, 'mp4') })).not.toThrow();
    // the cut falls after a space: no "name .mp4"
    expect(downloadFileName(`${'a'.repeat(119)} bcd`, 'mp4')).toBe(`${'a'.repeat(119)}.mp4`);
  });

  it('cutText: whole characters, at most so many and so many bytes', () => {
    expect(cutText('abcdef', 4)).toBe('abcd');
    expect(cutText('abcdef', 10)).toBe('abcdef');
    expect(cutText('abcdef', 0)).toBe('');
    expect(cutText('نننن', 10, 5)).toBe('نن');
    expect(cutText('نننن', 3, 100)).toBe('ننن');
    expect(cutText('a🎬b', 2)).toBe('a🎬');
    expect(cutText('a🎬b', 10, 4)).toBe('a');
    expect(cutText('a🎬b', 10, 5)).toBe('a🎬');
    expect(cutText('', 5, 5)).toBe('');
  });

  it('printable: no control characters, no half pairs', () => {
    expect(['a', 'ن', ' ', '🎬', '~'].every(printable)).toBe(true);
    expect([String.fromCharCode(0), String.fromCharCode(31), String.fromCharCode(127), '🎬'.slice(0, 1), '🎬'.slice(1), '\n'].some(printable)).toBe(false);
  });
});

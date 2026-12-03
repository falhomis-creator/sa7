import { describe, expect, it } from 'vitest';
import { accelHeaders, contentTypeFor, dlAccelUri, downloadFileName, jfStaticUri, nasAccelUri, splitNasPath } from '../../src/stream/accel.js';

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
    expect(downloadFileName('ن'.repeat(300), 'mkv')).toBe(`${'ن'.repeat(120)}.mkv`);
  });
});

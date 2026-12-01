// T056 — Error and empty states (contract 7; spec edge cases: Jellyfin or the NAS down, a missing file,
// maintenance), and the high-bitrate warning (FR-108).
import { fireEvent, render, screen } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { ErrorState, errorLook } from '../src/app/states';
import { HighBitrateNote } from '../src/components/HighBitrate';
import { ApiError } from '../src/lib/api';

const err = (code: ConstructorParameters<typeof ApiError>[0], message = 'رسالة الخلفية.', status: number | null = null) => new ApiError(code, message, status);

function show(node: React.ReactNode) {
  const router = createMemoryRouter([{ path: '*', element: node }]);
  render(<RouterProvider router={router} />);
}

describe('errorLook: one look for each kind of trouble', () => {
  it.each([
    ['NETWORK', 'offline', /السيرفر متوقفاً/, true, false],
    ['TIMEOUT', 'slow', null, true, false],
    ['MAINTENANCE', 'stopped', /نعود قريباً/, true, false],
    ['JELLYFIN_DOWN', 'stopped', /التصفح والبحث يعملان/, true, false],
    ['NAS_DOWN', 'stopped', /التصفح والبحث يعملان/, true, false],
    ['RATE_LIMITED', 'slow', null, true, false],
    ['NOT_FOUND', 'missing', /نُقل أو أخفاه المشرف/, false, true],
    ['FILE_MISSING', 'missing', /ملفه غير موجود الآن/, true, true],
    ['INTERNAL', 'error', null, true, false],
    ['BAD_RESPONSE', 'error', null, true, false],
  ] as const)('%s', (code, icon, hint, retry, home) => {
    const l = errorLook(err(code));
    expect(l.icon).toBe(icon);
    if (hint) expect(l.hint).toMatch(hint);
    else expect(l.hint).toBeNull();
    expect([l.retry, l.home]).toEqual([retry, home]);
  });

  it('the headline is always the backend\'s own words (the contract\'s text, or the supervisor\'s in maintenance)', () => {
    expect(errorLook(err('MAINTENANCE', 'صيانة حتى العصر.')).title).toBe('صيانة حتى العصر.');
    expect(errorLook(err('FILE_MISSING', 'هذا العمل غير متاح حالياً.')).title).toBe('هذا العمل غير متاح حالياً.');
  });

  it('the hint never repeats the headline (the client\'s own messages already say what to do)', () => {
    for (const code of ['NETWORK', 'TIMEOUT', 'RATE_LIMITED'] as const) {
      const real = new ApiError(code, code === 'NETWORK' ? 'تعذّر الاتصال بالاستراحة. تأكد من اتصالك بشبكة الواي فاي.' : 'حاول بعد قليل.');
      const l = errorLook(real);
      expect(l.hint === null || !l.hint.includes('الواي فاي') && !l.hint.includes('حاول')).toBe(true);
    }
  });

  it('something that is not an ApiError still gets a plain message', () => {
    expect(errorLook(new TypeError('x'))).toMatchObject({ title: 'حدث خطأ، حاول مرة أخرى.', icon: 'error', retry: true, home: false });
  });
});

describe('ErrorState', () => {
  it('shows the headline, the hint and the retry', () => {
    const retry = vi.fn();
    show(<ErrorState error={err('NAS_DOWN', 'التشغيل متوقف مؤقتاً، حاول بعد دقائق.', 503)} onRetry={retry} />);
    expect(screen.getByRole('alert').textContent).toContain('التشغيل متوقف مؤقتاً، حاول بعد دقائق.');
    expect(screen.getByText(/التصفح والبحث يعملان كالمعتاد/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /حاول مرة أخرى/ }));
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it('a title that is gone: the way home, no pointless retry', () => {
    show(<ErrorState error={err('NOT_FOUND', 'لم نجد هذا العمل.', 404)} onRetry={vi.fn()} />);
    expect(screen.getByRole('link', { name: 'إلى الرئيسية' }).getAttribute('href')).toBe('/');
    expect(screen.queryByRole('button', { name: /حاول مرة أخرى/ })).toBeNull();
  });

  it('no retry button without something to retry', () => {
    show(<ErrorState error={err('INTERNAL')} />);
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('every kind has its picture', () => {
    show(<ErrorState error={err('NETWORK')} />);
    expect(screen.getByRole('alert').querySelector('svg')).toBeTruthy();
  });
});

describe('HighBitrateNote (FR-108)', () => {
  it('says it before playing, in the spec\'s words, with what to do if it stutters', () => {
    show(<HighBitrateNote />);
    const note = screen.getByRole('note');
    expect(note.textContent).toContain('جودة عالية وقد تتقطع');
    expect(note.textContent).toContain('VLC');
  });

  it('points to a lighter version when there is one', () => {
    const choose = vi.fn();
    show(<HighBitrateNote lighter={{ label: '720p · MP4', choose }} />);
    fireEvent.click(screen.getByRole('button', { name: 'جرّب نسخة 720p · MP4' }));
    expect(choose).toHaveBeenCalledTimes(1);
  });
});

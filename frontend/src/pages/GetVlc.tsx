// T055 — /get-vlc: getting VLC (FR-104, FR-1502; spec US1 scenarios 3 and 4). Phones come here from
// the player: on Android the intent falls back here by itself when VLC is missing, on an iPhone the
// player's "لم يُفتح VLC؟" links here.
//
//   Android  the file from the server itself (GET /api/vlc, nginx /apps/), so no internet is
//            needed, with the installation shown step by step. videolan.org makes one file per
//            kind of processor: 64-bit for most phones, 32-bit for older phones and for those that
//            run only 32-bit apps (many cheap "Android Go" phones). The page offers first the one
//            the browser points to, and always the other one beneath it.
//   iPhone   the App Store (it needs internet: Apple allows no other way).
//   computer videolan.org, and how the portal's links reach VLC there.
//
// The way back: Chrome's fallback is a fresh page load, so the app has no history of its own; the
// backend writes the item into the fallback link (/get-vlc?item=<id>) and the page leads straight
// back to playing it. From inside the app (the iPhone's hint), Back returns to the player.
import { useQuery } from '@tanstack/react-query';
import { useEffect, useState, type ReactNode } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router';
import { BackIcon } from '../app/icons';
import { ErrorState, Skeleton } from '../app/states';
import { VlcCone } from '../components/BadgeChips';
import { api } from '../lib/api';
import { num } from '../lib/format';
import type { Caps, VlcAnswer, VlcFile } from '../lib/types';
import { browserCaps } from '../player/capabilities';

export const GOOGLE_PLAY = 'https://play.google.com/store/apps/details?id=org.videolan.vlc';
export const APP_STORE = 'https://apps.apple.com/app/vlc-media-player/id650377962';
export const VIDEOLAN = 'https://www.videolan.org/vlc/';

type Abi = 'arm64-v8a' | 'armeabi-v7a';

/**
 * Which Android file to offer first. Chrome's answer about the phone (bitness), when it gives one,
 * decides; then navigator.platform when it still tells the truth: "aarch64" is a 64-bit browser,
 * "armv7l" a 32-bit phone, "armv8l" a 32-bit browser on a 64-bit processor (the 32-bit app
 * installs there too). Today Chrome on Android usually says "Linux armv81" for every phone, which
 * tells nothing: then 64-bit, what most phones are.
 */
export function recommendedAbi(h: { platform: string; bitness: string | null }): Abi {
  if (h.bitness === '64') return 'arm64-v8a';
  if (h.bitness === '32') return 'armeabi-v7a';
  if (/aarch64|arm64/i.test(h.platform)) return 'arm64-v8a';
  if (/armv7|armv8l/i.test(h.platform)) return 'armeabi-v7a';
  return 'arm64-v8a';
}

const mb = (bytes: number): string => `${num(Math.max(1, Math.round(bytes / 1_000_000)))} ميغابايت`;
const DEVICES: { value: Caps['device']; label: string }[] = [
  { value: 'android', label: 'أندرويد' },
  { value: 'ios', label: 'آيفون' },
  { value: 'desktop', label: 'حاسوب' },
];

export default function GetVlc() {
  const detected = browserCaps().device;
  const [device, setDevice] = useState<Caps['device']>(detected === 'other' ? 'android' : detected);
  const location = useLocation();
  const navigate = useNavigate();
  const cameFromPortal = location.key !== 'default'; // something to go back to
  const [params] = useSearchParams();
  const raw = params.get('item');
  const item = raw && /^[0-9a-f]{32}$/.test(raw) ? raw : null;

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <header className="flex items-center gap-3">
        <span className="grid size-12 shrink-0 place-items-center rounded-full bg-[#f47b20]">
          <VlcCone className="size-7" />
        </span>
        <div>
          <h1 className="text-xl font-bold">تحميل VLC</h1>
          <p className="text-sm text-muted">مشغل مجاني يشغّل كل الصيغ، حتى القديمة التي لا يشغّلها المتصفح.</p>
        </div>
      </header>

      <div role="group" aria-label="نوع الجهاز" className="flex gap-2">
        {DEVICES.map((d) => (
          <button
            key={d.value}
            type="button"
            aria-pressed={device === d.value}
            onClick={() => setDevice(d.value)}
            className={`rounded-full px-4 py-1.5 text-sm font-medium transition-colors ${
              device === d.value ? 'bg-accent text-accent-ink' : 'bg-surface-2 text-muted hover:text-ink'
            }`}
          >
            {d.label}
          </button>
        ))}
      </div>

      {device === 'android' ? <Android /> : device === 'ios' ? <IPhone /> : <Computer />}

      <div className="border-t border-line pt-5 text-center">
        {item ? (
          <Link to={`/watch/${item}`} className="inline-flex items-center gap-2 rounded-full bg-surface-2 px-6 py-2.5 font-medium hover:bg-line">
            <BackIcon className="size-4" />
            ثبّتّ VLC؟ شغّل العمل الآن
          </Link>
        ) : cameFromPortal ? (
          <button type="button" onClick={() => navigate(-1)} className="inline-flex items-center gap-2 rounded-full bg-surface-2 px-6 py-2.5 font-medium hover:bg-line">
            <BackIcon className="size-4" />
            ثبّتّ VLC؟ ارجع إلى العمل واضغط «تشغيل»
          </button>
        ) : (
          <Link to="/" className="inline-flex items-center gap-2 rounded-full bg-surface-2 px-6 py-2.5 font-medium hover:bg-line">
            <BackIcon className="size-4" />
            إلى الرئيسية
          </Link>
        )}
      </div>
    </div>
  );
}

function Android() {
  const q = useQuery({ queryKey: ['vlc'], queryFn: ({ signal }) => api.get<VlcAnswer>('/api/vlc', { signal }), staleTime: 30_000 });
  const [bitness, setBitness] = useState<string | null>(null);
  useEffect(() => {
    const ua = (navigator as Navigator & { userAgentData?: { getHighEntropyValues(h: string[]): Promise<{ bitness?: string }> } }).userAgentData;
    ua?.getHighEntropyValues(['bitness']).then(
      (v) => setBitness(v.bitness || null),
      () => undefined,
    );
  }, []);

  const files = q.data?.files.filter((f) => f.abi === 'arm64-v8a' || f.abi === 'armeabi-v7a' || f.abi === null) ?? [];
  const want = recommendedAbi({ platform: navigator.platform ?? '', bitness });
  const first = files.find((f) => f.abi === want) ?? files[0];
  const other = files.find((f) => f !== first && (f.abi === 'arm64-v8a' || f.abi === 'armeabi-v7a'));

  return (
    <section className="space-y-6">
      {q.isPending ? (
        <Skeleton className="h-28 w-full" />
      ) : q.isError ? (
        <div className="space-y-2">
          <ErrorState error={q.error} onRetry={() => void q.refetch()} />
          <PlayStoreNote />
        </div>
      ) : !first ? (
        <div className="space-y-2 rounded-card border border-line bg-surface p-4">
          <p className="font-medium">ملف VLC غير موجود على السيرفر حالياً.</p>
          <p className="text-sm text-muted">أخبر المشرف ليضيفه.</p>
          <PlayStoreNote />
        </div>
      ) : (
        <div className="space-y-3 rounded-card border border-line bg-surface p-4">
          <a href={first.url} download className="flex w-full items-center justify-center gap-2 rounded-full bg-accent px-6 py-3 text-lg font-bold text-accent-ink hover:brightness-110">
            حمّل VLC <span className="text-base font-medium">({mb(first.sizeBytes)})</span>
          </a>
          <p className="text-center text-sm text-muted">
            {first.version ? `النسخة ${first.version} · ` : ''}من سيرفر الاستراحة مباشرة، بلا إنترنت.
          </p>
          {other && (
            <p className="text-center text-sm text-muted">
              إن ظهرت رسالة أن التطبيق غير متوافق أو لم يُثبَّت، حمّل{' '}
              <a href={other.url} download className="font-medium text-accent hover:underline">
                {other.abi === 'armeabi-v7a' ? 'نسخة الجوالات القديمة' : 'نسخة الجوالات الحديثة'} ({mb(other.sizeBytes)})
              </a>
              .
            </p>
          )}
        </div>
      )}
      <Steps file={first} />
    </section>
  );
}

function PlayStoreNote() {
  return (
    <p className="text-sm text-muted">
      وإن كان على جوالك إنترنت فيمكنك تثبيته من{' '}
      <a href={GOOGLE_PLAY} className="font-medium text-accent hover:underline" rel="noopener">Google Play</a>.
    </p>
  );
}

function Steps({ file }: { file: VlcFile | undefined }) {
  const name = file ? decodeURIComponent(file.url.split('/').pop() ?? '') : 'VLC.apk';
  return (
    <div className="space-y-3">
      <h2 className="font-bold">طريقة التثبيت</h2>
      <ol aria-label="خطوات التثبيت" className="grid gap-3 sm:grid-cols-2">
        <Step n={1} title="حمّل الملف" picture={<ScreenDownload name={name} />}>
          اضغط «حمّل VLC» وانتظر حتى يكتمل التحميل.
        </Step>
        <Step n={2} title="افتح الملف" picture={<ScreenFile name={name} />}>
          افتحه من إشعار اكتمال التنزيل، أو من تطبيق «الملفات» ثم «التنزيلات».
        </Step>
        <Step n={3} title="اسمح بالتثبيت" picture={<ScreenAllow />}>
          إن ظهرت رسالة أن التثبيت من هذا المصدر غير مسموح، اضغط «الإعدادات»، وفعّل «السماح من هذا المصدر»، ثم ارجع. يحدث هذا مرة واحدة فقط.
        </Step>
        <Step n={4} title="ثبّت" picture={<ScreenInstall />}>
          اضغط «تثبيت» وانتظر قليلاً. وإن ظهر تنبيه Play Protect فاضغط «تفاصيل أكثر» ثم «التثبيت على أي حال»: الملف هو VLC الأصلي من موقعه الرسمي.
        </Step>
        <Step n={5} title="ارجع وشغّل" picture={<ScreenPlay />}>
          ارجع إلى البوابة واضغط «تشغيل» على العمل: يُفتح في VLC مباشرة من الآن.
        </Step>
      </ol>
    </div>
  );
}

function Step({ n, title, picture, children }: { n: number; title: string; picture: ReactNode; children: ReactNode }) {
  return (
    <li className="flex gap-3 rounded-card border border-line bg-surface p-3">
      {picture}
      <div className="min-w-0 space-y-1">
        <div className="flex items-center gap-1.5">
          <span aria-hidden="true" className="inline-grid size-6 shrink-0 place-items-center rounded-full bg-accent text-sm font-bold text-accent-ink">{num(n)}</span>
          <h3 className="font-bold">{title}</h3>
        </div>
        <p className="text-sm leading-relaxed text-muted">{children}</p>
      </div>
    </li>
  );
}

// ---- The pictures: a small phone screen for each step, drawn here (no image files, no internet) ----

function Phone({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div role="img" aria-label={label} className="flex h-36 w-[4.75rem] shrink-0 flex-col overflow-hidden rounded-xl border-2 border-line bg-bg p-1.5 text-[7px] leading-tight">
      <div className="mx-auto mb-1 h-1 w-5 rounded-full bg-line" />
      {children}
    </div>
  );
}
const Cone = ({ size = 'size-5' }: { size?: string }) => (
  <span className={`grid ${size} shrink-0 place-items-center rounded-full bg-[#f47b20]`}>
    <VlcCone className="size-3/5" />
  </span>
);

function ScreenDownload({ name }: { name: string }) {
  return (
    <Phone label="إشعار اكتمال تنزيل ملف VLC">
      <div className="space-y-1 rounded-md bg-surface-2 p-1">
        <div className="flex items-center gap-1">
          <Cone size="size-3" />
          <span className="truncate" dir="ltr">{name}</span>
        </div>
        <div className="h-1 rounded-full bg-accent" />
        <div className="text-faint">اكتمل التنزيل</div>
      </div>
    </Phone>
  );
}

function ScreenFile({ name }: { name: string }) {
  return (
    <Phone label="ملف VLC في قائمة التنزيلات">
      <div className="mb-1 font-bold">التنزيلات</div>
      <div className="flex items-center gap-1 rounded-md bg-accent/20 p-1 ring-1 ring-accent">
        <Cone size="size-4" />
        <span className="truncate" dir="ltr">{name}</span>
      </div>
      <div className="mt-1 h-2 rounded bg-surface-2" />
      <div className="mt-1 h-2 rounded bg-surface-2" />
    </Phone>
  );
}

function ScreenAllow() {
  return (
    <Phone label="إعداد السماح بالتثبيت من هذا المصدر مفعّلاً">
      <div className="mb-1 font-bold">تثبيت تطبيقات غير معروفة</div>
      <div className="flex items-center justify-between gap-1 rounded-md bg-surface-2 p-1">
        <span>السماح من هذا المصدر</span>
        <span className="relative h-2.5 w-4 shrink-0 rounded-full bg-accent">
          <span className="absolute end-0.5 top-0.5 size-1.5 rounded-full bg-white" />
        </span>
      </div>
    </Phone>
  );
}

function ScreenInstall() {
  return (
    <Phone label="نافذة تثبيت VLC وزر تثبيت">
      <div className="mt-auto space-y-1 rounded-md bg-surface-2 p-1">
        <div className="flex items-center gap-1 font-bold">
          <Cone size="size-3" />
          VLC
        </div>
        <div className="text-faint">هل تريد تثبيت هذا التطبيق؟</div>
        <div className="flex justify-between">
          <span className="text-faint">إلغاء</span>
          <span className="font-bold text-accent">تثبيت</span>
        </div>
      </div>
    </Phone>
  );
}

function ScreenPlay() {
  return (
    <Phone label="البوابة وزر تشغيل يفتح VLC">
      <div className="mb-1 h-8 rounded bg-surface-2" />
      <div className="mb-1 h-1.5 w-3/4 rounded bg-surface-2" />
      <div className="rounded-full bg-accent py-0.5 text-center font-bold text-accent-ink">تشغيل</div>
      <div className="mt-auto flex justify-center">
        <Cone size="size-6" />
      </div>
    </Phone>
  );
}

function IPhone() {
  return (
    <section className="space-y-4">
      <div className="space-y-3 rounded-card border border-line bg-surface p-4">
        <a href={APP_STORE} rel="noopener" className="flex w-full items-center justify-center gap-2 rounded-full bg-accent px-6 py-3 text-lg font-bold text-accent-ink hover:brightness-110">
          ثبّت VLC من App Store
        </a>
        <p className="text-center text-sm text-muted">يحتاج إلى إنترنت على الجوال: آبل لا تسمح بالتثبيت من غير متجرها.</p>
      </div>
      <ol className="list-inside list-decimal space-y-1.5 text-sm text-muted">
        <li>اضغط الزر أعلاه، أو افتح App Store وابحث عن «VLC».</li>
        <li>اضغط «الحصول» وانتظر حتى يكتمل التثبيت.</li>
        <li>ارجع إلى البوابة واضغط «تشغيل»، ثم اسمح بفتح VLC إن سألك الجوال.</li>
      </ol>
    </section>
  );
}

function Computer() {
  return (
    <section className="space-y-4">
      <div className="space-y-3 rounded-card border border-line bg-surface p-4">
        <a href={VIDEOLAN} rel="noopener" className="flex w-full items-center justify-center gap-2 rounded-full bg-accent px-6 py-3 text-lg font-bold text-accent-ink hover:brightness-110">
          حمّل VLC من videolan.org
        </a>
        <p className="text-center text-sm text-muted">يحتاج إلى إنترنت. اختر نسخة نظامك (ويندوز أو ماك أو لينكس).</p>
      </div>
      <p className="text-sm text-muted">
        على الحاسوب لا تفتح صفحة الويب VLC بنفسها: حين يُفتح عمل في VLC تعرض البوابة رابطه، فانسخ الرابط، وفي VLC اختر «الوسائط» ثم «فتح بث شبكي» والصقه.
      </p>
    </section>
  );
}

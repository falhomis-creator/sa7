// T028 — The frame of every page: top bar, content, bottom bar on phones.
// T057: the audio player lives here, outside every page, so a playlist goes on while browsing.
// T094: the owner's announcements above every page.
// T120: and under them, once, the news that a request is provided or a report resolved.
// T129.4: the hidden treasure counts the pages browsed here, and its box floats above the bottom bar.
// T129.6: a card won and not shown yet: the congratulations panel, once.
// T135.1: opened inside the network's sign-in window: «افتح الاستراحة من Safari أو Chrome», on top.
import { useEffect } from 'react';
import { Outlet, ScrollRestoration } from 'react-router';
import { AnnouncementBar } from '../components/AnnouncementBar';
import { CaptiveNotice } from '../components/CaptiveNotice';
import { ResolvedNotices } from '../components/ResolvedNotices';
import { TreasureBox } from '../components/TreasureBox';
import { WinNotice } from '../components/WinNotice';
import { countVisit } from '../device/store';
import { AudioBar, AudioProvider, useAudioState } from '../player/AudioPlayer';
import { BottomNav } from './BottomNav';
import { OfflineBanner } from './OfflineBanner';
import { TopBar } from './TopBar';

export function Layout() {
  return (
    <AudioProvider>
      <Frame />
    </AudioProvider>
  );
}

function Frame() {
  // T092: the portal opened once more on this phone (the home-screen card shows from the second)
  useEffect(countVisit, []);
  // the audio bar takes about 4.5rem above the bottom bar: the page ends above it
  const audio = useAudioState().items.length > 0;
  return (
    <>
      <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:start-2 focus:top-2 focus:z-50 focus:rounded focus:bg-accent focus:px-3 focus:py-2 focus:text-accent-ink">
        انتقل إلى المحتوى
      </a>
      <TopBar />
      <OfflineBanner />
      <main
        id="main"
        className={`mx-auto max-w-7xl px-4 pt-[calc(var(--spacing-topbar)+env(safe-area-inset-top)+1rem)] ${
          audio
            ? 'pb-[calc(var(--spacing-bottomnav)+env(safe-area-inset-bottom)+6rem)] md:pb-28'
            : 'pb-[calc(var(--spacing-bottomnav)+env(safe-area-inset-bottom)+1.5rem)] md:pb-10'
        }`}
      >
        <CaptiveNotice />
        <AnnouncementBar />
        <ResolvedNotices />
        <Outlet />
      </main>
      <AudioBar />
      <TreasureBox raised={audio} />
      <WinNotice />
      <BottomNav />
      <ScrollRestoration />
    </>
  );
}

// T062 — The player gives the file to nobody (FR-207): no download button, no picture in picture,
// no long-press or right-click menu ("save video as", "copy video address"), no remote playback
// (casting to a TV or AirPlay sends the file's address out of the page), and no link to the file
// on the page.
//
// What the attributes do not cover on every browser is also handled by events: some ignore
// disablePictureInPicture (older Safari, some Android browsers), so the page leaves picture in
// picture as soon as it starts. Full screen stays: it is how people watch on a phone.
//
// This does not stop a determined person reading the page's source: the grant behind the address
// is tied to the phone's address and runs out (contract 4), and the speed cap and the connection
// limit hold any program (FR-204, FR-205).

import type { MouseEvent, SyntheticEvent } from 'react';

/** Controls the browser draws: no download, no remote playback (Chrome, Edge, Samsung Internet). */
export const CONTROLS_LIST = 'nodownload noremoteplayback';

export const noMenu = (e: MouseEvent | SyntheticEvent): void => e.preventDefault();

/** Attributes for a <video> or <audio> drawn by React. */
export const hardenedMediaProps = {
  controlsList: CONTROLS_LIST,
  disablePictureInPicture: true,
  disableRemotePlayback: true,
  // AirPlay on iPhones (Safari before disableRemotePlayback, still honoured)
  'x-webkit-airplay': 'deny',
  onContextMenu: noMenu,
  onDragStart: noMenu,
} as const;

/** No long-press bubble on iPhones, no selection: for the box around the video. */
export const NO_TOUCH_MENU = 'select-none [-webkit-touch-callout:none]';

type WebkitVideo = HTMLVideoElement & {
  webkitPresentationMode?: string;
  webkitSetPresentationMode?: (mode: 'inline' | 'fullscreen' | 'picture-in-picture') => void;
};

/**
 * Leaves picture in picture as soon as a browser enters it anyway. Returns the clean-up.
 * Chrome and others: enterpictureinpicture. Safari: webkitpresentationmodechanged.
 */
export function refusePictureInPicture(v: HTMLVideoElement): () => void {
  const leave = (): void => {
    const d = document as Document & { exitPictureInPicture?: () => Promise<void>; pictureInPictureElement?: Element | null };
    void d.exitPictureInPicture?.().catch(() => undefined);
  };
  const webkit = (): void => {
    const w = v as WebkitVideo;
    if (w.webkitPresentationMode === 'picture-in-picture') w.webkitSetPresentationMode?.('inline');
  };
  v.addEventListener('enterpictureinpicture', leave);
  v.addEventListener('webkitpresentationmodechanged', webkit);
  return () => {
    v.removeEventListener('enterpictureinpicture', leave);
    v.removeEventListener('webkitpresentationmodechanged', webkit);
  };
}

/** The same for an element made in code (the audio bar's <audio>, never shown). */
export function hardenElement(m: HTMLMediaElement): void {
  m.controls = false;
  m.setAttribute('controlslist', CONTROLS_LIST);
  m.setAttribute('disableremoteplayback', '');
  m.setAttribute('x-webkit-airplay', 'deny');
  (m as HTMLMediaElement & { disableRemotePlayback?: boolean }).disableRemotePlayback = true;
  m.addEventListener('contextmenu', (e) => e.preventDefault());
}

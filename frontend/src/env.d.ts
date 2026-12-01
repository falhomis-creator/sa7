/// <reference types="vite/client" />

/** Short commit id of this build, or "dev" (vite.config.ts, from SA7_BUILD). */
declare const __SA7_BUILD__: string;

// hls.js ships its light build (no subtitles, alternate audio or DRM: the player needs none of
// them) without a declaration of its own; it is the same class.
declare module 'hls.js/light' {
  import Hls from 'hls.js';
  export default Hls;
}

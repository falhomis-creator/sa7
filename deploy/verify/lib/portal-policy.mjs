// The permissions of the Jellyfin account the portal uses (FR-201): it may only play.
// jf-setup.mjs forces them on every run; us2.mjs (verify-us2.ps1, T064) checks them.
export const PORTAL_POLICY = Object.freeze({
  IsAdministrator: false,
  IsHidden: true, // not shown on the Jellyfin login screen
  IsDisabled: false,
  EnableMediaPlayback: true,
  EnableAudioPlaybackTranscoding: true, // path B: convert audio only
  EnableVideoPlaybackTranscoding: false, // never re-encode video
  EnablePlaybackRemuxing: true, // path B: change the container
  EnableContentDownloading: false,
  EnableSyncTranscoding: false,
  EnableMediaConversion: false,
  EnableContentDeletion: false,
  EnableContentDeletionFromFolders: [],
  EnableAllFolders: true,
  EnableAllChannels: false,
  EnableLiveTvAccess: false,
  EnableLiveTvManagement: false,
  EnableRemoteControlOfOtherUsers: false,
  EnableSharedDeviceControl: false,
  EnablePublicSharing: false,
  EnableSubtitleManagement: false,
  EnableLyricManagement: false,
  EnableCollectionManagement: false,
  EnableUserPreferenceAccess: false,
  EnableRemoteAccess: true, // the backend connects from 127.0.0.1, this only avoids surprises
  ForceRemoteSourceTranscoding: false,
});

/**
 * What differs from PORTAL_POLICY in a policy as Jellyfin returns it: [{ key, want, have }].
 * A field Jellyfin does not return is not counted (older or newer servers); a list must be empty.
 */
export function policyProblems(policy) {
  const out = [];
  for (const [key, want] of Object.entries(PORTAL_POLICY)) {
    if (!policy || !(key in policy)) continue;
    const have = policy[key];
    if (Array.isArray(want)) {
      if (Array.isArray(have) && have.length) out.push({ key, want: '[]', have: `${have.length} item(s)` });
    } else if (have !== want) out.push({ key, want, have });
  }
  return out;
}

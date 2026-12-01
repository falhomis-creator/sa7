// T006 from the terminal: creates (or repairs) the restricted "sa7-portal" Jellyfin account and the
// portal's API key through the Jellyfin API, so nothing has to be clicked in the dashboard.
// Usage (on the server):  powershell -ExecutionPolicy Bypass -File deploy\verify\jf-setup.ps1
//
// - Asks once for a Jellyfin ADMIN name and password (typed hidden, never saved).
// - sa7-portal gets a random 32-character password; it and the account's token are saved only in .env.
// - Safe to run again: an existing sa7-portal gets its permissions re-applied and a new password.
// - Touches nothing else: no other user, library or server setting is changed.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pass, fail, warn, info, heading, finish, prompt, readEnv, setEnv, jfJson, jfFetch, JF_URL } from './lib/common.mjs';

const GATE = 'jf-setup';
const opt = (n, d) => {
  const a = process.argv.find((x) => x.startsWith(`--${n}=`));
  return a ? a.slice(n.length + 3) : d;
};
const PORTAL_NAME = opt('name', 'sa7-portal');
const KEY_APP = 'Sa7Portal';

// The portal account may only play. Everything below is forced on every run.
const POLICY = {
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
};

const randomPassword = () => crypto.randomBytes(24).toString('base64url'); // 32 chars

async function main() {
  heading('Jellyfin');
  let pub;
  try {
    pub = await jfJson('/System/Info/Public');
  } catch (e) {
    fail('Jellyfin answers', `${JF_URL} - ${e.message}`);
    return 1;
  }
  pass('Jellyfin answers', `${pub.ServerName} ${pub.Version} at ${JF_URL}`);

  // ---------------------------------------------------------------- admin sign-in
  heading('Admin sign-in (used only for this setup, not saved)');
  // jf-setup.ps1 asks with PowerShell's Read-Host (reliable in every Windows console) and passes the
  // answers only to this process; they are removed from the environment right away.
  const adminName = (process.env.SA7_JF_ADMIN_USER ?? (await prompt('Jellyfin ADMIN user name: '))).trim();
  const adminPw = process.env.SA7_JF_ADMIN_PASSWORD ?? (await prompt(`Password for ${adminName} (hidden): `, { hidden: true }));
  delete process.env.SA7_JF_ADMIN_USER;
  // Jellyfin may compare names case-sensitively; take the exact spelling from its own database.
  let signInName = adminName;
  try {
    const dbFile = path.join(process.env.LOCALAPPDATA || '', 'jellyfin', 'data', 'jellyfin.db');
    if (fs.existsSync(dbFile)) {
      const db = new DatabaseSync(dbFile, { readOnly: true });
      const row = db.prepare('SELECT Username FROM Users WHERE lower(Username) = lower(?)').get(adminName);
      db.close();
      if (row && row.Username !== adminName) {
        signInName = row.Username;
        info('User name', `using the exact spelling "${signInName}"`);
      }
    }
  } catch {}
  delete process.env.SA7_JF_ADMIN_PASSWORD;
  let admin;
  try {
    admin = await jfJson('/Users/AuthenticateByName', { method: 'POST', body: { Username: signInName, Pw: adminPw } });
  } catch (e) {
    fail('Admin sign-in', e.status === 401 ? 'wrong name or password (check Caps Lock and that the keyboard is English; list names with: node deploy\\verify\\jf-users.mjs)' : e.message);
    return 1;
  }
  const at = admin.AccessToken;
  if (!admin.User?.Policy?.IsAdministrator) {
    fail('Admin sign-in', `${signInName} is not an administrator`);
    await jfFetch('/Sessions/Logout', { method: 'POST', token: at }).catch(() => {});
    return 1;
  }
  pass('Admin sign-in', signInName);

  try {
    // ---------------------------------------------------------------- the account
    heading(`Account "${PORTAL_NAME}"`);
    const users = await jfJson('/Users', { token: at });
    let u = users.find((x) => x.Name.toLowerCase() === PORTAL_NAME.toLowerCase());
    const pw = randomPassword();
    if (u) {
      if (u.Policy?.IsAdministrator) {
        fail('Account', `${u.Name} exists and is an ADMINISTRATOR - pick another name with --name=`);
        return 1;
      }
      let r = await jfFetch(`/Users/Password?userId=${u.Id}`, { method: 'POST', token: at, body: { NewPw: pw, ResetPassword: false } });
      if (r.status === 404 || r.status === 405) r = await jfFetch(`/Users/${u.Id}/Password`, { method: 'POST', token: at, body: { NewPw: pw, ResetPassword: false } });
      if (!r.ok) {
        fail('New password set', `HTTP ${r.status}`);
        return 1;
      }
      info('Account already existed', 'permissions re-applied and a new password set');
    } else {
      u = await jfJson('/Users/New', { method: 'POST', token: at, body: { Name: PORTAL_NAME, Password: pw } });
      pass('Account created', u.Name);
    }

    // Start from the server's own policy object so fields this script does not know stay valid.
    const current = await jfJson(`/Users/${u.Id}`, { token: at });
    const policy = { ...current.Policy, ...POLICY };
    const pr = await jfFetch(`/Users/${u.Id}/Policy`, { method: 'POST', token: at, body: policy });
    if (!pr.ok) {
      fail('Permissions applied', `HTTP ${pr.status} ${(await pr.text()).slice(0, 200)}`);
      return 1;
    }
    const after = (await jfJson(`/Users/${u.Id}`, { token: at })).Policy;
    const wrong = Object.keys(POLICY).filter((k) => !Array.isArray(POLICY[k]) && k in after && after[k] !== POLICY[k]);
    if (wrong.length) fail('Permissions applied', `not accepted: ${wrong.join(', ')}`);
    else pass('Permissions applied', 'play only; no admin, no downloads, no video transcoding; audio transcoding and remux on; all libraries; hidden from login screen');

    // ---------------------------------------------------------------- portal token
    const portal = await jfJson('/Users/AuthenticateByName', { method: 'POST', body: { Username: u.Name, Pw: pw } });
    setEnv('JELLYFIN_PORTAL_PASSWORD', pw);
    setEnv('JELLYFIN_PORTAL_TOKEN', portal.AccessToken);
    setEnv('JELLYFIN_PORTAL_USER_ID', portal.User.Id);
    pass('Portal sign-in works', 'token, user id and password saved in .env');
    const deny = await jfFetch('/Library/VirtualFolders', { token: portal.AccessToken });
    if (deny.status === 403 || deny.status === 401) pass('Portal account is refused admin pages', `HTTP ${deny.status}`);
    else fail('Portal account is refused admin pages', `HTTP ${deny.status}`);

    // ---------------------------------------------------------------- API key
    heading('API key');
    const env = readEnv();
    let key = env.JELLYFIN_ADMIN_API_KEY || '';
    if (key) {
      const ok = (await jfFetch('/Auth/Keys', { token: key })).ok;
      if (ok) info('API key', 'the key already in .env still works - kept');
      else key = '';
    }
    if (!key) {
      const kr = await jfFetch(`/Auth/Keys?app=${KEY_APP}`, { method: 'POST', token: at });
      if (!kr.ok) {
        fail('API key created', `HTTP ${kr.status}`);
        return 1;
      }
      const t = await kr.text();
      try {
        key = JSON.parse(t).AccessToken || '';
      } catch {}
      if (!key) {
        // Older servers answer 204 - take the newest key with our app name.
        const list = (await jfJson('/Auth/Keys', { token: at })).Items || [];
        const mine = list.filter((k) => k.AppName === KEY_APP).sort((a, b) => String(b.DateCreated).localeCompare(String(a.DateCreated)));
        key = mine[0]?.AccessToken || '';
      }
      if (!key) {
        fail('API key created', 'created but could not be read back');
        return 1;
      }
      setEnv('JELLYFIN_ADMIN_API_KEY', key);
      pass('API key created', `app name "${KEY_APP}", saved in .env`);
    }
    return 0;
  } finally {
    await jfFetch('/Sessions/Logout', { method: 'POST', token: at }).catch(() => {});
    info('Admin session', 'signed out');
  }
}

const code = await main().catch((e) => {
  fail('Unexpected error', e.message);
  return 1;
});
const ok = finish(GATE);
if (ok && code === 0) console.log('\nDone. Next: powershell -ExecutionPolicy Bypass -File deploy\\verify\\verify-phase0.ps1');
process.exit(ok && code === 0 ? 0 : 1);

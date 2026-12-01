# {{GENERATED}}
# SECRET - never copy this file anywhere, never commit it (it is in .gitignore).
# Written from C:\Sa7Portal\.env (JELLYFIN_PORTAL_TOKEN) by the backend tool nginx-config.
# The Authorization header nginx sends to Jellyfin for /_jf/ and /img/. The same client and device
# as the backend, so Jellyfin sees one portal device (contract 5.5: HLS jobs are tied to it).
map $host $sa7_jf_auth {
    default 'MediaBrowser Client="Sa7Portal", Device="Sa7Server", DeviceId="sa7-portal-backend", Version="nginx", Token="{{JELLYFIN_TOKEN}}"';
}

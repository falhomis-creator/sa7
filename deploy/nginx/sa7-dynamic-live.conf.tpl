# {{GENERATED}}
# Live channels (US4): playlists and segments straight from the folder where OSCastPro writes them.
# Setting live.dir, changed from /admin; a change needs "nginx -s reload".
# Names are letters, digits, "_" and "-" only, and only .m3u8 and .ts are served (contract 5.7).
# No connection limit here (FR-1406). data\maintenance-live.flag stops the channels too; it exists
# only when maintenance is on and the owner did not keep the live channels open.
location ~ ^/live/(?<sa7_live>[A-Za-z0-9_-]+)\.m3u8$ {
    if (-f "{{ROOT}}/data/maintenance-live.flag") { return 503; }
    alias "{{LIVE_DIR}}/$sa7_live.m3u8";
    default_type application/vnd.apple.mpegurl;
    include sa7-headers.conf;
    add_header Cache-Control "no-cache" always;
}
location ~ ^/live/(?<sa7_live>[A-Za-z0-9_-]+)\.ts$ {
    if (-f "{{ROOT}}/data/maintenance-live.flag") { return 503; }
    alias "{{LIVE_DIR}}/$sa7_live.ts";
    default_type video/mp2t;
    include sa7-headers.conf;
    add_header Cache-Control "public, max-age=60" always;
}
# The page of one channel (/live/<number>) is the front end's own address, not a file of the live
# folder: opened by its link or refreshed, it gets the portal's page like any other page
# ("location /" in nginx.conf: maintenance, headers, no-cache). Decision l1.
location ~ ^/live/[0-9]+/?$ {
    rewrite ^ /index.html last;
}
location /live/ {
    return 404;
}

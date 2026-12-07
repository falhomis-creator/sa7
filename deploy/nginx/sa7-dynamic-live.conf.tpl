# {{GENERATED}}
# Live channels (US4): playlists and segments straight from the folder where OSCastPro writes them.
# Setting live.dir, changed from /admin; a change needs "nginx -s reload".
# Names are letters, digits, "_" and "-" only, and only .m3u8 and .ts are served (contract 5.7).
# No connection limit here (FR-1406). data\maintenance-live.flag stops the channels too; it exists
# only when maintenance is on and the owner did not keep the live channels open.
location ~ ^/live/(?<sa7_live>[A-Za-z0-9_-]+)\.m3u8$ {
    if (-f "{{ROOT}}/data/maintenance-live.flag") { return 503; }
    # T130 (decision ق-11.64): a copy of the request to the backend, the proof that this address
    # watches (the hidden treasure). Nobody waits for it; the playlist is served if the backend is down.
    mirror /_sa7_live_seen;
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
# The copy itself: internal (from outside, "/_" paths answer 404), no body, short timeouts so that a
# backend that does not answer never holds a playlist back. Contract 5.7, backend stats/liveSeen.ts.
location = /_sa7_live_seen {
    internal;
    proxy_pass http://sa7_backend;
    proxy_http_version 1.1;
    proxy_set_header Connection "";
    proxy_set_header X-Real-IP $remote_addr;
    # the playlist asked ($request_uri is the original request's in a mirror)
    proxy_set_header X-Sa7-Live $request_uri;
    proxy_set_header X-Forwarded-For "";
    proxy_pass_request_body off;
    proxy_set_header Content-Length "";
    proxy_connect_timeout 1s;
    proxy_send_timeout 3s;
    proxy_read_timeout 3s;
}

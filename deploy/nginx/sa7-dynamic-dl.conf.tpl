# {{GENERATED}}
# The "تحميل" button (US10, T110): the original video file from the NAS, reached only through
# X-Accel-Redirect from the backend's answer to /dl/<grant>/<name>: /_dln/<share>/<path>.
# The same files as /_nas/, in a location of its own so its connections are counted in their own
# zone (sa7_dl, not sa7_stream): a download never takes one of a subscriber's viewing connections,
# nor the reverse. Setting dl.conn_per_client (1-6) is the number of downloads at the same time
# per subscriber address; a change needs "nginx -s reload".
# The speed comes with every request from the backend (X-Accel-Limit-Rate, downloads/rate.ts) and
# there is no first burst here. The name the file is saved under comes from the backend too
# (Content-Disposition). Share names: letters, digits, . _ - (as in /_nas/).
location ~ ^/_dln/(?<sa7_dshare>[A-Za-z0-9._-]+)/(?<sa7_drest>.+)$ {
    internal;
    alias "{{NAS_ROOT}}/$sa7_dshare/$sa7_drest";
    limit_conn sa7_dl {{DL_CONN}};
    # Never compressed, whatever type the file is sent as: a compressed answer has no
    # Content-Length, and the phone then shows neither the size of the file nor the time left.
    gzip off;
}

# {{GENERATED}}
# Download centre (US10): one internal location per download folder, used by
# X-Accel-Redirect: /_dlr/<folder id>/<path>. Setting dl.conn_per_client (1-6) is the number of
# downloads at the same time per subscriber address. A change needs "nginx -s reload".
# The block between "BEGIN FOLDER" and "END FOLDER" is written once for each folder; with no
# folders the file has no locations, which is valid.
# BEGIN FOLDER
location ^~ /_dlr/{{FOLDER_ID}}/ {
    internal;
    alias "{{FOLDER_PATH}}/";
    limit_conn sa7_dl {{DL_CONN}};
    set $sa7_burst $upstream_http_x_sa7_burst;
    limit_rate_after $sa7_burst;
    include sa7-headers.conf;
}
# END FOLDER

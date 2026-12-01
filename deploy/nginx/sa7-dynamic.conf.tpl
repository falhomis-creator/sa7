# {{GENERATED}}
# Connections at the same time per subscriber address for video (/_nas/ and /_jf/).
# Only these two internal locations include this file: pages, the API, posters, live channels and
# the VLC app are never counted (FR-205; proven with a real nginx in tests/integration/nginx.test.ts).
# Setting stream.conn_per_client (1-10), changed from /admin; a change needs "nginx -s reload".
# The first fast burst is not here: the backend sends it per request in X-Sa7-Burst (contract 5.4).
limit_conn sa7_stream {{STREAM_CONN}};

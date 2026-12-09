"""T135.2 — the changes to the owner's login.html and status.html (hotspotScratch-Y), applied to a copy.

    python3 hotspot/patch.py <folder with the owner's files> <output folder>

The two pages hold the owner's wallet and phone numbers and the claim service's address, so they are
not kept in this public repository: this script holds exactly what changes in them, and refuses to
run if a page is not the one it was written for (a text it looks for is missing or found twice).
The encoding (UTF-8 with BOM) and the line ends (CRLF) of each page are kept.
"""
import sys
from pathlib import Path

INCLUDE = (
    '<script type="text/javascript" src="/sa7promo.js"></script>\r\n'
    '<script type="text/javascript">if (window.Sa7Promo) window.Sa7Promo.{page}();</script>\r\n'
)

THEME = '<link rel="stylesheet" type="text/css" href="/sa7theme.css">\r\n'

LOGIN = [
    # the look of the three pages (sa7theme.css, last, scoped to the body's class)
    ('  </head>\r\n', '    ' + THEME + '  </head>\r\n'),
    ('  <body dir="rtl">\r\n', '  <body dir="rtl" class="sa7-login">\r\n'),
    # T135.2: the line of the open offer under the card's box and its error, so it never comes before
    # the card (sa7promo.js fills it; empty otherwise)
    ('          $(endif)\r\n        </div>\r\n\r\n', '          $(endif)\r\n          <div id="sa7hs-strip"></div>\r\n        </div>\r\n\r\n'),
    # the window's script, last
    ('  </body>\r\n</html>', '    ' + INCLUDE.format(page='login') + '  </body>\r\n</html>'),
    # the form has no "username" field: this line threw an error on every load (and focused nothing)
    ('        document.login.username.focus();\r\n', ''),
    # the old ads of sa7tv.com (the owner approved removing them, 2026-12-09 18:21): their layer never
    # showed (jquery.min.js ends with jQuery.noConflict(), so their $.ajax threw on every load) while
    # their hidden frame loaded http://sa7tv.com/Sa7Ads.aspx with every opening of the page
    ('CUT', '        .adsdiv {\r\n', '        .osframe { width: 100%; height: 93%; border:0px; }\r\n        \r\n'),
    ('    <div class="adsdiv" id="Sa7Ads"></div>\r\n', ''),
    ('CUT', '    <!-- قسم الإعلانات -->\r\n', '        </div>\r\n    </div>\r\n\r\n'),
    ('CUT', '    <script>\r\n    function Sa7Init() {', '        OnLd();\r\n    </script>\r\n\r\n'),
    # jquery.3.min.js is not in the folder: a 404 on every load
    ('    <script src="jquery.3.min.js"></script>\r\n', ''),
    # «نسخ الرقم»: navigator.clipboard does not exist on an http page, so the button did nothing;
    # copyFoundPin (further down in the page) falls back to the old way
    ("onclick=\"navigator.clipboard.writeText('", "onclick=\"copyNumber('"),
    ("'); alert('تم نسخ الرقم بنجاح');\"", "');\""),
    ('      window.loginWithFoundPin = function(pin) {',
     "      window.copyNumber = function(num) {\r\n"
     "          var t = document.createElement('textarea');\r\n"
     "          t.value = num; t.setAttribute('readonly', ''); t.style.position = 'fixed'; t.style.left = '-999999px';\r\n"
     "          document.body.appendChild(t); t.focus(); t.select();\r\n"
     "          var ok = false; try { ok = document.execCommand('copy'); } catch (err) { ok = false; }\r\n"
     "          document.body.removeChild(t);\r\n"
     "          alert(ok ? 'تم نسخ الرقم بنجاح' : 'الرجاء تحديد الرقم ونسخه يدوياً: ' + num);\r\n"
     "      };\r\n\r\n"
     '      window.loginWithFoundPin = function(pin) {'),
]

STATUS = [
    ('</head>\r\n<body>\r\n', THEME + '</head>\r\n<body class="sa7-status">\r\n'),
    # T135.2: the line of the open offer, at the top of the account's card (not a window)
    ('    <div class="kangndolayout-cell layout-item-0" style="width: 100%" >\r\n',
     '    <div class="kangndolayout-cell layout-item-0" style="width: 100%" >\r\n<div id="sa7hs-strip"></div>\r\n'),
    ('</body></html>', INCLUDE.format(page='status') + '</body></html>'),
    # the portal's link: the same address as everywhere (the portal knows it came from the hotspot)
    ('<a href="http://192.168.76.66:80" target="_blank">', '<a href="http://192.168.76.66/?src=hs" target="_blank">'),
]


def patch(text: str, changes: list, name: str) -> str:
    """(old, new): old once, replaced. ('CUT', start, end): from start to the first end after it, both
    included, removed; start once, end after it."""
    for change in changes:
        if change[0] == 'CUT':
            _, start, end = change
            if text.count(start) != 1:
                raise SystemExit(f'{name}: expected once, found {text.count(start)}: {start[:70]!r}')
            i = text.index(start)
            j = text.find(end, i)
            if j < 0:
                raise SystemExit(f'{name}: no end after {start[:40]!r}: {end[:40]!r}')
            text = text[:i] + text[j + len(end):]
            continue
        old, new = change
        n = text.count(old)
        if n != 1:
            raise SystemExit(f'{name}: expected once, found {n}: {old[:70]!r}')
        text = text.replace(old, new)
    return text


def main() -> None:
    src, out = Path(sys.argv[1]), Path(sys.argv[2])
    out.mkdir(parents=True, exist_ok=True)
    for name, changes in (('login.html', LOGIN), ('status.html', STATUS)):
        raw = (src / name).read_bytes()
        bom = raw.startswith(b'\xef\xbb\xbf')
        text = raw.decode('utf-8-sig')
        done = patch(text, changes, name)
        (out / name).write_bytes((b'\xef\xbb\xbf' if bom else b'') + done.encode('utf-8'))
        print(f'{name}: {len(changes)} changes')


if __name__ == '__main__':
    main()

/*
 * T135.2 - Sa7 hotspot window (decision q-12, FR-1617): what the MikroTik sign-in pages of the
 * Sanaa network show around the card, read from the portal's public file (contract 3.13):
 *   login.html   a thin line for the open offer; a tap sets dst to the offer's link and puts the
 *                cursor in the card's box, so the sign-in goes on to the portal
 *   alogin.html  the window after the card is accepted: the offer(s), the owner's text, \u00ab\u0627\u0644\u062f\u062e\u0648\u0644
 *                \u0644\u0644\u0627\u0633\u062a\u0631\u0627\u062d\u0629\u00bb and \u00ab\u0625\u063a\u0644\u0627\u0642 / \u0645\u0648\u0627\u0641\u0642\u00bb; the portal's link alone if no answer came in 1.5 s
 *   status.html  a line that is not a window
 *
 * Rules (the hotspot's pages hold the card's form, and run on old phones):
 *   - ES5 only, XMLHttpRequest with a 1.5 s limit; nothing waits for the portal: the sign-in and the
 *     internet never do
 *   - never a dollar sign followed by an opening bracket anywhere in this file: MikroTik's pages take
 *     it for one of their variables
 *   - every text from the portal goes in with textContent, never as HTML; links are the portal's
 *     fixed address below with a path from the answer, and a path that is not a plain one ("//x",
 *     "/\x", a scheme) gives the portal's home instead; no JSONP, no script from elsewhere
 *   - any version from 1 and any kind are shown with the same fields (title, sub, body, the closing
 *     time, the link): a new kind of offer from the portal needs no change here; unknown fields are
 *     ignored; an item without a title is skipped; "on": false shows nothing at all
 *   - the answer is kept 2 minutes in this tab (sessionStorage), so alogin.html after login.html
 *     needs no second request; "shown already" (cap) is kept on this phone (localStorage)
 *
 * The readable source is hotspot/src/sa7promo.js; hotspot/hotspotScratch-Y/sa7promo.js is the same
 * with every letter outside ASCII written as \uXXXX (hotspot/build.mjs), so no page's charset matters.
 */
(function () {
  'use strict';

  var PORTAL = 'http://192.168.76.66';
  var API = PORTAL + '/api/public/hotspot-promo';
  var HOME = PORTAL + '/?src=hs';
  var WAIT_MS = 1500;
  var KEPT_MS = 120000;
  var CACHE_KEY = 'sa7hs.promo';
  var SEEN_KEY = 'sa7hs.seen.';

  // ------------------------------------------------------------ small helpers
  function storage(name) {
    try {
      var s = window[name];
      s.setItem('sa7hs.t', '1');
      s.removeItem('sa7hs.t');
      return s;
    } catch (e) {
      return null;
    }
  }
  function now() {
    return new Date().getTime();
  }
  function isArray(x) {
    return Object.prototype.toString.call(x) === '[object Array]';
  }
  function text(x) {
    return typeof x === 'string' ? x : '';
  }
  function has(list, x) {
    if (!isArray(list)) return false;
    for (var i = 0; i < list.length; i++) if (list[i] === x) return true;
    return false;
  }
  /** A path of the portal only: "/..." but never "//..." nor "/\..." (a browser reads both as another site). */
  function link(path) {
    if (typeof path !== 'string' || path.charAt(0) !== '/' || path.charAt(1) === '/' || path.charAt(1) === '\\' || /[\s\\]/.test(path)) return HOME;
    return PORTAL + path;
  }
  function el(tag, cls, content) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (content !== undefined && content !== null) e.textContent = content;
    return e;
  }
  function pad(n) {
    return n < 10 ? '0' + n : String(n);
  }
  /** "02:14:37", or "14:37" under an hour. */
  function countdown(ms) {
    var s = Math.max(0, Math.ceil(ms / 1000));
    var h = Math.floor(s / 3600);
    var m = Math.floor((s % 3600) / 60);
    return (h > 0 ? pad(h) + ':' : '') + pad(m) + ':' + pad(s % 60);
  }

  // ------------------------------------------------------------ the answer
  function valid(doc) {
    return doc !== null && typeof doc === 'object' && typeof doc.v === 'number' && doc.v >= 1 && typeof doc.on === 'boolean';
  }
  function kept(maxMs) {
    var s = storage('sessionStorage');
    if (!s) return null;
    try {
      var c = JSON.parse(s.getItem(CACHE_KEY) || 'null');
      if (c && typeof c.at === 'number' && now() - c.at >= 0 && now() - c.at < maxMs && valid(c.doc)) return c.doc;
    } catch (e) {
      /* nothing kept */
    }
    return null;
  }
  function keep(doc) {
    var s = storage('sessionStorage');
    if (s) {
      try {
        s.setItem(CACHE_KEY, JSON.stringify({ at: now(), doc: doc }));
      } catch (e) {
        /* full: never mind */
      }
    }
  }
  /** done(doc) once: the answer, or null when none came in WAIT_MS or it was not one. */
  function fetchPromo(maxMs, done) {
    var c = kept(maxMs);
    if (c) {
      done(c);
      return;
    }
    var finished = false;
    var x = null;
    function end(doc) {
      if (finished) return;
      finished = true;
      if (doc) keep(doc);
      done(doc);
    }
    var timer = setTimeout(function () {
      if (x) {
        try {
          x.abort();
        } catch (e) {
          /* gone */
        }
      }
      end(null);
    }, WAIT_MS);
    try {
      x = new XMLHttpRequest();
      x.open('GET', API, true);
      x.timeout = WAIT_MS;
      x.onreadystatechange = function () {
        if (x.readyState !== 4) return;
        clearTimeout(timer);
        var doc = null;
        if (x.status === 200) {
          try {
            doc = JSON.parse(x.responseText);
          } catch (e) {
            doc = null;
          }
        }
        end(valid(doc) ? doc : null);
      };
      x.send(null);
    } catch (e) {
      clearTimeout(timer);
      end(null);
    }
  }
  /** The items this page shows, still before their kickoff by this phone's clock. */
  function itemsFor(doc, page) {
    var out = [];
    if (!doc || !doc.on || !isArray(doc.items)) return out;
    for (var i = 0; i < doc.items.length; i++) {
      var it = doc.items[i];
      if (!it || !text(it.title) || !has(it.where, page)) continue;
      if (typeof it.until === 'number' && it.until * 1000 <= now()) continue;
      out.push(it);
    }
    return out;
  }
  /** cap: the window shows an item again on this phone only after its hours (0: always). */
  function shownLately(it) {
    var cap = typeof it.cap === 'number' ? it.cap : 0;
    if (!text(it.key)) return false;
    var s = storage('localStorage');
    if (!s) return false;
    var at = Number(s.getItem(SEEN_KEY + it.key) || 0);
    return at > 0 && now() - at < cap * 3600000;
  }
  function markShown(it) {
    var s = storage('localStorage');
    if (s && text(it.key)) {
      try {
        s.setItem(SEEN_KEY + it.key, String(now()));
      } catch (e) {
        /* full */
      }
    }
  }

  // ------------------------------------------------------------ the look
  // The same look as the pages (hotspot/hotspotScratch-Y/sa7theme.css, its values listed there), so a
  // page without that sheet still shows the line and the window right. Amber is the portal's colour:
  // its offers and its door; slate is the network's; the window is a card of the same family.
  var FONT = '"Segoe UI","SF Arabic","Geeza Pro","Noto Sans Arabic","Droid Arabic Naskh",Tahoma,Arial,sans-serif';
  var CSS =
    // the line: a quiet ticket of the portal, its amber edge on the start side
    '#sa7hs-strip{margin:0 0 16px}' +
    '.sa7hs-strip{display:block;width:100%;-webkit-box-sizing:border-box;box-sizing:border-box;margin:0;padding:12px 14px;background:#fff;color:#18344c;' +
    'border:1px solid #efd38e;border-right:4px solid #e9a412;border-radius:14px;' +
    'font:16px/1.55 ' + FONT + ';text-align:right;direction:rtl;cursor:pointer;text-decoration:none;-webkit-tap-highlight-color:transparent;word-wrap:break-word;overflow-wrap:break-word;word-break:break-word}' +
    '.sa7hs-strip:hover,.sa7hs-strip:focus,.sa7hs-strip:visited{color:#18344c;text-decoration:none;background:#fffcf3}' +
    '.sa7hs-strip:focus{outline:0;-webkit-box-shadow:0 0 0 3px rgba(233,164,18,.3);box-shadow:0 0 0 3px rgba(233,164,18,.3)}' +
    '.sa7hs-chip{display:inline-block;margin:0 0 2px;padding:0 8px;border-radius:6px;background:#fff7e3;color:#4a3200;font-size:12px;font-weight:bold;line-height:22px}' +
    '.sa7hs-strip .sa7hs-title{display:block;font-size:16px;font-weight:bold;color:#18344c}' +
    '.sa7hs-strip .sa7hs-sub{display:block;color:#5a6a77;font-size:14px}' +
    '.sa7hs-strip .sa7hs-go{display:block;margin-top:6px;color:#4a3200;font-size:14px;font-weight:bold}' +
    '.sa7hs-strip.sa7hs-set{background:#fff7e3;border-color:#e9a412}.sa7hs-set .sa7hs-chip{background:#fff}' +
    // the window
    '.sa7hs-back{position:fixed;left:0;top:0;right:0;bottom:0;background:rgba(16,32,46,.6);z-index:2147483000;overflow:auto;-webkit-overflow-scrolling:touch;padding:16px 12px;-webkit-box-sizing:border-box;box-sizing:border-box;direction:rtl}' +
    '.sa7hs-box{position:relative;max-width:400px;margin:32px auto;background:#fff;color:#18344c;border-radius:20px;padding:20px 16px 16px;' +
    '-webkit-box-sizing:border-box;box-sizing:border-box;font:16px/1.6 ' + FONT + ';text-align:right;word-wrap:break-word;overflow-wrap:break-word;word-break:break-word;' +
    '-webkit-box-shadow:0 28px 60px -24px rgba(16,32,46,.6);box-shadow:0 28px 60px -24px rgba(16,32,46,.6);' +
    '-webkit-animation:sa7hs-in .18s ease-out;animation:sa7hs-in .18s ease-out}' +
    '@-webkit-keyframes sa7hs-in{from{opacity:0;-webkit-transform:translateY(10px)}to{opacity:1;-webkit-transform:none}}' +
    '@keyframes sa7hs-in{from{opacity:0;transform:translateY(10px)}to{opacity:1;transform:none}}' +
    '@media (prefers-reduced-motion:reduce){.sa7hs-box{-webkit-animation:none;animation:none}}' +
    '.sa7hs-box *{-webkit-box-sizing:border-box;box-sizing:border-box}' +
    '.sa7hs-head{display:block;position:relative;padding-left:48px;margin:0 0 8px;font-size:20px;font-weight:bold;line-height:1.35;color:#18344c}' +
    '.sa7hs-x{position:absolute;left:-4px;top:-6px;width:40px;height:40px;border:0;border-radius:50%;background:#e9eef3;color:#18344c;font-size:24px;line-height:40px;cursor:pointer;padding:0;font-family:Arial,sans-serif}' +
    '.sa7hs-note{margin:0 0 14px;white-space:pre-line;color:#5a6a77;font-size:15px}' +
    '.sa7hs-item{border:1px solid #efd38e;border-right:4px solid #e9a412;background:#fffcf3;border-radius:14px;padding:12px 14px;margin:0 0 12px}' +
    '.sa7hs-item .sa7hs-title{display:block;font-weight:bold;font-size:20px;line-height:1.4;color:#18344c}.sa7hs-item .sa7hs-sub{display:block;color:#5a6a77;font-size:14px}' +
    '.sa7hs-item .sa7hs-body{display:block;white-space:pre-line;margin-top:8px;color:#2c4356}' +
    '.sa7hs-left{display:block;margin-top:8px;color:#4a3200;font-size:14px;font-weight:bold}' +
    '.sa7hs-main,.sa7hs-ok{display:block;width:100%;border-radius:12px;margin:10px 0 0;text-align:center;font-weight:bold;text-decoration:none;cursor:pointer;font-family:' + FONT + '}' +
    '.sa7hs-main{background:#e9a412;color:#2b1d00;border:0;padding:15px 12px;font-size:18px;-webkit-box-shadow:0 10px 20px -10px rgba(185,120,0,.8);box-shadow:0 10px 20px -10px rgba(185,120,0,.8)}' +
    '.sa7hs-main:hover,.sa7hs-main:focus,.sa7hs-main:visited{color:#2b1d00;text-decoration:none;background:#f0ae1f}' +
    '.sa7hs-ok{background:#fff;color:#18344c;border:1px solid #c9d2da;padding:12px;font-size:16px}' +
    '.sa7hs-ok:focus,.sa7hs-x:focus{outline:0;-webkit-box-shadow:0 0 0 3px rgba(24,52,76,.16);box-shadow:0 0 0 3px rgba(24,52,76,.16)}' +
    '.sa7hs-cd{direction:ltr;unicode-bidi:isolate;unicode-bidi:-webkit-isolate;font-variant-numeric:tabular-nums}';

  function addCss() {
    if (document.getElementById('sa7hs-css')) return;
    var s = document.createElement('style');
    s.id = 'sa7hs-css';
    s.type = 'text/css';
    if (s.styleSheet) s.styleSheet.cssText = CSS;
    else s.appendChild(document.createTextNode(CSS));
    (document.head || document.getElementsByTagName('head')[0] || document.body).appendChild(s);
  }
  /** The words that differ by kind: the prediction's, the raffle's (T141.3), or the general ones for any other offer. */
  function words(it) {
    if (it.kind === 'predict') return { label: '\u062a\u0648\u0642\u0651\u0639 \u0648\u0627\u0631\u0628\u062d', left: '\u064a\u064f\u0642\u0641\u0644 \u0627\u0644\u062a\u0648\u0642\u0639 \u0628\u0639\u062f ', go: '\u0625\u0644\u0649 \u0627\u0644\u062a\u0648\u0642\u0639', title: '\u062a\u0648\u0642\u0651\u0639 \u0648\u0627\u0631\u0628\u062d \u0641\u064a \u0627\u0633\u062a\u0631\u0627\u062d\u0629 \u0646\u062a \u0635\u062d' };
    if (it.kind === 'raffle') return { label: '\u0627\u0644\u0642\u0631\u0639\u0629', left: '\u064a\u064f\u063a\u0644\u0642 \u0627\u0644\u062a\u0633\u062c\u064a\u0644 \u0628\u0639\u062f ', go: '\u0625\u0644\u0649 \u0627\u0644\u0642\u0631\u0639\u0629', title: '\u0642\u0631\u0639\u0629 \u0641\u064a \u0627\u0633\u062a\u0631\u0627\u062d\u0629 \u0646\u062a \u0635\u062d' };
    return { label: '\u0627\u0633\u062a\u0631\u0627\u062d\u0629 \u0646\u062a \u0635\u062d', left: '\u064a\u0646\u062a\u0647\u064a \u0628\u0639\u062f ', go: '\u0625\u0644\u064a\u0647 \u0641\u064a \u0627\u0644\u0627\u0633\u062a\u0631\u0627\u062d\u0629', title: '\u0627\u0633\u062a\u0631\u0627\u062d\u0629 \u0646\u062a \u0635\u062d' };
  }
  function stripContent(box, it, go) {
    box.appendChild(el('span', 'sa7hs-chip', words(it).label));
    box.appendChild(document.createTextNode(' '));
    box.appendChild(el('span', 'sa7hs-title', text(it.title)));
    if (text(it.sub)) {
      box.appendChild(document.createTextNode(' '));
      box.appendChild(el('span', 'sa7hs-sub', it.sub));
    }
    box.appendChild(document.createTextNode(' '));
    box.appendChild(el('span', 'sa7hs-go', go));
  }
  /** The place for the line: #sa7hs-strip in the page, or the top of the body. */
  function slot() {
    var s = document.getElementById('sa7hs-strip');
    if (s) return s;
    s = el('div');
    s.id = 'sa7hs-strip';
    document.body.insertBefore(s, document.body.firstChild);
    return s;
  }

  // ------------------------------------------------------------ login.html
  /** Where the sign-in goes after the card: the login form's dst, and the chap form's that is sent in its place. */
  function setDst(url) {
    var forms = [document.forms.login, document.forms.sendin];
    for (var i = 0; i < forms.length; i++) {
      var f = forms[i];
      if (!f) continue;
      var d = f.elements.dst;
      if (!d) {
        d = document.createElement('input');
        d.type = 'hidden';
        d.name = 'dst';
        f.appendChild(d);
      }
      d.value = url;
    }
  }
  function login() {
    fetchPromo(KEPT_MS, function (doc) {
      var items = itemsFor(doc, 'login');
      if (!items.length) return;
      var it = items[0];
      addCss();
      var a = el('a', 'sa7hs-strip');
      a.href = '#';
      a.setAttribute('role', 'button');
      stripContent(a, it, '\u0627\u0636\u063a\u0637 \u0647\u0646\u0627 \u062b\u0645 \u0623\u062f\u062e\u0644 \u0643\u0631\u062a\u0643\u060c \u0644\u062a\u0646\u062a\u0642\u0644 \u0628\u0639\u062f \u0627\u0644\u062f\u062e\u0648\u0644 ' + words(it).go + ' \u0645\u0628\u0627\u0634\u0631\u0629');
      a.onclick = function () {
        setDst(link(it.cta && it.cta.path));
        a.className = 'sa7hs-strip sa7hs-set';
        var go = a.lastChild;
        if (go) go.textContent = '\u2713 \u0623\u062f\u062e\u0644 \u0643\u0631\u062a\u0643 \u0627\u0644\u0622\u0646\u060c \u0648\u0633\u062a\u0646\u062a\u0642\u0644 \u0628\u0639\u062f \u0627\u0644\u062f\u062e\u0648\u0644 ' + words(it).go;
        var box = document.getElementById('main_scratchnum') || (document.forms.login && document.forms.login.elements.scratchnum);
        if (box) {
          try {
            box.focus();
            if (box.scrollIntoView) box.scrollIntoView(false);
          } catch (e) {
            /* never mind */
          }
        }
        return false;
      };
      slot().appendChild(a);
    });
  }

  // ------------------------------------------------------------ status.html
  function status() {
    fetchPromo(KEPT_MS, function (doc) {
      var items = itemsFor(doc, 'status');
      if (!items.length) return;
      var it = items[0];
      addCss();
      var a = el('a', 'sa7hs-strip');
      a.href = link(it.cta && it.cta.path);
      a.target = '_blank';
      stripContent(a, it, text(it.cta && it.cta.label) || '\u0627\u0644\u062f\u062e\u0648\u0644 \u0644\u0644\u0627\u0633\u062a\u0631\u0627\u062d\u0629');
      slot().appendChild(a);
    });
  }

  // ------------------------------------------------------------ alogin.html
  function alogin() {
    fetchPromo(KEPT_MS, function (doc) {
      // the owner turned the window off, or the portal is in maintenance: nothing
      if (doc && !doc.on) return;
      var all = itemsFor(doc, 'alogin');
      var items = [];
      for (var i = 0; i < all.length; i++) if (!shownLately(all[i])) items.push(all[i]);
      addCss();
      var back = el('div', 'sa7hs-back');
      var box = el('div', 'sa7hs-box');
      box.setAttribute('role', 'dialog');
      box.setAttribute('aria-modal', 'true');
      box.setAttribute('aria-labelledby', 'sa7hs-title');
      var head = el('div', 'sa7hs-head');
      var title = el('span', null, items.length ? words(items[0]).title : '\u0627\u0633\u062a\u0631\u0627\u062d\u0629 \u0646\u062a \u0635\u062d');
      title.id = 'sa7hs-title';
      head.appendChild(title);
      var x = el('button', 'sa7hs-x', '\u00d7');
      x.type = 'button';
      x.setAttribute('aria-label', '\u0625\u063a\u0644\u0627\u0642');
      head.appendChild(x);
      box.appendChild(head);
      if (doc && text(doc.note)) box.appendChild(el('p', 'sa7hs-note', doc.note));
      var clocks = [];
      for (var j = 0; j < items.length; j++) {
        var it = items[j];
        var card = el('div', 'sa7hs-item');
        card.appendChild(el('span', 'sa7hs-title', it.title));
        if (text(it.sub)) card.appendChild(el('span', 'sa7hs-sub', it.sub));
        if (text(it.body)) card.appendChild(el('span', 'sa7hs-body', it.body));
        if (typeof it.countdownTo === 'number') {
          var left = el('span', 'sa7hs-left', words(it).left);
          var cd = el('span', 'sa7hs-cd', '');
          left.appendChild(cd);
          card.appendChild(left);
          clocks.push({ at: it.countdownTo * 1000, el: cd });
        }
        box.appendChild(card);
        markShown(it);
      }
      // one way in: to the first offer, or to the portal's home
      var main = el('a', 'sa7hs-main', '\u0627\u0644\u062f\u062e\u0648\u0644 \u0644\u0644\u0627\u0633\u062a\u0631\u0627\u062d\u0629');
      main.href = items.length ? link(items[0].cta && items[0].cta.path) : HOME;
      box.appendChild(main);
      var ok = el('button', 'sa7hs-ok', '\u0625\u063a\u0644\u0627\u0642 / \u0645\u0648\u0627\u0641\u0642');
      ok.type = 'button';
      box.appendChild(ok);
      back.appendChild(box);
      var tick = null;
      function paint() {
        for (var k = 0; k < clocks.length; k++) clocks[k].el.textContent = countdown(clocks[k].at - now());
      }
      if (clocks.length) {
        paint();
        tick = setInterval(paint, 1000);
      }
      function close() {
        if (tick) clearInterval(tick);
        if (back.parentNode) back.parentNode.removeChild(back);
        return false;
      }
      x.onclick = close;
      ok.onclick = close;
      // a tap outside the window does nothing (as the portal's card windows, q-11.97)
      document.body.appendChild(back);
      try {
        ok.focus();
      } catch (e) {
        /* never mind */
      }
    });
  }

  window.Sa7Promo = { login: login, alogin: alogin, status: status, _link: link, _countdown: countdown };
})();

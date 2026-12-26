// Runs Google's script in a sandboxed frame (`analytics-frame.html`, no `allow-same-origin`):
// the frame has an origin of its own, so nothing in it can read the page, its web address, its
// cookies or its storage. It knows only what `@evtivity/lib/google-analytics` hands over. The
// CSMS and portal copies of this file and of analytics-frame.html are identical
// (web-security-headers.test.ts).
(function () {
  // Opened by itself, not in a frame: nobody to work for.
  if (window.parent === window) return;

  // Google's script sends nothing without cookies, and a sandboxed frame has none. It gets a
  // list in memory instead. Its own visitor and session numbers (`_ga`) go to the page, which
  // keeps them for the next visit; anything else ends with the frame.
  var cookies = {};
  function report() {
    window.parent.postMessage({ type: 'analytics-visitor', cookies: document.cookie }, '*');
  }
  function store(text) {
    var pair = String(text).split(';')[0];
    var split = pair.indexOf('=');
    var name = pair.slice(0, split).trim();
    if (!/^_ga(_[A-Z0-9]+)?$/.test(name)) return;
    cookies[name] = pair.slice(split + 1).trim();
  }
  Object.defineProperty(document, 'cookie', {
    get: function () {
      return Object.keys(cookies)
        .map(function (name) {
          return name + '=' + cookies[name];
        })
        .join('; ');
    },
    set: function (text) {
      store(text);
      report();
    },
  });
  // The script takes the origin "null" of a sandboxed frame for "cookies are not possible".
  Object.defineProperty(window, 'origin', { value: window.location.origin });

  window.dataLayer = [];
  function gtag() {
    // Google's script takes `arguments` objects from the layer, never plain arrays.
    window.dataLayer.push(arguments);
  }

  var started = false;
  function start(id, visitor, page) {
    started = true;
    visitor.split(';').forEach(store);
    gtag('js', new Date());
    // `set` before `config`: every event Google adds by itself carries these values too.
    gtag('set', page);
    gtag('config', id, {
      send_page_view: false,
      allow_google_signals: false,
      allow_ad_personalization_signals: false,
    });
    // An empty page would count as scrolled to its end.
    document.body.style.height = '9999px';
    var script = document.createElement('script');
    script.src = 'https://www.googletagmanager.com/gtag/js?id=' + encodeURIComponent(id);
    document.head.appendChild(script);
  }

  window.addEventListener('message', function (event) {
    if (event.source !== window.parent) return;
    var message = event.data;
    if (message == null || message.type !== 'analytics-page') return;
    if (!/^G-[A-Z0-9]{4,20}$/.test(message.id)) return;
    if (started) gtag('set', message.page);
    else start(message.id, String(message.cookies), message.page);
    gtag('event', 'page_view', message.page);
  });
  window.addEventListener('DOMContentLoaded', function () {
    window.parent.postMessage({ type: 'analytics-ready' }, '*');
  });
})();

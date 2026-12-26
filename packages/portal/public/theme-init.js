// Applies the stored mode (light or dark) and theme before the first paint, so
// a page never flashes the Default light look first. A file, not an inline
// script: the portal Content-Security-Policy allows no inline script. The
// bundle applies the same values again (lib/theme.ts) and, once signed in, the
// account's own values (drivers.theme_preference, drivers.ui_theme).
(function () {
  var mode = null;
  var theme = null;
  try {
    mode = localStorage.getItem('portal_theme');
    theme = localStorage.getItem('portal_ui_theme');
  } catch (e) {
    // Storage can be blocked (private mode): fall back to the system mode and Default.
    mode = null;
    theme = null;
  }
  var root = document.documentElement;
  if (
    mode === 'dark' ||
    (mode !== 'light' && window.matchMedia('(prefers-color-scheme: dark)').matches)
  ) {
    root.classList.add('dark');
  }
  if (theme === 'soft' || theme === 'high-contrast') {
    root.setAttribute('data-theme', theme);
  }
})();

// The security header allows no code from text. Zod would try it once on every page and fall
// back, which the browser reports as an attack: tell it before the bundle runs.
globalThis.__zod_globalConfig = { jitless: true };

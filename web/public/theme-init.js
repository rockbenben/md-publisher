// Runs synchronously in <head> before the first paint. Applies the theme the
// app resolved last time (cached in localStorage) — or the OS preference when
// there is no cache yet — so dark-theme users never get a light flash while
// settings.json is still loading. It must be a same-origin file rather than an
// inline script: the server's CSP is `script-src 'self'`.
(function () {
  try {
    var theme = null;
    try {
      theme = localStorage.getItem('mdpub.resolvedTheme');
    } catch (e) {
      /* storage unavailable — fall back to the OS preference */
    }
    if (theme !== 'dark' && theme !== 'light') {
      theme = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
    }
    document.documentElement.dataset.theme = theme;
    document.documentElement.style.colorScheme = theme;
  } catch (e) {
    /* never let theme bootstrap break the page */
  }
})();

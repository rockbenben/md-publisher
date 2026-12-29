/** Read-only account probe. Never opens an editor or treats missing DOM as logout. */
export async function checkOnePlatform(page, config) {
  const url = config.checkUrl || config.url;
  const selector = config.checkSelector || config.loggedInSelector;
  const result = (loggedIn, reason, username = '') => ({
    loggedIn, reason, username, checkedAt: Date.now(),
  });
  try {
    const response = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
    if (!response || response.status() >= 400) return result(null, 'page-error');
    // A slow SPA is not an unauthenticated session. Wait for positive evidence.
    const el = selector
      ? await page.waitForSelector(selector, { timeout: config.accountTimeout ?? 15000 }).catch(() => null)
      : null;
    const current = new URL(page.url());
    const expected = new URL(url);
    const sameSite = current.hostname === expected.hostname
      || current.hostname === new URL(config.url).hostname;
    if (!sameSite || current.protocol !== 'https:') return result(null, 'unexpected-page');
    if (config.loginUrlPattern?.test(current.pathname)) return result(false, 'login-page');
    if (!el) {
      // Only a platform-specific, observed guest control proves logout.
      if (config.loggedOutSelector && await page.locator(config.loggedOutSelector).filter({ visible: true }).first().isVisible()) {
        return result(false, 'login-page');
      }
      return result(null, 'no-evidence');
    }

    // Account-name extraction is optional, never a prerequisite to confirmation.
    let username = '';
    if (config.usernameJs) {
      const value = await page.evaluate(config.usernameJs).catch(() => '');
      username = typeof value === 'string' ? value.trim() : '';
    }
    if (!username && config.usernameSelector) {
      const nameEl = await page.$(config.usernameSelector).catch(() => null);
      if (nameEl) username = ((await nameEl.textContent().catch(() => '')) || '').trim();
    }
    return result(true, 'account', username);
  } catch {
    return result(null, 'page-error');
  }
}

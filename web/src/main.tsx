import { StrictMode, useCallback, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { App as AntApp, ConfigProvider } from 'antd';
import { MotionConfig } from 'motion/react';
import zhCN from 'antd/locale/zh_CN';
import { themeFor, type ResolvedTheme } from './theme';
import App from './App';
import type { ThemeMode } from './api/types';

// Self-hosted fonts — bundled into the build so the GUI works fully offline,
// cross-platform, and without the (often blocked/slow in China) Google Fonts CDN.
// CJK is left to system fonts (PingFang SC / 微软雅黑 / Noto). Latin display + mono
// are bundled for the distinctive look.
import '@fontsource-variable/fraunces/index.css';
import '@fontsource-variable/hanken-grotesk/index.css';
import '@fontsource/ibm-plex-mono/latin-400.css';
import '@fontsource/ibm-plex-mono/latin-500.css';
import '@fontsource/ibm-plex-mono/latin-600.css';

import './styles/global.css';
import './styles/components.css';

const darkQuery = '(prefers-color-scheme: dark)';
// Written here, read before first paint by public/theme-init.js. Keep in sync.
const THEME_CACHE_KEY = 'mdpub.resolvedTheme';

function resolveTheme(mode: ThemeMode): ResolvedTheme {
  if (mode === 'dark' || mode === 'light') return mode;
  return window.matchMedia(darkQuery).matches ? 'dark' : 'light';
}

function cachedTheme(): ResolvedTheme | null {
  try {
    const value = localStorage.getItem(THEME_CACHE_KEY);
    return value === 'light' || value === 'dark' ? value : null;
  } catch {
    return null;
  }
}

type ThemeBridge = { mdPublisher?: { setThemeSource?: (source: ThemeMode) => void } };

function Root() {
  const [mode, setMode] = useState<ThemeMode>('system');
  // Start from the cached resolved theme (what theme-init.js already painted)
  // instead of the system preference, so a saved 深色 / 浅色 choice does not
  // flip the page for a frame while settings.json loads.
  const [resolved, setResolved] = useState<ResolvedTheme>(() => cachedTheme() ?? resolveTheme('system'));

  const applyMode = useCallback((next: ThemeMode) => {
    setMode(next);
    // Recompute right away: when the saved mode equals the default 'system' a
    // plain setMode would bail out and a stale cached value would linger.
    setResolved(resolveTheme(next));
  }, []);

  // Follow live OS theme changes; explicit light/dark ignore them.
  useEffect(() => {
    const mq = window.matchMedia(darkQuery);
    const apply = () => setResolved(resolveTheme(mode));
    mq.addEventListener('change', apply);
    return () => mq.removeEventListener('change', apply);
  }, [mode]);

  useEffect(() => {
    document.documentElement.dataset.theme = resolved;
    document.documentElement.style.colorScheme = resolved;
    try {
      localStorage.setItem(THEME_CACHE_KEY, resolved);
    } catch {
      /* storage unavailable — theme still applies for this session */
    }
  }, [resolved]);

  // Mirror the chosen mode onto Electron's native chrome (title bar, system
  // menus). Plain-browser runs have no bridge and simply skip this.
  useEffect(() => {
    (window as unknown as ThemeBridge).mdPublisher?.setThemeSource?.(mode);
  }, [mode]);

  return (
    // reducedMotion="user": motion/react animations run through WAAPI and are
    // not reached by the CSS prefers-reduced-motion rule in global.css, so
    // they need MotionConfig to honour the OS 「减少动态效果」 preference.
    <MotionConfig reducedMotion="user">
      <ConfigProvider theme={themeFor(resolved)} locale={zhCN}>
        <AntApp>
          <App themeMode={mode} onThemeModeChange={applyMode} />
        </AntApp>
      </ConfigProvider>
    </MotionConfig>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Root />
  </StrictMode>,
);

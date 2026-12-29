import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { App as AntApp } from 'antd';
import { api } from './api/client';
import type {
  Article,
  CoverChoice,
  DispatchInfo,
  EditorResult,
  LoginStatus,
  LogEntry,
  Platform,
  ProjectConfig,
  PublishProgress,
  PublishSnapshot,
  PublishTarget,
  Settings as SettingsT,
  SkippedFile,
  ThemeMode,
} from './api/types';
import { resolveThemeMode } from './theme';
import { useSSE } from './hooks/useSSE';
import { pickFiles, pickFolder, type PickedFile } from './lib/filePicker';

import History from './components/History';
import Masthead, { type Tab } from './components/Masthead';
import Manuscripts from './components/Manuscripts';
import Destinations from './components/Destinations';
import ConfigBadge from './components/ConfigBadge';
import ActionsBar from './components/ActionsBar';
import ProgressBanner from './components/ProgressBanner';
import TheWire from './components/TheWire';
import DirBrowserModal from './components/DirBrowserModal';
import Settings from './components/Settings';

const MAX_LOG_LINES = 500;
const pad = (n: number) => String(n).padStart(2, '0');

/**
 * Normalize a path pasted by the user. Windows Explorer's 「复制文件地址」 copies
 * the path wrapped in double quotes, and a quoted absolute path resolves on the
 * server to a bogus cwd-prefixed string — so a path the user can plainly see is
 * correct is reported as 文件不存在 / 目录不存在. Strip one pair of surrounding
 * quotes (plus whitespace) before the value reaches the API.
 */
const cleanPathInput = (value: string) => {
  const trimmed = value.trim();
  if (trimmed.length >= 2) {
    const quote = trimmed[0];
    if ((quote === '"' || quote === "'") && trimmed[trimmed.length - 1] === quote) {
      return trimmed.slice(1, -1).trim();
    }
  }
  return trimmed;
};

/**
 * The outcome of a manuscript scan.
 *
 * 'superseded' is deliberately NOT a failure: another refresh started while
 * this one was in flight, so this one steps aside. Callers that report "the
 * scan failed" must not treat that as a failure — the work they did (e.g.
 * saving the settings) succeeded regardless.
 */
type ScanOutcome = 'ok' | 'failed' | 'superseded';

const clock = (sec: boolean, at = Date.now()) => {
  const d = new Date(at);
  const base = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  return sec ? `${base}:${pad(d.getSeconds())}` : base;
};

const progressLabel = (d: PublishProgress) => `正在填写（${d.articleIndex + 1}/${d.articleCount}）${d.title}`;
const stamp = (target: PublishTarget): DispatchInfo => ({
  status: target.status,
  time: target.status === 'running' ? undefined : clock(false, target.at),
});

function readCoverPrefs() {
  try {
    const raw = JSON.parse(localStorage.getItem('coverSettings') || 'null');
    if (raw) return { autoCover: raw.autoCover === true, removeCoverImg: raw.removeCoverImg === true };
  } catch {
    /* ignore */
  }
  return { autoCover: false, removeCoverImg: false };
}

export default function App({
  themeMode,
  onThemeModeChange: setThemeMode,
}: {
  themeMode: ThemeMode;
  onThemeModeChange: (mode: ThemeMode) => void;
}) {
  const { message, modal } = AntApp.useApp();
  // The settings load lives inside the mount-only init effect below; keep the
  // Root setter in a ref so that effect does not depend on its identity.
  const setThemeModeRef = useRef(setThemeMode);
  setThemeModeRef.current = setThemeMode;

  const [tab, setTab] = useState<Tab>('publish');
  const [platforms, setPlatforms] = useState<Platform[]>([]);
  const [dirArticles, setDirArticles] = useState<Article[]>([]);
  const [manualArticles, setManualArticles] = useState<Article[]>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [selectedPlatforms, setSelectedPlatforms] = useState<Set<string>>(new Set());
  const [settings, setSettings] = useState<SettingsT>({});
  const [articleDir, setArticleDir] = useState('');
  const [chromePath, setChromePath] = useState('');
  const [checkUpdates, setCheckUpdates] = useState(false);
  const [checkingForUpdates, setCheckingForUpdates] = useState(false);
  const [projectConfig, setProjectConfig] = useState<ProjectConfig | null>(null);
  const [loginStatus, setLoginStatus] = useState<Record<string, LoginStatus>>({});
  const [loginChecking, setLoginChecking] = useState(false);
  const [loginWait, setLoginWait] = useState('');
  const [isPublishing, setIsPublishing] = useState(false);
  const [results, setResults] = useState<EditorResult[]>([]);
  const [dispatch, setDispatch] = useState<Record<string, DispatchInfo>>({});
  const [logs, setLogs] = useState<LogEntry[]>([]);
  const [progressText, setProgressText] = useState('');
  const [taskState, setTaskState] = useState<PublishSnapshot['state']>();
  const [scanError, setScanError] = useState('');
  const [scanSkipped, setScanSkipped] = useState<SkippedFile[]>([]);
  const [scanValidCount, setScanValidCount] = useState(0);
  const [listCleared, setListCleared] = useState(false);
  const [dirModalOpen, setDirModalOpen] = useState(false);
  const [cover, setCover] = useState(readCoverPrefs);
  // Until the first settings + article scan finishes, the list must not claim
  // "no folder configured" — that flashed a wrong empty state on every launch.
  const [initializing, setInitializing] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [savingSettings, setSavingSettings] = useState(false);
  const [cancelling, setCancelling] = useState(false);

  const logId = useRef(0);
  const taskId = useRef<string | undefined>(undefined);
  const platformSaveTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  // Guards against out-of-order /api/articles replies: two overlapping
  // refreshes (init racing a fast 刷新 click) would otherwise let the slower
  // response win and overwrite the newer list, selection and project config.
  const refreshSeq = useRef(0);
  // Latest manual rows for async scans: refreshArticles can finish after the
  // user uploaded a file, and a stale closure would otherwise write back the
  // old manual list and drop the new one.
  const manualRef = useRef<Article[]>([]);
  // Sync guard against rapid double-click before React re-renders isPublishing.
  const pendingPublish = useRef(false);
  // Same for 保存设置: state alone is too late when clicks land in one tick.
  const pendingSave = useRef(false);
  // The server reports a rejected publish twice: the POST answers with the same
  // error text the `app-error` SSE event carries. Remember the last SSE message
  // so onPublish's catch does not stack a second toast for the same failure.
  const lastAppError = useRef<{ message: string; at: number } | null>(null);

  useEffect(() => {
    manualRef.current = manualArticles;
  }, [manualArticles]);
  const today = useMemo(() => {
    const d = new Date();
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  }, []);

  // Dedup manual against dir by filePath (dir wins), preserving order.
  const allArticles = useMemo(() => {
    const seen = new Set<string>();
    const out: Article[] = [];
    for (const a of [...dirArticles, ...manualArticles]) {
      if (seen.has(a.filePath)) continue;
      seen.add(a.filePath);
      out.push(a);
    }
    return out;
  }, [dirArticles, manualArticles]);

  const [choices, setChoices] = useState<Map<string, CoverChoice>>(new Map());
  const changeCover = useCallback((path: string, choice?: CoverChoice) => {
    setChoices((prev) => {
      const next = new Map(prev);
      if (choice) next.set(path, choice);
      else next.delete(path);
      return next;
    });
  }, []);

  useEffect(() => {
    const paths = new Set(allArticles.map((a) => a.filePath));
    setChoices((prev) => {
      const kept = new Map([...prev].filter(([path]) => paths.has(path)));
      return kept.size === prev.size ? prev : kept;
    });
  }, [allArticles]);

  // ---- Logging ----
  const appendLog = useCallback((text: string, level?: 'error') => {
    // Allocate the id OUTSIDE the updater: React re-invokes updaters (StrictMode
    // double-invokes in dev), so mutating the ref inside it would advance the
    // counter twice per line.
    const id = logId.current++;
    const time = clock(true);
    setLogs((prev) => {
      const next = [...prev, { id, time, text, level }];
      return next.length > MAX_LOG_LINES ? next.slice(next.length - MAX_LOG_LINES) : next;
    });
  }, []);

  const warnSkipped = useCallback(
    (items: SkippedFile[], unable = '') => {
      if (!items.length) return;
      const names = items.slice(0, 3).map((i) => i.relativePath || i.fileName).join('、');
      const more = items.length > 3 ? ` 等 ${items.length} 个文件` : '';
      message.warning(`已跳过 ${names}${more}${unable ? `（${unable}）` : ''}`);
    },
    [message],
  );

  // ---- Articles ----
  const refreshArticles = useCallback(
    async (
      dir: string,
      opts: { quiet?: boolean; preserveSelection?: boolean } = {},
    ): Promise<ScanOutcome> => {
      const seq = ++refreshSeq.current;
      // Keep the previous project config on screen while the scan runs; it is
      // replaced when the result arrives (or cleared on failure). Clearing it
      // up front made the config badge blink out on every refresh.
      let scanned: Article[] = [];
      let cfg: ProjectConfig | null = null;
      let scanFailure = '';
      let skipped: SkippedFile[] = [];
      if (dir) {
        try {
          const data = await api.getArticles(dir);
          if (seq !== refreshSeq.current) return 'superseded'; // a newer refresh superseded us
          skipped = data.skipped ?? [];
          if (data.error) {
            scanFailure = data.error;
            message.error(data.error);
          } else {
            scanned = data.articles;
            cfg = data.projectConfig ?? null;
          }
        } catch {
          if (seq !== refreshSeq.current) return 'superseded';
          scanFailure = '加载稿件失败';
          message.error(scanFailure);
        }
      }
      // Drop manual entries the directory scan now also provides. Read the
      // latest manual list through the ref, and merge functionally: a manual
      // add can land while this async scan is in flight.
      const dirPaths = new Set(scanned.map((a) => a.filePath));
      const keptManual = manualRef.current.filter((a) => !dirPaths.has(a.filePath));

      setDirArticles(scanned);
      setManualArticles((prev) => prev.filter((a) => !dirPaths.has(a.filePath)));
      setProjectConfig(cfg);
      setScanError(scanFailure);
      setScanSkipped(skipped);
      setScanValidCount(scanned.length);
      setListCleared(false);

      if (opts.preserveSelection) {
        // A manual 刷新 must not undo the user's choices — re-selecting
        // everything here would silently re-check articles the user unchecked,
        // and re-applying the project config would revert platform toggles the
        // user just made (and that togglePlatform has already persisted).
        // Keep the selection, minus anything no longer on the list.
        const visible = new Set([...scanned, ...keptManual].map((a) => a.filePath));
        setSelected((prev) => new Set([...prev].filter((fp) => visible.has(fp))));
      } else {
        // Fresh load (first run, or after switching directory): apply the
        // project config's defaults and select everything currently in view.
        if (cfg?.platforms) setSelectedPlatforms(new Set(cfg.platforms));
        setSelected(new Set([...scanned, ...keptManual].map((a) => a.filePath)));
      }

      if (!opts.quiet && dir && scanned.length > 0) {
        // Only a fresh load selects everything; a manual 刷新 preserves the
        // user's choices, so it must not claim they are all checked.
        const checkedHint = opts.preserveSelection
          ? ''
          : cfg
            ? '，已全部勾选，可先「全不选」再挑'
            : '（已全部勾选，可先「全不选」再挑）';
        message.success(
          cfg
            ? `已从默认目录加载 ${scanned.length} 篇稿件（已应用项目配置${checkedHint}）`
            : `已从默认目录加载 ${scanned.length} 篇稿件${checkedHint}`,
        );
      }
      return scanFailure ? 'failed' : 'ok';
    },
    [message],
  );

  // ---- Init ----
  useEffect(() => {
    (async () => {
      try {
        setPlatforms(await api.getPlatforms());
        const s = await api.getSettings();
        setSettings(s);
        setArticleDir(s.articleDir || '');
        setChromePath(s.chromePath || '');
        setCheckUpdates(s.checkUpdates === true);
        setThemeModeRef.current(resolveThemeMode(s.theme));
        if (s.defaultPlatforms) setSelectedPlatforms(new Set(s.defaultPlatforms));
        await refreshArticles(s.articleDir || '', { quiet: true });
      } catch (err) {
        message.error('初始化失败: ' + (err as Error).message);
      } finally {
        setInitializing(false);
      }
    })();
    // Runs once on mount by design: refreshArticles is intentionally not a dep
    // (it changes with manualArticles and would re-run the whole init).
  }, []);

  // Drop any pending debounced settings write when the tree goes away, so it
  // can't fire into an unmounted app.
  useEffect(() => () => clearTimeout(platformSaveTimer.current), []);

  // ---- File intake ----
  const addUploaded = useCallback(
    async (files: PickedFile[], skipped: string[]) => {
      // One toast for the whole batch: a folder with five oversized files used
      // to stack five separate warnings on top of each other.
      if (skipped.length) {
        const listed = skipped.slice(0, 3).join('、');
        const rest = skipped.length > 3 ? ` 等 ${skipped.length} 个文件` : '';
        message.warning(`已跳过 ${listed}${rest}（单个超过 10MB）`);
      }
      if (!files.length) return;
      try {
        const data = await api.uploadFiles(files);
        if (data.skipped?.length) warnSkipped(data.skipped, '无法解析');
        if (!data.articles?.length) {
          message.error(data.error || '没有找到可解析的稿件');
          return;
        }
        const existing = new Set(allArticles.map((a) => a.filePath));
        const fresh = data.articles.filter((a) => !existing.has(a.filePath));
        if (!fresh.length) {
          message.info('所有文件已在清单中');
          return;
        }
        setManualArticles((prev) => [...prev, ...fresh]);
        setSelected((prev) => new Set([...prev, ...fresh.map((a) => a.filePath)]));
        message.success(`已添加 ${fresh.length} 篇稿件`);
      } catch (err) {
        message.error('添加失败: ' + (err as Error).message);
      }
    },
    [allArticles, message, warnSkipped],
  );

  const onPickFiles = useCallback(async () => {
    const r = await pickFiles();
    if (r) await addUploaded(r.files, r.skipped);
  }, [addUploaded]);

  const onPickFolder = useCallback(async () => {
    const r = await pickFolder();
    if (!r) return;
    if (r.emptyDir) {
      // Same wording as the empty state in the manuscript list — they describe
      // the same situation and used to say it two different ways.
      message.error('该目录下没有稿件文件');
      return;
    }
    await addUploaded(r.files, r.skipped);
  }, [addUploaded, message]);

  const onAddPath = useCallback(
    async (filePath: string): Promise<boolean> => {
      const target = cleanPathInput(filePath);
      if (allArticles.some((a) => a.filePath === target)) {
        // The file-picker path already answers a duplicate with
        // 「所有文件已在清单中」; a silent no-op here left the user unsure whether
        // the paste had been accepted at all.
        message.info('已在清单中');
        return true;
      }
      try {
        const data = await api.parsePath(target);
        if (data.error) {
          message.error(data.error);
          return false;
        }
        if (data.skipped?.length) warnSkipped(data.skipped, '无法解析');
        const existing = new Set(allArticles.map((a) => a.filePath));
        const fresh = (data.articles || []).filter((a) => !existing.has(a.filePath));
        if (!fresh.length) return true;
        setManualArticles((prev) => [...prev, ...fresh]);
        setSelected((prev) => new Set([...prev, ...fresh.map((a) => a.filePath)]));
        message.success(`已添加 ${fresh.length} 篇稿件`);
        return true;
      } catch (err) {
        message.error('添加失败: ' + (err as Error).message);
        return false;
      }
    },
    [allArticles, message, warnSkipped],
  );

  const removeManual = useCallback((filePath: string) => {
    setManualArticles((prev) => prev.filter((a) => a.filePath !== filePath));
    setSelected((prev) => {
      const next = new Set(prev);
      next.delete(filePath);
      return next;
    });
  }, []);

  const toggleArticle = useCallback((filePath: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      next.has(filePath) ? next.delete(filePath) : next.add(filePath);
      return next;
    });
  }, []);

  const selectAll = useCallback(
    () => setSelected(new Set(allArticles.map((a) => a.filePath))),
    [allArticles],
  );
  const deselectAll = useCallback(() => setSelected(new Set()), []);
  const clearAll = useCallback(() => {
    // Invalidate an in-flight scan; otherwise its late response repopulates
    // the list the user just cleared.
    refreshSeq.current += 1;
    setDirArticles([]);
    setManualArticles([]);
    setProjectConfig(null);
    setSelected(new Set());
    setListCleared(true);
  }, []);

  // ---- Platforms ----
  const togglePlatform = useCallback((id: string) => {
    setSelectedPlatforms((prev) => {
      const next = new Set(prev);
      next.has(id) ? next.delete(id) : next.add(id);
      clearTimeout(platformSaveTimer.current);
      const ids = [...next];
      platformSaveTimer.current = setTimeout(() => {
        api.saveSettings({ defaultPlatforms: ids }).catch(() =>
          message.error('平台选择保存失败，重启后可能丢失'),
        );
      }, 500);
      return next;
    });
  }, [message]);

  const onOpenPlatform = useCallback(
    async (id: string) => {
      try {
        await api.openPlatform(id);
        const name = platforms.find((p) => p.id === id)?.name ?? id;
        message.success(`已在自动化浏览器中打开「${name}」，需要登录可直接在那里操作`);
      } catch (err) {
        message.error('打开平台失败: ' + (err as Error).message);
      }
    },
    [message, platforms],
  );

  const onCheckLogin = useCallback(async () => {
    if (isPublishing) {
      message.error('请等待发布完成');
      return;
    }
    try {
      const res = await api.checkLogin();
      if (res.status === 409) message.error('正在检查中，请稍候');
      else if (!res.ok) message.error('登录检测请求失败，请重试');
    } catch (err) {
      message.error('登录检测失败: ' + (err as Error).message);
    }
  }, [isPublishing, message]);

  // Both actions must use the exact same selection and per-file cover choices.
  const selection = useMemo(() => {
    const filePaths = allArticles.filter(a => selected.has(a.filePath)).map(a => a.filePath);
    return {
      filePaths,
      coverOverrides: Object.fromEntries(filePaths.filter(p => choices.has(p)).map(p => [p, choices.get(p)!.id])),
      removeCoverImg: cover.removeCoverImg,
    };
  }, [allArticles, selected, choices, cover.removeCoverImg]);

  // ---- Publish ----
  const onPublish = useCallback(async () => {
    if (isPublishing || loginChecking || pendingPublish.current) return;
    pendingPublish.current = true;
    const { filePaths } = selection;
    const platformIds = [...selectedPlatforms];
    if (!filePaths.length || !platformIds.length) {
      pendingPublish.current = false;
      message.error('请选择稿件与平台');
      return;
    }
    setResults([]);
    setIsPublishing(true);
    setDispatch({});
    setProgressText('');
    try {
      const payload = {
        ...selection,
        platforms: platformIds,
        category: projectConfig?.category,
        tag: projectConfig?.tag,
        autoCover: cover.autoCover,
      };
      const response = await api.publish(payload);
      if (response.duplicates?.length) {
        setIsPublishing(false);
        const proceed = await modal.confirm({
          title: '相同稿件已填写或可能已有草稿',
          content: <div className="report-list">
            <p>以下稿件内容未变。请先检查平台草稿箱，继续将新建稿件，可能重复。</p>
            {response.duplicates.map((pair, i) => <div key={i}>{pair}</div>)}
          </div>,
          okText: '仍然填写', cancelText: '返回检查', autoFocusButton: 'cancel',
        });
        if (proceed) await api.publish({ ...payload, allowDuplicates: true });
      }
    } catch (err) {
      const text = (err as Error).message;
      const recent = lastAppError.current;
      // Already toasted by the app-error SSE handler: repeating the same text
      // seconds later reads as a second, separate failure.
      if (!recent || recent.message !== text || Date.now() - recent.at >= 2000) {
        message.error('发布请求失败: ' + text);
      }
      setIsPublishing(false);
    } finally {
      pendingPublish.current = false;
    }
  }, [selection, selectedPlatforms, projectConfig, cover, isPublishing, loginChecking, message, modal]);

  const onCancel = useCallback(async () => {
    if (cancelling) return;
    if (!taskId.current) {
      message.info('正在同步任务状态，请稍后再取消');
      return;
    }
    setCancelling(true);
    try {
      await api.cancelPublish(taskId.current);
      // The button stays in 「取消中」 until the SSE cancelled / status event
      // arrives (a cancel can take a moment while a platform call unwinds).
    } catch (err) {
      setCancelling(false);
      message.error('取消请求失败: ' + (err as Error).message);
    }
  }, [cancelling, message]);

  const onCloseBrowser = useCallback(async () => {
    try {
      const res = await api.closeBrowser();
      if (res.status === 409) {
        message.error('发布或登录检测进行中，无法关闭浏览器');
        return;
      }
      if (!res.ok) {
        message.error('关闭浏览器失败');
        return;
      }
      message.success('浏览器已关闭');
    } catch {
      message.error('关闭浏览器失败');
    }
  }, [message]);

  const onRefresh = useCallback(async () => {
    if (isPublishing || refreshing) return;
    setRefreshing(true);
    try {
      await refreshArticles(settings.articleDir || '', { preserveSelection: true });
    } finally {
      setRefreshing(false);
    }
  }, [isPublishing, refreshing, refreshArticles, settings.articleDir]);

  // Switch to the settings tab from an in-page prompt (the empty state's
  // 「去设置」button). The prompt unmounts on switch, so move focus to the tab
  // instead of letting it fall back to <body>.
  const openSettings = useCallback(() => {
    setTab('settings');
    requestAnimationFrame(() => document.getElementById('tab-settings')?.focus());
  }, []);

  const onShutdown = useCallback(() => {
    if (isPublishing) {
      message.error('请等待发布完成');
      return;
    }
    modal.confirm({
      title: '确认退出 md-publisher？',
      okText: '退出',
      cancelText: '取消',
      okButtonProps: { danger: true },
      // Destructive confirmation: default focus belongs on the safe choice.
      autoFocusButton: 'cancel',
      onOk: async () => {
        try {
          await api.shutdown();
        } catch (err) {
          // Don't paint 「已关闭」 over an app that is still running.
          message.error('退出失败: ' + (err as Error).message);
          throw err;
        }
        document.body.innerHTML =
          '<div style="display:flex;align-items:center;justify-content:center;height:100vh;font-family:var(--font-display);color:var(--ink-faint)">md-publisher 已关闭</div>';
      },
    });
  }, [isPublishing, message, modal]);

  // ---- Cover prefs ----
  const setCoverPref = useCallback((patch: Partial<typeof cover>) => {
    setCover((prev) => {
      const next = { ...prev, ...patch };
      try {
        localStorage.setItem('coverSettings', JSON.stringify(next));
      } catch {
        /* ignore */
      }
      return next;
    });
  }, []);

  // ---- Settings tab ----
  const onSaveSettings = useCallback(async () => {
    // Guard against double-click / Enter-repeat: a second save would queue a
    // second scan and could resolve after the first switched tabs. The ref
    // covers clicks that arrive before React has re-rendered the button.
    if (savingSettings || pendingSave.current) return;
    pendingSave.current = true;
    const dir = cleanPathInput(articleDir);
    const chrome = cleanPathInput(chromePath);
    setSavingSettings(true);
    try {
      // Send only the field this screen owns. The server merges onto persisted
      // settings, so resending the stale local `settings` here would clobber
      // `defaultPlatforms` (owned by the debounced togglePlatform save).
      const saved = await api.saveSettings({ articleDir: dir, chromePath: chrome });
      setSettings(saved);
      // Show the normalized value in the fields instead of the raw paste.
      setArticleDir(dir);
      setChromePath(chrome);
      // Scan before claiming success: an unreadable path would otherwise pair
      // a green 「设置已保存」 with the red 「目录不存在」 toast.
      // A *superseded* scan (another refresh started meanwhile) is not a
      // failure — the settings were saved either way, and the newer refresh
      // reports its own outcome — so only 'failed' withholds the confirmation.
      // The scan is quiet here: 「设置已保存」 is the one confirmation the user
      // needs; the extra 「已从默认目录加载 N 篇」 toast just stacked on top.
      const outcome = await refreshArticles(dir, { quiet: true });
      // On failure stay on this tab with the draft intact — bouncing back to
      // the publish tab hid the field the user had just typed into.
      if (outcome === 'failed') return;
      message.success('设置已保存');
      setTab('publish');
    } catch (err) {
      message.error('设置保存失败: ' + (err as Error).message);
    } finally {
      pendingSave.current = false;
      setSavingSettings(false);
    }
  }, [articleDir, chromePath, message, refreshArticles, savingSettings]);

  const onThemeChange = useCallback(async (next: ThemeMode) => {
    const prev = themeMode;
    setThemeMode(next);
    try {
      const saved = await api.saveSettings({ theme: next });
      setSettings(saved);
      setThemeMode(resolveThemeMode(saved.theme));
    } catch (err) {
      setThemeMode(prev);
      message.error('主题保存失败: ' + (err as Error).message);
    }
  }, [themeMode, setThemeMode, message]);

  // The opt-in for the background update check the main process runs at
  // startup. Saved the moment it is flipped — a switch the user has to
  // remember to "save" is a switch they will forget.
  const onCheckUpdatesChange = useCallback(async (next: boolean) => {
    setCheckUpdates(next);
    try {
      const saved = await api.saveSettings({ checkUpdates: next });
      setSettings(saved);
    } catch (err) {
      setCheckUpdates(!next); // roll back: a switch that shows "on" but does
      message.error('设置保存失败: ' + (err as Error).message);
    }
  }, [message]);

  // The manual check. The main process does the work and shows the dialogs;
  // this only reports whether the call itself went through.
  const onCheckForUpdates = useCallback(async () => {
    setCheckingForUpdates(true);
    try {
      await api.checkForUpdates();
    } catch (err) {
      message.error('检查更新失败: ' + (err as Error).message);
    } finally {
      setCheckingForUpdates(false);
    }
  }, [message]);

  const onClearDir = useCallback(async () => {
    // Same as clearAll: a scan started for the old directory must not land
    // after this clear and resurrect its rows.
    refreshSeq.current += 1;
    setArticleDir('');
    try {
      const saved = await api.saveSettings({ articleDir: '' });
      setSettings(saved);
      const dirPaths = new Set(dirArticles.map((a) => a.filePath));
      setDirArticles([]);
      setProjectConfig(null);
      setScanError('');
      setScanSkipped([]);
      setScanValidCount(0);
      setListCleared(false);
      // Drop selections that belonged to the now-removed directory articles,
      // otherwise the publish count + button stay stuck on stale paths.
      setSelected((prev) => new Set([...prev].filter((fp) => !dirPaths.has(fp))));
      message.success('已清除默认文章目录');
    } catch (err) {
      message.error('清除失败: ' + (err as Error).message);
    }
  }, [dirArticles, message]);

  // ---- SSE ----
  const { connected } = useSSE({
    log: (d) => appendLog(d.text, d.level),
    status: (d) => {
      if (!d.publishing) {
        taskId.current = undefined;
        setLoginWait('');
        setCancelling(false);
      }
      setIsPublishing(d.publishing);
    },
    // A snapshot replaces local state without replaying completion notifications.
    snapshot: ({ taskId: id, state, progress, targets }) => {
      const active = state === 'running' || state === 'cancelling';
      taskId.current = active ? id : undefined;
      setIsPublishing(active);
      setTaskState(state);
      setCancelling(state === 'cancelling');
      setLoginWait('');
      setProgressText(progress ? progressLabel(progress) : '');
      setResults(targets.flatMap(t => t.result ? [t.result] : []));
      setDispatch(Object.fromEntries(targets
        .filter(t => t.articleIndex === progress?.articleIndex)
        .map(t => [t.platform, stamp(t)])));
    },
    progress: (d) => {
      setDispatch({});
      setProgressText(progressLabel(d));
    },
    platform: (d) => {
      setDispatch(prev => ({ ...prev, [d.platform]: stamp(d) }));
      const result = d.result;
      if (result) setResults(prev => [...prev, result]);
    },
    done: (d) => {
      setLoginWait('');
      setCancelling(false);
      // One result per (article, platform) pair — the old wording said just
      // 「N 成功」, which left the reader guessing what the number counted, and
      // 「成功」claimed more than the tool does: it fills editors, the publish
      // click is still the user's.
      setResults(d.results);
      const skipped = d.results.filter(r => r.skipped).length;
      const failed = d.results.filter(r => !r.success && !r.skipped).length;
      const review = d.results.filter(r => r.success && r.needsReview).length;
      const ready = d.results.length - failed - review - skipped;
      const summary = `${ready} 处已填入，${review} 处待确认，${failed} 处失败` + (skipped ? `，${skipped} 处未执行` : '');
      if (failed) message.error(summary);
      else if (review) message.warning(summary);
      else message.success(`${ready} 处已填入，请到各平台确认后点「发布」`);
    },
    cancelled: () => {
      message.info('填写已取消');
    },
    'login-check': (d) => setLoginChecking(d.status === 'start'),
    'login-status': (d) =>
      setLoginStatus((prev) => ({
        ...prev,
        [d.id]: { loggedIn: d.loggedIn, username: d.username || '', reason: d.reason, checkedAt: d.checkedAt },
      })),
    'login-wait': (d) =>
      setLoginWait((prev) => (d.status === 'waiting' ? d.platform : prev === d.platform ? '' : prev)),
    'app-error': (d) => {
      if (!d.message) return;
      lastAppError.current = { message: d.message, at: Date.now() };
      message.error(d.message);
    },
  });

  const canPublish = !loginChecking && !isPublishing && selected.size > 0 && selectedPlatforms.size > 0;
  const resultLabel = isPublishing ? '本次填写进度'
    : taskState === 'cancelled' ? '已取消，保留填写结果'
    : taskState === 'error' ? '任务中断，保留填写结果'
    : '上次填写结果';

  return (
    <div className="shell">
      <Masthead
        connected={connected}
        today={today}
        tab={tab}
        onTab={setTab}
        onShutdown={onShutdown}
      />

      <ProgressBanner
        visible={isPublishing}
        cancelling={cancelling}
        text={cancelling ? '正在取消填写，已完成的结果将保留…' : loginWait
          ? `正在等待「${loginWait}」登录：请到自动化浏览器完成登录，完成后会自动继续`
          : progressText}
        onCancel={onCancel}
      />
      {tab === 'publish' ? (
        <div role="tabpanel" id="panel-publish" aria-labelledby="tab-publish">
          <div className="workspace">
            <Manuscripts
              articles={allArticles}
              choices={choices}
              selection={selection}
              onChangeCover={changeCover}
              selected={selected}
              hasDir={!!settings.articleDir}
              scanError={scanError}
              skipped={scanSkipped}
              allSkipped={scanSkipped.length > 0 && scanValidCount === 0}
              listCleared={listCleared}
              articleDir={settings.articleDir || ''}
              disabled={isPublishing}
              loading={initializing}
              refreshing={refreshing}
              onToggle={toggleArticle}
              onSelectAll={selectAll}
              onDeselectAll={deselectAll}
              onClear={clearAll}
              onRefresh={onRefresh}
              onPickFiles={onPickFiles}
              onPickFolder={onPickFolder}
              onAddPath={onAddPath}
              onRemoveManual={removeManual}
              onOpenSettings={openSettings}
            />

            <Destinations
              platforms={platforms}
              selected={selectedPlatforms}
              loginStatus={loginStatus}
              dispatch={dispatch}
              loginChecking={loginChecking}
              disabled={isPublishing}
              hasArticles={allArticles.length > 0}
              onToggle={togglePlatform}
              onOpen={onOpenPlatform}
              onCheckLogin={onCheckLogin}
            />
          </div>

          <ConfigBadge config={projectConfig} platforms={platforms} />

          <ActionsBar
            canPublish={canPublish}
            isPublishing={isPublishing}
            loginChecking={loginChecking}
            articleCount={selected.size}
            bodyCoverCount={allArticles.filter((a) => selected.has(a.filePath) && !choices.has(a.filePath) && a.usesBodyCover).length}
            platformCount={selectedPlatforms.size}
            autoCover={cover.autoCover}
            removeCoverImg={cover.removeCoverImg}
            onPublish={onPublish}
            onCloseBrowser={onCloseBrowser}
            onAutoCover={(v) => setCoverPref({ autoCover: v })}
            onRemoveCoverImg={(v) => setCoverPref({ removeCoverImg: v })}
          />

          {!!results.length && (
            <details className="editor-results" open={results.some(r => !r.success || r.needsReview)}>
              <summary>{resultLabel} · {results.length} 处</summary>
              <div className="report-list">
                {results.map((r, i) => (
                  <div key={i}>
                    <strong>{r.skipped ? '未执行' : !r.success ? '失败' : r.needsReview ? '待确认' : '已填入'} · {r.platform} · {r.articleTitle}</strong>
                    <div>{r.message}</div>
                  </div>
                ))}
              </div>
            </details>
          )}

          <TheWire logs={logs} onClear={() => setLogs([])} />
        </div>
      ) : tab === 'history' ? (
        <div role="tabpanel" id="panel-history" aria-labelledby="tab-history">
          <History platforms={platforms} publishing={isPublishing} loginChecking={loginChecking} />
        </div>
      ) : (
        <div role="tabpanel" id="panel-settings" aria-labelledby="tab-settings">
          <Settings
            articleDir={articleDir}
            onChange={setArticleDir}
            onBrowse={() => setDirModalOpen(true)}
            onClear={onClearDir}
            chromePath={chromePath}
            onChromePathChange={setChromePath}
            onSave={onSaveSettings}
            saving={savingSettings}
            scanError={scanError}
            checkUpdates={checkUpdates}
            onCheckUpdatesChange={(v) => void onCheckUpdatesChange(v)}
            onCheckForUpdates={() => void onCheckForUpdates()}
            checkingForUpdates={checkingForUpdates}
            themeMode={themeMode}
            onThemeModeChange={(v) => void onThemeChange(v)}
          />
        </div>
      )}

      <DirBrowserModal
        open={dirModalOpen}
        initialPath={articleDir}
        onClose={() => setDirModalOpen(false)}
        onSelect={setArticleDir}
      />

      <Footer />
    </div>
  );
}

function Footer() {
  return (
    <footer className="footer">
      <hr className="perf" />
      <div className="footer__links">
        <a href="https://github.com/rockbenben/md-publisher" target="_blank" rel="noopener">GitHub</a>
        <a href="https://www.aishort.top/" target="_blank" rel="noopener">AiShort</a>
        <a href="https://tools.newzone.top/zh" target="_blank" rel="noopener">Tools</a>
        <a href="https://prompt.newzone.top/app/zh" target="_blank" rel="noopener">IMGPrompt</a>
      </div>
    </footer>
  );
}

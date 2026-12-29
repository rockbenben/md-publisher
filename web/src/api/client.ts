// Thin typed wrappers over the REST endpoints in src/gui.js — that file is the
// contract, not this one. The server answers some failures with a populated
// `error` field on a 2xx/4xx body (e.g. a scan that found nothing), so those
// wrappers deliberately skip jsonOrThrow and let the caller read `.error`.
import type {
  Article,
  BodyImage,
  BrowseDirResult,
  HistoryRow,
  ManuscriptReport,
  PublishSelection,
  Platform,
  ProjectConfig,
  Settings,
  SkippedFile,
} from './types';

async function jsonOrThrow<T>(res: Response): Promise<T> {
  if (!res.ok) {
    const data = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(data.error || `HTTP ${res.status}`);
  }
  return res.json() as Promise<T>;
}

async function postJson(url: string, body: unknown): Promise<Response> {
  const { token } = await jsonOrThrow<{ token: string }>(await fetch('/api/session'));
  return fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-MDPUB-Session': token },
    body: JSON.stringify(body),
  });
}

export const api = {
  async getPlatforms(): Promise<Platform[]> {
    return jsonOrThrow<Platform[]>(await fetch('/api/platforms'));
  },

  async getSettings(): Promise<Settings> {
    return jsonOrThrow<Settings>(await fetch('/api/settings'));
  },

  async saveSettings(patch: Partial<Settings>): Promise<Settings> {
    return jsonOrThrow<Settings>(await postJson('/api/settings', patch));
  },

  async getArticles(dir: string): Promise<{
    articles: Article[];
    dir: string;
    projectConfig?: ProjectConfig;
    skipped?: SkippedFile[];
    error?: string;
  }> {
    const res = await fetch(`/api/articles?dir=${encodeURIComponent(dir)}`);
    return res.json();
  },

  async parsePath(filePath: string): Promise<{ articles?: Article[]; skipped?: SkippedFile[]; error?: string }> {
    const res = await postJson('/api/articles/parse', { filePath });
    return res.json();
  },

  async uploadFiles(
    files: { name: string; content: string }[],
  ): Promise<{ articles?: Article[]; skipped?: SkippedFile[]; error?: string }> {
    const res = await postJson('/api/articles/upload', { files });
    return res.json();
  },

  async browseDir(path: string): Promise<BrowseDirResult> {
    const res = await fetch(`/api/browse-dir?path=${encodeURIComponent(path)}`);
    return res.json();
  },

  async bodyImages(filePath: string) {
    return jsonOrThrow<BodyImage[]>(await postJson('/api/covers/images', { filePath }));
  },

  async previewCover(filePath: string, bodySrc?: string) {
    const res = await postJson('/api/covers/preview', { filePath, bodySrc });
    if (!res.ok) throw new Error('无法预览本地封面');
    return res.blob();
  },

  async uploadCover(file: File) {
    const { token } = await jsonOrThrow<{ token: string }>(await fetch('/api/session'));
    return jsonOrThrow<{ id: string }>(await fetch('/api/covers/upload', {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream', 'X-MDPUB-Session': token },
      body: file,
    }));
  },

  async preflight(payload: PublishSelection) {
    return jsonOrThrow<ManuscriptReport[]>(await postJson('/api/preflight', payload));
  },

  async publish(payload: PublishSelection & {
    platforms: string[];
    category?: string[];
    tag?: string[];
    autoCover: boolean;
    allowDuplicates?: boolean;
  }) {
    return jsonOrThrow<{ status: string; duplicates?: string[] }>(await postJson('/api/publish', payload));
  },

  async history() {
    return jsonOrThrow<HistoryRow[]>(await fetch('/api/history'));
  },

  async retry(ids: number[], confirmNewDraft: boolean) {
    await jsonOrThrow(await postJson('/api/history/retry', { ids, confirmNewDraft }));
  },

  async clearHistory() {
    await jsonOrThrow(await postJson('/api/history/clear', {}));
  },

  async cancelPublish(taskId: string): Promise<void> {
    // Must check res.ok: the server answers 400 when nothing is running, and a
    // silent success here would tell the user a cancel is under way when none is.
    await jsonOrThrow(await postJson('/api/cancel-publish', { taskId }));
  },

  async closeBrowser(): Promise<Response> {
    return postJson('/api/close-browser', {});
  },

  async openPlatform(platform: string): Promise<void> {
    await jsonOrThrow(await postJson('/api/open-platform', { platform }));
  },

  async checkLogin(): Promise<Response> {
    return postJson('/api/check-login', {});
  },

  async shutdown(): Promise<void> {
    await jsonOrThrow(await postJson('/api/shutdown', {}));
  },

  /**
   * Ask the main process to check for a new release.
   *
   * The check itself — and the dialogs that go with it — live in the main
   * process: a web page can neither run the updater nor show a native
   * dialog. The preload exposes exactly this one call.
   *
   * The GUI server can also be opened in a plain browser (npm run gui), and
   * there is no main process there — say so instead of failing silently.
   */
  async checkForUpdates(): Promise<string> {
    const bridge = (window as unknown as {
      mdPublisher?: { checkForUpdates?: () => Promise<string> };
    }).mdPublisher;
    if (!bridge?.checkForUpdates) {
      throw new Error('检查更新只能在桌面应用里使用');
    }
    return bridge.checkForUpdates();
  },
};


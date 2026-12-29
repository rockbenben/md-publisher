// Type-only contract for the Node queue and the renderer's SSE client.
export type PlatformId = keyof typeof import('./platforms/index.js');

export interface PublishJob {
  filePath: string;
  platformIds: PlatformId[];
  article?: ReturnType<typeof import('./parser.js').parseArticleString>;
  title?: string;
  options: {
    category?: string[];
    tag?: string[];
    removeCoverImg?: boolean;
    autoCover?: boolean;
    coverOverride?: string;
  };
  previousDraftRef?: string | null;
  retryId?: number;
}

export interface BrowserConnectionError extends Error {
  code: 'BROWSER_CONNECTION';
  stage: 'endpoint' | 'attach' | 'profile' | 'launch' | 'new-page' | 'disconnect';
}

export interface PlatformResult {
  platform: string;
  success: boolean;
  needsReview?: boolean;
  draftRef?: string;
  message: string;
}

export interface EditorResult extends PlatformResult {
  articleTitle: string;
  skipped?: boolean;
}

/** Per-platform dispatch state shown on the destination cards + postmark. */
export type DispatchStatus = 'idle' | 'running' | 'done' | 'review' | 'error' | 'skipped';

export interface PublishProgress {
  articleIndex: number;
  articleCount: number;
  title: string;
}

export interface PublishTarget {
  articleIndex: number;
  articleTitle: string;
  platform: string;
  name: string;
  status: Exclude<DispatchStatus, 'idle'>;
  result?: EditorResult;
  at: number;
}

interface PublishEvents {
  progress: PublishProgress;
  platform: Omit<PublishTarget, 'at'>;
  cancelled: Record<string, never>;
  done: { results: EditorResult[] };
}

export type PublishEmitter = <K extends keyof PublishEvents>(event: K, data: PublishEvents[K]) => void;

export interface PublishSnapshot {
  taskId: string;
  state: 'running' | 'cancelling' | 'cancelled' | 'done' | 'error';
  progress: PublishProgress | null;
  targets: PublishTarget[];
}

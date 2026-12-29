import type { DispatchStatus } from '../../../src/publish';
export type { DispatchStatus, EditorResult, PublishProgress, PublishTarget, PublishSnapshot } from '../../../src/publish';

// Shared types mirroring the existing Express API contract (src/gui.js).

export interface Platform {
  id: string;
  name: string;
  icon: string;
  url: string;
}

export interface BodyImage { src: string; alt: string }
export interface CoverChoice {
  id: string;
  file?: File;
  source: '手动封面' | '正文选图' | '图片链接';
}

export interface Article {
  title: string;
  description: string;
  date: string;
  cover?: string;
  usesBodyCover: boolean;
  filePath: string;
  fileName: string;
  /** Path relative to the scanned article directory, for disambiguating duplicates. */
  relativePath?: string;
  manual?: boolean;
}

export interface SkippedFile {
  fileName: string;
  relativePath?: string;
  reason: string;
}

export interface ProjectConfig {
  platforms?: string[];
  category?: string[];
  tag?: string[];
}

export type ThemeMode = 'system' | 'light' | 'dark';

export interface Settings {
  articleDir?: string;
  defaultPlatforms?: string[];
  chromePath?: string;
  checkUpdates?: boolean;
  theme?: ThemeMode;
}

export interface LoginStatus {
  loggedIn: boolean | null;
  reason?: string;
  checkedAt?: number;
  username?: string;
}

export interface DirEntry {
  name: string;
  path: string;
}

export interface BrowseDirResult {
  entries: DirEntry[];
  current: string;
  parent?: string;
  error?: string;
}

export interface PublishSelection {
  filePaths: string[];
  coverOverrides: Record<string, string>;
  removeCoverImg: boolean;
}

export interface ManuscriptReport {
  title: string;
  filePath: string;
  local: number;
  remote: number;
  notes: string[];
}

export interface HistoryRow {
  id: number;
  at: number;
  filePath: string;
  title: string;
  platformId: string;
  status: 'filled' | 'review' | 'failed' | 'cancelled';
  message: string;
  retryable: boolean;
  draftRef: string | null;
}

export interface DispatchInfo {
  status: DispatchStatus;
  /** HH:MM stamped into the postmark when dispatch completes. */
  time?: string;
}

export interface LogEntry {
  id: number;
  time: string;
  text: string;
  level?: 'error';
}

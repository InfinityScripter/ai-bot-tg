import type { FeedItem } from "../types.js";

export enum TrialSourceKind {
  Reddit = "reddit",
  X = "x",
  Rss = "rss",
  Telegram = "telegram",
  Xda = "xda",
}

export interface TrialSource {
  id: string;
  kind: TrialSourceKind;
  url: string;
  purpose: string;
  handle?: string;
}

export interface TrialOptions {
  now: number;
  since: number;
  limit: number;
  timeoutMs: number;
  xThreads?: boolean;
}

export interface TrialItem extends FeedItem {
  externalUrls: string[];
}

export interface TrialRead {
  items: TrialItem[];
  readCount: number;
  hasMore: boolean;
}

export interface TrialResult extends TrialRead {
  source: TrialSource;
  elapsedMs: number;
  error?: string;
}

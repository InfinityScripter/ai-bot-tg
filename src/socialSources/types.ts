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
  readMentions?: () => Promise<RedditSnapshot>;
}

export interface TrialItem extends FeedItem {
  externalUrls: string[];
}

export interface RedditMention extends TrialItem {
  community: string;
  publishedAt: number;
}

export interface RedditSnapshot {
  mentions: RedditMention[];
  warnings: string[];
}

export interface TrialRead {
  warnings?: string[];
  items: TrialItem[];
  readCount: number;
  hasMore: boolean;
}

export interface TrialResult extends TrialRead {
  source: TrialSource;
  elapsedMs: number;
  error?: string;
}

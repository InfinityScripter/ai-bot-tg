import { CONFIG } from "../config.js";
import { DEFAULT_FEEDS } from "./defaultFeedUrls.js";

export { DEFAULT_FEEDS } from "./defaultFeedUrls.js";

/** Resolves the active feed list: RSS_FEEDS override, else the defaults. */
export function resolveFeeds(): string[] {
  if (CONFIG.RSS_FEEDS && CONFIG.RSS_FEEDS.trim()) {
    return CONFIG.RSS_FEEDS.split(",")
      .map((f) => f.trim())
      .filter(Boolean);
  }
  return DEFAULT_FEEDS;
}

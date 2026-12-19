import { canonicalizeStoryUrl } from "../utils.js";
import { extractTrialLinks } from "./extractTrialLinks.js";

import type { FeedItem } from "../types.js";

export function isSocialSourceUrl(url: string): boolean {
  try {
    return /(^|\.)(reddit\.com|x\.com|twitter\.com)$/.test(new URL(url).hostname);
  } catch {
    return false;
  }
}

/** Material links only: shared navigation, profiles and repository homes aren't a story. */
export function storyLinksOf(item: Pick<FeedItem, "url" | "snippet" | "externalUrls">): string[] {
  return [
    ...new Set(
      [item.url, ...(item.externalUrls ?? []), ...extractTrialLinks(item.snippet)]
        .filter((url) => {
          try {
            const { hostname, pathname } = new URL(url);
            const host = hostname.replace(/^www\./, "");
            if (
              ["t.co", "t.me"].includes(host) ||
              pathname === "/" ||
              /\.(png|jpe?g|gif|webp|svg|mp4|webm)$/i.test(pathname)
            )
              return false;
            if (/^\/(pricing|docs|documentation|about|login|signup)\/?$/i.test(pathname))
              return false;
            if (host === "reddit.com" && /^\/(u|user)\//.test(pathname)) return false;
            if (
              ["x.com", "twitter.com"].includes(host) &&
              !/^\/[^/]+\/status\/\d+\/?$/.test(pathname)
            )
              return false;
            if (host === "github.com" && pathname.split("/").filter(Boolean).length <= 2)
              return false;
            return true;
          } catch {
            return false;
          }
        })
        .map((url) => {
          const key = canonicalizeStoryUrl(url);
          const status = key.match(
            /^https?:\/\/(?:www\.)?(?:x|twitter)\.com\/[^/]+\/status\/(\d+)\/?(?:\?.*)?$/,
          );
          return status ? `https://x.com/i/status/${status[1]}` : key;
        }),
    ),
  ];
}

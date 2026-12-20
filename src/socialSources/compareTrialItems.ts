import { canonicalizeUrl } from "../utils.js";
import { isRedditMention, mentionPublisher } from "./storyLinks.js";

import type { TrialItem, TrialResult } from "./types.js";

function itemLinks(item: TrialItem): string[] {
  return [
    ...new Set(
      [item.url, ...item.externalUrls]
        .filter((url) => {
          if (isRedditMention(item) && mentionPublisher(url)) return false;
          try {
            const { hostname, pathname } = new URL(url);
            const host = hostname.replace(/^www\./, "");
            if (pathname === "/" || /\.(png|jpe?g|gif|webp|svg|mp4|webm)$/i.test(pathname))
              return false;
            if (host === "reddit.com" && /^\/(u|user)\//.test(pathname)) return false;
            if (
              ["x.com", "twitter.com", "github.com"].includes(host) &&
              /^\/[^/]+\/?$/.test(pathname)
            )
              return false;
            return true;
          } catch {
            return false;
          }
        })
        .map(canonicalizeUrl),
    ),
  ];
}

export function compareTrialItems(candidates: TrialResult[], baseline: TrialResult[]) {
  const known = new Map<string, Set<string>>();
  for (const { source, items } of baseline) {
    for (const item of items) {
      for (const url of itemLinks(item)) {
        const sources = known.get(url) ?? new Set<string>();
        sources.add(source.id);
        known.set(url, sources);
      }
    }
  }
  return candidates.flatMap(({ source, items }) =>
    items.map((item) => {
      const matchedUrls = itemLinks(item).filter((url) => known.has(url));
      return {
        sourceId: source.id,
        item,
        matchedUrls,
        overlap: [...new Set(matchedUrls.flatMap((url) => [...(known.get(url) ?? [])]))],
      };
    }),
  );
}

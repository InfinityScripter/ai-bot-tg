import { truncate } from "../utils.js";
import { authorThreads } from "./xThreads.js";
import { readTrialUrl } from "./readTrialUrl.js";
import { extractTrialLinks } from "./extractTrialLinks.js";
import { TrialXProfileSchema, TrialXTimelineSchema } from "../schemas/trialXSchema.js";

import type { TrialRead, TrialSource, TrialOptions } from "./types.js";

export async function fetchXTimeline(
  source: TrialSource,
  options: TrialOptions,
): Promise<TrialRead> {
  const { handle } = source;
  if (!handle || !/^[a-z0-9_]{1,15}$/i.test(handle)) throw new Error("Некорректный аккаунт X");
  const root = "https://api.fxtwitter.com/2/profile";
  const profile = TrialXProfileSchema.parse(
    JSON.parse(await readTrialUrl(`${root}/${handle}`, options.timeoutMs)),
  );
  if (profile.user.screen_name.toLowerCase() !== handle.toLowerCase() || profile.user.protected) {
    throw new Error("Профиль X не совпал с выбранным открытым аккаунтом");
  }
  const timeline = TrialXTimelineSchema.parse(
    JSON.parse(
      await readTrialUrl(
        `${root}/id:${profile.user.id}/statuses?count=${Math.min(100, options.limit)}`,
        options.timeoutMs,
      ),
    ),
  );
  const items = authorThreads(timeline.results, handle, options.xThreads).flatMap(
    ({ root: post, chain, prefix }) => {
      const externalUrls = [
        ...new Set(
          chain.flatMap((part) =>
            extractTrialLinks(
              part.text,
              (part.raw_text?.facets ?? [])
                .filter((facet) => facet.type === "url" && facet.replacement)
                .map((facet) => facet.replacement!),
            ),
          ),
        ),
      ];
      const text = prefix + chain.map((part) => part.text).join("\n");
      return [
        {
          dedupKey: `x:${post.id}`,
          url: `https://x.com/${handle}/status/${post.id}`,
          title: truncate(post.text.replace(/\s+/g, " "), 180),
          snippet:
            chain.length > 1 && text.length > 1500
              ? `${text.slice(0, 745)} […] ${text.slice(-750)}`
              : text,
          feedTitle: `X · @${handle}`,
          publishedAt: post.created_timestamp * 1000,
          imageUrl: null,
          imageUrls: [],
          externalUrls,
        },
      ];
    },
  );
  return { items, readCount: timeline.results.length, hasMore: Boolean(timeline.cursor?.bottom) };
}

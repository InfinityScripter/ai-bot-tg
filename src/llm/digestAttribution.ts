import { runtimeUpdate } from "../socialSources/runtimeUpdates.js";
import { feedItemFromCandidate } from "../store/feedItemFromCandidate.js";
import { isRedditMention, mentionPublisher } from "../socialSources/storyLinks.js";

import type { DigestPost } from "../schemas/digestPostSchema.js";
import type { FeedItem, Candidate, SourceLink } from "../types.js";

function discussionLinks(item: FeedItem): SourceLink[] {
  const links: SourceLink[] = [];
  const mention = [item, ...(item.relatedSources ?? [])].find(isRedditMention);
  const issue = mention?.externalUrls?.[0];
  const publisher = issue && mentionPublisher(issue);
  if (mention && issue && publisher && mention.feedTitle.endsWith(` · ${publisher}`)) {
    const slug =
      /^https:\/\/www\.reddit\.com\/r\/([a-z0-9_]{2,21})\/comments\/([a-z0-9]{3,15})\/$/i.exec(
        mention.url,
      );
    if (slug && mention.dedupKey === `t3_${slug[2]}`) {
      if (mention.url !== item.url) links.push({ label: `r/${slug[1]}`, url: mention.url });
      links.push({ label: publisher, url: issue });
    }
  }
  return links;
}

/** Resolve only selected, locally verified sources. Keep them in the preview
 * snapshot so recovery renders exactly the links that the owner reviewed. */
export function withDigestAttribution(post: DigestPost, candidates: Candidate[]): DigestPost {
  const selected = new Set(
    Object.values(post.sections)
      .flat()
      .map((entry) => entry.url),
  );
  const references: Record<string, SourceLink[]> = {};
  for (const candidate of candidates) {
    if (!selected.has(candidate.sourceUrl) || !candidate.dedupKey) continue;
    const item = feedItemFromCandidate(candidate);
    const links = discussionLinks(item);
    const runtime = runtimeUpdate(item);
    if (runtime) {
      for (const source of item.relatedSources ?? []) {
        const other = runtimeUpdate(source);
        if (other && other.key === runtime.key && other.label !== runtime.label) {
          links.push({ label: other.label, url: source.url });
          break;
        }
      }
    }
    if (links.length) references[item.url] = links;
  }
  return Object.keys(references).length ? { ...post, references } : post;
}

import { CandidateKind } from "../enums.js";
import { escapeHtml } from "../feeds/index.js";
import { candidateReleaseKey } from "../store/candidateQueries.js";

import type { LoadedExtraction } from "../bot/types.js";
import type { CandidateStore } from "../store/index.js";
import type { DigestPost } from "../schemas/digestPostSchema.js";
import type { FeedItem, Candidate, SourceLink } from "../types.js";

/** dedup_key prefix of blog stories, so they can be told from channel posts ("tg:"). */
export const BLOG_STORY_PREFIX = "blog:";
/** A release also carries the identity from its card: the source's title may not name the model. */
const BLOG_RELEASE_PREFIX = "blog-release:";
/** Above any views ÷ median: a release or a limit reset opens the issue. */
export const BLOG_POST_SCORE = 100;
/** A line of the daily summary ranks like a channel post that did twice its usual views. */
const SUMMARY_SCORE = 2;

const linksHtml = (links: SourceLink[]) =>
  links.map(({ url, label }) => `<a href="${escapeHtml(url)}">${escapeHtml(label)}</a>`).join("\n");

/** The release identity of a queued blog story; null for every other queued post. */
export function blogReleaseKey({ dedupKey }: Candidate): string | null {
  if (!dedupKey.startsWith(BLOG_RELEASE_PREFIX)) return null;
  const [, ...key] = dedupKey.slice(BLOG_RELEASE_PREFIX.length).split(":");
  return key.join(":");
}

/** The post is already live by now, so a failed hand-off is logged and never fails the publish. */
function addStory(
  store: CandidateStore,
  story: Pick<FeedItem, "url" | "title" | "snippet" | "feedTitle" | "imageUrl">,
  key: string,
  links: SourceLink[],
  score: number,
): void {
  try {
    store.channelQueue.add(
      {
        ...story,
        dedupKey: key,
        html: `${escapeHtml(story.snippet)}\n\n${linksHtml(links)}`,
        imageUrls: story.imageUrl ? [story.imageUrl] : [],
        publishedAt: Date.now(),
        kind: CandidateKind.Channel,
      },
      score,
    );
  } catch (err) {
    console.error(`[channel-digest] ${key} was not queued:`, err);
  }
}

/**
 * A post that just went live on the blog waits for the next channel issue.
 * Nothing is announced on its own: the channel carries digests only. The title
 * stays the source's one, because the launch key is read from it.
 */
export function queueBlogPost(
  store: CandidateStore,
  candidate: Candidate,
  { story }: LoadedExtraction,
  postId: string,
): void {
  if (!story) return;
  const release = candidate.kind === CandidateKind.Release ? candidateReleaseKey(candidate) : null;
  addStory(
    store,
    {
      url: candidate.sourceUrl,
      title: candidate.sourceTitle ?? story.title,
      snippet: `${story.title}\n\n${story.text}`,
      feedTitle: candidate.feedTitle ?? "",
      imageUrl: story.coverUrl,
    },
    release ? `${BLOG_RELEASE_PREFIX}${postId}:${release}` : `${BLOG_STORY_PREFIX}${postId}`,
    [{ url: story.linkFor(postId), label: "Читать на сайте" }, ...story.sourceLinks],
    BLOG_POST_SCORE,
  );
}

/** The main stories of the daily blog summary; its long reads and discussions stay on the site. */
export function queueDigestStories(
  store: CandidateStore,
  { sections, references }: DigestPost,
): void {
  for (const { url, headline, note } of [...sections.news, ...sections.hot]) {
    const { hostname } = new URL(url);
    addStory(
      store,
      {
        url,
        title: headline,
        snippet: [headline, note].filter(Boolean).join("\n\n"),
        feedTitle: hostname,
        imageUrl: null,
      },
      `${BLOG_STORY_PREFIX}${url}`,
      [{ url, label: hostname }, ...(references?.[url] ?? [])],
      SUMMARY_SCORE,
    );
  }
}

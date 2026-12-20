import type { z } from "zod";

import { X_ACCOUNT_IDS } from "./defaultSocialSources.js";
import { TrialXPostSchema, TrialXParentSchema } from "../schemas/trialXSchema.js";

import type { TrialOptions } from "./types.js";

type Post = z.infer<typeof TrialXPostSchema>;

function matches(url: string, handle: string, id: string) {
  const target = new URL(url);
  return (
    /^(www\.)?(x|twitter)\.com$/.test(target.hostname) &&
    target.protocol === "https:" &&
    !target.username &&
    !target.password &&
    !target.port &&
    target.pathname.toLowerCase() === `/${handle}/status/${id}`.toLowerCase()
  );
}

function authorPosts(raw: unknown[], handle: string, window?: Pick<TrialOptions, "now" | "since">) {
  const posts = new Map<string, Post>();
  let authorId: string | undefined = X_ACCOUNT_IDS.get(handle);
  let recognized = false;
  for (const candidate of raw) {
    const parsed = TrialXPostSchema.safeParse(candidate);
    if (!parsed.success) continue;
    const post = parsed.data;
    if (post.reposted_by) {
      recognized = true;
      continue;
    }
    if (
      (authorId && post.author.id !== authorId) ||
      post.author.screen_name.toLowerCase() !== handle ||
      !matches(post.url, handle, post.id)
    )
      continue;
    authorId ??= post.author.id;
    recognized = true;
    const at = post.created_timestamp * 1000;
    if (window && (at < window.since || at > window.now)) continue;
    if (!posts.has(post.id)) posts.set(post.id, post);
  }
  if (raw.length && !recognized)
    throw new Error("Не подтверждены формат или открытый автор сообщений X");
  return posts;
}

/** Replies outside the visible page cannot prove that a thread is complete. */
export function authorThreads(
  raw: unknown[],
  account: string,
  join?: boolean,
  window?: Pick<TrialOptions, "now" | "since">,
) {
  const handle = account.toLowerCase();
  const posts = authorPosts(raw, handle, window);
  const children = new Map<string, Post[]>();
  if (join) {
    for (const post of posts.values()) {
      const parent = TrialXParentSchema.safeParse(post.replying_to);
      if (
        !parent.success ||
        parent.data.screen_name.toLowerCase() !== handle ||
        !matches(parent.data.url, handle, parent.data.status)
      )
        continue;
      const previous = posts.get(parent.data.status);
      if (!previous || previous.created_timestamp > post.created_timestamp) continue;
      children.set(previous.id, [...(children.get(previous.id) ?? []), post]);
    }
  }
  return [...posts.values()]
    .filter((p) => !p.replying_to)
    .map((root) => {
      const chain = [root];
      let next = children.get(root.id);
      while (next?.length === 1 && !chain.includes(next[0]!)) {
        chain.push(next[0]!);
        next = children.get(next[0]!.id);
      }
      const prefix = next ? "[Тред неполный] " : chain.length > 1 ? "[Доступная часть треда] " : "";
      return { root, chain, prefix };
    });
}

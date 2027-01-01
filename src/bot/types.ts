import type { SourceLink } from "../types.js";
import type { PublishOutcome } from "../blog/types.js";
import type { MenuAction, ProviderName, CallbackKind } from "../enums.js";

/**
 * Shared types of the bot module. Pure declarations only — keyboards, renders
 * and handlers live in their own modules (mirrors health/types.ts).
 */

/** Extra wiring the entrypoint supplies (kept optional so callers/tests can omit it). */
export interface BotOptions {
  /** Next scheduled cron run, for /health. Defaults to "unknown". */
  nextRun?: () => Date | null;
}

/** One bot command: its slash name, the human title, and a one-line description. */
export interface CommandSpec {
  /** Slash command without the leading "/". */
  command: string;
  /** Short title for the inline button (omitted → no button, /help-only). */
  buttonTitle?: string;
  /** The MenuAction a button tap maps to (omitted → no button). */
  action?: MenuAction;
  /** One-line description for /help and the native Telegram command list. */
  description: string;
}

/** A button: a label and the callback data it carries. */
export interface ButtonSpec {
  text: string;
  data: string;
}

/** A decoded /model inline-button callback, or null when data isn't ours. */
export type ParsedCallback =
  | { kind: CallbackKind.Provider; provider: ProviderName }
  | { kind: CallbackKind.Model; provider: ProviderName; model: string }
  | { kind: CallbackKind.Reset }
  | { kind: CallbackKind.Back }
  | { kind: CallbackKind.MockOn }
  | { kind: CallbackKind.MockOff }
  | null;

/**
 * A loaded, ready-to-publish extraction for a candidate, discriminated by kind.
 * `title` is the label shown in the "✅ Опубликовано: …" confirmation; `publish`
 * runs the kind-appropriate POST (/api/post/new for news, /api/changelog/new for
 * release; for channel it is the Telegram channel post itself) and returns the
 * created id. `story` is what the next channel issue needs about the live post.
 */
export interface LoadedExtraction {
  title: string;
  /** `warning` reports a soft failure after the post itself was published. */
  publish: () => Promise<PublishOutcome & { warning?: string }>;
  /** Null when the publish itself was the channel post. */
  story: BlogStory | null;
}

/** Result of one claimed blog publish, reused by manual and automatic flows. */
export interface PublishedCandidate {
  extracted: LoadedExtraction;
  postId: string;
  warning?: string;
}

/** A blog post as the writer of a channel issue needs it. */
export interface BlogStory {
  title: string;
  text: string;
  coverUrl: string | null;
  sourceLinks: SourceLink[];
  linkFor: (publishedId: string) => string;
}

/**
 * The pieces needed to build a channel announcement for a published item
 * (backfill only). `linkFor(id)` turns the freshly-created id into a public URL
 * (the id/slug isn't known until publish resolves). `description` and `coverUrl`
 * are optional — the announcement renders without them.
 */
export interface CrossPostContent {
  title: string;
  description?: string | null;
  coverUrl?: string | null;
  sourceLinks?: SourceLink[];
  linkFor: (publishedId: string) => string;
}

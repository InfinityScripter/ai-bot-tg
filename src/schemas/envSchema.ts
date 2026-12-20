import { z } from "zod";

import { ProviderName, RelevanceMode } from "../enums.js";
import {
  DEFAULT_X_ACCOUNTS,
  DEFAULT_REDDIT_COMMUNITIES,
} from "../socialSources/defaultSocialSources.js";

/**
 * Zod schema for the environment entity. Parsed once at config load; a
 * missing/invalid var aborts the process with a readable error rather than
 * failing deep inside the bot loop. Kept in src/schemas/ (one schema file per
 * entity) so validation lives apart from the config loader in src/config.ts.
 *
 * The provider/mode fields validate against the domain enums (z.nativeEnum), so
 * the env contract and the rest of the code share one source of truth.
 */
export const EnvSchema = z
  .object({
    TELEGRAM_BOT_TOKEN: z.string().min(1, "TELEGRAM_BOT_TOKEN is required"),
    OWNER_TELEGRAM_ID: z.coerce
      .number()
      .int()
      .positive("OWNER_TELEGRAM_ID must be a positive integer"),
    /** Required only when REWRITE_PROVIDER=anthropic (the default). */
    ANTHROPIC_API_KEY: z.string().optional(),
    BLOG_API_URL: z.string().url("BLOG_API_URL must be a URL"),
    /**
     * Public site (frontend) base URL, used to build the "Читать" link when
     * cross-posting a published post/release to the Telegram channel. OPTIONAL:
     * defaults to the well-known prod site so an existing deploy keeps working;
     * override for staging/local. Distinct from BLOG_API_URL (the backend API).
     */
    BLOG_PUBLIC_URL: z
      .string()
      .url("BLOG_PUBLIC_URL must be a URL")
      .default("https://aifirst.us.com"),
    /**
     * Target channel/chat for auto cross-posting a post on publish (a @username
     * or a numeric -100… id). OPTIONAL: when unset, cross-posting is DISABLED and
     * the bot publishes to the blog exactly as before — so deploying this code
     * without the var added never changes behavior. The bot must be an admin of
     * the channel with post permission for the send to succeed.
     */
    TELEGRAM_CHANNEL_ID: z.string().min(1).optional(),
    BOT_API_TOKEN: z.string().min(8, "BOT_API_TOKEN must be a long shared secret"),
    /** Port for the localhost-only admin control server. */
    CONTROL_PORT: z.coerce.number().int().positive().default(8455),
    /**
     * Shared secret for the backend→bot control API. OPTIONAL: when unset, the
     * control server is NOT started and the bot runs/publishes normally — so
     * deploying this code without the var added cannot crash the pipeline. Min 16
     * chars when present. Separate from BOT_API_TOKEN (which is bot→blog).
     */
    BOT_CONTROL_TOKEN: z.string().min(16, "BOT_CONTROL_TOKEN must be >= 16 chars").optional(),
    SQLITE_PATH: z.string().default("./data/candidates.db"),
    CRON_SCHEDULE: z.string().default("0 9 * * *"),
    CRON_TZ: z.string().default("Europe/Moscow"),
    /**
     * Artificial Analysis API key for the changelog catalog import. OPTIONAL:
     * unset = the import publishes nothing and reports why, so deploying this
     * code without the var added changes no behavior. A free key covers it —
     * the import reads only creator, model name, release date and price.
     */
    AA_API_KEY: z.string().optional(),
    /**
     * Cron expression for the catalog import, in CRON_TZ. OPTIONAL: unset = the
     * import is NOT scheduled and only runs on demand via `npm run
     * import:catalog`. Kept separate from CRON_SCHEDULE because the two jobs
     * differ in kind — the collection run costs LLM calls, this one is a cheap
     * catalog sweep and can run later in the day, after vendors have shipped.
     */
    CATALOG_CRON_SCHEDULE: z.string().min(1).optional(),
    /**
     * How many days back the catalog import looks. A model is often added to the
     * catalog days after the release date it is filed under, so a narrow window
     * silently loses it: the sweep that could see it looks at the wrong dates,
     * and by the time it appears the window has moved past. A week of overlap
     * costs only repeated POSTs that the backend answers with 409 on a slug it
     * already has — so the window errs wide on purpose.
     */
    CATALOG_IMPORT_DAYS: z.coerce.number().int().positive().default(7),
    /**
     * Cron expression (in CRON_TZ) for the release watch: a feed sweep between
     * daily runs that publishes a confirmed new-model release at once instead of
     * waiting for the next CRON_SCHEDULE. OPTIONAL: unset = no watch job. The
     * sweep itself is free (RSS fetches); the model is asked only about fresh
     * items that hit the release markers, once per item, so a frequent schedule
     * does not multiply LLM spend.
     */
    RELEASE_WATCH_CRON: z.string().min(1).optional(),
    /** Offset the five-minute sweep: release and channel jobs share a slot at :00, :15 and :30. */
    WHENRESET_WATCH_CRON: z.string().default("3-59/5 * * * *"),
    WHENRESET_TIMEOUT_MS: z.coerce.number().int().positive().default(15_000),
    /**
     * Cron expression (in CRON_TZ) for the channel sweep: read the source
     * Telegram channels and queue fresh posts for the digest (the sweep
     * publishes nothing). The expression is also the time window (prod:
     * "15 8-22 * * *"). Must not coincide with RELEASE_WATCH_CRON ticks: a
     * busy slot skips, so the hour would be lost. OPTIONAL: unset = no sweep.
     */
    CHANNEL_WATCH_CRON: z.string().min(1).optional(),
    /**
     * Cron expression (in CRON_TZ) for the channel digest issue: the queue goes
     * out as one rich article (prod: "0 11,19 * * *"; before 15:00 it is the
     * morning issue, after it the evening one). Runs outside the shared watch
     * slot. OPTIONAL: unset = no issue; posts only queue and age out after 24 h.
     */
    CHANNEL_DIGEST_CRON: z.string().min(1).optional(),
    /**
     * Numeric ids (-100…) of the group chats where the bots answer people who
     * mention them or reply to them, comma-separated: the channel's discussion
     * group first, then any other group. One id is still valid, so an existing
     * .env keeps working. OPTIONAL: unset = the responder is off and every
     * update keeps going through the owner lock exactly as before.
     */
    CHAT_REPLY_CHAT_ID: z.preprocess(
      (v) =>
        typeof v === "string"
          ? v
              .split(",")
              .map((id) => id.trim())
              .filter(Boolean)
              // A repeated id would count one group twice in /memory.
              .filter((id, i, all) => all.indexOf(id) === i)
          : (v ?? []),
      z.array(
        z.coerce
          .number()
          .int()
          .safe()
          .refine((id) => id !== 0),
      ),
    ),
    /**
     * Max replies per rolling hour through the PAID fallback provider; over it a
     * reply Codex could not give is skipped. Codex replies are not capped: they
     * run on the owner's subscription, and an exhausted quota just makes Codex
     * fail — which is exactly when this cap starts to matter.
     */
    CHAT_REPLY_FALLBACK_PER_HOUR: z.coerce.number().int().positive().default(20),
    /**
     * Codex CLI used for group replies (runs on the owner's ChatGPT subscription,
     * not on API credits). May point to a wrapper script that runs codex as a
     * separate OS user with no access to the bot's files.
     */
    CHAT_REPLY_CODEX_BIN: z.string().min(1).default("codex"),
    CHAT_REPLY_MODEL: z.string().min(1).default("gpt-6-luna"),
    /** Wall-clock cap for one codex run; a probe answered in 5–13 s. */
    CHAT_REPLY_TIMEOUT_MS: z.coerce.number().int().positive().default(90_000),
    /** Optional CSV override of the default feed list. */
    RSS_FEEDS: z.string().optional(),
    /** Public social sources supplement RSS; an empty CSV disables the platform. */
    X_SOURCE_ACCOUNTS: z
      .string()
      .default(DEFAULT_X_ACCOUNTS.join(","))
      .refine(
        (csv) =>
          !csv.trim() ||
          csv.split(",").every((handle) => /^@?[a-z0-9_]{1,15}$/i.test(handle.trim())),
        "X_SOURCE_ACCOUNTS must contain comma-separated account handles",
      ),
    REDDIT_SOURCE_COMMUNITIES: z
      .string()
      .default(DEFAULT_REDDIT_COMMUNITIES.join(","))
      .refine(
        (csv) =>
          !csv.trim() || csv.split(",").every((handle) => /^[a-z0-9_]{2,21}$/i.test(handle.trim())),
        "REDDIT_SOURCE_COMMUNITIES must contain comma-separated community names",
      ),
    /**
     * Optional CSV override of the Telegram source channels (see
     * src/feeds/defaultChannels.ts). "@" optional; a leading "!" marks a
     * priority channel. Replaces the whole default list when set.
     */
    TG_SOURCE_CHANNELS: z.string().optional(),
    /**
     * Which backend rewrites a feed item into a post:
     *   'anthropic' — Claude (needs ANTHROPIC_API_KEY, paid)
     *   'gemini'    — Google Gemini (needs GEMINI_API_KEY; free tier is geo/quota limited)
     *   'glm'       — Zhipu Z.ai GLM (needs GLM_API_KEY; GLM-4.7-Flash is free)
     *   'deepseek'  — DeepSeek (needs DEEPSEEK_API_KEY; V4 Flash is very cheap)
     *   'openrouter'— OpenRouter (needs OPENROUTER_API_KEY; one key, many models)
     *   'mock'      — no LLM, build the post from the feed item directly
     * REWRITE_MOCK=1 still forces 'mock' regardless of this, for back-compat.
     * gemini/glm/deepseek/openrouter all use the same OpenAI-compatible code path.
     */
    REWRITE_PROVIDER: z.nativeEnum(ProviderName).default(ProviderName.Anthropic),
    /** Claude model for the rewrite. Haiku is plenty for this task. */
    REWRITE_MODEL: z.string().default("claude-haiku-4-5"),
    /**
     * Sampling temperature for the rewrite. 0–1 so ONE value is valid for both
     * Anthropic (0–1) and the OpenAI-compatible providers (0–2). Default 0.6 —
     * enough variation for an "original" rewrite without drifting off-source.
     */
    REWRITE_TEMPERATURE: z.coerce.number().min(0).max(1).default(0.6),
    /** Max output tokens for the rewrite. 4096 fits a full structured post. */
    REWRITE_MAX_TOKENS: z.coerce.number().int().positive().default(4096),
    /**
     * Hard per-call wall-clock timeout (ms) for EVERY LLM request — rewrite,
     * relevance classify, digest, release extraction. Without it the Anthropic
     * SDK / fetch would wait out their ~10-min default on a stalled or degraded
     * upstream, and since collection classifies items serially, one hung call
     * makes /fetch look frozen. 30s is generous for a single completion; a
     * relevance classify that hits it fails open (keep), so the cap never
     * swallows the queue.
     */
    LLM_TIMEOUT_MS: z.coerce.number().int().positive().default(30_000),
    /**
     * Max automatic retries per LLM call. The Anthropic SDK defaults to 2, which
     * multiplies the stall on retriable errors (429/5xx/connection). Capped at 1
     * so a degraded provider can't turn one collection run into many minutes of
     * back-off. Set 0 to disable retries entirely.
     */
    LLM_MAX_RETRIES: z.coerce.number().int().min(0).default(1),
    /** Google AI Studio API key — required when REWRITE_PROVIDER=gemini. */
    GEMINI_API_KEY: z.string().optional(),
    /** Gemini model. 2.0-flash is retired; 2.5-flash is the current free-tier floor. */
    GEMINI_MODEL: z.string().default("gemini-2.5-flash"),
    /** Z.ai (Zhipu) API key — required when REWRITE_PROVIDER=glm. */
    GLM_API_KEY: z.string().optional(),
    /** GLM model. The Flash variant is free for all Z.ai accounts. */
    GLM_MODEL: z.string().default("glm-4.7-flash"),
    /** DeepSeek API key — required when REWRITE_PROVIDER=deepseek. */
    DEEPSEEK_API_KEY: z.string().optional(),
    /** DeepSeek model. V4 Flash is the cheap frontier-class option. */
    DEEPSEEK_MODEL: z.string().default("deepseek-v4-flash"),
    /** OpenRouter API key — required when REWRITE_PROVIDER=openrouter. One key
     * proxies many upstream models, sidestepping per-provider geo blocks. */
    OPENROUTER_API_KEY: z.string().optional(),
    /** OpenRouter model (namespaced). deepseek-chat: cheap, clean rewrite output,
     * fits the $5 free-tier credit. (GLM-flash there is a reasoning model →
     * empty content; qwen :free is 429-prone — both avoided as the default.) */
    OPENROUTER_MODEL: z.string().default("deepseek/deepseek-chat"),
    /**
     * The owner's avatar (src/avatar/): a second Telegram bot in this same
     * process. It speaks in every group the OWNER added it to. Empty = the
     * avatar is off. Its own SQLite file (groups, profile, blog index), apart
     * from the news ledger.
     */
    AVATAR_BOT_TOKEN: z.string().default(""),
    AVATAR_SQLITE_PATH: z.string().min(1).default("./data/avatar.db"),
    /** Silence in a group before the avatar considers chiming in unasked. */
    AVATAR_QUIET_MS: z.coerce.number().int().positive().default(90_000),
    /** Min gap between unasked turns in one chat; also how long the owner counts as present. */
    AVATAR_COOLDOWN_MS: z.coerce.number().int().positive().default(600_000),
    /**
     * Max answered turns per group per UTC day; unasked turns get at most half,
     * so a chatty group cannot use up the answers to direct mentions.
     */
    AVATAR_DAILY_CALLS: z.coerce.number().int().positive().default(60),
    /** Legacy capacity; the dialogue now allows one message per side, including the opener. */
    AVATAR_DEBATE_TURNS: z.coerce.number().int().positive().max(10).default(1),
    /** Pause before the other side's one reply. */
    AVATAR_DEBATE_PAUSE_MS: z.coerce.number().int().nonnegative().default(20_000),
    /**
     * hemmingway-27b key for the final humanizer pass over published text (post
     * body, digest intro and notes). OPTIONAL: unset or empty = the pass is
     * skipped and text publishes exactly as the rewrite model wrote it.
     */
    HEMMINGWAY_API_KEY: z.string().optional(),
    /** Max candidates surfaced per run, to cap Claude spend on a noisy day. */
    MAX_PER_RUN: z.coerce.number().int().positive().default(15),
    /**
     * Daily digest post mode. 'on' → collected news candidates are queued and
     * published as ONE daily digest post (sections Hot / Новости / Материалы /
     * Кейсы) instead of one post per item; releases keep their changelog path.
     * OPTIONAL, default 'off' — deploying this code without the var added
     * changes no behavior (repo convention). The blog-admin autoPublishNews
     * master switch still decides auto-publish vs an owner preview card.
     */
    DIGEST_X_THREADS: z.enum(["on", "off"]).default("off"),
    DIGEST_EDITORIAL: z.enum(["on", "off"]).default("off"),
    DIGEST_ARTICLE_HOSTS: z.string().default(""),
    DIGEST_POSTS: z.enum(["on", "off"]).default("off"),
    /** Max queued items included in one daily digest (newest first). */
    DIGEST_MAX_ITEMS: z.coerce.number().int().positive().default(16),
    /** Fewer queued items than this → no digest today; items stay queued. */
    DIGEST_MIN_ITEMS: z.coerce.number().int().positive().default(3),
    /**
     * Optional CSV keyword filters applied to title+snippet (case-insensitive)
     * before items enter the review queue. INCLUDE: if set, keep only items
     * matching at least one keyword. EXCLUDE: drop items matching any keyword.
     * Both cut noise with zero LLM cost.
     */
    FILTER_INCLUDE: z.string().optional(),
    FILTER_EXCLUDE: z.string().optional(),
    /**
     * Topic relevance filter (AI/tech). Two-stage: a free keyword fast-path, then
     * a single cheap LLM classify for ambiguous items. Modes:
     *   'off'    — no filtering (legacy behavior).
     *   'shadow' — run + LOG every decision, but DON'T drop (calibration window).
     *   'on'     — actually drop off-topic items.
     * Default 'on' — the shadow calibration window is over; off-topic items
     * (fashion/celebrity/sport) reaching the live "AI blog" feed are the single
     * biggest credibility leak, and Stage B fails open so the queue can't empty.
     */
    RELEVANCE_MODE: z.nativeEnum(RelevanceMode).default(RelevanceMode.On),
    /** Keep an item when its LLM relevance score is >= this (0–4). Default 2. */
    RELEVANCE_THRESHOLD: z.coerce.number().int().min(0).max(4).default(2),
    /** Optional model for the classify call; default = the active rewrite model. */
    RELEVANCE_MODEL: z.string().optional(),
    /**
     * Mirror each relevance decision into the backend audit log
     * (/dashboard/admin/audit-logs). Default ON. Lets the owner silence audit
     * emission without disabling the filter itself — emission is fire-and-forget
     * and fail-silent, so this only controls noise, never the pipeline.
     */
    RELEVANCE_AUDIT: z
      .enum(["0", "1", "true", "false"])
      .default("1")
      .transform((v) => v === "1" || v === "true"),
    /**
     * When '1'/'true', skip the Claude call and build the post from the feed item
     * directly. Lets the full pipeline (collect → approve → publish) be tested
     * without API credits. NOT for production — output isn't a real rewrite.
     */
    REWRITE_MOCK: z
      .enum(["0", "1", "true", "false"])
      .default("0")
      .transform((v) => v === "1" || v === "true"),
  })
  .superRefine((cfg, ctx) => {
    // Fail fast at boot if the chosen provider is missing its key, rather than
    // crashing deep in the rewrite during a run. REWRITE_MOCK overrides the
    // provider, so skip the check then.
    if (cfg.REWRITE_MOCK || cfg.REWRITE_PROVIDER === ProviderName.Mock) return;
    // provider → the env key it requires.
    const REQUIRED_KEY = {
      [ProviderName.Anthropic]: "ANTHROPIC_API_KEY",
      [ProviderName.Gemini]: "GEMINI_API_KEY",
      [ProviderName.Glm]: "GLM_API_KEY",
      [ProviderName.DeepSeek]: "DEEPSEEK_API_KEY",
      [ProviderName.OpenRouter]: "OPENROUTER_API_KEY",
    } as const;
    const keyName = REQUIRED_KEY[cfg.REWRITE_PROVIDER as keyof typeof REQUIRED_KEY];
    if (keyName && !cfg[keyName]) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: [keyName],
        message: `${keyName} is required when REWRITE_PROVIDER=${cfg.REWRITE_PROVIDER}`,
      });
    }
  });

/** The parsed, validated environment config. */
export type Env = z.infer<typeof EnvSchema>;

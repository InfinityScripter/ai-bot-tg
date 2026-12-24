# Схема работы бота

Справочник вынесен из `CLAUDE.md`. Прочитай его перед изменением перечисленных потоков.

### Pipeline (the one flow everything serves)

```
cron / npm run fetch ─► feeds ─► keyword filter (FILTER_*) ─► relevance filter
  ─► dedup (SQLite) ─► kind: release markers + LLM confirm (detectRelease.ts)
  ─► per candidate, read auto-publish flags (once/run, fail-closed):
     ├─ switch ON  ─► rewrite/extract ─► humanizer ─► quality gate ─► publish
     │                                                    └─ gate fails ─┐
     └─ switch OFF ───────────────────────────────────────────────────► divert to manual
        divert = clear auto_publish + RAW card in owner DM ─► 🔄 rewrite ─► ✅ publish
  publish:  news → POST {BLOG_API_URL}/api/post/new
            release → post as news, then POST /api/changelog/new (card soft-fails)
  ─► optional cross-post to TELEGRAM_CHANNEL_ID (soft-fail: never breaks publish)

manual URL-or-text ─► always the RAW → 🔄 → ✅ manual flow (never auto)

RELEASE_WATCH_CRON ─► fresh unseen marker hits ─► LLM confirm ─► release path above
  (non-releases stay unseen for the daily run; rejections cached in memory)

CHANNEL_WATCH_CRON ─► t.me/s pages ─► fresh originals ─► relevance ─► queue kind=channel digest_queued + refresh view scores (prod `15 8-22 * * *`: offset from RELEASE_WATCH_CRON)
CHANNEL_DIGEST_CRON ─► pick ≤7 ─► item writer per post ─► one rich article (sendRichMessage) ─► autoPublishChannels? channel : owner ✅/❌ (prod `0 11,19 * * *`)

group reply ─► CHAT_REPLY_CHAT_ID groups only (comma-separated list): @mention / reply to the bot (+ the channel post it
  replies to), or a new channel post (its automatic forward) ─► ≤3 queued
  ─► Codex CLI on the owner's subscription, every tool disabled, token-free env, uncapped
  ─► fallback: active rewrite provider, ≤ CHAT_REPLY_FALLBACK_PER_HOUR ─► both fail = silence (src/chatReply/;
  its middleware runs BEFORE the owner lock and swallows every group update)

avatar ─► a SECOND bot (AVATAR_BOT_TOKEN; empty = off) in this same process, started by
  src/avatar/startAvatarSide.ts: every group the owner added it to (a stranger's invite =
  leave; a promotion is never an invite): RAM history; @mention / reply = answer now, else
  one unasked turn after AVATAR_QUIET_MS silence ─► gate (daily cap, unasked ≤ half,
  cooldown, owner present) ─► the responder's Codex-first generateReply, voice from
  /profile + blog FTS5 index. /profile, /reindex, /avatar live in ITS DM (owner lock there).
  Both bots share one owner lock, src/bot/isOwnerDm.ts: the owner AND the private chat —
  owner text in a group must never reach the news bot's manual ingest

debate ─► Hope (skeptic) vs avatar (practitioner), in-process: Telegram hides other bots'
  messages unless BotFather's "Bot to Bot Communication Mode" is on (keep it OFF on both
  bots: the engine is the only loop guard). Opened by Hope's new-post comment or any ordinary avatar reply
  ─► src/debate/createDebates.ts alternates the two Speakers, AVATAR_DEBATE_TURNS per side,
  one per chat, AVATAR_COOLDOWN_MS between debates ─► codexReply only (no paid fallback);
  avatar turns count against AVATAR_DAILY_CALLS

every channel post (retell, news/release/digest announcement) ─► branded PNG cover
  (src/blog/renderCover.ts) + dress (rubric, "why" line, cover text; fail-soft:
  no dress = plain post, no cover = the old photos)
```


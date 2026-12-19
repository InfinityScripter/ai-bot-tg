import { CONFIG } from "../config.js";
import { DEFAULT_CHANNELS } from "./defaultChannelList.js";

export { DEFAULT_CHANNELS } from "./defaultChannelList.js";

/** A public Telegram channel the bot retells from. */
export interface SourceChannel {
  /** Username without "@", as in https://t.me/s/<name>. */
  name: string;
  /** Priority channels are considered before all others (owner's choice). */
  priority: boolean;
}

/** Parses TG_SOURCE_CHANNELS: CSV of names, "@" optional, a leading "!" marks priority. */
export function parseChannelList(csv: string): SourceChannel[] {
  return csv
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => {
      const priority = entry.startsWith("!");
      return { name: entry.replace(/^!/, "").replace(/^@/, "").trim(), priority };
    })
    .filter((c) => c.name.length > 0);
}

/** The env override replaces the whole list; unset → DEFAULT_CHANNELS. */
export function resolveChannels(): SourceChannel[] {
  return CONFIG.TG_SOURCE_CHANNELS ? parseChannelList(CONFIG.TG_SOURCE_CHANNELS) : DEFAULT_CHANNELS;
}

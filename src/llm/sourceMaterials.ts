import type { StorySource } from "../types.js";

/** Bound model context, retaining full provenance separately in SQLite. */
export function additionalSourceContext(sources: StorySource[] | undefined, textLimit: number) {
  return (sources ?? []).slice(0, 8).map((source) => ({
    url: source.url,
    title: source.title,
    sourceName: source.feedTitle,
    snippet: source.snippet.slice(0, textLimit),
  }));
}

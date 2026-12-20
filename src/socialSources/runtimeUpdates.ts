import type { FeedItem } from "../types.js";

/** Match two runtime guides only when both the official post and the linked
 * guide identify the same version and size. Benchmarks and variants stay separate. */
export function runtimeUpdate(
  item: Pick<FeedItem, "dedupKey" | "title" | "snippet" | "externalUrls" | "url">,
) {
  const author = /^https:\/\/x\.com\/(ollama|vllm_project)\/status\/(\d+)$/i.exec(item.url);
  if (!author || item.dedupKey !== `x:${author[2]}`) return undefined;
  const ollama = author[1]!.toLowerCase() === "ollama";
  const label = ollama ? "Ollama" : "vLLM";
  const name = ollama
    ? /^ollama run ([a-z0-9._-]+)(?:\s|$)/i.exec(item.title)?.[1]
    : /^(?:🎉\s*)?day[ -]0 support for ([a-z0-9._ -]+) on @vllm_project\b/i.exec(item.title)?.[1];
  if (!name || !/\d+\.\d+/.test(name)) return undefined;
  const sizes = new Set([...item.snippet.matchAll(/\b(\d+(?:\.\d+)?)\s*B\b/gi)].map((m) => m[1]));
  if (sizes.size !== 1) return undefined;
  const model = name.toLowerCase().replace(/[\s_]+/g, "-");
  const key = `${model}-${[...sizes][0]}b`;
  const confirmed = item.externalUrls?.some((link) => {
    const slug = ollama
      ? /^https:\/\/ollama\.com\/library\/([\w.-]+)\/?$/.exec(link)?.[1]
      : /^https:\/\/recipes\.vllm\.ai\/[\w-]+\/([\w.-]+)\/?$/.exec(link)?.[1];
    return slug?.toLowerCase() === (ollama ? model : key);
  });
  return confirmed ? { key, label } : undefined;
}

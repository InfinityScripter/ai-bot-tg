import { stripHtml } from "../utils.js";
import { decodeEntityRefs } from "../feeds/ingestArticle.js";
import { isExternalSourceUrl, sourceLinksFromHtml } from "../sourceLinks.js";

export function extractTrialLinks(text: string, linked: string[] = []): string[] {
  const hrefs = sourceLinksFromHtml(text).map(({ url }) => url);
  const urls = (decodeEntityRefs(stripHtml(text)).match(/https?:\/\/[^\s<>"'\]]+/g) ?? []).map(
    (raw) => {
      let url = raw.replace(/[.,;!]+$/, "");
      while (
        url.endsWith(")") &&
        (url.match(/\)/g)?.length ?? 0) > (url.match(/\(/g)?.length ?? 0)
      ) {
        url = url.slice(0, -1);
      }
      return url;
    },
  );
  return [...new Set([...linked, ...hrefs, ...urls])].filter(isExternalSourceUrl);
}

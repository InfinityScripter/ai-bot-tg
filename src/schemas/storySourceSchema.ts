import { z } from "zod";

export const StorySourceSchema = z.object({
  dedupKey: z.string(),
  url: z.string(),
  title: z.string(),
  feedTitle: z.string(),
  snippet: z.string(),
  externalUrls: z.array(z.string()),
});
export const StorySourcesSchema = z.array(StorySourceSchema);
export const StoryUrlsSchema = z.array(z.string());
export type StorySource = z.infer<typeof StorySourceSchema>;

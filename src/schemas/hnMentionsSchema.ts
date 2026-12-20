import { z } from "zod";

export const HnStoriesSchema = z.object({ hits: z.array(z.unknown()).max(100) });
export const HnStorySchema = z.object({
  objectID: z.string().regex(/^\d+$/),
  title: z.string().trim().min(1),
  url: z.string().url(),
  created_at_i: z.number().int().positive(),
});

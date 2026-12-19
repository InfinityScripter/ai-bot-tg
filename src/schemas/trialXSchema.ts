import { z } from "zod";

export const TrialXProfileSchema = z.object({
  code: z.literal(200),
  user: z.object({
    id: z.string().regex(/^\d+$/),
    screen_name: z.string().min(1),
    protected: z.boolean().optional(),
  }),
});

export const TrialXTimelineSchema = z.object({
  code: z.literal(200),
  results: z.array(z.unknown()),
  cursor: z.object({ bottom: z.string().nullable().optional() }).optional(),
});

export const TrialXPostSchema = z.object({
  type: z.literal("status"),
  id: z.string().regex(/^\d+$/),
  url: z.string().url(),
  text: z.string().trim().min(1),
  created_timestamp: z.number().finite().positive(),
  author: z.object({ screen_name: z.string() }),
  replying_to: z.unknown().optional(),
  reposted_by: z.unknown().optional(),
  raw_text: z
    .object({
      facets: z.array(z.object({ type: z.string(), replacement: z.string().optional() })),
    })
    .optional(),
});

export const TrialXParentSchema = z.object({
  screen_name: z.string(),
  status: z.string().regex(/^\d+$/),
  url: z.string().url(),
});

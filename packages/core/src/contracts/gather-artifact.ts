import { z } from 'zod';
import { BboxSchema, ScreenshotRefSchema } from './common';

/** One "node of interest" captured once by the renderer for detectors to read. */
export const NodeInfoSchema = z.object({
  selector: z.string(),
  box: BboxSchema,
  computed: z.record(z.string(), z.string()),
});
export type NodeInfo = z.infer<typeof NodeInfoSchema>;

/**
 * Everything the renderer captures in a single pass (Lighthouse-style "artifacts").
 * The live Playwright Page is passed to detectors out-of-band — this object stays
 * serializable so it can be cached / dumped for debugging.
 */
export const GatherArtifactSchema = z.object({
  target: z.object({
    kind: z.enum(['url', 'file']),
    value: z.string(),
    finalUrl: z.string(),
  }),
  viewport: z.object({
    width: z.number(),
    height: z.number(),
    dpr: z.number(),
  }),
  screenshots: z.object({
    fullPage: ScreenshotRefSchema,
    tiles: z.array(ScreenshotRefSchema).optional(),
  }),
  dom: z.object({
    html: z.string(),
    nodes: z.record(z.string(), NodeInfoSchema),
  }),
  engineVersion: z.string(),
});
export type GatherArtifact = z.infer<typeof GatherArtifactSchema>;

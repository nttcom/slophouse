import { z } from 'zod';

/** A rectangle in CSS pixels within the rendered page. */
export const BboxSchema = z.object({
  x: z.number(),
  y: z.number(),
  w: z.number(),
  h: z.number(),
});
export type Bbox = z.infer<typeof BboxSchema>;

/** A reference to a screenshot — either inlined (dataUri) or on disk (path). */
export const ScreenshotRefSchema = z.object({
  dataUri: z.string().optional(),
  path: z.string().optional(),
  w: z.number(),
  h: z.number(),
});
export type ScreenshotRef = z.infer<typeof ScreenshotRefSchema>;

/** A location back in the original HTML source. */
export const SourceLocationSchema = z.object({
  line: z.number(),
  column: z.number(),
  snippet: z.string(),
});
export type SourceLocation = z.infer<typeof SourceLocationSchema>;

import { z } from 'zod';
import { BboxSchema, ScreenshotRefSchema, SourceLocationSchema } from './common';
import { FEATURE_CATEGORIES } from '../model/features';

export const MethodSchema = z.enum(['A', 'B']);
export type Method = z.infer<typeof MethodSchema>;

/** AI特異的(AI出力に特異)か、人間製にも広く分布するか。 */
export const SpecificitySchema = z.enum(['ai-specific', 'also-human']);
export type Specificity = z.infer<typeof SpecificitySchema>;

export const EvidenceSchema = z.object({
  /** 該当箇所の根拠テキスト(検出器の note / VLM の rationale)。 */
  text: z.string(),
});
export type Evidence = z.infer<typeof EvidenceSchema>;

export const FindingNodeSchema = z.object({
  selector: z.string(),
  sourceLocation: SourceLocationSchema.optional(),
  bbox: BboxSchema,
});

/** Method-B(VLM/LLM-judge)findings carry uncertainty; method-A never does. */
export const UncertaintySchema = z.object({
  modelConfidence: z.number(),
  rationale: z.string(),
  modelId: z.string(),
  promptVersion: z.string(),
});

/** Before/after fix preview (later phase) — pre-rendered images. */
export const FixPreviewSchema = z.object({
  before: ScreenshotRefSchema,
  after: ScreenshotRefSchema,
});

/** The single unified output of every detector, method A or B. */
export const FindingSchema = z.object({
  featureId: z.string(),
  detectorId: z.string(),
  title: z.string(),
  category: z.enum(FEATURE_CATEGORIES),
  method: MethodSchema,
  present: z.union([z.literal(0), z.literal(1)]),
  /** この指紋が AI 特異的か人間製にも分布するか。 */
  specificity: SpecificitySchema,
  node: FindingNodeSchema.optional(),
  /** すべての該当箇所(全インスタンス)。overlay の枠表示に使う。 */
  nodes: z.array(FindingNodeSchema).optional(),
  crop: ScreenshotRefSchema.optional(),
  evidence: EvidenceSchema,
  uncertainty: UncertaintySchema.optional(),
  fixPreview: FixPreviewSchema.optional(),
  suppressible: z.literal(true),
});
export type Finding = z.infer<typeof FindingSchema>;

import {
  getFeatureDef,
  type Bbox,
  type Finding,
  type GatherArtifact,
  type ScreenshotRef,
} from '@slophouse/core';
import type { Page } from 'playwright';
import type { DetectorHit, MethodADetector } from './types';
import { mapSource } from './util/source-map';
import { aiColorPalette } from './method-a/rules/ai-color-palette';
import { iconTileAboveHeading } from './method-a/rules/icon-tile-above-heading';
import { eyebrowLabel } from './method-a/rules/eyebrow-label';
import { nestedCard } from './method-a/rules/nested-card';
import { cardOneSidedBorder } from './method-a/rules/card-one-sided-border';
import { auroraBlobBackground } from './method-a/rules/aurora-blob-background';
import { emojiAsIcon } from './method-a/rules/emoji-as-icon';
import { creamBeigeBackground } from './method-a/rules/cream-beige-background';
import { gradientText } from './method-a/rules/gradient-text';
import { glowingColoredShadow } from './method-a/rules/glowing-colored-shadow';
import { headingItalicWord } from './method-a/rules/heading-italic-word';
import { hairlineBorderWideShadow } from './method-a/rules/hairline-border-wide-shadow';
import { purpleGradientHero } from './method-a/rules/purple-gradient-hero';
import { purposelessGlassmorphism } from './method-a/rules/purposeless-glassmorphism';

// 方式の割当は WISS 2026 論文の表1に準拠する:
//  - 方式A(14項目): DOM と計算済み CSS のスタイル宣言の組合せで一意に判定できる特徴。
//  - 方式B(3項目): 意味的な判断を要する特徴(meaningless_number_marker / primitive_shape_graphic /
//    unearned_badge)。features.ts の method:'B' が判定対象の一覧(§method-b/judge.ts)。
//  - uniform_card_grid: 反復の同一性に一貫した基準を定められないため検出の対象外(method:'none')。

/** 登録済み method-A 検出器(論文 表1で方式Aの 14 項目)。 */
export const METHOD_A_DETECTORS: MethodADetector[] = [
  aiColorPalette,
  iconTileAboveHeading,
  eyebrowLabel,
  nestedCard,
  cardOneSidedBorder,
  auroraBlobBackground,
  emojiAsIcon,
  creamBeigeBackground,
  gradientText,
  glowingColoredShadow,
  headingItalicWord,
  hairlineBorderWideShadow,
  purpleGradientHero,
  purposelessGlassmorphism,
];

export function methodAFeatureIds(): string[] {
  return METHOD_A_DETECTORS.map((d) => d.featureId);
}

/** Minimal surface detectors need from the renderer (avoids a hard dep on it). */
export interface DetectRuntime {
  page: Page;
  artifact: GatherArtifact;
  cropFromFullPage(bbox: Bbox): Promise<ScreenshotRef>;
}

export interface RunMethodAOptions {
  /** Return false to skip a detector (config 'off' / disabled category). */
  enabled?: (detector: MethodADetector) => boolean;
}

export async function runMethodA(rt: DetectRuntime, opts: RunMethodAOptions = {}): Promise<Finding[]> {
  const findings: Finding[] = [];
  for (const det of METHOD_A_DETECTORS) {
    if (opts.enabled && !opts.enabled(det)) continue;

    let hits: DetectorHit[] = [];
    try {
      hits = await det.detect({ page: rt.page, artifact: rt.artifact });
    } catch {
      hits = []; // a broken detector must never fail the whole run
    }
    if (hits.length === 0) continue;

    const def = getFeatureDef(det.featureId);
    // 全該当箇所を nodes に。overlay で枠表示。
    const nodes = hits.map((h) => ({
      selector: h.selector,
      bbox: h.bbox,
      sourceLocation: mapSource(rt.artifact.dom.html, h),
    }));
    const primary = hits[0]!;
    const crop = await rt.cropFromFullPage(primary.bbox);
    const note = primary.note ?? def?.title ?? det.featureId;

    findings.push({
      featureId: det.featureId,
      detectorId: det.detectorId,
      title: def?.title ?? det.featureId,
      category: def?.category ?? 'visual',
      method: 'A',
      present: 1,
      specificity: def?.specificity ?? 'ai-specific',
      node: nodes[0],
      nodes,
      crop,
      evidence: { text: hits.length > 1 ? `${note}(全 ${hits.length} 箇所)` : note },
      suppressible: true,
    });
  }
  return findings;
}

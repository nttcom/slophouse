/**
 * ブラウザ(Chrome 拡張の content script)から method-A ルールを live document に
 * 直接実行するエントリ。registry.runMethodA の Playwright 専用部分(crop 撮影・
 * sourceLocation 逆引き)を除いたミラー。
 *
 * 重要: このモジュールは playwright / @anthropic-ai/sdk に到達してはならない。
 * import してよいのは ../types・各ルールの BrowserRule・@slophouse/core のみ
 * (../index は method-B 経由で SDK を引き込むので禁止)。
 */
import { getFeatureDef, type Bbox, type Finding } from '@slophouse/core';
import type { BrowserRule } from '../types';
import { aiColorPaletteRule } from '../method-a/rules/ai-color-palette';
import { iconTileAboveHeadingRule } from '../method-a/rules/icon-tile-above-heading';
import { eyebrowLabelRule } from '../method-a/rules/eyebrow-label';
import { nestedCardRule } from '../method-a/rules/nested-card';
import { cardOneSidedBorderRule } from '../method-a/rules/card-one-sided-border';
import { auroraBlobBackgroundRule } from '../method-a/rules/aurora-blob-background';
import { emojiAsIconRule } from '../method-a/rules/emoji-as-icon';
import { creamBeigeBackgroundRule } from '../method-a/rules/cream-beige-background';
import { gradientTextRule } from '../method-a/rules/gradient-text';
import { glowingColoredShadowRule } from '../method-a/rules/glowing-colored-shadow';
import { headingItalicWordRule } from '../method-a/rules/heading-italic-word';
import { hairlineBorderWideShadowRule } from '../method-a/rules/hairline-border-wide-shadow';
import { purpleGradientHeroRule } from '../method-a/rules/purple-gradient-hero';
import { purposelessGlassmorphismRule } from '../method-a/rules/purposeless-glassmorphism';

export { cssPath, describe, installDescribe } from './describe';
export type { BrowserRule, DescribeResult, ScanFn } from '../types';

/** registry.METHOD_A_DETECTORS と同順のブラウザ実行用ルール一覧。 */
export const BROWSER_RULES: readonly BrowserRule[] = [
  aiColorPaletteRule,
  iconTileAboveHeadingRule,
  eyebrowLabelRule,
  nestedCardRule,
  cardOneSidedBorderRule,
  auroraBlobBackgroundRule,
  emojiAsIconRule,
  creamBeigeBackgroundRule,
  gradientTextRule,
  glowingColoredShadowRule,
  headingItalicWordRule,
  hairlineBorderWideShadowRule,
  purpleGradientHeroRule,
  purposelessGlassmorphismRule,
];

export interface BrowserRunResult {
  /** crop / sourceLocation を持たない method-A Finding(schema 上いずれも optional)。 */
  findings: Finding[];
  /** findings[i].nodes![j] に対応する live Element(SPA 再描画等で解決不能なら null)。 */
  elements: (Element | null)[][];
}

export interface RunMethodABrowserOptions {
  /** false を返したルールはスキップ(設定 off 用)。 */
  enabled?: (rule: BrowserRule) => boolean;
}

/**
 * hit.selector を live Element に解決する。cssPath は「reasonably unique」でしかないため、
 * 候補のうちスキャン時 bbox に最も近いものを採用する(許容差を超えたら null)。
 */
function resolveElement(selector: string, bbox: Bbox): Element | null {
  let cands: Element[];
  try {
    cands = Array.from(document.querySelectorAll(selector));
  } catch {
    return null;
  }
  let best: Element | null = null;
  let bestDist = Infinity;
  for (const el of cands) {
    const r = el.getBoundingClientRect();
    const dist =
      Math.hypot(r.x + window.scrollX - bbox.x, r.y + window.scrollY - bbox.y) +
      Math.abs(r.width - bbox.w) +
      Math.abs(r.height - bbox.h);
    if (dist < bestDist) {
      bestDist = dist;
      best = el;
    }
  }
  return bestDist <= 24 ? best : null;
}

/** 全ルールを live document に対して実行する。ルール間で event loop に譲ってジャンクを避ける。 */
export async function runMethodABrowser(opts: RunMethodABrowserOptions = {}): Promise<BrowserRunResult> {
  const findings: Finding[] = [];
  const elements: (Element | null)[][] = [];
  for (const rule of BROWSER_RULES) {
    if (opts.enabled && !opts.enabled(rule)) continue;

    let hits: ReturnType<BrowserRule['scan']> = [];
    try {
      hits = rule.scan();
    } catch {
      hits = []; // 壊れたルールが全体を失敗させない(registry.runMethodA と同じ方針)
    }
    await new Promise((r) => setTimeout(r, 0));
    if (hits.length < (rule.minHits ?? 1)) continue;

    const def = getFeatureDef(rule.featureId);
    const nodes = hits.map((h) => ({ selector: h.selector, bbox: h.bbox }));
    const primary = hits[0]!;
    const note = primary.note ?? rule.note;

    findings.push({
      featureId: rule.featureId,
      detectorId: rule.detectorId,
      title: def?.title ?? rule.featureId,
      category: def?.category ?? 'visual',
      method: 'A',
      present: 1,
      specificity: def?.specificity ?? 'ai-specific',
      node: nodes[0],
      nodes,
      evidence: { text: hits.length > 1 ? `${note}(全 ${hits.length} 箇所)` : note },
      suppressible: true,
    });
    elements.push(hits.map((h) => resolveElement(h.selector, h.bbox)));
  }
  return { findings, elements };
}

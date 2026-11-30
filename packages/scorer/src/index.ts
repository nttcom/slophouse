import { ENGINE_VERSION, FEATURE_IDS, type AnalysisResult, type Finding } from '@slophouse/core';

/** カタログ順。未知 id は末尾。 */
const rank = (id: string): number => {
  const i = FEATURE_IDS.indexOf(id);
  return i < 0 ? FEATURE_IDS.length : i;
};

/**
 * present な検出を featureId で重複排除(同一特徴で method-A と B が並ぶ場合 A を採用)し、
 * 特徴カタログ順に並べる。連続スコアには合成しない — 主張は既知指紋の残存数の棚卸し。
 */
export function score(findings: Finding[]): AnalysisResult {
  const present = new Map<string, Finding>();
  for (const f of findings) {
    if (f.present !== 1) continue;
    const existing = present.get(f.featureId);
    if (!existing || (existing.method === 'B' && f.method === 'A')) present.set(f.featureId, f);
  }

  const deduped = [...present.values()].sort((a, b) => rank(a.featureId) - rank(b.featureId));

  return { total: deduped.length, findings: deduped, meta: { engineVersion: ENGINE_VERSION } };
}

export type AttentionGrade = 'pass' | 'average' | 'fail';

export interface AttentionLevel {
  grade: AttentionGrade;
  label: string;
  desc: string;
}

/**
 * 注意レベル(3段階)。種類(検出された特徴数)と量(該当箇所の総数)の両方で判定する。
 * Chrome 拡張のパネルと CLI の HTML レポートで共有する表示判定:
 *  - 低: 既知の特徴なし
 *  - 高: 種類が多い(4特徴以上)か、量が多い(総20箇所以上)
 *  - 中: それ以外(1–3特徴が少数箇所)
 */
export function attentionLevel(features: number, instances: number): AttentionLevel {
  if (features === 0) {
    return { grade: 'pass', label: '注意レベル: 低', desc: '既知の slop 特徴は見つかりませんでした' };
  }
  if (features >= 4 || instances >= 20) {
    return { grade: 'fail', label: '注意レベル: 高', desc: '多種の slop 特徴、または多数の箇所に反復しています' };
  }
  return { grade: 'average', label: '注意レベル: 中', desc: '一部に slop 特徴が見られます' };
}

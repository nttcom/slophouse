import type { Finding } from './finding';

/**
 * 画面単位の解析結果。連続スコア(AIらしさ評定)は持たない。
 * 主張は「既知指紋の残存数の棚卸し」に留める。
 */
export interface AnalysisResult {
  /** present な検出の総数(特徴の種類数)。 */
  total: number;
  /** 重複排除済みの present 検出(特徴カタログ順)。 */
  findings: Finding[];
  meta: { engineVersion: string };
}

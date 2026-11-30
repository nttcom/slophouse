import type { BrowserRule, DetectorHit, MethodADetector } from '../types';

/**
 * BrowserRule(自己完結の in-page スキャン)を Playwright 用 MethodADetector に持ち上げる。
 * scan は page.evaluate に関数参照のまま渡され toString でページへシリアライズされる。
 */
export function detectorFromScan(rule: BrowserRule, extra?: Pick<MethodADetector, 'fix'>): MethodADetector {
  return {
    detectorId: rule.detectorId,
    featureId: rule.featureId,
    async detect({ page }) {
      const hits = await page.evaluate(rule.scan);
      if (hits.length < (rule.minHits ?? 1)) return [];
      return hits.map((h): DetectorHit => ({ ...h, note: h.note ?? rule.note }));
    },
    ...(extra?.fix ? { fix: extra.fix } : {}),
  };
}

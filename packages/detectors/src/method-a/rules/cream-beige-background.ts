import type { BrowserRule, DescribeResult, MethodADetector, ScanFn } from '../../types';
import { detectorFromScan } from '../from-scan';

/**
 * クリーム/ベージュ系の背景色(カタログ #2)。spec は「ページ背景が暖色系のクリーム/ベージュ」。
 * 暖色寄りの淡色(r≥g≥b で、白でも強色でもない)を検出する。監査ツールとして recall 重視。
 * html/body・全面ラッパーに加え、全幅の大型セクション面(暖色地を section に敷く構成)も走査する。
 * 淡めの暖色白(warmth 6–11)も拾い、純白/中立灰(warmth<6)だけを除外する。
 * 淡さは min≥190(色味のあるベージュも拾う)、強色除外は彩度 sat=max-min≤60 で行う
 * (黄色は緑成分が高く warmth では弾けないため、warmth ではなく彩度でガードする)。
 * background-color だけでなく background-image のグラデーション地色も評価する:
 * AI 定番の「クリームの linear-gradient 地 + 有彩ブロブ」構成は background-color が透明なので、
 * 不透明ストップ(α≥0.5)の過半がクリームなら地色をクリームと判定する(半透明ブロブは無視)。
 */
/** in-page スキャン(自己完結)。Playwright evaluate と content script の両方で動く。 */
export const scanCreamBeigeBackground: ScanFn = () => {
  const describe = (window as unknown as { __slopDescribe: (el: Element) => DescribeResult }).__slopDescribe;
  const parse = (s: string): { r: number; g: number; b: number; a: number } | null => {
    const n = (s.match(/[\d.]+/g) || []).map(Number);
    if (n.length < 3) return null;
    return { r: n[0]!, g: n[1]!, b: n[2]!, a: n.length >= 4 ? n[3]! : 1 };
  };
  const isCream = (c: { r: number; g: number; b: number; a: number }): boolean => {
    if (c.a < 0.5) return false;
    const min = Math.min(c.r, c.g, c.b);
    const max = Math.max(c.r, c.g, c.b);
    const warmth = c.r - c.b;
    const sat = max - min;
    // 淡色(min≥190) & 暖色順(r≥g≥b) & 暖色寄り(warmth≥6) & 強色でない(彩度 sat≤60)。
    // 監査ツールとして recall 重視: 色味のあるベージュ(#eae0cc)や amber 系クリーム(#fef3c7)も拾う。
    // 純白/中立灰(warmth<6)を除外し、濃い黄/橙/肌色/tan は彩度上限(sat>60)で弾く。
    return min >= 190 && c.r >= c.g && c.g >= c.b && warmth >= 6 && sat <= 60;
  };
  // background-image のグラデーション地色。不透明ストップ(α≥0.5)を抽出し、その過半が
  // クリームなら地色をクリームと判定する。半透明の装飾ブロブ(α<0.5)はカウントしない。
  const gradientIsCream = (bgImage: string): boolean => {
    if (!bgImage || bgImage === 'none' || !/gradient/.test(bgImage)) return false;
    // rgb(...)/rgba(...)/#hex の色トークンを抽出
    const tokens = bgImage.match(/rgba?\([^)]*\)|#[0-9a-fA-F]{3,8}\b/g) || [];
    let opaque = 0, creamy = 0;
    for (const t of tokens) {
      let c: { r: number; g: number; b: number; a: number } | null;
      if (t[0] === '#') {
        let h = t.slice(1);
        if (h.length === 3) h = h.split('').map((x) => x + x).join('');
        if (h.length < 6) continue;
        c = { r: parseInt(h.slice(0, 2), 16), g: parseInt(h.slice(2, 4), 16), b: parseInt(h.slice(4, 6), 16), a: 1 };
      } else {
        c = parse(t);
      }
      if (!c || c.a < 0.5) continue; // 半透明ブロブは地色に数えない
      opaque++;
      if (isCream(c)) creamy++;
    }
    return opaque > 0 && creamy * 2 >= opaque; // 不透明ストップの過半がクリーム
  };
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  // ページ背景: html/body、body 直下の全面ラッパー、加えて全幅の大型セクション面も走査する
  // (body が透明/白でも section/wrapper に暖色地を敷く構成を拾うため)。
  const cands: Element[] = [document.documentElement, document.body];
  for (const el of Array.from(document.querySelectorAll('body *'))) {
    const r = el.getBoundingClientRect();
    if (r.left <= 2 && r.width >= vw * 0.9 && r.height >= 400) cands.push(el);
  }
  const seen = new Set<Element>();
  const out: DescribeResult[] = [];
  for (const el of cands) {
    if (!el || seen.has(el)) continue;
    seen.add(el);
    const cs = getComputedStyle(el);
    const c = parse(cs.backgroundColor || '');
    if ((c && isCream(c)) || gradientIsCream(cs.backgroundImage || '')) out.push(describe(el));
  }
  return out;
};

export const creamBeigeBackgroundRule: BrowserRule = {
  detectorId: 'cream-beige-background',
  featureId: 'cream_beige_background',
  note: 'クリーム/ベージュ系の背景色(暖色寄りの淡色)',
  scan: scanCreamBeigeBackground,
};

export const creamBeigeBackground: MethodADetector = detectorFromScan(creamBeigeBackgroundRule);

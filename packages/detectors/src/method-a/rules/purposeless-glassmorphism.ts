import type { BrowserRule, DescribeResult, MethodADetector, ScanFn } from '../../types';
import { detectorFromScan } from '../from-scan';

/**
 * すりガラス面(カタログ #6)。半透明のすりガラス面(backdrop-blur)を検出する。
 * 決定的シグネチャ(同一要素で全て満たす):
 *  - backdrop-filter(または -webkit-backdrop-filter)に blur(≥ 2px)を含む、かつ
 *  - 背景が不透明でない(background-color の alpha < 0.98。完全透明も背後が透けるため該当)。
 * 祖先が既に該当している子孫は数えない(同一のガラス面の二重計上を防ぐ)。
 */
/** in-page スキャン(自己完結)。Playwright evaluate と content script の両方で動く。 */
export const scanPurposelessGlassmorphism: ScanFn = () => {
  const describe = (window as unknown as { __slopDescribe: (el: Element) => DescribeResult }).__slopDescribe;
  const alphaOf = (c: string): number => {
    if (!c || c === 'transparent') return 0;
    const n = (c.match(/[\d.]+/g) || []).map(Number);
    if (n.length >= 4) return n[3]!;
    return n.length >= 3 ? 1 : 0;
  };
  const blurPx = (filter: string): number => {
    const m = /blur\(\s*([\d.]+)px\s*\)/.exec(filter || '');
    return m ? parseFloat(m[1]!) : 0;
  };
  const out: DescribeResult[] = [];
  const taken: Element[] = [];
  for (const el of Array.from(document.querySelectorAll('body *'))) {
    const cs = getComputedStyle(el);
    const bf = cs.backdropFilter || cs.getPropertyValue('-webkit-backdrop-filter') || '';
    if (bf === 'none' || blurPx(bf) < 2) continue;
    if (alphaOf(cs.backgroundColor) >= 0.98) continue; // 不透明背景は背後が透けない=すりガラスでない
    if (cs.display === 'none' || cs.visibility === 'hidden') continue;
    const r = el.getBoundingClientRect();
    if (r.width < 40 || r.height < 16) continue; // 面として知覚されるサイズのみ
    if (taken.some((a) => a.contains(el))) continue; // 祖先のガラス面で代表済み
    taken.push(el);
    out.push(describe(el));
  }
  return out;
};

export const purposelessGlassmorphismRule: BrowserRule = {
  detectorId: 'purposeless-glassmorphism',
  featureId: 'purposeless_glassmorphism',
  note: '半透明の背景に backdrop-blur を併用したすりガラス面',
  scan: scanPurposelessGlassmorphism,
};

export const purposelessGlassmorphism: MethodADetector = detectorFromScan(purposelessGlassmorphismRule);

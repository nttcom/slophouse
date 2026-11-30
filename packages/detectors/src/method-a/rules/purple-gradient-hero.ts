import type { BrowserRule, DescribeResult, MethodADetector, ScanFn } from '../../types';
import { detectorFromScan } from '../from-scan';

/**
 * 青紫グラデーションのヒーロー背景(カタログ #15)。#1 の配色一般より粒度が大きく、
 * 「ヒーロー領域の背景」への青紫グラデ適用に特化する。決定的シグネチャ:
 *  - 要素がページ最上部のヒーロー帯にある(上端が文書先頭付近 ≤ 96px、かつ縦に大きい)、かつ
 *  - 面が広い(ビューポート幅の半分以上、高さ 240px 以上)、かつ
 *  - background-image のグラデに高彩度(chroma≥50)の青紫(色相 240–288°、#1 と同帯域)ストップがある。
 * ページ中腹/下部の紫グラデ面(短いページで上端が偶然ビューポート内に来る問合せ帯など)や
 * 小要素は #1(ai_color_palette)側で拾う。
 */
/** in-page スキャン(自己完結)。Playwright evaluate と content script の両方で動く。 */
export const scanPurpleGradientHero: ScanFn = () => {
  const describe = (window as unknown as { __slopDescribe: (el: Element) => DescribeResult }).__slopDescribe;
  const vw = window.innerWidth;
  const hueChroma = (s: string): { hue: number; chroma: number } | null => {
    const n = (s.match(/[\d.]+/g) || []).map(Number);
    if (n.length < 3) return null;
    const [r, g, b] = [n[0]!, n[1]!, n[2]!];
    const a = n.length >= 4 ? n[3]! : 1;
    if (a < 0.2) return null;
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    const chroma = max - min;
    let hue = 0;
    if (chroma === 0) return { hue: 0, chroma: 0 };
    if (max === r) hue = ((g - b) / chroma) % 6;
    else if (max === g) hue = (b - r) / chroma + 2;
    else hue = (r - g) / chroma + 4;
    hue *= 60;
    if (hue < 0) hue += 360;
    return { hue, chroma };
  };
  const out: DescribeResult[] = [];
  const reported = new Set<Element>();
  for (const el of Array.from(document.querySelectorAll<HTMLElement>('body, body *'))) {
    const bg = getComputedStyle(el).backgroundImage || '';
    if (!bg.includes('gradient')) continue;
    const purple = (bg.match(/rgba?\([^)]+\)/g) || []).some((stop) => {
      const hc = hueChroma(stop);
      return !!hc && hc.chroma >= 50 && hc.hue >= 240 && hc.hue <= 288; // #1 と同帯域(indigo/violet、マゼンタ除く)
    });
    if (!purple) continue;
    const r = el.getBoundingClientRect();
    // ヒーロー帯: 上端が文書最上部(スクロール量込みの絶対位置 ≤ 96px)、縦に大きく、幅が広い。
    // 短いページで下部の帯が偶然ビューポート内に来ても、絶対 top で弾く。
    const absTop = r.top + window.scrollY;
    if (absTop > 96) continue;
    if (r.height < 240) continue;
    if (r.width < vw * 0.5) continue;
    if (reported.has(el)) continue;
    reported.add(el);
    out.push(describe(el));
  }
  return out;
};

export const purpleGradientHeroRule: BrowserRule = {
  detectorId: 'purple-gradient-hero',
  featureId: 'purple_gradient_hero',
  note: '青紫系のグラデーションをヒーロー領域の背景に適用している',
  scan: scanPurpleGradientHero,
};

export const purpleGradientHero: MethodADetector = detectorFromScan(purpleGradientHeroRule);

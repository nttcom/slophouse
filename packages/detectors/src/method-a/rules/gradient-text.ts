import type { BrowserRule, DescribeResult, MethodADetector, ScanFn } from '../../types';
import { detectorFromScan } from '../from-scan';

/**
 * グラデーションテキスト(カタログ #3)。文字自体をグラデーションで塗る定番の見せ札。
 *
 * 実例(コーパス b119/b125/b113/b132)を直接観察して確定した決定的シグネチャ:
 *  - background-clip: text(webkit 版含む)が効いている、かつ
 *  - background-image にグラデーションがある、かつ
 *  - 文字色(text-fill-color / color)が透明で下地のグラデが透けて見える、かつ
 *  - 実テキストを持ち、少なくとも1つの色ストップが有彩色(単色グレークリップを除外)。
 * 単色アクセント語(例 color:#6ee7b7 のミント見出し)は上記に該当せず発火しない。
 */
/** in-page スキャン(自己完結)。Playwright evaluate と content script の両方で動く。 */
export const scanGradientText: ScanFn = () => {
  const describe = (window as unknown as { __slopDescribe: (el: Element) => DescribeResult }).__slopDescribe;
  const chroma = (s: string): number => {
    const n = (s.match(/[\d.]+/g) || []).map(Number);
    if (n.length < 3) return 0;
    return Math.max(n[0]!, n[1]!, n[2]!) - Math.min(n[0]!, n[1]!, n[2]!);
  };
  const out: DescribeResult[] = [];
  for (const el of Array.from(document.querySelectorAll('body *'))) {
    const cs = getComputedStyle(el);
    const clip = ((cs as unknown as { webkitBackgroundClip?: string }).webkitBackgroundClip || cs.backgroundClip || '').toLowerCase();
    if (!clip.includes('text')) continue;
    const bgImg = cs.backgroundImage || '';
    if (!/gradient\(/.test(bgImg)) continue;
    const fill = ((cs as unknown as { webkitTextFillColor?: string }).webkitTextFillColor || cs.color || '').replace(/\s/g, '');
    if (fill !== 'rgba(0,0,0,0)' && fill !== 'transparent') continue; // 文字が透明でグラデが見える
    if ((el.textContent || '').trim().length < 1) continue; // 実テキストを持つ
    const stops = bgImg.match(/rgba?\([^)]*\)/g) || [];
    if (!stops.some((s) => chroma(s) >= 30)) continue; // 有彩色グラデのみ(単色クリップ除外)
    out.push(describe(el));
  }
  return out;
};

export const gradientTextRule: BrowserRule = {
  detectorId: 'gradient-text',
  featureId: 'gradient_text',
  note: '文字自体をグラデーションで塗っている(background-clip: text)',
  scan: scanGradientText,
};

export const gradientText: MethodADetector = detectorFromScan(gradientTextRule);

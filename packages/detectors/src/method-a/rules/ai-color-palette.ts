import type { BrowserRule, DescribeResult, MethodADetector, ScanFn } from '../../types';
import { detectorFromScan } from '../from-scan';

/**
 * 青紫系の配色(カタログ #1)。AI 生成 UI に頻出する「紫・菫系が主要色」の見せ札を検出する:
 *  - 青紫(色相 235–288°)の高彩度(chroma≥50)グラデ背景
 *  - 青紫の単色背景(bg-color。indigo/violet べた塗り面。監査ツールとして recall 重視)
 *  - 青紫の見出しテキスト(h1–h3、または font-size ≥ 20px の大きめテキスト)
 * Tailwind 既定の indigo(≈239°)/violet(≈255–258°)を集約するため下限を 235° にしている(#6366f1≈239°)。
 * サイズや多段(2 stop 以上)は問わず、1 stop でも該当色なら発火する。
 * 純青(≈217°)やシアン/ティール(160–200°)は下側、ピンク/マゼンタ(≈290°以上)は上側の
 * 帯域外なので発火しない。
 */
/** in-page スキャン(自己完結)。Playwright evaluate と content script の両方で動く。 */
export const scanAiColorPalette: ScanFn = () => {
  const describe = (window as unknown as { __slopDescribe: (el: Element) => DescribeResult }).__slopDescribe;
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
    if (max === r) hue = ((g - b) / chroma) % 6;
    else if (max === g) hue = (b - r) / chroma + 2;
    else hue = (r - g) / chroma + 4;
    hue *= 60;
    if (hue < 0) hue += 360;
    return { hue, chroma };
  };
  // 240–288°=青紫(藍〜菫〜紫)。Tailwind 既定の indigo(≈239°)/violet(≈255–258°)を集約する。
  // 純青(≈217°)・シアン(160–200°)は下側の帯域外。ピンク/マゼンタ(≈290°以上、例 #f093fb=294°)は
  // 上側の帯域外にして誤検出を避ける(「青紫の配色」であってマゼンタ配色ではない)。
  const isPurple = (hue: number): boolean => hue >= 235 && hue <= 288;

  const out: Array<DescribeResult & { note: string }> = [];
  const seen = new Set<Element>();
  const add = (el: Element, note: string): void => {
    if (seen.has(el)) return;
    seen.add(el);
    out.push({ ...describe(el), note });
  };

  for (const el of Array.from(document.querySelectorAll<HTMLElement>('*'))) {
    const cs = getComputedStyle(el);
    // (1) グラデ背景: いずれかの stop が高彩度の青紫
    const bg = cs.backgroundImage || '';
    if (bg.includes('gradient')) {
      for (const stop of bg.match(/rgba?\([^)]+\)/g) || []) {
        const hc = hueChroma(stop);
        if (!hc || hc.chroma < 50) continue;
        if (isPurple(hc.hue)) {
          add(el, '青紫系グラデーション');
          break;
        }
      }
    }
    // (1b) 単色背景の青紫(bg-color)。UI アクセントの indigo/violet べた塗り面を拾う(recall 重視)。
    const bc = hueChroma(cs.backgroundColor || '');
    if (bc && bc.chroma >= 50 && isPurple(bc.hue)) {
      const r = el.getBoundingClientRect();
      if (r.width >= 24 && r.height >= 24) add(el, '青紫の単色背景');
    }
    // (2) 青紫の見出し/大きめテキスト
    const tag = el.tagName.toLowerCase();
    const fontSize = parseFloat(cs.fontSize) || 0;
    if (tag === 'h1' || tag === 'h2' || tag === 'h3' || fontSize >= 20) {
      const hc = hueChroma(cs.color || '');
      if (hc && hc.chroma >= 50 && isPurple(hc.hue)) add(el, '青紫のテキスト');
    }
  }
  return out;
};

export const aiColorPaletteRule: BrowserRule = {
  detectorId: 'ai-color-palette',
  featureId: 'ai_color_palette',
  note: '青紫系の配色',
  scan: scanAiColorPalette,
};

export const aiColorPalette: MethodADetector = detectorFromScan(aiColorPaletteRule);

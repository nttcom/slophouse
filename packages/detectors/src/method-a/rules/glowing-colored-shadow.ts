import type { BrowserRule, DescribeResult, MethodADetector, ScanFn } from '../../types';
import { detectorFromScan } from '../from-scan';

/**
 * 暗い背景に対する発光表現(カタログ #10)。ダークUIのネオン・ブルーム。
 *
 * 実例(コーパス b125=ダーク地にシアンの発光ボタン/番号円)を直接観察して確定したシグネチャ。
 * 「色付きの影」一般ではなく、次を全て満たす要素が**2つ以上反復**する場合のみ発火する:
 *  - 要素の「背後」の面が暗い(祖先を辿った不透明面の輝度 ≤ 90)。自分の塗り色は数えない。
 *  - 非 inset の box-shadow / text-shadow が高彩度(chroma ≥ 60)。
 *  - にじみ(blur ≥ 8)があり、方向性のドロップ影ではなくブルーム
 *    (オフセットが小さい: max(|x|,|y|) ≤ 4、または blur の 0.15 倍以下)。
 * 明るい面の上の色付きドロップ影(通常のボタン影)は「暗背景の発光」ではないので除外する。
 */
/** in-page スキャン(自己完結)。Playwright evaluate と content script の両方で動く。 */
export const scanGlowingColoredShadow: ScanFn = () => {
  const describe = (window as unknown as { __slopDescribe: (el: Element) => DescribeResult }).__slopDescribe;
  const nums = (s: string): number[] => (s.match(/-?[\d.]+/g) || []).map(Number);
  const chroma = (s: string): number => {
    const n = nums(s);
    if (n.length < 3) return 0;
    return Math.max(n[0]!, n[1]!, n[2]!) - Math.min(n[0]!, n[1]!, n[2]!);
  };
  const lum = (s: string): number | null => {
    const n = nums(s);
    if (n.length < 3) return null;
    if (n.length >= 4 && n[3]! < 0.5) return null; // 半透明は面色とみなさない
    return 0.2126 * n[0]! + 0.7152 * n[1]! + 0.0722 * n[2]!;
  };
  const behindLum = (el: Element): number => {
    for (let e = el.parentElement; e && e !== document.documentElement; e = e.parentElement) {
      const l = lum(getComputedStyle(e).backgroundColor || '');
      if (l !== null) return l;
    }
    const bl = lum(getComputedStyle(document.body).backgroundColor || '');
    return bl === null ? 255 : bl;
  };
  // カンマ区切りの複数影を rgb(...) 内のカンマを保護して分割
  const splitShadows = (s: string): string[] => {
    const parts: string[] = [];
    let depth = 0, cur = '';
    for (const ch of s) {
      if (ch === '(') depth++;
      else if (ch === ')') depth--;
      if (ch === ',' && depth === 0) { parts.push(cur.trim()); cur = ''; }
      else cur += ch;
    }
    if (cur.trim()) parts.push(cur.trim());
    return parts;
  };
  const isBloom = (raw: string): boolean => {
    if (/inset/.test(raw)) return false;
    const colorM = raw.match(/rgba?\([^)]*\)/);
    if (!colorM || chroma(colorM[0]) < 60) return false; // 高彩度の発光色
    const rest = raw.replace(/rgba?\([^)]*\)/, '');
    const n = (rest.match(/-?[\d.]+/g) || []).map(Number); // offX offY blur spread
    const offX = n[0] ?? 0, offY = n[1] ?? 0, blur = n[2] ?? 0;
    if (blur < 8) return false;
    const off = Math.max(Math.abs(offX), Math.abs(offY));
    // 方向性ドロップ影ではなくブルーム(発光)。方向性を持つ通常の色付きドロップ影
    // (例 0 20px 60px)を弾くため係数を厳しめ(0.15)にする。
    return off <= 4 || off <= blur * 0.15;
  };
  const out: DescribeResult[] = [];
  for (const el of Array.from(document.querySelectorAll('body *'))) {
    const cs = getComputedStyle(el);
    const shadow = `${cs.boxShadow || ''},${cs.textShadow || ''}`;
    if (!/rgb/.test(shadow)) continue; // 影に色指定が無ければ即スキップ(高速化)
    const glowing = splitShadows(cs.boxShadow || '').some(isBloom)
      || splitShadows(cs.textShadow || '').some(isBloom);
    if (!glowing) continue;
    if (behindLum(el) > 90) continue; // 暗い面の上のみ
    const r = el.getBoundingClientRect();
    if (r.width < 8 || r.height < 8) continue;
    out.push(describe(el));
  }
  return out;
};

export const glowingColoredShadowRule: BrowserRule = {
  detectorId: 'glowing-colored-shadow',
  featureId: 'glowing_colored_shadow',
  note: '暗い背景上で高彩度の発光シャドウが複数要素に反復している',
  minHits: 2, // 「複数要素に反復」を必須にする(単発の発光は拾わない)
  scan: scanGlowingColoredShadow,
};

export const glowingColoredShadow: MethodADetector = detectorFromScan(glowingColoredShadowRule);

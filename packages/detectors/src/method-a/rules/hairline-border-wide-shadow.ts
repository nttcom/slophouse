import type { BrowserRule, DescribeResult, MethodADetector, ScanFn } from '../../types';
import { detectorFromScan } from '../from-scan';

/**
 * 細枠線＋広い落ち影の併用(カタログ #14)。ヘアラインの枠線と広く拡散した影を同一要素に
 * 併用する定番。決定的シグネチャ(同一要素で全て満たす):
 *  - 可視の枠線がヘアライン(border-width ≤ 1.5px、かつ非透明)である、かつ
 *  - 非 inset の box-shadow に広い拡散がある(blur ≥ 24px)、かつ影色が無彩色〜低彩度である。
 * 高彩度の色付きグロー(chroma ≥ 60)は発光影(glowing_colored_shadow)の担当なので除外し、
 * 責務が重複しないようにする。単発は誤検出になりやすいので、2要素以上の反復を必須にする。
 */
/** in-page スキャン(自己完結)。Playwright evaluate と content script の両方で動く。 */
export const scanHairlineBorderWideShadow: ScanFn = () => {
  const describe = (window as unknown as { __slopDescribe: (el: Element) => DescribeResult }).__slopDescribe;
  const isTransparent = (c: string): boolean => {
    const n = (c.match(/[\d.]+/g) || []).map(Number);
    return c.includes('transparent') || (n.length >= 4 && n[3]! < 0.05);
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
  const chromaOf = (s: string): number => {
    const n = (s.match(/[\d.]+/g) || []).map(Number);
    if (n.length < 3) return 0;
    return Math.max(n[0]!, n[1]!, n[2]!) - Math.min(n[0]!, n[1]!, n[2]!);
  };
  const wideShadow = (raw: string): boolean => {
    if (/inset/.test(raw)) return false;
    const rest = raw.replace(/rgba?\([^)]*\)/g, '');
    const n = (rest.match(/-?[\d.]+/g) || []).map(Number); // offX offY blur spread
    const offX = n[0] ?? 0, offY = n[1] ?? 0, blur = n[2] ?? 0;
    if (blur < 24) return false;
    // 責務分担: 高彩度(chroma ≥ 60)の影のうち、glowing_colored_shadow が担当する
    // 「方向性の弱いブルーム(low offset)」だけを除外する。発光影は暗背景上の低オフセット
    // ブルームに限られるので、高彩度でも方向性のある通常のドロップ影(例 0 20px 60px)は
    // 責務が重複しないため本指紋で拾う。
    const colorM = raw.match(/rgba?\([^)]*\)/);
    if (colorM && chromaOf(colorM[0]) >= 60) {
      const off = Math.max(Math.abs(offX), Math.abs(offY));
      const isBloom = off <= 4 || off <= blur * 0.15;
      if (isBloom) return false;
    }
    return true;
  };
  const out: DescribeResult[] = [];
  for (const el of Array.from(document.querySelectorAll('body *'))) {
    const cs = getComputedStyle(el);
    // ヘアライン枠線: 可視・非透明・幅 ≤ 1.5px(いずれかの辺)
    const widths = [cs.borderTopWidth, cs.borderRightWidth, cs.borderBottomWidth, cs.borderLeftWidth].map((w) => parseFloat(w) || 0);
    const colors = [cs.borderTopColor, cs.borderRightColor, cs.borderBottomColor, cs.borderLeftColor];
    const style = cs.borderStyle || '';
    const hasHairline = widths.some((w, i) => w > 0 && w <= 1.5 && !isTransparent(colors[i] || '')) && style !== 'none';
    if (!hasHairline) continue;
    const shadow = cs.boxShadow || '';
    if (!/rgb|#/.test(shadow) && shadow === 'none') continue;
    if (!splitShadows(shadow).some(wideShadow)) continue;
    const r = el.getBoundingClientRect();
    if (r.width < 40 || r.height < 24) continue;
    out.push(describe(el));
  }
  return out;
};

export const hairlineBorderWideShadowRule: BrowserRule = {
  detectorId: 'hairline-border-wide-shadow',
  featureId: 'hairline_border_wide_shadow',
  note: 'ヘアライン枠線と広く拡散した落ち影を同一要素で併用している',
  minHits: 2, // 反復を必須にする
  scan: scanHairlineBorderWideShadow,
};

export const hairlineBorderWideShadow: MethodADetector = detectorFromScan(hairlineBorderWideShadowRule);

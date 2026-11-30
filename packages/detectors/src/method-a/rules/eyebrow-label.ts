import type { BrowserRule, DescribeResult, MethodADetector, ScanFn } from '../../types';
import { detectorFromScan } from '../from-scan';

/**
 * 見出しの上に置く小さなラベル(アイブロー/キッカー、カタログ #12)。
 * spec は「字間を空けた全大文字の小ラベルを見出し直上に置く」。
 * 見出し直上の小ラベルで、次のいずれかを満たすものを検出する(監査ツールとして recall 重視):
 *  (a) 字間を広げている(letter-spacing ≥ 0.3px)。日本語の字間広めキッカーも拾える。
 *  (b) 全大文字(uppercase)。字間が無くても成立(英語キッカー救済)。
 *  (c) 丸い pill 背景(border-radius が高さの半分以上)＋着色背景の、バッジ型キッカー。
 *  (d) 太字(font-weight ≥ 700)。見出し直上の太字小ラベルはキッカーの定番。
 */
/** in-page スキャン(自己完結)。Playwright evaluate と content script の両方で動く。 */
export const scanEyebrowLabel: ScanFn = () => {
  const describe = (window as unknown as { __slopDescribe: (el: Element) => DescribeResult }).__slopDescribe;
  const out: DescribeResult[] = [];
  for (const h of Array.from(document.querySelectorAll('h1, h2, h3'))) {
    const prev = h.previousElementSibling;
    if (!prev) continue;
    if (prev.querySelector('h1, h2, h3, h4, h5, h6')) continue; // 見出しブロックではなくラベル
    const t = (prev.textContent || '').trim();
    if (t.length < 2 || t.length > 60) continue;
    const hs = parseFloat(getComputedStyle(h).fontSize) || 0;
    const cs = getComputedStyle(prev);
    const fs = parseFloat(cs.fontSize) || 0;
    if (!(fs <= 16 || (hs > 0 && fs < hs * 0.6))) continue; // 見出しより明確に小さい
    const upper = cs.textTransform === 'uppercase' || (t === t.toUpperCase() && /[A-Za-z]/.test(t));
    const ls = parseFloat(cs.letterSpacing) || 0;
    // 丸い pill 背景(border-radius ≥ 高さの半分)＋非透明の着色背景 のバッジ型キッカー。
    const rect = prev.getBoundingClientRect();
    const radius = parseFloat(cs.borderTopLeftRadius) || 0;
    const bg = cs.backgroundColor || '';
    const hasFill = !!bg && !/rgba?\(0,\s*0,\s*0,\s*0\)|transparent/.test(bg);
    const pill = hasFill && rect.height > 0 && radius >= rect.height * 0.5;
    const weight = parseInt(cs.fontWeight, 10) || 400;
    // 核: 小ラベル(サイズは上でゲート済み)かつ 字間広げ / 全大文字 / pill バッジ / 太字 のいずれか。
    // 監査ツールとして recall 重視: 字間は 0.3px 以上、太字(≥700)は単独でも発火。
    if (ls >= 0.3 || upper || pill || weight >= 700) out.push(describe(prev));
  }
  return out;
};

export const eyebrowLabelRule: BrowserRule = {
  detectorId: 'eyebrow-label',
  featureId: 'eyebrow_label',
  note: '見出し上の小さなラベル(アイブロー)',
  scan: scanEyebrowLabel,
};

export const eyebrowLabel: MethodADetector = detectorFromScan(eyebrowLabelRule);

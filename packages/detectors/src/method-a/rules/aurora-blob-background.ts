import type { BrowserRule, DescribeResult, MethodADetector, ScanFn } from '../../types';
import { detectorFromScan } from '../from-scan';

/**
 * 装飾目的の大径グラデーション背景(カタログ #18、オーロラ/ブロブ)。
 * spec は「ぼやけた有彩色の大きなグラデーション面が、装飾として背景に置かれる」。
 * 核は radial-gradient(オーロラ/ブロブの本質)。linear の大面積グラデ hero/面は ai_color_palette
 * (#1)/purple_gradient_hero(#17)の担当なので、責務が重複しないよう aurora は radial に限定する。
 * 監査ツールとして recall 寄りに、次の形態を検出する:
 *  (a) 本体の多重 radial-gradient の大型背景(全面装飾: width ≥ vw*0.5 かつ height ≥ vh*0.3)。
 *  (c) 装飾専用の radial グラデ面: 有彩色 radial・テキストなし・子がごく少数・両辺 ≥ 120px。
 *      単発 radial でも該当。通常のグラデボタン/カード(テキストや多数の子)は除外する。
 *      ::before/::after の装飾 radial 疑似要素も走査する(hero-copy::after の光彩など)。
 *  (d) 内容を持たない絶対配置の「ブロブ」要素が同一親の下に2つ以上。ぼかし/radial が核。
 */
/** in-page スキャン(自己完結)。Playwright evaluate と content script の両方で動く。 */
export const scanAuroraBlobBackground: ScanFn = () => {
  const describe = (window as unknown as { __slopDescribe: (el: Element) => DescribeResult }).__slopDescribe;
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const out: DescribeResult[] = [];
  const reported = new Set<Element>();
  // グラデの色ストップに有彩色(chroma ≥ 24)が含まれるか(無彩色グレーグラデの装飾は除外)。
  const chromaticGradient = (bg: string): boolean => {
    if (!bg.includes('gradient')) return false;
    for (const stop of bg.match(/rgba?\([^)]+\)/g) || []) {
      const n = (stop.match(/[\d.]+/g) || []).map(Number);
      if (n.length < 3) continue;
      const a = n.length >= 4 ? n[3]! : 1;
      if (a < 0.05) continue; // ほぼ透明な stop は無視
      if (Math.max(n[0]!, n[1]!, n[2]!) - Math.min(n[0]!, n[1]!, n[2]!) >= 24) return true;
    }
    return false;
  };
  // (a)〜(c): 要素本体 + ::before/::after の装飾グラデ面
  for (const el of Array.from(document.querySelectorAll<HTMLElement>('body, body *'))) {
    if (reported.has(el)) continue;
    const r = el.getBoundingClientRect();
    if (r.width < 40 || r.height < 40) continue;
    // 要素自身の直接テキスト量(装飾レイヤか主要コンテンツ面かの判定に使う)。
    const ownText = Array.from(el.childNodes).filter((n) => n.nodeType === 3).map((n) => n.textContent || '').join('').trim();
    let matched = false;
    for (const pseudo of ['', '::before', '::after'] as const) {
      const cs = getComputedStyle(el, pseudo || undefined);
      const bg = cs.backgroundImage || '';
      if (!bg.includes('gradient')) continue;
      const radials = (bg.match(/radial-gradient\(/g) || []).length;
      if (radials < 1) continue; // aurora/blob の核は radial-gradient。linear の hero/面は #1 側が担当。
      const isPseudo = pseudo !== '';
      // (a) 本体の多重 radial の全面装飾
      const bigMulti = !isPseudo && radials >= 2 && r.width >= vw * 0.5 && r.height >= vh * 0.3;
      // (c) 装飾専用の radial グラデ面: 有彩色 radial・テキストなし・子がごく少数・一定サイズ。
      //     疑似要素(::before/::after)は常に装飾レイヤなのでテキスト条件を課さない。
      const decorativeLayer =
        chromaticGradient(bg) &&
        Math.min(r.width, r.height) >= 120 &&
        (isPseudo || (ownText.length === 0 && el.childElementCount <= 1));
      // (e) 大径の有彩色 radial 背景(監査ツールとして recall 重視): 内容(子/テキスト)があっても、
      //     節/大カード級(min ≥ 260px)の有彩色 radial 面は装飾背景として拾う。
      const bigChromaticRadial = chromaticGradient(bg) && Math.min(r.width, r.height) >= 260;
      if (bigMulti || decorativeLayer || bigChromaticRadial) { matched = true; break; }
    }
    if (!matched) continue;
    reported.add(el);
    out.push(describe(el));
  }
  // (b) ブロブ要素の重ね
  const isBlob = (el: Element): boolean => {
    if (el.childElementCount > 0 || (el.textContent || '').trim() !== '') return false;
    const r = el.getBoundingClientRect();
    if (Math.min(r.width, r.height) < 160) return false;
    const cs = getComputedStyle(el);
    if (!/absolute|fixed/.test(cs.position)) return false;
    const blurMatch = /blur\((\d+(?:\.\d+)?)px\)/.exec(cs.filter || '');
    const blurred = blurMatch ? parseFloat(blurMatch[1]!) >= 20 : false;
    const hasRadial = (cs.backgroundImage || '').includes('radial-gradient');
    // 核はぼかし/グラデ。半透明の有彩色(faintChromatic)だけの鋭角べた塗りは拾わない。
    return blurred || hasRadial;
  };
  const byParent = new Map<Element, number>();
  for (const el of Array.from(document.querySelectorAll('div, span'))) {
    if (!isBlob(el)) continue;
    const p = el.parentElement;
    if (!p) continue;
    byParent.set(p, (byParent.get(p) || 0) + 1);
  }
  for (const [p, n] of byParent) {
    if (n < 2 || reported.has(p)) continue;
    reported.add(p);
    out.push(describe(p));
  }
  return out;
};

export const auroraBlobBackgroundRule: BrowserRule = {
  detectorId: 'aurora-blob-background',
  featureId: 'aurora_blob_background',
  note: '大径・低透明度の radial-gradient/ブロブを複数重ねた装飾専用の背景',
  scan: scanAuroraBlobBackground,
};

export const auroraBlobBackground: MethodADetector = detectorFromScan(auroraBlobBackgroundRule);

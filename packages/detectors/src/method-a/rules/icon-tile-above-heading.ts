import type { BrowserRule, DescribeResult, MethodADetector, ScanFn } from '../../types';
import { detectorFromScan } from '../from-scan';

/**
 * 見出し上部の角丸アイコンタイル(カタログ #11、旧 icon_heading_blurb_card)。
 * カード的な要素の中で、着色背景の正方形角丸タイル(24–120px・アス比≈1・角丸・有彩色/グラデ地)に
 * 入れたアイコン(svg/img/絵文字)が見出し(h2–h6)の直上に置かれているものを検出。
 * 旧ルールとの差分: 汎用の「小さいアイコン」ではなく着色角丸タイルであることを要求する。
 */
/** in-page スキャン(自己完結)。Playwright evaluate と content script の両方で動く。 */
export const scanIconTileAboveHeading: ScanFn = () => {
  const describe = (window as unknown as { __slopDescribe: (el: Element) => DescribeResult }).__slopDescribe;
  const emoji = /\p{Extended_Pictographic}/u;
  const sides = ['top', 'right', 'bottom', 'left'];
  const parse = (s: string): { r: number; g: number; b: number; a: number } | null => {
    const n = (s.match(/[\d.]+/g) || []).map(Number);
    if (n.length < 3) return null;
    return { r: n[0]!, g: n[1]!, b: n[2]!, a: n.length >= 4 ? n[3]! : 1 };
  };
  const cardish = (el: Element): boolean => {
    const cls = (el.getAttribute('class') || '').toLowerCase();
    if (/card|feature|tile|service|benefit|step|value/.test(cls)) return true;
    const cs = getComputedStyle(el);
    const radius = parseFloat(cs.borderTopLeftRadius) || 0;
    if (radius <= 0) return false;
    const bg = cs.backgroundColor || '';
    const hasBg = !!bg && !/rgba?\(0,\s*0,\s*0,\s*0\)|transparent/.test(bg);
    const hasShadow = !!cs.boxShadow && cs.boxShadow !== 'none';
    const hasBorder = sides.some((s) => parseFloat(cs.getPropertyValue(`border-${s}-width`)) >= 1);
    return hasBg || hasShadow || hasBorder;
  };
  /** 着色背景の正方形角丸タイル: サイズ24–120px・アス比0.75–1.33・角丸・非透明の着色地(またはグラデ)。 */
  const isTile = (el: Element): boolean => {
    const r = el.getBoundingClientRect();
    if (r.width < 24 || r.width > 120 || r.height < 24 || r.height > 120) return false;
    const aspect = r.width / r.height;
    if (aspect < 0.75 || aspect > 1.33) return false;
    const cs = getComputedStyle(el);
    const radius = cs.borderTopLeftRadius;
    const radiusOk = radius.includes('%') ? parseFloat(radius) >= 10 : (parseFloat(radius) || 0) >= 4;
    if (!radiusOk) return false;
    if ((cs.backgroundImage || '').includes('gradient')) return true;
    const c = parse(cs.backgroundColor || '');
    if (!c || c.a < 0.05) return false;
    const chroma = Math.max(c.r, c.g, c.b) - Math.min(c.r, c.g, c.b);
    return chroma >= 8; // 「着色」: グレー地は除外、淡い tint(indigo-100 等)は含める
  };
  const holdsIcon = (el: Element): boolean => {
    if (el.querySelector('svg, img')) return true;
    const t = (el.textContent || '').trim();
    return t.length > 0 && Array.from(t).length <= 3 && emoji.test(t);
  };
  const out: DescribeResult[] = [];
  const seen = new Set<Element>();
  for (const card of Array.from(document.querySelectorAll('div, article, li, section'))) {
    if (!cardish(card)) continue;
    const cr = card.getBoundingClientRect();
    if (cr.width < 80 || cr.height < 80) continue;
    const heading = card.querySelector('h2, h3, h4, h5, h6');
    if (!heading) continue;
    const headingTop = heading.getBoundingClientRect().top;
    for (const tile of Array.from(card.querySelectorAll('div, span, a, figure'))) {
      if (seen.has(tile)) continue;
      if (!isTile(tile) || !holdsIcon(tile)) continue;
      const tr = tile.getBoundingClientRect();
      if (tr.bottom > headingTop + 8) continue; // 見出し直上にあること
      seen.add(tile);
      out.push(describe(tile));
    }
  }
  return out;
};

export const iconTileAboveHeadingRule: BrowserRule = {
  detectorId: 'icon-tile-above-heading',
  featureId: 'icon_tile_above_heading',
  note: '着色背景の角丸アイコンタイルが見出し直上に置かれている',
  scan: scanIconTileAboveHeading,
};

export const iconTileAboveHeading: MethodADetector = detectorFromScan(iconTileAboveHeadingRule);

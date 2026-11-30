import type { BrowserRule, DescribeResult, MethodADetector, ScanFn } from '../../types';
import { detectorFromScan } from '../from-scan';

/**
 * カードの片側のカラー枠線(カタログ #5、impeccable の "side-tab" 相当)。
 * カード的な要素で、4辺のいずれか1辺だけ支配的に太い有彩色ボーダーを検出する。
 * 対象の辺は左側に限定しない(上下左右いずれも同条件)。
 * border だけでなく、::before/::after 疑似要素による辺沿いの有彩色アクセント帯
 * (絶対配置で1辺に張り付く細い帯)も同じ指紋として扱う。
 * v2 で追加: 「カードグリッドで反復する」条件 — 同一親の下に該当カードが2枚以上
 * 並ぶ場合のみ発火する(単独カードのアクセント枠線は人間製にも多く、指紋としない)。
 */
/** in-page スキャン(自己完結)。Playwright evaluate と content script の両方で動く。 */
export const scanCardOneSidedBorder: ScanFn = () => {
  const describe = (window as unknown as { __slopDescribe: (el: Element) => DescribeResult }).__slopDescribe;
  const parse = (s: string): { r: number; g: number; b: number; a: number } | null => {
    const n = (s.match(/[\d.]+/g) || []).map(Number);
    if (n.length < 3) return null;
    return { r: n[0]!, g: n[1]!, b: n[2]!, a: n.length >= 4 ? n[3]! : 1 };
  };
  const isNeutral = (s: string): boolean => {
    const c = parse(s);
    if (!c) return true;
    if (c.a < 0.2) return true;
    const chroma = Math.max(c.r, c.g, c.b) - Math.min(c.r, c.g, c.b);
    return chroma < 20; // グレー/無彩色は「カラー枠線」ではない
  };
  const sides = ['Top', 'Right', 'Bottom', 'Left'] as const;
  const isCardish = (el: Element, cs: CSSStyleDeclaration): boolean => {
    const cls = (el.getAttribute('class') || '').toLowerCase();
    if (/card|panel|box|tile|feature/.test(cls)) return true;
    const radius = parseFloat(cs.borderTopLeftRadius) || 0;
    const bg = cs.backgroundColor || '';
    const hasBg = !!bg && !/rgba?\(0,\s*0,\s*0,\s*0\)|transparent/.test(bg);
    const hasShadow = !!cs.boxShadow && cs.boxShadow !== 'none';
    return radius > 0 || hasBg || hasShadow;
  };
  const hasOneSidedBorder = (cs: CSSStyleDeclaration): boolean => {
    const widths: Record<string, number> = {};
    for (const s of sides) widths[s] = parseFloat(cs.getPropertyValue(`border-${s.toLowerCase()}-width`)) || 0;
    for (const side of sides) {
      const w = widths[side]!;
      // spec は「太い」有彩色枠線。2px 未満の極細枠(1px hairline 等)は拾わない。
      if (w < 2 || isNeutral(cs.getPropertyValue(`border-${side.toLowerCase()}-color`))) continue;
      const maxOther = Math.max(...sides.filter((s) => s !== side).map((s) => widths[s]!));
      if (!(maxOther <= 1 || w >= maxOther * 2)) continue; // 支配的な1辺のみ
      return true;
    }
    return false;
  };
  // ::before/::after で作られた辺沿いのアクセント帯(絶対配置・細い・1辺に張り付き・有彩色)
  const hasEdgeAccentStrip = (el: Element): boolean => {
    const rect = el.getBoundingClientRect();
    if (rect.width < 40 || rect.height < 24) return false;
    for (const pseudo of ['::before', '::after'] as const) {
      const ps = getComputedStyle(el, pseudo);
      if (!ps || ps.content === 'none' || ps.position !== 'absolute') continue;
      if (ps.display === 'none' || parseFloat(ps.opacity) === 0) continue;
      const w = parseFloat(ps.width) || 0;
      const h = parseFloat(ps.height) || 0;
      if (w <= 0 || h <= 0) continue;
      const nearEdge = (v: string) => Math.abs(parseFloat(v) || 0) <= 1;
      const horizontal = h >= 2 && h <= 12 && w >= rect.width * 0.9 && (nearEdge(ps.top) || nearEdge(ps.bottom));
      const vertical = w >= 2 && w <= 12 && h >= rect.height * 0.9 && (nearEdge(ps.left) || nearEdge(ps.right));
      if (!horizontal && !vertical) continue;
      if (!isNeutral(ps.backgroundColor)) return true;
      const bgi = ps.backgroundImage || '';
      if (bgi.includes('gradient') && (bgi.match(/rgba?\([^)]*\)/g) || []).some((c) => !isNeutral(c))) return true;
    }
    return false;
  };
  const matched: Element[] = [];
  for (const el of Array.from(document.querySelectorAll('*'))) {
    const cs = getComputedStyle(el);
    if (!isCardish(el, cs)) continue;
    if (hasOneSidedBorder(cs) || hasEdgeAccentStrip(el)) matched.push(el);
  }
  // 反復条件: 同一親の下に該当カードが2枚以上並ぶものだけ残す。
  // grid/flex 配置か、通常フロー(block/list)での同種カードの縦積み反復を許す。
  const byParent = new Map<Element, Element[]>();
  for (const el of matched) {
    const p = el.parentElement;
    if (!p) continue;
    const list = byParent.get(p) ?? [];
    list.push(el);
    byParent.set(p, list);
  }
  const out: DescribeResult[] = [];
  for (const [p, list] of byParent) {
    if (list.length < 2) continue;
    const display = getComputedStyle(p).display;
    const isGridFlex = /grid|flex/.test(display);
    // 通常フローでも、同種のカードが2枚以上並ぶ反復なら指紋とみなす
    // (ul>li.card や div>div.card の縦積み。border-left: 4px 系の side-tab を拾う)。
    // signature は tag + 先頭クラス(ベースクラス)。.card.blue / .card.red のような
    // 修飾クラス違いの反復も同種として扱う。
    const sig = (el: Element) => `${el.tagName}.${(el.getAttribute('class') || '').trim().split(/\s+/)[0] || ''}`;
    const repeated = list.length >= 2 && list.every((el) => sig(el) === sig(list[0]!));
    if (!isGridFlex && !repeated) continue;
    for (const el of list) out.push(describe(el));
  }
  return out;
};

export const cardOneSidedBorderRule: BrowserRule = {
  detectorId: 'card-one-sided-border',
  featureId: 'card_one_sided_border',
  note: '片側カラー枠線(side-tab)のカードがグリッドで反復',
  scan: scanCardOneSidedBorder,
};

export const cardOneSidedBorder: MethodADetector = detectorFromScan(cardOneSidedBorderRule);

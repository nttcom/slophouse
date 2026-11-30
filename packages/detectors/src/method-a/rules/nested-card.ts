import type { BrowserRule, DescribeResult, MethodADetector, ScanFn } from '../../types';
import { detectorFromScan } from '../from-scan';

/**
 * ネストカード(カタログ #17)。カード状コンテナの入れ子を検出する。
 *
 * 設計方針(Impeccable の card 定義を土台に、Hallmark の「semantic reason がない」を操作化):
 *  - card 判定は computed 値ベース: (影 または 枠線) かつ (角丸 または 背景塗り)。
 *    Impeccable はクラス名正規表現(/\bborder\b/ 等)依存で素の CSS を取りこぼすため、計算値で置換。
 *  - 除外は意味論優先(role=dialog / aria-haspopup / [popover] / <dialog> / details)＋クラス名の列挙。
 *  - 深さで判別を変える(Hallmark 2層 / kill-ai-slop 3層 の食い違いを両立):
 *      深さ3以上(card-like 祖先が2つ以上) → 3出典一致なので無条件で発火。
 *      深さ2(card-like 祖先が1つ)         → 次の A かつ B を課す:
 *        A. 面の分離(内側が独立した面として立っている): 内外の背景輝度差 ΔL ≥ 8、
 *           または 内側が独自の drop shadow を持つ。同一塗り・無影のサブパネルは 1枚に見えるので除外。
 *        B. 意味のない入れ子: (1) 兄弟テスト(外側が包む card-like 面が1枚だけ。2枚以上は
 *           グルーピングとして正当) または (2) チャネル冗長(内外が同じ channel で内側が何も足さない。
 *           特に「影の上の影」は物理的に無意味)。
 * 最内側だけを報告する。
 *
 * fp: 「設計上1枚しか包まない」正当なケース(空状態・レスポンシブ1列折返し・条件表示で1枚残り)は
 *     静止画から「たまたま今1枚」と区別できない。深さ2かつ単一子のとき兄弟テストが誤爆しうる。
 *     また面の分離が十分な入れ子は意図した段差として正当なこともあるが、単一子であれば発火させる。
 */
/** in-page スキャン(自己完結)。Playwright evaluate と content script の両方で動く。 */
export const scanNestedCard: ScanFn = () => {
  const describe = (window as unknown as { __slopDescribe: (el: Element) => DescribeResult }).__slopDescribe;
  const sides = ['top', 'right', 'bottom', 'left'];
  // ページ領域・フォーム部品・メディアは「カード」ではない
  const REGION = new Set(['main', 'section', 'header', 'footer', 'nav', 'aside', 'body', 'html', 'ul', 'ol', 'table', 'form']);
  const NONCARD = new Set(['button', 'select', 'input', 'textarea', 'option', 'progress', 'meter', 'img', 'video', 'canvas', 'picture', 'svg', 'a']);

  const lum = (bg: string): number | null => {
    const n = (bg.match(/[\d.]+/g) || []).map(Number);
    if (n.length < 3) return null;
    if (n.length >= 4 && n[3]! < 0.5) return null; // 半透明は面色として扱わない
    return 0.2126 * n[0]! + 0.7152 * n[1]! + 0.0722 * n[2]!;
  };
  const hasDropShadow = (cs: CSSStyleDeclaration): boolean => {
    const s = cs.boxShadow || '';
    return !!s && s !== 'none' && !/^inset/.test(s.trim());
  };
  const hasVisibleBorder = (cs: CSSStyleDeclaration): boolean =>
    cs.borderStyle !== 'none' && sides.some((s) => parseFloat(cs.getPropertyValue(`border-${s}-width`)) >= 1);
  const hasBgFill = (cs: CSSStyleDeclaration): boolean => {
    const bg = cs.backgroundColor || '';
    return !!bg && !/rgba?\(0,\s*0,\s*0,\s*0\)|transparent/.test(bg);
  };
  const hasRadius = (cs: CSSStyleDeclaration): boolean => (parseFloat(cs.borderTopLeftRadius) || 0) > 0;

  // 意味論的に「カードではない」もの(オーバーレイUI・展開パネル等)。
  const isSemanticNonCard = (el: Element): boolean => {
    const role = el.getAttribute('role');
    if (role === 'dialog' || role === 'tooltip' || role === 'menu' || role === 'listbox') return true;
    if (el.hasAttribute('aria-haspopup') || el.hasAttribute('popover')) return true;
    const tag = el.tagName.toLowerCase();
    if (tag === 'dialog' || tag === 'details' || tag === 'summary') return true;
    const cls = (el.getAttribute('class') || '').toLowerCase();
    if (/dropdown|popover|tooltip|menu|modal|dialog|drawer|sheet|toast|snackbar/.test(cls)) return true;
    return false;
  };

  // Impeccable 準拠: (影 または 枠線) かつ (角丸 または 背景) を computed 値で判定。
  const isCardLike = (el: Element): boolean => {
    const tag = el.tagName.toLowerCase();
    if (REGION.has(tag) || NONCARD.has(tag)) return false;
    if (isSemanticNonCard(el)) return false;
    const cs = getComputedStyle(el);
    if (cs.position === 'absolute' || cs.position === 'fixed') return false;
    const rect = el.getBoundingClientRect();
    if (rect.width < 50 || rect.height < 30) return false;
    if ((el.textContent || '').trim().length < 10) return false;
    // ピル/チップ(radius が高さの半分以上=完全な丸角)はカードではなくタグ/ラベル。
    // アイブロー・スキルタグ等の誤検出を防ぐため非カード扱いにする。
    const radius = parseFloat(cs.borderTopLeftRadius) || 0;
    if (radius >= rect.height / 2) return false;
    return (hasDropShadow(cs) || hasVisibleBorder(cs)) && (hasRadius(cs) || hasBgFill(cs));
  };

  // outer を「最も近い card-like 祖先」とする card-like 要素が何枚あるか。
  // 直接の子とは限らない(card > card-body > list > item のように間に非カードが挟まる)ため、
  // 子孫を走査し、途中に別の card-like が挟まらずに outer へ届くものだけを数える。
  const nearestCardAncestor = (el: Element): Element | null => {
    for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
      if (isCardLike(p)) return p;
    }
    return null;
  };
  const cardSiblingCount = (outer: Element): number => {
    let n = 0;
    for (const d of Array.from(outer.querySelectorAll('*'))) {
      if (isCardLike(d) && nearestCardAncestor(d) === outer) n++;
    }
    return n;
  };

  // チャネル冗長: 内外が同じ channel を使い、内側が新しい signaling を足していない。
  // 特に「影の上の影」(両方 drop shadow)は物理的に無意味。
  const channelRedundant = (inner: CSSStyleDeclaration, outer: CSSStyleDeclaration): boolean => {
    if (hasDropShadow(inner) && hasDropShadow(outer)) return true; // 影の上の影
    // 内外とも枠線のみ(影なし)で、内側が背景で面を足していない
    const innerAddsSurface = hasBgFill(inner);
    const outerBorderOnly = hasVisibleBorder(outer) && !hasDropShadow(outer);
    const innerBorderOnly = hasVisibleBorder(inner) && !hasDropShadow(inner);
    if (outerBorderOnly && innerBorderOnly && !innerAddsSurface) return true;
    return false;
  };

  // 面の分離: 内側が外側から独立した面として立っているか(内側独自の影 or 背景輝度差 ΔL ≥ 8)。
  // OKLCH L 差 0.03 相当を sRGB 相対輝度 8 unit で近似。同一塗り・無影のサブパネルは分離せず false。
  const isSeparated = (inner: CSSStyleDeclaration, outer: Element): boolean => {
    if (hasDropShadow(inner)) return true; // 内側が浮いていれば同色でも分離して見える
    // 内側が可視枠線と角丸を併せ持てば、外側と同色でも独立したカード面として立って見える。
    // (透明ラッパーを挟んだ同色クリームの入れ子 stat カード等。border+radius で明確にカード化)
    if (hasVisibleBorder(inner) && hasRadius(inner)) return true;
    const li = lum(inner.backgroundColor || '');
    const lo = lum(getComputedStyle(outer).backgroundColor || '');
    if (li === null || lo === null) return false;
    return Math.abs(li - lo) >= 8;
  };

  const flagged: Element[] = [];
  for (const el of Array.from(document.querySelectorAll('*'))) {
    if (!isCardLike(el)) continue;
    // 直近の card-like 祖先と、祖先チェーン中の card-like 総数(深さ)を求める。
    let nearest: Element | null = null;
    let depth = 0;
    for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
      if (isCardLike(p)) {
        if (!nearest) nearest = p;
        depth++;
      }
    }
    if (!nearest) continue; // 入れ子でない

    const ir = el.getBoundingClientRect();
    const pr = nearest.getBoundingClientRect();
    // 同サイズのラッパ(実質1枚)を除外
    if (!(ir.width <= pr.width * 0.98 && ir.width * ir.height <= pr.width * pr.height * 0.9)) continue;

    if (depth >= 2) {
      // 深さ3以上(祖先に card-like が2つ以上): 3出典一致、無条件で発火。
      flagged.push(el);
      continue;
    }
    // 深さ2: A(面の分離)かつ B(意味のない入れ子: 単一子 または チャネル冗長)。
    const ic = getComputedStyle(el);
    if (!isSeparated(ic, nearest)) continue; // A: 独立面として立っていなければ 1枚に見える → 除外
    const singleChild = cardSiblingCount(nearest) <= 1; // B-(1) 兄弟テスト
    const redundant = channelRedundant(ic, getComputedStyle(nearest)); // B-(2) チャネル冗長
    // B-(3) カードの入れ子反復: 内側が border+適度な角丸で明確にカード化され、外側(nearest)も
    // カードなら、複数枚並んでいても「カードの中にカードを反復して敷く」入れ子指紋として拾う。
    // (外カード内の stat カード群など。uniform_card_grid は等分グリッド全体を対象にするが、
    //  外カードに内包された反復小カードはカード性の二重化=nested_card の担当とする)
    // (ピル/チップは isCardLike で既に非カード扱いのため、ここは card 確定要素のみ通る)
    const nestedRepeat = hasVisibleBorder(ic) && hasRadius(ic);
    if (singleChild || redundant || nestedRepeat) flagged.push(el);
  }

  // 最内側のみ報告: 発火要素の中に、別の発火要素を子孫に含むもの(祖先)を落とす。
  const out: DescribeResult[] = [];
  for (const el of flagged) {
    if (flagged.some((other) => other !== el && el.contains(other))) continue;
    out.push(describe(el));
  }
  return out;
};

export const nestedCardRule: BrowserRule = {
  detectorId: 'nested-card',
  featureId: 'nested_card',
  note: 'カード状コンテナの入れ子(意味のないネスト)',
  scan: scanNestedCard,
};

export const nestedCard: MethodADetector = detectorFromScan(nestedCardRule);

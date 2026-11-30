import type { BrowserRule, DescribeResult, MethodADetector, ScanFn } from '../../types';
import { detectorFromScan } from '../from-scan';

/**
 * 見出し中の一語だけのイタリック(カタログ #4)。見出しの中で語/短句を1つだけ斜体に切り替えて
 * 強調する AI 生成 UI の定番。言語非依存の決定的シグネチャ(日本語=空白なしにも対応):
 *  - h1–h3 の見出しで、computed font-style が実際に斜体(italic/oblique、角度付き含む)の最外要素が
 *    ちょうど1箇所、かつ
 *  - その斜体部分が見出し全体の【少数部分】(斜体テキスト長 ≤ 見出し全体長 × 0.7、かつ全体と不一致)。
 * <em>/<i> でも CSS で font-style:normal にリセットされていれば斜体ではないので拾わない。
 * 見出し全体が斜体のもの、斜体が大半を占めるものは強調の切り替えではないので発火しない。
 */
/** in-page スキャン(自己完結)。Playwright evaluate と content script の両方で動く。 */
export const scanHeadingItalicWord: ScanFn = () => {
  const describe = (window as unknown as { __slopDescribe: (el: Element) => DescribeResult }).__slopDescribe;
  // computed font-style が実際に斜体か('oblique 20deg' 等の角度付きも拾う)。
  // <em>/<i> でも CSS で normal にリセットされていれば斜体ではない。
  const isItalic = (el: Element): boolean => {
    const fs = (getComputedStyle(el).fontStyle || '').trim();
    return fs.startsWith('italic') || fs.startsWith('oblique');
  };
  const out: DescribeResult[] = [];
  for (const h of Array.from(document.querySelectorAll('h1, h2, h3'))) {
    const full = (h.textContent || '').trim();
    if (full.length < 2) continue;
    // 実際に斜体で表示される要素のうち「最も外側」のものだけを数える(斜体は継承するため、
    // 斜体語の内側の子要素を二重に数えない)。
    const italics = Array.from(h.querySelectorAll<HTMLElement>('*')).filter((el) => {
      if ((el.textContent || '').trim().length < 1) return false;
      if (!isItalic(el)) return false;
      // 祖先(h 内)に既に斜体要素があれば、それは外側で代表されるので除外
      for (let p = el.parentElement; p && p !== h; p = p.parentElement) {
        if (isItalic(p)) return false;
      }
      return true;
    });
    if (italics.length !== 1) continue; // ちょうど1箇所
    const em = italics[0]!;
    const emText = (em.textContent || '').trim();
    if (emText.length < 1 || emText === full) continue; // 見出し全体が斜体は「一語の切替」ではない
    // 斜体は見出しの少数部分(語/短句)。言語非依存の文字長比で判定(日本語=空白なしにも対応)。
    if (emText.length > full.length * 0.7) continue;
    out.push(describe(em));
  }
  return out;
};

export const headingItalicWordRule: BrowserRule = {
  detectorId: 'heading-italic-word',
  featureId: 'heading_italic_word',
  note: '見出しの中で一語だけをイタリックにして強調している',
  scan: scanHeadingItalicWord,
};

export const headingItalicWord: MethodADetector = detectorFromScan(headingItalicWordRule);

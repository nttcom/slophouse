import type { BrowserRule, DescribeResult, MethodADetector, ScanFn } from '../../types';
import { detectorFromScan } from '../from-scan';

/**
 * アイコン代わりの絵文字(カタログ #7)。UI 要素のアイコン位置(短いラベルの先頭)に絵文字が
 * 置かれているものを検出する。固定セレクタに頼らず全要素を走査し、絵文字だけ/絵文字始まりの
 * 短い leaf 要素(直接テキストが絵文字始まり)を拾う。
 *
 * 「絵文字」の判定は次のいずれか。★♥✔™©®▶ 等のテキスト記号(dingbats/低位コードポイント)は
 * 絵文字表示ではないので除外する:
 *  - Emoji_Presentation を持つ(デフォルトで絵文字表示のコードポイント。例 🚀✨)
 *  - 真の絵文字ブロック(コードポイント ≥ U+1F000。VS16 無しでも絵文字表示される 🍽 等)
 *  - VS16(U+FE0F)付きで絵文字化されたもの(例 ⚡️ ▶️)
 */
/** in-page スキャン(自己完結)。Playwright evaluate と content script の両方で動く。 */
export const scanEmojiAsIcon: ScanFn = () => {
  const describe = (window as unknown as { __slopDescribe: (el: Element) => DescribeResult }).__slopDescribe;
  const presentation = /\p{Emoji_Presentation}/u;
  // 1 文字が「絵文字」か: Emoji_Presentation、または真の絵文字ブロック(≥U+1F000)。
  const isEmojiChar = (ch: string, next: string | undefined): boolean => {
    if (presentation.test(ch)) return true;
    const cp = ch.codePointAt(0) ?? 0;
    if (cp >= 0x1f000) return true; // 絵文字ブロック(🍽 等 VS16 無しも含む)
    if (next === '️') return true; // VS16 で絵文字化(⚡️ ▶️ 等)
    return false;
  };
  // 文字列の「先頭」が絵文字か(空白は読み飛ばす)。★♥✔ 等の記号始まりは false。
  const startsWithEmoji = (s: string): boolean => {
    const chars = Array.from(s.trim());
    for (let i = 0; i < Math.min(chars.length, 3); i++) {
      if (/\s/.test(chars[i]!)) continue;
      return isEmojiChar(chars[i]!, chars[i + 1]);
    }
    return false;
  };
  const SKIP = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE']);
  const out: DescribeResult[] = [];
  const seen = new Set<Element>();
  for (const el of Array.from(document.querySelectorAll('body *'))) {
    if (SKIP.has(el.tagName)) continue;
    if (seen.has(el)) continue;
    // 直接テキスト(子孫ではなく自分のテキストノード)が絵文字始まりの leaf を対象にする。
    const directText = Array.from(el.childNodes)
      .filter((n) => n.nodeType === 3)
      .map((n) => n.textContent || '')
      .join('')
      .trim();
    if (directText.length === 0 || directText.length > 60) continue;
    if (!startsWithEmoji(directText)) continue;
    seen.add(el);
    out.push(describe(el));
  }
  return out;
};

export const emojiAsIconRule: BrowserRule = {
  detectorId: 'emoji-as-icon',
  featureId: 'emoji_as_icon',
  note: 'アイコン代わりの絵文字',
  scan: scanEmojiAsIcon,
};

export const emojiAsIcon: MethodADetector = detectorFromScan(emojiAsIconRule, {
  async fix(page) {
    // detect と同じ判定で、先頭の絵文字だけを剥がす(テキスト記号は残す)。
    await page.evaluate(() => {
      const presentation = /\p{Emoji_Presentation}/u;
      const isEmojiChar = (ch: string, next: string | undefined): boolean => {
        if (presentation.test(ch)) return true;
        const cp = ch.codePointAt(0) ?? 0;
        if (cp >= 0x1f000) return true;
        if (next === '️') return true;
        return false;
      };
      const stripLeadingEmoji = (s: string): string => {
        const chars = Array.from(s);
        let i = 0;
        while (i < chars.length) {
          if (/\s/.test(chars[i]!)) { i++; continue; }
          if (isEmojiChar(chars[i]!, chars[i + 1])) {
            i += chars[i + 1] === '️' ? 2 : 1;
            continue;
          }
          break;
        }
        return chars.slice(i).join('').trim();
      };
      const SKIP = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE']);
      for (const el of Array.from(document.querySelectorAll('body *'))) {
        if (SKIP.has(el.tagName)) continue;
        const directNodes = Array.from(el.childNodes).filter((n) => n.nodeType === 3);
        const directText = directNodes.map((n) => n.textContent || '').join('').trim();
        if (directText.length === 0 || directText.length > 60) continue;
        // 最初のテキストノードだけを対象に先頭絵文字を除去(構造は保つ)。
        const first = directNodes[0];
        if (first) first.textContent = stripLeadingEmoji(first.textContent || '');
      }
    });
  },
});

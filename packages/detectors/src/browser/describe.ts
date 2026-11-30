import type { DescribeResult } from '../types';

/**
 * renderer の INJECT_SCRIPT(packages/renderer/src/inject.ts)の TypeScript 移植。
 * MV3 の CSP は eval/文字列注入を禁止するため、拡張では関数として同梱して呼ぶ。
 * ロジックを変更する場合は inject.ts と必ず同期させること(keep in sync)。
 */
export function cssPath(el: Element): string {
  if (!el || el.nodeType !== 1) return '';
  if (el.id) return `${el.tagName.toLowerCase()}#${el.id}`;
  const parts: string[] = [];
  let node: Element | null = el;
  while (node && node.nodeType === 1 && parts.length < 5) {
    let sel = node.tagName.toLowerCase();
    if (node.classList && node.classList.length) {
      sel += `.${Array.from(node.classList).slice(0, 2).join('.')}`;
    }
    const parent = node.parentElement;
    if (parent) {
      const cur = node;
      const sibs = Array.from(parent.children).filter((c) => c.tagName === cur.tagName);
      if (sibs.length > 1) sel += `:nth-of-type(${sibs.indexOf(cur) + 1})`;
    }
    parts.unshift(sel);
    node = node.parentElement;
  }
  return parts.join(' > ');
}

/** ページ座標(scrollX/Y 込み)の bbox を持つシリアライズ可能な要素記述子。 */
export function describe(el: Element): DescribeResult {
  const r = el.getBoundingClientRect();
  return {
    tag: el.tagName.toLowerCase(),
    ...(el.id ? { id: el.id } : {}),
    classes: Array.from(el.classList || []),
    selector: cssPath(el),
    bbox: {
      x: r.x + window.scrollX,
      y: r.y + window.scrollY,
      w: r.width,
      h: r.height,
    },
  };
}

/**
 * scan 関数群の唯一の外部依存 window.__slopDescribe / __slopCssPath を設置する。
 * renderer では INJECT_SCRIPT が同じものを注入する。__name シムは esbuild の
 * keepNames ラッパ対策(inject.ts と同じ理由)。
 */
export function installDescribe(): void {
  const w = window as unknown as Record<string, unknown>;
  if (typeof w['__name'] === 'undefined') w['__name'] = (fn: unknown) => fn;
  w['__slopCssPath'] = cssPath;
  w['__slopDescribe'] = describe;
}

/**
 * Injected into every page at document start. Exposes two helpers on `window`
 * so detectors can return a consistent, serializable descriptor for any element:
 *   - window.__slopCssPath(el)  → a reasonably-unique CSS selector
 *   - window.__slopDescribe(el) → { tag, id, classes, selector, bbox } in page coords
 *
 * keep in sync: Chrome 拡張用の TS 移植が packages/detectors/src/browser/describe.ts にある
 * (MV3 の CSP は文字列注入不可のため関数版を同梱している)。ロジック変更時は両方を更新すること。
 */
export const INJECT_SCRIPT = `
(() => {
  // esbuild (via tsx) emits keepNames wrappers that reference a module-scope
  // __name helper. Playwright serializes detector page-functions by toString(),
  // so that helper is absent in the page. Shim it globally to keep every
  // evaluate() body (current and future) working regardless of inner named fns.
  if (typeof window.__name === 'undefined') {
    window.__name = function (fn) { return fn; };
  }
  function cssPath(el) {
    if (!el || el.nodeType !== 1) return '';
    if (el.id) return el.tagName.toLowerCase() + '#' + el.id;
    const parts = [];
    let node = el;
    while (node && node.nodeType === 1 && parts.length < 5) {
      let sel = node.tagName.toLowerCase();
      if (node.classList && node.classList.length) {
        sel += '.' + Array.from(node.classList).slice(0, 2).join('.');
      }
      const parent = node.parentElement;
      if (parent) {
        const sibs = Array.from(parent.children).filter((c) => c.tagName === node.tagName);
        if (sibs.length > 1) sel += ':nth-of-type(' + (sibs.indexOf(node) + 1) + ')';
      }
      parts.unshift(sel);
      node = node.parentElement;
    }
    return parts.join(' > ');
  }
  function describe(el) {
    const r = el.getBoundingClientRect();
    return {
      tag: el.tagName.toLowerCase(),
      id: el.id || undefined,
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
  window.__slopCssPath = cssPath;
  window.__slopDescribe = describe;
})();
`;

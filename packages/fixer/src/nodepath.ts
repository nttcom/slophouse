/**
 * nodePath(<html> からの要素子インデックス列)の解決ヘルパ。
 *
 * 生成規約は eval/pred-export.ts の resolveNodePaths と同一に保つこと(照合の主キー):
 * 対象要素から parentElement を辿り、各段で parentElement.children 内の indexOf を unshift、
 * <html> まで遡る。逆走査(apply 側)は document.documentElement から children[idx] で降りる。
 */

/** Playwright の Page を構造的に受ける最小型(playwright への依存を持たないため)。 */
export interface EvaluablePage {
  evaluate<R, A>(fn: (arg: A) => R | Promise<R>, arg: A): Promise<R>;
  evaluate<R>(fn: () => R | Promise<R>): Promise<R>;
}

/**
 * 与えた selector 群を nodePath へ解決する。解決不能(当たらない/`(VLM推定領域)` 等)は Map に含めない。
 * eval/pred-export.ts の resolveNodePaths と同一実装(パッケージ境界のため再掲)。
 */
export async function resolveSelectorNodePaths(
  page: EvaluablePage,
  selectors: string[],
): Promise<Map<string, number[]>> {
  const uniq = [...new Set(selectors.filter((s) => s && s !== '(VLM推定領域)'))];
  if (uniq.length === 0) return new Map();
  const entries = await page.evaluate((sels: string[]) => {
    const out: [string, number[]][] = [];
    for (const sel of sels) {
      let el: Element | null = null;
      try {
        el = document.querySelector(sel);
      } catch {
        el = null;
      }
      if (!el) continue;
      const path: number[] = [];
      let node: Element | null = el;
      while (node && node.parentElement) {
        path.unshift(Array.prototype.indexOf.call(node.parentElement.children, node));
        node = node.parentElement;
      }
      out.push([sel, path]);
    }
    return out;
  }, uniq);
  return new Map(entries);
}

/**
 * フルページ座標の bbox 中心をヒットテストして DOM ノードの nodePath を得る。
 * Method B(VLM 推定領域)findings のように selector が無い指摘を DOM ノードへ橋渡しする。
 * 解決不能なら null。
 */
export async function bboxToNodePath(
  page: EvaluablePage,
  bbox: { x: number; y: number; w: number; h: number },
): Promise<number[] | null> {
  return page.evaluate((bb: { x: number; y: number; w: number; h: number }) => {
    const cx = bb.x + bb.w / 2;
    const cy = bb.y + bb.h / 2;
    const doc = document.documentElement;
    // 中心が可視範囲に来るようスクロールしてから viewport 相対でヒットテストする。
    const maxY = Math.max(0, doc.scrollHeight - window.innerHeight);
    const maxX = Math.max(0, doc.scrollWidth - window.innerWidth);
    const sy = Math.max(0, Math.min(cy - window.innerHeight / 2, maxY));
    const sx = Math.max(0, Math.min(cx - window.innerWidth / 2, maxX));
    window.scrollTo(sx, sy);
    const vx = cx - window.scrollX;
    const vy = cy - window.scrollY;
    const el = document.elementFromPoint(vx, vy);
    window.scrollTo(0, 0);
    if (!el) return null;
    const path: number[] = [];
    let node: Element | null = el;
    while (node && node.parentElement) {
      path.unshift(Array.prototype.indexOf.call(node.parentElement.children, node));
      node = node.parentElement;
    }
    return path;
  }, bbox);
}

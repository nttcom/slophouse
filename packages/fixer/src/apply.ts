/**
 * 制約付きパッチの適用器。ブラウザ内(page.evaluate)で3操作を機械的に適用し、
 * document.documentElement.outerHTML を after.html として返す。
 *
 * 構成的保証:
 *  - style-override は「一意属性の付与 + その属性を狙う単一 <style> への追記」だけを行い、
 *    既存 CSS ルールを一切書き換えない → 指摘外ノードへ波及しない (G2)。
 *  - node-delete は解決した唯一の要素のみ .remove()(<html>/<body> は拒否)。
 *  - global-token は documentElement/body へインラインで setProperty(カスケードで既存に勝つ)。
 *  - 適用前後のテキストノード列を採取し、after が before の部分列(=削除のみ・追加/改変なし)で
 *    あることを検査する (G1: domIdentityOk)。
 */
import type { EvaluablePage } from './nodepath';
import type { Patch, PatchOp } from './patch';
import { isSubsequence, unmatchedAfter } from './values';

export interface ApplyResult {
  /** documentElement.outerHTML(適用後)。 */
  afterHtml: string;
  /** 実際に適用された操作。 */
  applied: PatchOp[];
  /** 適用予定だったが適用できなかった操作(ノード未解決 / ルート拒否)。 */
  skipped: { op: PatchOp; reason: string }[];
  /** G1: 削除以外でテキストが増減・改変されていないか。 */
  domIdentityOk: boolean;
  /** G1 違反時の差分サンプル(after にあり before に無いテキスト)。 */
  domIdentityViolations: string[];
}

interface EvalReturn {
  afterHtml: string;
  appliedIdx: number[];
  skipped: { idx: number; reason: string }[];
  removedHtml: Record<number, string>;
  beforeTexts: string[];
  afterTexts: string[];
}

export async function applyPatch(page: EvaluablePage, patch: Patch): Promise<ApplyResult> {
  const r = await page.evaluate((p: Patch): EvalReturn => {
    const collectTexts = (): string[] => {
      const out: string[] = [];
      const walker = document.createTreeWalker(document.documentElement, NodeFilter.SHOW_TEXT);
      let n = walker.nextNode();
      while (n) {
        const parent = n.parentElement;
        const tag = parent?.tagName;
        const data = n.nodeValue ?? '';
        if (tag !== 'SCRIPT' && tag !== 'STYLE' && data.trim() !== '') out.push(data);
        n = walker.nextNode();
      }
      return out;
    };

    const walk = (nodePath: number[]): Element | null => {
      let node: Element | null = document.documentElement;
      for (const idx of nodePath) {
        node = node ? node.children[idx] ?? null : null;
      }
      return node;
    };

    const beforeTexts = collectTexts();

    // PASS 1: 要素対象の op を live ハンドルへ解決(削除でインデックスがずれる前に確定)。
    const handles = new Map<number, Element>();
    const skipped: { idx: number; reason: string }[] = [];
    p.ops.forEach((op, idx) => {
      if (op.op === 'style-override' || op.op === 'node-delete') {
        const el = walk(op.nodePath);
        if (!el) {
          skipped.push({ idx, reason: 'unresolved-node' });
          return;
        }
        if (op.op === 'node-delete' && (el === document.documentElement || el === document.body)) {
          skipped.push({ idx, reason: 'refused-root' });
          return;
        }
        handles.set(idx, el);
      }
    });

    // PASS 2: 変異。
    const appliedIdx: number[] = [];
    const removedHtml: Record<number, string> = {};
    const cssParts: string[] = [];
    p.ops.forEach((op, idx) => {
      if (op.op === 'style-override') {
        const el = handles.get(idx);
        if (!el) return;
        el.setAttribute(op.attr, op.attrValue);
        const decls = Object.entries(op.declarations)
          .map(([k, v]) => `${k}:${v}!important`)
          .join(';');
        const sel = `[${op.attr}="${op.attrValue}"]`;
        if (decls) cssParts.push(`${sel}{${decls}}`);
        if (op.cancelPseudo) cssParts.push(`${sel}::before,${sel}::after{content:none!important}`);
        appliedIdx.push(idx);
      } else if (op.op === 'node-delete') {
        const el = handles.get(idx);
        if (!el) return;
        removedHtml[idx] = el.outerHTML;
        el.remove();
        appliedIdx.push(idx);
      } else if (op.op === 'global-token') {
        for (const [k, v] of Object.entries(op.rootVars ?? {})) {
          document.documentElement.style.setProperty(k, v);
        }
        for (const [k, v] of Object.entries(op.bodyDecls ?? {})) {
          document.body.style.setProperty(k, v);
        }
        appliedIdx.push(idx);
      }
      // unsupported: 何もしない(ログにのみ残る)。
    });

    if (cssParts.length > 0) {
      let styleTag = document.getElementById(p.styleTagId) as HTMLStyleElement | null;
      if (!styleTag) {
        styleTag = document.createElement('style');
        styleTag.id = p.styleTagId;
        document.head.appendChild(styleTag);
      }
      styleTag.textContent = cssParts.join('\n');
    }

    const afterTexts = collectTexts();
    return {
      afterHtml: document.documentElement.outerHTML,
      appliedIdx,
      skipped,
      removedHtml,
      beforeTexts,
      afterTexts,
    };
  }, patch);

  // 削除前 outerHTML を該当 op へ記録(機械可読ログの充実)。
  for (const [idxStr, html] of Object.entries(r.removedHtml)) {
    const op = patch.ops[Number(idxStr)];
    if (op && op.op === 'node-delete') op.removedOuterHtml = html;
  }

  const applied = r.appliedIdx.map((i) => patch.ops[i]).filter((o): o is PatchOp => o !== undefined);
  const skipped = r.skipped
    .map(({ idx, reason }) => {
      const op = patch.ops[idx];
      return op ? { op, reason } : undefined;
    })
    .filter((s): s is { op: PatchOp; reason: string } => s !== undefined);

  const domIdentityOk = isSubsequence(r.afterTexts, r.beforeTexts);
  const domIdentityViolations = domIdentityOk ? [] : unmatchedAfter(r.afterTexts, r.beforeTexts).slice(0, 5);

  return { afterHtml: r.afterHtml, applied, skipped, domIdentityOk, domIdentityViolations };
}

/**
 * LLM アーム(generatePatch)と手動アーム(scaffold/apply-patch)が共有する機構。
 *   - buildEntries: 指摘を「対象外/構造的/ノードレベル/画面レベル」へ振り分け、nodePath を解決する。
 *   - collectScaffoldContext: 各ノードの算出スタイル+親/兄弟、:root トークン、デザイン文脈を採取する。
 *   - buildPatchFromEdits: {findingId, operation, params} の編集列を検証して PatchOp[] に変換する。
 *   - buildScaffold: 上記に「指紋種別ごとの既定修正」を載せた直列化モデル(手動下書きの素)を作る。
 * generatePatch はこれらを呼ぶだけになり、挙動は不変。
 */
import { getFeatureDef, type Bbox, type Finding } from '@slophouse/core';
import {
  ALLOWED_OPS,
  allowedOpsFor,
  isOutOfScope,
  isStructuralUnsupported,
  type OperationKind,
  type PatchOp,
  type UnsupportedOp,
} from './patch';
import { bboxToNodePath, resolveSelectorNodePaths, type EvaluablePage } from './nodepath';
import { filterBodyDecls, filterRootVars, sanitizeDecls } from './values';

const MAX_NODES_PER_FINDING = 12;

export interface NodeEntry {
  id: string;
  nodePath: number[];
  selector: string;
  featureIds: string[];
  allowedOps: OperationKind[];
  /** 代表 bbox(ロケータ描画用)。 */
  bbox?: Bbox;
}

export interface GlobalEntry {
  id: string;
  featureId: string;
  /** 代表ノードの bbox があればロケータに枠を出す(画面レベルは無いこともある)。 */
  bbox?: Bbox;
}

export interface AuditInfo {
  outerHtml: string;
  computed: Record<string, string>;
  /** 親要素の算出スタイル(周囲と揃えるため)。 */
  parent?: Record<string, string>;
  /** 兄弟要素の算出スタイル(最大3件。一貫性・調和の判断材料)。 */
  siblings?: { tag: string; computed: Record<string, string> }[];
}

/** ページ全体のデザイン文脈(周囲と揃えるための基準値)。 */
export interface DesignContext {
  dominantTextColor: string;
  textColors: string[];
  dominantSurface: string;
  surfaces: string[];
  pageBackground: string;
  commonRadii: string[];
  commonBorderColors: string[];
  bodyFont: string;
  linkColor: string;
}

/** LLM ツール出力 / 手動下書きの共通の1編集。 */
export interface RawEdit {
  findingId?: string;
  operation?: string;
  params?: {
    declarations?: Record<string, unknown>;
    cancelPseudo?: boolean;
    rootVars?: Record<string, unknown>;
    bodyDecls?: Record<string, unknown>;
  };
  note?: string;
}

export interface BuiltEntries {
  nodeEntries: NodeEntry[];
  globalEntries: GlobalEntry[];
  /** 対象外/構造的/許可操作なし/未解決ノードとして記録する ops。 */
  unsupportedOps: UnsupportedOp[];
}

/**
 * 指摘を振り分け、ノード対象は nodePath を解決して重複排除する。
 * 挙動は generatePatch の旧インライン処理と厳密に同一。
 */
export async function buildEntries(page: EvaluablePage, findings: Finding[]): Promise<BuiltEntries> {
  const globalEntries: GlobalEntry[] = [];
  const unsupportedOps: UnsupportedOp[] = [];
  const pending: { finding: Finding; selector: string; bbox: Bbox }[] = [];
  let gi = 0;

  for (const f of findings) {
    if (!f.present) continue;
    if (isOutOfScope(f.featureId)) {
      unsupportedOps.push({ op: 'unsupported', featureId: f.featureId, reason: 'out-of-scope-typography' });
      continue;
    }
    if (isStructuralUnsupported(f.featureId)) {
      unsupportedOps.push({ op: 'unsupported', featureId: f.featureId, reason: 'structural-layout' });
      continue;
    }
    const allowed = allowedOpsFor(f.featureId);
    if (allowed.length === 0) {
      unsupportedOps.push({ op: 'unsupported', featureId: f.featureId, reason: 'invalid-operation', detail: '許可操作なし' });
      continue;
    }
    // 第一操作が global-token の指紋は画面レベル扱い(併用許可の style-override は下書きで明示的に足す)。
    if (allowed[0] === 'global-token') {
      const bbox = f.nodes?.[0]?.bbox ?? f.node?.bbox;
      globalEntries.push({ id: `g${gi++}`, featureId: f.featureId, bbox });
      continue;
    }
    const nodes = f.nodes && f.nodes.length > 0 ? f.nodes : f.node ? [f.node] : [];
    for (const n of nodes.slice(0, MAX_NODES_PER_FINDING)) {
      if (!n.bbox) continue;
      pending.push({ finding: f, selector: n.selector, bbox: n.bbox });
    }
  }

  const selMap = await resolveSelectorNodePaths(
    page,
    pending.map((p) => p.selector),
  );
  const byPath = new Map<string, NodeEntry>();
  let ni = 0;
  for (const p of pending) {
    let nodePath = selMap.get(p.selector);
    if (!nodePath) {
      const hit = await bboxToNodePath(page, p.bbox);
      if (hit) nodePath = hit;
    }
    if (!nodePath) {
      unsupportedOps.push({ op: 'unsupported', featureId: p.finding.featureId, reason: 'unresolved-node', detail: p.selector });
      continue;
    }
    const key = nodePath.join(',');
    const existing = byPath.get(key);
    const ops = allowedOpsFor(p.finding.featureId);
    if (existing) {
      if (!existing.featureIds.includes(p.finding.featureId)) existing.featureIds.push(p.finding.featureId);
      for (const o of ops) if (!existing.allowedOps.includes(o)) existing.allowedOps.push(o);
    } else {
      byPath.set(key, {
        id: `n${ni++}`,
        nodePath,
        selector: p.selector,
        featureIds: [p.finding.featureId],
        allowedOps: [...ops],
        bbox: p.bbox,
      });
    }
  }
  return { nodeEntries: [...byPath.values()], globalEntries, unsupportedOps };
}

// ---- 監査情報の採取(page.evaluate) --------------------------------------

export async function collectAuditInfo(
  page: EvaluablePage,
  items: { id: string; nodePath: number[] }[],
): Promise<Record<string, AuditInfo | null>> {
  if (items.length === 0) return {};
  return page.evaluate((its: { id: string; nodePath: number[] }[]) => {
    const walk = (np: number[]): Element | null => {
      let node: Element | null = document.documentElement;
      for (const i of np) node = node ? node.children[i] ?? null : null;
      return node;
    };
    const full = (el: Element): Record<string, string> => {
      const cs = getComputedStyle(el);
      return {
        color: cs.color,
        backgroundColor: cs.backgroundColor,
        backgroundImage: cs.backgroundImage,
        borderRadius: cs.borderRadius,
        boxShadow: cs.boxShadow,
        border: cs.border,
        'backdrop-filter': cs.getPropertyValue('backdrop-filter') || 'none',
        animation: cs.animation,
        fontFamily: cs.fontFamily,
      };
    };
    const brief = (el: Element): Record<string, string> => {
      const cs = getComputedStyle(el);
      return {
        color: cs.color,
        backgroundColor: cs.backgroundColor,
        borderRadius: cs.borderRadius,
        border: cs.border,
        boxShadow: cs.boxShadow,
      };
    };
    const out: Record<
      string,
      {
        outerHtml: string;
        computed: Record<string, string>;
        parent?: Record<string, string>;
        siblings?: { tag: string; computed: Record<string, string> }[];
      } | null
    > = {};
    for (const it of its) {
      const el = walk(it.nodePath);
      if (!el) {
        out[it.id] = null;
        continue;
      }
      const parentEl = el.parentElement;
      const siblings: { tag: string; computed: Record<string, string> }[] = [];
      if (parentEl) {
        for (const c of Array.from(parentEl.children)) {
          if (c === el) continue;
          siblings.push({ tag: c.tagName.toLowerCase(), computed: brief(c) });
          if (siblings.length >= 3) break;
        }
      }
      out[it.id] = {
        outerHtml: el.outerHTML.slice(0, 1200),
        computed: full(el),
        parent: parentEl ? brief(parentEl) : undefined,
        siblings: siblings.length ? siblings : undefined,
      };
    }
    return out;
  }, items);
}

export async function collectDesignContext(page: EvaluablePage): Promise<DesignContext> {
  return page.evaluate(() => {
    const tally = (m: Map<string, number>, k: string): void => {
      if (k) m.set(k, (m.get(k) ?? 0) + 1);
    };
    const top = (m: Map<string, number>, n: number): string[] =>
      [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, n).map((e) => e[0]);
    const textColors = new Map<string, number>();
    const surfaces = new Map<string, number>();
    const radii = new Map<string, number>();
    const borderColors = new Map<string, number>();
    const TRANSPARENT = 'rgba(0, 0, 0, 0)';
    const els = Array.from(document.querySelectorAll('*')).slice(0, 3000);
    for (const el of els) {
      const cs = getComputedStyle(el);
      let hasText = false;
      for (const n of Array.from(el.childNodes)) {
        if (n.nodeType === 3 && (n.nodeValue ?? '').trim() !== '') {
          hasText = true;
          break;
        }
      }
      if (hasText) tally(textColors, cs.color);
      if (cs.backgroundColor && cs.backgroundColor !== TRANSPARENT) {
        const r = el.getBoundingClientRect();
        if (r.width >= 80 && r.height >= 40) tally(surfaces, cs.backgroundColor);
      }
      if (cs.borderRadius && cs.borderRadius !== '0px') tally(radii, cs.borderRadius);
      if (cs.borderTopWidth && cs.borderTopWidth !== '0px' && cs.borderTopStyle !== 'none') {
        tally(borderColors, cs.borderTopColor);
      }
    }
    const bodyCs = getComputedStyle(document.body);
    const link = document.querySelector('a');
    return {
      dominantTextColor: top(textColors, 1)[0] ?? bodyCs.color,
      textColors: top(textColors, 4),
      dominantSurface: top(surfaces, 1)[0] ?? bodyCs.backgroundColor,
      surfaces: top(surfaces, 4),
      pageBackground: bodyCs.backgroundColor,
      commonRadii: top(radii, 4),
      commonBorderColors: top(borderColors, 4),
      bodyFont: bodyCs.fontFamily,
      linkColor: link ? getComputedStyle(link).color : '',
    };
  });
}

export async function collectGlobalContext(
  page: EvaluablePage,
): Promise<{ rootVars: Record<string, string>; bodyBackground: string }> {
  return page.evaluate(() => {
    const vars: Record<string, string> = {};
    for (const sheet of Array.from(document.styleSheets)) {
      let rules: CSSRuleList | null = null;
      try {
        rules = sheet.cssRules;
      } catch {
        continue;
      }
      if (!rules) continue;
      for (const rule of Array.from(rules)) {
        const sr = (rule as CSSStyleRule).selectorText;
        if (sr && /(^|,)\s*(:root|html)\s*(,|$)/.test(sr)) {
          const style = (rule as CSSStyleRule).style;
          for (const name of Array.from(style)) {
            if (name.startsWith('--')) vars[name] = style.getPropertyValue(name).trim();
          }
        }
      }
    }
    const bodyCs = getComputedStyle(document.body);
    return { rootVars: vars, bodyBackground: bodyCs.backgroundColor };
  });
}

/** entries に対する監査情報 + :root トークン + デザイン文脈をまとめて採取。 */
export async function collectScaffoldContext(
  page: EvaluablePage,
  nodeEntries: NodeEntry[],
  globalEntries: GlobalEntry[],
): Promise<{
  audit: Record<string, AuditInfo | null>;
  globalCtx: { rootVars: Record<string, string>; bodyBackground: string };
  design: DesignContext;
}> {
  const audit = await collectAuditInfo(
    page,
    nodeEntries.map((e) => ({ id: e.id, nodePath: e.nodePath })),
  );
  const globalCtx = globalEntries.length > 0 ? await collectGlobalContext(page) : { rootVars: {}, bodyBackground: '' };
  const design = await collectDesignContext(page);
  return { audit, globalCtx, design };
}

// ---- 編集列 → PatchOp[](LLM/手動 共通の検証) --------------------------

/**
 * {findingId, operation, params} の編集列を検証して PatchOp[] に変換する。
 * 許可外操作・空値は unsupported に落とす。未対応の fixable 指摘は unaddressedReason で記録。
 * generatePatch の旧インライン検証と厳密に同一(unaddressedReason 既定 'llm-no-op')。
 */
export function buildPatchFromEdits(params: {
  nodeEntries: NodeEntry[];
  globalEntries: GlobalEntry[];
  rawEdits: RawEdit[];
  unaddressedReason?: UnsupportedOp['reason'];
}): PatchOp[] {
  const { nodeEntries, globalEntries, rawEdits } = params;
  const unaddressedReason = params.unaddressedReason ?? 'llm-no-op';
  const nodeById = new Map(nodeEntries.map((e) => [e.id, e]));
  const globalById = new Map(globalEntries.map((e) => [e.id, e]));
  const addressed = new Set<string>();
  const ops: PatchOp[] = [];
  let soSeq = 0;

  for (const edit of rawEdits) {
    const id = edit.findingId;
    if (!id || addressed.has(id)) continue;
    const op = edit.operation;

    const nodeEntry = nodeById.get(id);
    if (nodeEntry) {
      addressed.add(id);
      if (op === 'node-delete' && nodeEntry.allowedOps.includes('node-delete')) {
        ops.push({ op: 'node-delete', featureId: nodeEntry.featureIds[0] ?? '', nodePath: nodeEntry.nodePath });
      } else if (op === 'style-override' && nodeEntry.allowedOps.includes('style-override')) {
        const declarations = sanitizeDecls(edit.params?.declarations);
        if (Object.keys(declarations).length === 0) {
          ops.push({
            op: 'unsupported',
            featureId: nodeEntry.featureIds[0] ?? '',
            nodePath: nodeEntry.nodePath,
            reason: 'invalid-operation',
            detail: 'style-override に declarations が無い',
          });
        } else {
          ops.push({
            op: 'style-override',
            featureId: nodeEntry.featureIds[0] ?? '',
            nodePath: nodeEntry.nodePath,
            attr: 'data-slop-fix',
            attrValue: `f${soSeq++}`,
            declarations,
            cancelPseudo: edit.params?.cancelPseudo === true,
          });
        }
      } else {
        ops.push({
          op: 'unsupported',
          featureId: nodeEntry.featureIds[0] ?? '',
          nodePath: nodeEntry.nodePath,
          reason: 'invalid-operation',
          detail: `不許可の操作: ${op ?? '(なし)'}`,
        });
      }
      continue;
    }

    const globalEntry = globalById.get(id);
    if (globalEntry) {
      addressed.add(id);
      if (op !== 'global-token') {
        ops.push({
          op: 'unsupported',
          featureId: globalEntry.featureId,
          reason: 'invalid-operation',
          detail: `画面レベル指紋には global-token のみ許可: ${op ?? '(なし)'}`,
        });
        continue;
      }
      const rootVars = filterRootVars(edit.params?.rootVars);
      const bodyDecls = filterBodyDecls(edit.params?.bodyDecls);
      if (Object.keys(rootVars).length === 0 && Object.keys(bodyDecls).length === 0) {
        ops.push({
          op: 'unsupported',
          featureId: globalEntry.featureId,
          reason: 'invalid-operation',
          detail: 'global-token に有効なトークンが無い',
        });
      } else {
        ops.push({ op: 'global-token', featureId: globalEntry.featureId, rootVars, bodyDecls });
      }
    }
  }

  for (const e of nodeEntries) {
    if (!addressed.has(e.id)) {
      ops.push({ op: 'unsupported', featureId: e.featureIds[0] ?? '', nodePath: e.nodePath, reason: unaddressedReason });
    }
  }
  for (const e of globalEntries) {
    if (!addressed.has(e.id)) {
      ops.push({ op: 'unsupported', featureId: e.featureId, reason: unaddressedReason });
    }
  }
  return ops;
}

// ---- 手動下書き(scaffold)モデル ----------------------------------------

/** 下書きの1エントリ(専門家が op と値だけ編集する)。 */
export interface ScaffoldOpDraft {
  findingId: string;
  featureId: string;
  featureIds: string[];
  title: string;
  allowedOps: OperationKind[];
  nodePath?: number[];
  /** 既定の操作(専門家がレビュー/上書き)。 */
  op: OperationKind;
  declarations?: Record<string, string>;
  cancelPseudo?: boolean;
  rootVars?: Record<string, string>;
  bodyDecls?: Record<string, string>;
  /** 下書きコメント用の周囲コンテキスト。 */
  computed?: Record<string, string>;
  parent?: Record<string, string>;
  siblings?: { tag: string; computed: Record<string, string> }[];
  currentRootVars?: Record<string, string>;
}

export interface ScaffoldModel {
  stimulusId: string;
  design: DesignContext;
  ops: ScaffoldOpDraft[];
  skipped: { featureId: string; reason: string; nodePath?: number[]; detail?: string }[];
  /** ロケータ描画用: findingId → bbox。 */
  findingMarks: { findingId: string; bbox: Bbox }[];
}

export interface BuildScaffoldInput {
  page: EvaluablePage;
  stimulusId: string;
  findings: Finding[];
}

/** __DOMINANT_TEXT__ / __DOMINANT_SURFACE__ をデザイン文脈で解決する。 */
function substSentinels(v: string, design: DesignContext): string {
  if (v === '__DOMINANT_TEXT__') return design.dominantTextColor;
  if (v === '__DOMINANT_SURFACE__') return design.dominantSurface;
  return v;
}

/**
 * 手動修正の下書きモデルを作る。各 fixable 指摘に「指紋種別ごとの既定修正」を prefill する。
 * LLM は一切使わない。専門家はこのモデルを .mjs として編集する。
 */
export async function buildScaffold(input: BuildScaffoldInput): Promise<ScaffoldModel> {
  const { nodeEntries, globalEntries, unsupportedOps } = await buildEntries(input.page, input.findings);
  const { audit, globalCtx, design } = await collectScaffoldContext(input.page, nodeEntries, globalEntries);

  const ops: ScaffoldOpDraft[] = [];
  const findingMarks: { findingId: string; bbox: Bbox }[] = [];

  for (const e of nodeEntries) {
    const primary = e.featureIds[0] ?? '';
    const def = ALLOWED_OPS[primary]?.default;
    const info = audit[e.id];
    const op: OperationKind = def?.operation ?? e.allowedOps[0] ?? 'style-override';
    const declarations = def?.declarations
      ? Object.fromEntries(Object.entries(def.declarations).map(([k, v]) => [k, substSentinels(v, design)]))
      : undefined;
    ops.push({
      findingId: e.id,
      featureId: primary,
      featureIds: e.featureIds,
      title: getFeatureDef(primary)?.title ?? primary,
      allowedOps: e.allowedOps,
      nodePath: e.nodePath,
      op,
      declarations,
      cancelPseudo: def?.cancelPseudo,
      rootVars: def?.rootVars,
      bodyDecls: def?.bodyDecls,
      computed: info?.computed,
      parent: info?.parent,
      siblings: info?.siblings,
    });
    if (e.bbox) findingMarks.push({ findingId: e.id, bbox: e.bbox });
  }

  for (const e of globalEntries) {
    const def = ALLOWED_OPS[e.featureId]?.default;
    ops.push({
      findingId: e.id,
      featureId: e.featureId,
      featureIds: [e.featureId],
      title: getFeatureDef(e.featureId)?.title ?? e.featureId,
      allowedOps: ['global-token'],
      op: 'global-token',
      rootVars: def?.rootVars ?? {},
      bodyDecls: def?.bodyDecls ?? {},
      currentRootVars: globalCtx.rootVars,
    });
    if (e.bbox) findingMarks.push({ findingId: e.id, bbox: e.bbox });
  }

  const skipped = unsupportedOps.map((u) => ({
    featureId: u.featureId,
    reason: u.reason,
    nodePath: u.nodePath,
    detail: u.detail,
  }));

  return { stimulusId: input.stimulusId, design, ops, skipped, findingMarks };
}

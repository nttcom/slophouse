import { mkdir, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import { ENGINE_VERSION, type AnalysisResult } from '@slophouse/core';
import { render } from '@slophouse/renderer';
import {
  applyPatch,
  allowedOpsFor,
  buildPatchFromEdits,
  type GlobalEntry,
  type NodeEntry,
  type Patch,
  type PatchOp,
  type RawEdit,
} from '@slophouse/fixer';
import type { SlophouseConfig } from './config';
import { detect, detectFindings } from './pipeline';

const PROMPT_VERSION = 'manual/2026-08-21';

export interface ApplyPatchParams {
  target: string;
  patchPath: string;
  config: SlophouseConfig;
  /** 出力ディレクトリ。省略時は <config.output.dir>/intervene/<stimulusId>/。 */
  output?: string;
  viewport?: { width: number; height: number };
  /** 適用後に再監査(検出 diff)するか。既定 true。反復を速くしたいなら false。 */
  reaudit: boolean;
}

export interface ReauditSummary {
  beforeCount: number;
  afterCount: number;
  /** 修正対象にしたのに after に残った指紋。 */
  targetedRemaining: string[];
  /** before に無く after に出た新規指紋。 */
  newFingerprints: string[];
}

export interface ApplyPatchResult {
  stimulusId: string;
  outDir: string;
  outPath: string;
  patch: Patch;
  applied: PatchOp[];
  skipped: { op: PatchOp; reason: string }[];
  domIdentityOk: boolean;
  domIdentityViolations: string[];
  reaudit?: ReauditSummary;
}

interface DraftOp {
  findingId?: string;
  featureId?: string;
  nodePath?: number[];
  op?: string;
  declarations?: Record<string, unknown>;
  cancelPseudo?: boolean;
  rootVars?: Record<string, unknown>;
  bodyDecls?: Record<string, unknown>;
}
interface Draft {
  stimulusId?: string;
  ops?: DraftOp[];
}

/**
 * 手動下書き(patch.draft.mjs)を機械適用する。LLM 不使用。
 * import(draft) → 検証(buildPatchFromEdits)→ applyPatch → G1 → 成果物 → 再監査。
 */
export async function runApplyPatch(p: ApplyPatchParams): Promise<ApplyPatchResult> {
  if (/^https?:\/\//i.test(p.target)) throw new Error('apply-patch はローカル HTML ファイルのみ対応です');
  const absTarget = path.resolve(p.target);
  if (!existsSync(absTarget)) throw new Error(`入力が見つかりません: ${absTarget}`);
  const absPatch = path.resolve(p.patchPath);
  if (!existsSync(absPatch)) throw new Error(`パッチ下書きが見つかりません: ${absPatch}`);

  const ext = path.extname(absTarget);
  const rawId = path.basename(absTarget, ext);
  const stimulusId = rawId === 'index' ? path.basename(path.dirname(absTarget)) : rawId;

  let draft: Draft;
  try {
    const mod = (await import(pathToFileURL(absPatch).href)) as { default?: Draft };
    draft = mod.default ?? {};
  } catch (err) {
    throw new Error(`パッチ下書きの読み込みに失敗: ${(err as Error).message}`);
  }
  if (draft.stimulusId && draft.stimulusId !== stimulusId) {
    throw new Error(`下書きの stimulusId(${draft.stimulusId})が対象(${stimulusId})と一致しません`);
  }

  // 下書き ops → entries(全件)+ rawEdits(skip 以外)。未対応は author-skip として記録。
  const nodeEntries: NodeEntry[] = [];
  const globalEntries: GlobalEntry[] = [];
  const rawEdits: RawEdit[] = [];
  for (const o of draft.ops ?? []) {
    const fid = o.featureId;
    const id = o.findingId;
    if (!fid || !id) continue;
    const allowed = allowedOpsFor(fid);
    const isGlobal = o.op === 'global-token' || (allowed.length === 1 && allowed[0] === 'global-token');
    if (isGlobal) {
      globalEntries.push({ id, featureId: fid });
      if (o.op && o.op !== 'skip') {
        rawEdits.push({ findingId: id, operation: o.op, params: { rootVars: o.rootVars, bodyDecls: o.bodyDecls } });
      }
    } else {
      nodeEntries.push({ id, nodePath: o.nodePath ?? [], selector: '', featureIds: [fid], allowedOps: allowed });
      if (o.op && o.op !== 'skip') {
        rawEdits.push({ findingId: id, operation: o.op, params: { declarations: o.declarations, cancelPseudo: o.cancelPseudo } });
      }
    }
  }

  const ops = buildPatchFromEdits({ nodeEntries, globalEntries, rawEdits, unaddressedReason: 'author-skip' });
  const patch: Patch = {
    schemaVersion: 1,
    stimulusId,
    provenance: { modelId: 'manual', promptVersion: PROMPT_VERSION },
    styleTagId: 'slop-fix',
    ops,
  };

  const outDir = p.output ? path.resolve(p.output) : path.resolve(p.config.output.dir, 'intervene', stimulusId);
  await mkdir(outDir, { recursive: true });
  const outPath = path.join(outDir, 'index.html');

  let before: AnalysisResult;
  let applyRes: Awaited<ReturnType<typeof applyPatch>>;
  const session = await render(absTarget, { engineVersion: ENGINE_VERSION, viewport: p.viewport });
  try {
    before = await detectFindings(session, p.config);
    await writeFile(path.join(outDir, 'before.html'), session.artifact.dom.html, 'utf8');
    const beforeUri = session.artifact.screenshots.fullPage.dataUri;
    if (beforeUri) await writeBufferFromDataUri(path.join(outDir, 'before.png'), beforeUri);

    applyRes = await applyPatch(session.page, patch);
    const withDoctype = /^\s*<!doctype/i.test(applyRes.afterHtml)
      ? applyRes.afterHtml
      : `<!DOCTYPE html>\n${applyRes.afterHtml}`;
    await writeFile(outPath, withDoctype, 'utf8');
    await writeFile(path.join(outDir, 'patch.json'), JSON.stringify({ stimulusId, patches: [patch] }, null, 2), 'utf8');
    const afterPng = await session.page.screenshot({ fullPage: true });
    await writeFile(path.join(outDir, 'after.png'), afterPng);
  } finally {
    await session.close();
  }

  let reaudit: ReauditSummary | undefined;
  if (p.reaudit) {
    const after = (await detect({ target: outPath, config: p.config, viewport: p.viewport })).result;
    const beforeIds = new Set(before.findings.filter((f) => f.present).map((f) => f.featureId));
    const afterIds = new Set(after.findings.filter((f) => f.present).map((f) => f.featureId));
    const targeted = new Set(ops.filter((o) => o.op !== 'unsupported').map((o) => o.featureId));
    reaudit = {
      beforeCount: before.total,
      afterCount: after.total,
      targetedRemaining: [...targeted].filter((id) => afterIds.has(id)),
      newFingerprints: [...afterIds].filter((id) => !beforeIds.has(id)),
    };
  }

  return {
    stimulusId,
    outDir,
    outPath,
    patch,
    applied: applyRes.applied,
    skipped: applyRes.skipped,
    domIdentityOk: applyRes.domIdentityOk,
    domIdentityViolations: applyRes.domIdentityViolations,
    reaudit,
  };
}

async function writeBufferFromDataUri(file: string, dataUri: string): Promise<void> {
  const comma = dataUri.indexOf(',');
  const b64 = comma >= 0 ? dataUri.slice(comma + 1) : dataUri;
  await writeFile(file, Buffer.from(b64, 'base64'));
}

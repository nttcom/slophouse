import { mkdir, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { ENGINE_VERSION, type AnalysisResult } from '@slophouse/core';
import { render, drawFindingMarks, removeFindingMarks } from '@slophouse/renderer';
import { buildScaffold, type ScaffoldModel } from '@slophouse/fixer';
import { renderReport } from '@slophouse/reporter';
import type { SlophouseConfig } from './config';
import { detectFindings } from './pipeline';

export interface ScaffoldParams {
  target: string;
  config: SlophouseConfig;
  /** 出力ディレクトリ。省略時は <config.output.dir>/intervene/<stimulusId>/。 */
  output?: string;
  viewport?: { width: number; height: number };
}

export interface ScaffoldResult {
  stimulusId: string;
  outDir: string;
  draftPath: string;
  locatorPath: string;
  reportPath: string;
  before: AnalysisResult;
  opCount: number;
  skipCount: number;
}

/**
 * 手動修正の下書きを生成する(LLM 不使用)。
 * render → 検出 → buildScaffold → ロケータ画像 + 詳細レポート + patch.draft.mjs + before.* を出力。
 */
export async function runScaffold(p: ScaffoldParams): Promise<ScaffoldResult> {
  if (/^https?:\/\//i.test(p.target)) {
    throw new Error('scaffold はローカル HTML ファイルのみ対応です');
  }
  const absTarget = path.resolve(p.target);
  if (!existsSync(absTarget)) throw new Error(`入力が見つかりません: ${absTarget}`);

  const ext = path.extname(absTarget);
  const rawId = path.basename(absTarget, ext);
  const stimulusId = rawId === 'index' ? path.basename(path.dirname(absTarget)) : rawId;
  const outDir = p.output ? path.resolve(p.output) : path.resolve(p.config.output.dir, 'intervene', stimulusId);
  await mkdir(outDir, { recursive: true });

  const session = await render(absTarget, { engineVersion: ENGINE_VERSION, viewport: p.viewport });
  try {
    const result = await detectFindings(session, p.config);
    const model = await buildScaffold({ page: session.page, stimulusId, findings: result.findings });

    // ロケータ画像(枠の番号 = findingId)。描画→撮影→除去。
    const locatorPath = path.join(outDir, 'locator.png');
    if (model.findingMarks.length > 0) {
      await drawFindingMarks(session.page, model.findingMarks);
      const buf = await session.page.screenshot({ fullPage: true });
      await writeFile(locatorPath, buf);
      await removeFindingMarks(session.page);
    } else {
      // マークが無くても before の全体像は出す。
      const uri = session.artifact.screenshots.fullPage.dataUri;
      if (uri) await writeBufferFromDataUri(locatorPath, uri);
    }

    const reportPath = path.join(outDir, 'report.html');
    await writeFile(reportPath, renderReport({ result, artifact: session.artifact }), 'utf8');

    const draftPath = path.join(outDir, 'patch.draft.mjs');
    await writeFile(draftPath, serializeDraft(model), 'utf8');

    await writeFile(path.join(outDir, 'before.html'), session.artifact.dom.html, 'utf8');
    const beforeUri = session.artifact.screenshots.fullPage.dataUri;
    if (beforeUri) await writeBufferFromDataUri(path.join(outDir, 'before.png'), beforeUri);

    return {
      stimulusId,
      outDir,
      draftPath,
      locatorPath,
      reportPath,
      before: result,
      opCount: model.ops.length,
      skipCount: model.skipped.length,
    };
  } finally {
    await session.close();
  }
}

async function writeBufferFromDataUri(file: string, dataUri: string): Promise<void> {
  const comma = dataUri.indexOf(',');
  const b64 = comma >= 0 ? dataUri.slice(comma + 1) : dataUri;
  await writeFile(file, Buffer.from(b64, 'base64'));
}

function fmtComputed(c?: Record<string, string>): string {
  if (!c) return '';
  return Object.entries(c)
    .filter(([, v]) => v && v !== 'none' && v !== 'rgba(0, 0, 0, 0)' && v !== '0px')
    .map(([k, v]) => `${k}=${v}`)
    .join('; ');
}

/** ScaffoldModel を編集可能な ESM 下書き(patch.draft.mjs)へ直列化する。値は JSON リテラル、文脈は // コメント。 */
export function serializeDraft(model: ScaffoldModel): string {
  const d = model.design;
  const L: string[] = [];
  L.push(`// Slophouse 手動修正 下書き — screen: ${model.stimulusId}`);
  L.push('// ロケータ: locator.png(枠の番号 = findingId) / 詳細: report.html');
  L.push('// 編集するのは各 op の operation と値だけ。findingId / featureId / nodePath は触らない。');
  L.push('// 操作を止める場合はその op を削除するか op:"skip" にする。');
  L.push(
    `// デザイン文脈: 本文主要色=${d.dominantTextColor} 主要面色=${d.dominantSurface} ` +
      `角丸=${d.commonRadii.join(',') || '-'} 境界色=${d.commonBorderColors.join(',') || '-'}`,
  );
  L.push('export default {');
  L.push(`  stimulusId: ${JSON.stringify(model.stimulusId)},`);
  L.push('  ops: [');
  for (const o of model.ops) {
    L.push('    {');
    L.push(`      findingId: ${JSON.stringify(o.findingId)}, featureId: ${JSON.stringify(o.featureId)},`);
    const extra = o.featureIds.length > 1 ? ` / 同ノードに: ${o.featureIds.slice(1).join(', ')}` : '';
    L.push(`      // ${o.title}  [許可: ${o.allowedOps.join(', ')}]${extra}`);
    if (o.computed) L.push(`      // computed: ${fmtComputed(o.computed)}`);
    if (o.parent) L.push(`      // 親: ${fmtComputed(o.parent)}`);
    if (o.siblings && o.siblings.length > 0) {
      L.push(`      // 兄弟: ${o.siblings.map((s) => `${s.tag}{${fmtComputed(s.computed)}}`).join(' , ')}`);
    }
    if (o.currentRootVars && Object.keys(o.currentRootVars).length > 0) {
      const vars = Object.entries(o.currentRootVars)
        .slice(0, 20)
        .map(([k, v]) => `${k}=${v}`)
        .join('; ');
      L.push(`      // 現在の :root トークン: ${vars}`);
    }
    if (o.nodePath) L.push(`      nodePath: ${JSON.stringify(o.nodePath)}, // 読取専用`);
    L.push(`      op: ${JSON.stringify(o.op)},`);
    if (o.op === 'global-token') {
      L.push(`      rootVars: ${JSON.stringify(o.rootVars ?? {})}, // 例 { "--brand": "#334155" }`);
      L.push(`      bodyDecls: ${JSON.stringify(o.bodyDecls ?? {})}, // 例 { "background": "#ffffff" }`);
    } else if (o.op === 'style-override') {
      L.push(`      declarations: ${JSON.stringify(o.declarations ?? {})},`);
      L.push(`      cancelPseudo: ${o.cancelPseudo === true},`);
    }
    L.push('    },');
  }
  L.push('  ],');
  if (model.skipped.length > 0) {
    L.push('  // --- 検出されたが修正対象外(参考。編集不要) ---');
    for (const s of model.skipped) {
      L.push(`  // ${s.featureId}: ${s.reason}${s.detail ? ` (${s.detail})` : ''}`);
    }
  }
  L.push('};');
  L.push('');
  return L.join('\n');
}

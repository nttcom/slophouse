import { mkdir, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { ENGINE_VERSION, type AnalysisResult } from '@slophouse/core';
import { render, drawFindingMarks, removeFindingMarks, type FindingMark } from '@slophouse/renderer';
import { applyPatch, buildEntries, generatePatch, type Patch } from '@slophouse/fixer';
import { renderReport } from '@slophouse/reporter';
import type { SlophouseConfig } from './config';
import { detectFindings } from './pipeline';

export interface FixParams {
  target: string;
  config: SlophouseConfig;
  /**
   * 出力先。省略時は <config.output.dir>/intervene/<stimulusId>/index.html。
   * *.html を渡せばそのパスに修正後を書き、ディレクトリを渡せば <dir>/index.html に書く。
   */
  output?: string;
  /** true なら入力ファイルを直接上書き。 */
  inPlace: boolean;
  modelId?: string;
  /** 修正 → 再解析の最大ラウンド数。 */
  maxRounds: number;
  viewport?: { width: number; height: number };
}

export interface FixResult {
  before: AnalysisResult;
  after: AnalysisResult;
  /** ラウンドごとに生成した制約付きパッチ(機械可読な介入ログ)。 */
  patches: Patch[];
  rounds: number;
  /** 修正版を書き出した場合のみ。適用が1件も無ければ undefined。 */
  outPath?: string;
  /** before/after の html・png・patch.json を格納した成果物ディレクトリ。 */
  bundleDir: string;
  modelId?: string;
  /** G1: 削除以外でテキストの増減・改変が無かったか。 */
  domIdentityOk: boolean;
}

/**
 * 検出 → LLM が操作+値を選ぶ → ブラウザ内でパッチを機械適用 → 直列化 → 再解析 のループ。
 * 各ラウンドは after.html を再レンダリングして再監査する。対象はローカル HTML のみ。
 */
export async function runFix(p: FixParams): Promise<FixResult> {
  if (/^https?:\/\//i.test(p.target)) {
    throw new Error('fix はローカル HTML ファイルのみ対応です(URL のソースは書き換えられません)');
  }
  const absTarget = path.resolve(p.target);
  if (!existsSync(absTarget)) throw new Error(`入力が見つかりません: ${absTarget}`);
  // LLM は SDK(ANTHROPIC_API_KEY)か ローカル `claude` CLI のどちらかで動く。
  // 実際の可否判定は generatePatch(backend=auto/sdk/cli)に委ねる。

  const ext = path.extname(absTarget);
  // index.html は親ディレクトリ名を id にする(コーパスは <screenId>/index.html 構成)。
  const rawId = path.basename(absTarget, ext);
  const stimulusId = rawId === 'index' ? path.basename(path.dirname(absTarget)) : rawId;

  // 出力レイアウト: 修正後は <outDir>/index.html。before/after.png・before.html・patch.json も同じ <outDir> へ。
  //  - --in-place : 入力を直接上書き。成果物は入力の隣 <stimulusId>.intervene/ へ。
  //  - --output X : X が *.html ならそのパスへ修正後を書き成果物は dirname(X)/。ディレクトリなら <X>/index.html。
  //  - 既定       : <config.output.dir>/intervene/<stimulusId>/index.html(slophouse-reports は gitignore 対象)。
  let dest: string;
  let outDir: string;
  if (p.inPlace) {
    dest = absTarget;
    outDir = path.join(path.dirname(absTarget), `${stimulusId}.intervene`);
  } else if (p.output) {
    const out = path.resolve(p.output);
    if (path.extname(out).toLowerCase() === '.html') {
      dest = out;
      outDir = path.dirname(out);
    } else {
      outDir = out;
      dest = path.join(out, 'index.html');
    }
  } else {
    outDir = path.resolve(p.config.output.dir, 'intervene', stimulusId);
    dest = path.join(outDir, 'index.html');
  }
  await mkdir(outDir, { recursive: true });

  let before: AnalysisResult | undefined;
  let after: AnalysisResult | undefined;
  const patches: Patch[] = [];
  let rounds = 0;
  let outPath: string | undefined;
  let modelId: string | undefined;
  let domIdentityOk = true;
  let currentTarget = absTarget;

  for (;;) {
    const session = await render(currentTarget, { engineVersion: ENGINE_VERSION, viewport: p.viewport });
    try {
      const result = await detectFindings(session, p.config);
      if (rounds === 0) {
        before = result;
        await writeFile(path.join(outDir, 'before.html'), session.artifact.dom.html, 'utf8');
        const beforeUri = session.artifact.screenshots.fullPage.dataUri;
        if (beforeUri) await writeBufferFromDataUri(path.join(outDir, 'before.png'), beforeUri);
        // 検出ロケータ(枠の番号 = findingId)+ 詳細レポート。マークは撮影後に除去して DOM を戻す。
        await writeFile(path.join(outDir, 'report.html'), renderReport({ result, artifact: session.artifact }), 'utf8');
        const { nodeEntries, globalEntries } = await buildEntries(session.page, result.findings);
        const marks: FindingMark[] = [];
        for (const e of [...nodeEntries, ...globalEntries]) {
          if (e.bbox && (e.bbox.w > 0 || e.bbox.h > 0)) marks.push({ findingId: e.id, bbox: e.bbox });
        }
        if (marks.length > 0) {
          await drawFindingMarks(session.page, marks);
          const locBuf = await session.page.screenshot({ fullPage: true });
          await writeFile(path.join(outDir, 'locator.png'), locBuf);
          await removeFindingMarks(session.page);
        }
      }
      if (result.total === 0 || rounds >= p.maxRounds) {
        after = result;
        break;
      }
      rounds++;
      const gen = await generatePatch({
        page: session.page,
        stimulusId,
        findings: result.findings,
        modelId: p.modelId ?? p.config.vlm.model,
        backend: p.config.vlm.backend,
      });
      modelId = gen.modelId;
      patches.push(gen.patch);
      const applyRes = await applyPatch(session.page, gen.patch);
      if (!applyRes.domIdentityOk) {
        domIdentityOk = false;
        console.warn(
          `[slophouse] G1 違反(削除以外でテキストが増減/改変): ${applyRes.domIdentityViolations.join(' | ')} — この版を棄却します`,
        );
        after = result;
        break;
      }
      const withDoctype = /^\s*<!doctype/i.test(applyRes.afterHtml)
        ? applyRes.afterHtml
        : `<!DOCTYPE html>\n${applyRes.afterHtml}`;
      // 修正後は <outDir>/index.html(dest)。これがそのまま「after」= 単体でレンダリング可。
      await writeFile(dest, withDoctype, 'utf8');
      await writeFile(path.join(outDir, 'patch.json'), JSON.stringify({ stimulusId, patches }, null, 2), 'utf8');
      const afterPng = await session.page.screenshot({ fullPage: true });
      await writeFile(path.join(outDir, 'after.png'), afterPng);
      outPath = dest;
      currentTarget = dest; // 次ラウンドはパッチ適用後の版を再レンダリングして再監査する
    } finally {
      await session.close();
    }
  }

  const beforeResult = before ?? emptyResult();
  const afterResult = after ?? beforeResult;
  return {
    before: beforeResult,
    after: afterResult,
    patches,
    rounds,
    outPath,
    bundleDir: outDir,
    modelId,
    domIdentityOk,
  };
}

async function writeBufferFromDataUri(file: string, dataUri: string): Promise<void> {
  const comma = dataUri.indexOf(',');
  const b64 = comma >= 0 ? dataUri.slice(comma + 1) : dataUri;
  await writeFile(file, Buffer.from(b64, 'base64'));
}

function emptyResult(): AnalysisResult {
  return { total: 0, findings: [], meta: { engineVersion: ENGINE_VERSION } };
}

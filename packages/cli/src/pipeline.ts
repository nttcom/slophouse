import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  ENGINE_VERSION,
  checkKnownFeatures,
  getFeatureDef,
  type AnalysisResult,
  type Finding,
  type GatherArtifact,
} from '@slophouse/core';
import { render, type RenderSession } from '@slophouse/renderer';
import {
  claudeCliAvailable,
  methodAFeatureIds,
  methodBFeatureIds,
  runMethodA,
  runMethodBCrop,
  type MethodADetector,
} from '@slophouse/detectors';
import { score } from '@slophouse/scorer';
import { renderReport } from '@slophouse/reporter';
import type { SlophouseConfig } from './config';

export interface AnalyzeParams {
  target: string;
  config: SlophouseConfig;
  output: string;
  format: 'html' | 'json' | 'both';
  viewport?: { width: number; height: number };
}

export interface AnalyzeResult {
  result: AnalysisResult;
  /** 重複排除済みの present 検出(= result.findings)。 */
  findings: Finding[];
  htmlPath?: string;
  jsonPath?: string;
}

export interface DetectParams {
  target: string;
  config: SlophouseConfig;
  viewport?: { width: number; height: number };
}

export interface DetectResult {
  result: AnalysisResult;
  artifact: GatherArtifact;
}

/**
 * 開いたままの RenderSession に対して 方式A/B 検出 → スコアリングを行う(session は閉じない)。
 * 介入(fix)はパッチ適用のため page を開いたまま使うので、この関数を共有する。
 */
export async function detectFindings(session: RenderSession, config: SlophouseConfig): Promise<AnalysisResult> {
  // レジストリ整合: 検出器の featureId はすべて features.ts に存在すること。
  const unknown = checkKnownFeatures([...methodAFeatureIds(), ...methodBFeatureIds()]).unknown;
  if (unknown.length > 0) {
    throw new Error(`未知の featureId(features.ts に存在しません): ${unknown.join(', ')}`);
  }

  const artifact: GatherArtifact = session.artifact;
  const enabled = (d: MethodADetector): boolean => {
    if (config.rules[d.detectorId] === 'off') return false;
    const def = getFeatureDef(d.featureId);
    if (def && config.categories[def.category] === false) return false;
    return true;
  };
  let findings: Finding[] = await runMethodA(
    { page: session.page, artifact, cropFromFullPage: session.cropFromFullPage },
    { enabled },
  );

  // 方式B(候補列挙 + VLM 判定、論文 §4.2): config で有効な場合。特徴ごとの列挙ロジックで DOM から
  //   候補要素を収集し、候補の切り出し画像を VLM に入力して有無と根拠を取得する。バックエンドは自動選択 —
  //   ANTHROPIC_API_KEY があれば SDK(安い)、無ければローカル認証の `claude` CLI。
  //   config.vlm.backend で 'sdk' / 'cli' に固定も可('auto' 既定)。
  if (config.vlm.enabled) {
    const enabledB = (featureId: string): boolean => {
      const def = getFeatureDef(featureId);
      return !(def && config.categories[def.category] === false);
    };
    const backend = config.vlm.backend ?? 'auto';
    const canSdk = backend !== 'cli' && !!process.env.ANTHROPIC_API_KEY;
    if (canSdk || (backend !== 'sdk' && (await claudeCliAvailable()))) {
      findings = [
        ...findings,
        ...(await runMethodBCrop(session.page, { enabled: enabledB, modelId: config.vlm.model, backend })),
      ];
    } else {
      console.warn(
        '[slophouse] vlm.enabled ですが ANTHROPIC_API_KEY も `claude` CLI も見つからないため方式B(VLM)をスキップします',
      );
    }
  }

  return score(findings);
}

/** レンダリング → 方式A/B 検出 → スコアリングまで(レポート出力なし)。 */
export async function detect(p: DetectParams): Promise<DetectResult> {
  const session = await render(p.target, { engineVersion: ENGINE_VERSION, viewport: p.viewport });
  try {
    const result = await detectFindings(session, p.config);
    return { result, artifact: session.artifact };
  } finally {
    await session.close();
  }
}

export async function analyze(p: AnalyzeParams): Promise<AnalyzeResult> {
  const { result, artifact } = await detect({ target: p.target, config: p.config, viewport: p.viewport });
  const outputs = resolveOutputs(p.output, p.format);
  const outFile = outputs.htmlPath ?? outputs.jsonPath;
  if (outFile) await mkdir(path.dirname(outFile), { recursive: true });

  if (outputs.htmlPath) {
    await writeFile(outputs.htmlPath, renderReport({ result, artifact }), 'utf8');
  }
  if (outputs.jsonPath) {
    const payload = { total: result.total, findings: result.findings };
    await writeFile(outputs.jsonPath, JSON.stringify(payload, null, 2), 'utf8');
  }

  return { result, findings: result.findings, htmlPath: outputs.htmlPath, jsonPath: outputs.jsonPath };
}

function resolveOutputs(output: string, format: 'html' | 'json' | 'both'): { htmlPath?: string; jsonPath?: string } {
  const ext = path.extname(output);
  const base = ext ? output.slice(0, -ext.length) : output;
  if (format === 'html') return { htmlPath: `${base}.html` };
  if (format === 'json') return { jsonPath: `${base}.json` };
  return { htmlPath: `${base}.html`, jsonPath: `${base}.json` };
}

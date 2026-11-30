/**
 * 制約付きパッチ介入エンジン(§5.2.1)。
 *
 * 検出済み指紋(findings)と、その該当ノードの監査情報(nodePath / outerHTML サブツリー /
 * 算出スタイル)を LLM(Claude Opus 4.8)へ与え、指紋ごとに「操作(3種)と置換値」だけを選ばせる。
 * 実際の適用はエージェントを介さず applyPatch(ブラウザ内・機械的)が行う。
 *
 * 旧 fixHtml(自由 search/replace)は 5.2 の「指摘外へ波及しない」保証に非準拠のため撤去した。
 */
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import Anthropic from '@anthropic-ai/sdk';
import { getFeatureDef, type Finding } from '@slophouse/core';
import { ALLOWED_OPS, type Patch } from './patch';
import { type EvaluablePage } from './nodepath';
import { claudeCliAvailable, extractEditsFromCli, runClaudeCli } from './claude-cli';
import {
  buildEntries,
  buildPatchFromEdits,
  collectScaffoldContext,
  type AuditInfo,
  type DesignContext,
  type GlobalEntry,
  type NodeEntry,
  type RawEdit,
} from './scaffold';

export * from './patch';
export * from './nodepath';
export * from './apply';
export * from './values';
export * from './claude-cli';
export * from './scaffold';

/** LLM バックエンド。'auto'(既定)= キーがあれば SDK / 無ければローカル `claude` CLI。 */
export type LlmBackend = 'auto' | 'sdk' | 'cli';

const PROMPT_VERSION = 'intervention/2026-08-21-ctx';
const DEFAULT_MODEL = 'claude-opus-4-8';
const STYLE_TAG_ID = 'slop-fix';
const MAX_ROOT_VARS_IN_PROMPT = 40;

export interface GeneratePatchInput {
  /** 検出済みの live ページ(open のまま)。 */
  page: EvaluablePage;
  stimulusId: string;
  /** detect の present findings。 */
  findings: Finding[];
  apiKey?: string;
  modelId?: string;
  /** バックエンド選択。省略時は 'auto'(キーがあれば SDK / 無ければ `claude` CLI)。 */
  backend?: LlmBackend;
}

export interface GeneratePatchResult {
  patch: Patch;
  modelId: string;
  promptVersion: string;
}

/**
 * 検出済み指紋から制約付きパッチを生成する。LLM は操作(3種)と置換値だけを選ぶ。
 * fixable な指摘が1件でもあれば API キー必須(明示操作のため静かにスキップしない)。
 */
export async function generatePatch(input: GeneratePatchInput): Promise<GeneratePatchResult> {
  const modelId = input.modelId ?? DEFAULT_MODEL;
  const patch: Patch = {
    schemaVersion: 1,
    stimulusId: input.stimulusId,
    provenance: { modelId, promptVersion: PROMPT_VERSION },
    styleTagId: STYLE_TAG_ID,
    ops: [],
  };

  // --- 1. 指摘を振り分け、ノード対象は nodePath を解決(scaffold.ts と共有)。 ---
  const { nodeEntries, globalEntries, unsupportedOps } = await buildEntries(input.page, input.findings);
  patch.ops.push(...unsupportedOps);

  // fixable が無ければ LLM 不要(構造的/対象外の記録だけ返す)。
  if (nodeEntries.length === 0 && globalEntries.length === 0) {
    return { patch, modelId, promptVersion: PROMPT_VERSION };
  }

  // --- 2. 監査情報 + :root トークン + デザイン文脈を採取(共有)。 ---
  const { audit, globalCtx, design } = await collectScaffoldContext(input.page, nodeEntries, globalEntries);

  // --- 4. LLM に操作+値を選ばせる(SDK か ローカル `claude` CLI)。 ---
  const userText = buildUserText(nodeEntries, globalEntries, audit, globalCtx, design);
  // デバッグ: SLOP_INTERVENE_PROMPT_DUMP=<path> でエージェントに渡す監査プロンプトを書き出す。
  const dumpPath = process.env.SLOP_INTERVENE_PROMPT_DUMP;
  if (dumpPath) await writeFile(dumpPath, userText, 'utf8').catch(() => {});
  const rawEdits = (await proposeEdits(userText, modelId, input)).filter(
    (e): e is RawEdit => !!e && typeof e === 'object',
  );

  // --- 5. 編集列を検証して PatchOp を組む(scaffold.ts と共有。未対応は llm-no-op)。 ---
  patch.ops.push(...buildPatchFromEdits({ nodeEntries, globalEntries, rawEdits }));

  return { patch, modelId, promptVersion: PROMPT_VERSION };
}

// ---- LLM バックエンド(SDK / ローカル claude CLI) --------------------------

/** バックエンドを選んで edits を得る。auto はキーがあれば SDK、無ければ CLI。両方無ければ throw。 */
async function proposeEdits(userText: string, modelId: string, input: GeneratePatchInput): Promise<RawEdit[]> {
  const backend = input.backend ?? 'auto';
  const apiKey = input.apiKey ?? process.env.ANTHROPIC_API_KEY;
  const useSdk = backend === 'sdk' || (backend === 'auto' && !!apiKey);
  if (useSdk) {
    if (!apiKey) throw new Error('vlm.backend=sdk ですが ANTHROPIC_API_KEY が未設定です');
    return proposeViaSdk(userText, modelId, apiKey);
  }
  if (await claudeCliAvailable()) return proposeViaCli(userText, modelId);
  throw new Error('ANTHROPIC_API_KEY も `claude` CLI も見つかりません(介入には LLM が必要です)');
}

async function proposeViaSdk(userText: string, modelId: string, apiKey: string): Promise<RawEdit[]> {
  const client = new Anthropic({ apiKey });
  const resp = await client.messages.create({
    model: modelId,
    max_tokens: 8000,
    tools: [PROPOSE_PATCH_TOOL],
    tool_choice: { type: 'tool', name: 'propose_patch' },
    messages: [{ role: 'user', content: [{ type: 'text', text: userText }] }],
  });
  const block = resp.content.find((b): b is Anthropic.ToolUseBlock => b.type === 'tool_use');
  return (block?.input as { edits?: RawEdit[] } | undefined)?.edits ?? [];
}

async function proposeViaCli(userText: string, modelId: string): Promise<RawEdit[]> {
  const dir = await mkdtemp(path.join(tmpdir(), 'slophouse-fix-'));
  try {
    const prompt = [
      userText,
      '',
      '選び終えたら、次の形の JSON だけを出力してください(前後に説明文やコードフェンスは付けない):',
      '{"edits":[{"findingId":"n0","operation":"style-override","params":{"declarations":{"box-shadow":"none"},"cancelPseudo":false},"note":"..."}]}',
      'operation は style-override / node-delete / global-token のいずれか。findingId は提示された id をそのまま使う。',
      'style-override は params.declarations(CSS プロパティ→値、!important 不要)。',
      'global-token は params.rootVars(-- で始まるキー)か params.bodyDecls(background など)。',
      '操作しない指摘は edits から省いて構いません。',
    ].join('\n');
    const stdout = await runClaudeCli(prompt, modelId, dir);
    return extractEditsFromCli(stdout) as RawEdit[];
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

// ---- プロンプト ------------------------------------------------------------

function fmtComputed(c: Record<string, string>): string {
  return Object.entries(c)
    .filter(([, v]) => v && v !== 'none' && v !== 'rgba(0, 0, 0, 0)' && v !== '0px')
    .map(([k, v]) => `${k}=${v}`)
    .join('; ');
}

function buildUserText(
  nodeEntries: NodeEntry[],
  globalEntries: GlobalEntry[],
  audit: Record<string, AuditInfo | null>,
  globalCtx: { rootVars: Record<string, string>; bodyBackground: string },
  design: DesignContext,
): string {
  const lines: string[] = [
    'あなたは Web 画面から「AIっぽさの定型パターン(指紋)」を取り除く編集を選ぶ担当です。',
    '各指摘について、許可された操作(3種のいずれか)と置換値だけを選んでください。',
    '適用はスクリプトが機械的に行うため、あなたは HTML/CSS 文字列を書きません。',
    '',
    'ルール:',
    '- 本文コンテンツ(見出し・本文・CTA 文言)は変えない。削除は装飾要素に限る。',
    '- style-override: declarations(プロパティ→値)を選ぶ。装飾を打ち消すなら cancelPseudo:true。',
    '- node-delete: 装飾ノードそのものを消してよい指摘だけに使う。',
    '- global-token: :root のカスタムプロパティ(rootVars, キーは -- で始まる)か body の背景(bodyDecls)だけ。',
    '- 各指摘の findingId をそのまま返す。許可外の操作は選ばない。',
    '',
    '【最重要】置換値は周囲と調和させること:',
    '- 修正後のノードが親・兄弟・画面全体のトーンから浮かないようにする。',
    '- 単色化(グラデ解除など)の色は、任意色ではなく「デザイン文脈の本文主要色」や近傍テキスト/見出しの既存色から選ぶ。',
    '- 角丸・境界・影・背景は、親や兄弟、画面でよく使われている値(下記)に合わせる。',
    '- 同じ指紋が複数箇所にある場合は、すべて一貫した値にする(箇所ごとにバラつかせない)。',
    '- global-token(配色・背景)は画面全体で調和する落ち着いたトーンにし、本文とのコントラストは保つ。',
    '',
    '== デザイン文脈(周囲と揃えるための基準) ==',
    `  本文の主要色: ${design.dominantTextColor}${design.textColors.length ? `(他: ${design.textColors.join(', ')})` : ''}`,
    `  主要な面(サーフェス)色: ${design.dominantSurface}${design.surfaces.length ? `(他: ${design.surfaces.join(', ')})` : ''}`,
    `  ページ背景: ${design.pageBackground}`,
    `  よく使われる角丸: ${design.commonRadii.join(', ') || 'なし'}`,
    `  よく使われる境界色: ${design.commonBorderColors.join(', ') || 'なし'}`,
    `  本文フォント: ${design.bodyFont}`,
    `  リンク色: ${design.linkColor || 'なし'}`,
    '',
    '== ノードレベルの指摘(同じ指紋はまとめて一貫させる) ==',
  ];

  // 同一指紋をまとめて提示 → 一貫した値を選ばせやすくする。
  const groups = new Map<string, NodeEntry[]>();
  for (const e of nodeEntries) {
    const key = e.featureIds[0] ?? '';
    const arr = groups.get(key);
    if (arr) arr.push(e);
    else groups.set(key, [e]);
  }

  for (const [fid, entries] of groups) {
    const def = getFeatureDef(fid);
    const hint = ALLOWED_OPS[fid]?.hint ?? '';
    const extra = entries.length > 1 ? `  ※${entries.length}箇所 — すべて同じ値で一貫させる` : '';
    lines.push('');
    lines.push(`■ 指紋 ${fid}${def ? `(${def.title})` : ''}: ${hint}${extra}`);
    for (const e of entries) {
      const info = audit[e.id];
      const others = e.featureIds.slice(1);
      lines.push(`- findingId: ${e.id}  (許可操作: ${e.allowedOps.join(', ')}${others.length ? ` / 同ノードに: ${others.join(', ')}` : ''})`);
      lines.push(`  selector: ${e.selector}`);
      if (info) {
        lines.push(`  算出スタイル: ${fmtComputed(info.computed)}`);
        if (info.parent) lines.push(`  親: ${fmtComputed(info.parent)}`);
        if (info.siblings && info.siblings.length > 0) {
          const sib = info.siblings.map((s) => `${s.tag}{${fmtComputed(s.computed)}}`).join(' , ');
          lines.push(`  兄弟: ${sib}`);
        }
        lines.push(`  outerHTML: ${info.outerHtml.replace(/\s+/g, ' ').trim()}`);
      }
    }
  }

  if (globalEntries.length > 0) {
    lines.push('');
    lines.push('== 画面レベルの指摘(global-token のみ) ==');
    for (const e of globalEntries) {
      const def = getFeatureDef(e.featureId);
      const hint = ALLOWED_OPS[e.featureId]?.hint ?? '';
      lines.push(`- findingId: ${e.id}`);
      lines.push(`  指紋: ${e.featureId}${def ? `(${def.title})` : ''}: ${hint}`);
    }
    const varEntries = Object.entries(globalCtx.rootVars).slice(0, MAX_ROOT_VARS_IN_PROMPT);
    if (varEntries.length > 0) {
      lines.push('  現在の :root トークン:');
      for (const [k, v] of varEntries) lines.push(`    ${k}: ${v}`);
    }
    lines.push(`  現在の body 背景色: ${globalCtx.bodyBackground}`);
  }

  return lines.join('\n');
}

const PROPOSE_PATCH_TOOL: Anthropic.Tool = {
  name: 'propose_patch',
  description: '各指摘について、許可された操作と置換値を選ぶ',
  input_schema: {
    type: 'object',
    additionalProperties: false,
    required: ['edits'],
    properties: {
      edits: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['findingId', 'operation'],
          properties: {
            findingId: { type: 'string', description: '対象の findingId(提示された id をそのまま)' },
            operation: {
              type: 'string',
              enum: ['style-override', 'node-delete', 'global-token'],
              description: '許可された操作のいずれか',
            },
            params: {
              type: 'object',
              additionalProperties: false,
              properties: {
                declarations: {
                  type: 'object',
                  additionalProperties: { type: 'string' },
                  description: 'style-override 用。CSS プロパティ→値(!important は不要)',
                },
                cancelPseudo: { type: 'boolean', description: '::before/::after を content:none で相殺するか' },
                rootVars: {
                  type: 'object',
                  additionalProperties: { type: 'string' },
                  description: 'global-token 用。:root カスタムプロパティ(-- で始まる)→値',
                },
                bodyDecls: {
                  type: 'object',
                  additionalProperties: { type: 'string' },
                  description: 'global-token 用。body の背景(background など)→値',
                },
              },
            },
            note: { type: 'string', description: '何をどう直したかの一言(日本語)' },
          },
        },
      },
    },
  },
};

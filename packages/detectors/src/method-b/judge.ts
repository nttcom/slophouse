import { spawn } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import Anthropic from '@anthropic-ai/sdk';
import { FEATURES, getFeatureDef, type FeatureDef, type Finding, type GatherArtifact } from '@slophouse/core';

export const PROMPT_VERSION = 'method-b/2026-08-18';
export const DEFAULT_MODEL = 'claude-opus-4-8';

/** method-B(LLM 判定)に回す特徴の featureId。features.ts の method==='B'。 */
export function methodBFeatureIds(): string[] {
  return FEATURES.filter((f) => f.method === 'B').map((f) => f.id);
}

type VlmNode = NonNullable<Finding['node']>;

/**
 * VLM が返した正規化 bbox(0–1 の割合)を、フルページ座標(px, method-A と同じ空間)の
 * FindingNode に変換する。値が 1.5 を超える場合は割合でなくピクセル指定とみなし画像寸法で正規化する
 * (モデルが指示を取り違えたときの保険)。無効・範囲外は undefined を返し「位置なし」にフォールバック。
 */
export function vlmNode(
  bb: { x: number; y: number; w: number; h: number } | null | undefined,
  imgW: number,
  imgH: number,
): VlmNode | undefined {
  if (!bb) return undefined;
  let { x, y, w, h } = bb;
  if (![x, y, w, h].every((n) => typeof n === 'number' && isFinite(n))) return undefined;
  if (Math.max(x, y, w, h) > 1.5) { x /= imgW; y /= imgH; w /= imgW; h /= imgH; } // ピクセル指定の保険
  const clamp01 = (n: number): number => Math.max(0, Math.min(1, n));
  x = clamp01(x);
  y = clamp01(y);
  w = Math.min(1 - x, Math.max(0, w));
  h = Math.min(1 - y, Math.max(0, h));
  if (w <= 0 || h <= 0) return undefined;
  return {
    selector: '(VLM推定領域)',
    bbox: { x: Math.round(x * imgW), y: Math.round(y * imgH), w: Math.round(w * imgW), h: Math.round(h * imgH) },
  };
}

export interface RunMethodBOptions {
  /** 明示の API キー。省略時は process.env.ANTHROPIC_API_KEY(SDK バックエンドのみ)。 */
  apiKey?: string;
  /** 既定 claude-opus-4-8。 */
  modelId?: string;
  /** false を返すと該当特徴をスキップ(config の off / カテゴリ無効)。 */
  enabled?: (featureId: string) => boolean;
}

interface Verdict {
  featureId: string;
  present: boolean;
  confidence: number;
  rationale: string;
  /** 該当領域の bounding box。画像に対する 0.0–1.0 の割合(x,y=左上, w,h=幅高さ)。 */
  bbox?: { x: number; y: number; w: number; h: number } | null;
}

/** 判定対象の B 特徴を列挙(config で無効化されたものを除く)。 */
function selectFeatures(enabled?: (id: string) => boolean): FeatureDef[] {
  return FEATURES.filter((f) => f.method === 'B' && (!enabled || enabled(f.id)));
}

/** SDK / CLI で共通の判定基準文(bbox の割合指定を含む)。 */
function judgeCriteria(): string[] {
  return [
    '以下の各「特徴(feature)」がこのページに存在するかを判定してください。',
    '各特徴について present(true/false)、confidence(0.0–1.0)、rationale(日本語で簡潔な根拠)を返します。',
    '過検出を避け、明確に該当する場合のみ present=true にしてください。',
    '',
    'present=true の特徴には bbox も返してください。bbox はその特徴が最も代表的に現れている1箇所の',
    '矩形で、画像に対する 0.0–1.0 の割合で表します(x,y=左上隅, w,h=幅と高さ)。例: 画像の右上 1/4 なら',
    '{"x":0.5,"y":0.0,"w":0.5,"h":0.25}。ページ全体に及ぶ特徴は画面全体 {"x":0,"y":0,"w":1,"h":1} で構いません。',
    'present=false の特徴に bbox は不要です。',
  ];
}

function featureList(features: FeatureDef[]): string {
  return features.map((f) => `- ${f.id}: ${f.title} — ${f.spec}`).join('\n');
}

/** verdict 群を method:'B' の Finding に変換(SDK / CLI 共通)。 */
function verdictsToFindings(verdicts: Verdict[], features: FeatureDef[], imgW: number, imgH: number, modelId: string): Finding[] {
  const known = new Set(features.map((f) => f.id));
  const findings: Finding[] = [];
  for (const v of verdicts) {
    if (!v || !known.has(v.featureId) || !v.present) continue;
    const def = getFeatureDef(v.featureId);
    const node = vlmNode(v.bbox, imgW, imgH);
    findings.push({
      featureId: v.featureId,
      detectorId: 'vlm-judge',
      title: def?.title ?? v.featureId,
      category: def?.category ?? 'visual',
      method: 'B',
      present: 1,
      specificity: def?.specificity ?? 'ai-specific',
      node,
      nodes: node ? [node] : undefined,
      evidence: { text: v.rationale || def?.title || v.featureId },
      uncertainty: {
        modelConfidence: typeof v.confidence === 'number' ? v.confidence : 0.5,
        rationale: v.rationale || '',
        modelId,
        promptVersion: PROMPT_VERSION,
      },
      suppressible: true,
    });
  }
  return findings;
}

function fullPageImage(artifact: GatherArtifact): { mediaType: string; b64: string; buf: Buffer; w: number; h: number } | null {
  const ss = artifact.screenshots.fullPage;
  if (!ss?.dataUri) return null;
  const m = /^data:(image\/\w+);base64,(.+)$/s.exec(ss.dataUri);
  if (!m) return null;
  return { mediaType: m[1]!, b64: m[2]!, buf: Buffer.from(m[2]!, 'base64'), w: ss.w, h: ss.h };
}

/** 入力モダリティ。vision=スクショのみ / dom=DOM/CSS計算スタイル要約のみ / both=両方。 */
export type LlmInput = 'vision' | 'dom' | 'both';
interface IoOpts { input: LlmInput; domText?: string }

/** 入力モードに応じてユーザーテキストと画像同送要否を組み立てる(SDK/CLI 共通)。 */
function buildUserText(features: FeatureDef[], img: { w: number; h: number }, io: IoOpts): { text: string; withImage: boolean } {
  const withImage = io.input !== 'dom';
  const parts: string[] = [];
  if (withImage) parts.push(`これは1枚の Web ページ全体(縦長)のスクリーンショットです。画像サイズは ${img.w}×${img.h} ピクセルです。`);
  else parts.push('以下は Web ページの DOM/CSS(計算スタイル)要約です。スクリーンショットは付きません。');
  parts.push(...judgeCriteria());
  if (io.domText && io.input !== 'vision') parts.push('', 'ページの DOM/CSS 計算スタイル要約(font-family・色・グラデ・box-shadow・border・backdrop-filter・animation 等):', io.domText);
  parts.push('', '特徴一覧:', featureList(features));
  return { text: parts.join('\n'), withImage };
}

/**
 * 与えられた特徴群を SDK(Anthropic Vision)で判定するコア。API キー必須。
 * runMethodB(B特徴のみ)と runLlmAll(全特徴)が共有する。特徴選択より下流の挙動は従来と同一(io 既定=vision)。
 */
async function judgeViaSdk(artifact: GatherArtifact, features: FeatureDef[], apiKey: string, modelId: string, io: IoOpts = { input: 'vision' }): Promise<Finding[]> {
  const img = fullPageImage(artifact);
  if (!img) return [];

  const client = new Anthropic({ apiKey });
  const { text: userText, withImage } = buildUserText(features, img, io);

  const tool: Anthropic.Tool = {
    name: 'report_features',
    description: '各特徴の判定結果を報告する',
    input_schema: {
      type: 'object',
      additionalProperties: false,
      required: ['verdicts'],
      properties: {
        verdicts: {
          type: 'array',
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['featureId', 'present', 'confidence', 'rationale'],
            properties: {
              featureId: { type: 'string' },
              present: { type: 'boolean' },
              confidence: { type: 'number' },
              rationale: { type: 'string' },
              bbox: {
                type: 'object',
                description: '該当領域の矩形。画像に対する 0.0–1.0 の割合(x,y=左上, w,h=幅高さ)。present=true のときのみ。',
                additionalProperties: false,
                required: ['x', 'y', 'w', 'h'],
                properties: {
                  x: { type: 'number' },
                  y: { type: 'number' },
                  w: { type: 'number' },
                  h: { type: 'number' },
                },
              },
            },
          },
        },
      },
    },
  };

  let resp: Anthropic.Message;
  try {
    resp = await client.messages.create({
      model: modelId,
      max_tokens: 4096,
      tools: [tool],
      tool_choice: { type: 'tool', name: 'report_features' },
      messages: [
        {
          role: 'user',
          content: withImage
            ? [
                { type: 'image', source: { type: 'base64', media_type: img.mediaType as 'image/png', data: img.b64 } },
                { type: 'text', text: userText },
              ]
            : [{ type: 'text', text: userText }],
        },
      ],
    });
  } catch {
    return []; // API 失敗は method-B のみスキップ
  }

  const block = resp.content.find((b): b is Anthropic.ToolUseBlock => b.type === 'tool_use');
  const verdicts = (block?.input as { verdicts?: Verdict[] } | undefined)?.verdicts ?? [];
  return verdictsToFindings(verdicts, features, img.w, img.h, modelId);
}

/**
 * VLM(Claude, Vision)でフルページのスクリーンショットを読み、method-B 特徴の存否を判定する(SDK)。
 * API キーが無い / 特徴が無い / API 失敗の場合は空配列を返す(実行全体は止めない)。
 * 返る Finding は method:'B'、uncertainty(確信度・根拠・モデル)+ VLM 推定 bbox 付き。
 */
export async function runMethodB(artifact: GatherArtifact, opts: RunMethodBOptions): Promise<Finding[]> {
  const apiKey = opts.apiKey ?? process.env.ANTHROPIC_API_KEY;
  if (!apiKey) return [];
  const features = selectFeatures(opts.enabled);
  if (features.length === 0) return [];
  return judgeViaSdk(artifact, features, apiKey, opts.modelId ?? DEFAULT_MODEL);
}

// ---- CLI バックエンド(ローカル認証の `claude` CLI を spawn。ANTHROPIC_API_KEY 不要) ----

/** `claude` CLI が PATH にあり実行可能か(--version が成功するか)。 */
export function claudeCliAvailable(): Promise<boolean> {
  return new Promise((resolve) => {
    const child = spawn('claude', ['--version'], { stdio: 'ignore' });
    child.on('error', () => resolve(false));
    child.on('close', (code) => resolve(code === 0));
  });
}

/** `claude -p --output-format json` を stdin プロンプトで実行し stdout を返す。 */
function runClaudeCli(prompt: string, modelId: string, cwd: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      'claude',
      [
        '-p',
        '--output-format', 'json',
        '--model', modelId,
        '--permission-mode', 'acceptEdits',
        '--no-session-persistence',
        // machine-local の設定/メモリを判定に混入させない
        '--setting-sources', 'project',
      ],
      { cwd, stdio: ['pipe', 'pipe', 'pipe'] },
    );
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (err += d));
    child.on('error', reject);
    child.on('close', (code) => (code === 0 ? resolve(out) : reject(new Error(`claude exited ${code}: ${err.slice(0, 500)}`))));
    child.stdin.write(prompt);
    child.stdin.end();
  });
}

/** CLI の JSON エンベロープ(.result 内の最終テキスト)から verdicts 配列を寛容に取り出す(生の配列)。 */
function extractVerdictArray(stdout: string): unknown[] {
  let resultText = stdout;
  try {
    const env = JSON.parse(stdout);
    if (env?.is_error) return [];
    if (typeof env?.result === 'string') resultText = env.result;
  } catch {
    /* エンベロープでなければ生テキストとして続行 */
  }
  const fenced = resultText.match(/```(?:json)?\s*([\s\S]*?)```/);
  const jsonText = fenced ? fenced[1]! : resultText;
  const start = jsonText.indexOf('{');
  const end = jsonText.lastIndexOf('}');
  if (start < 0 || end <= start) return [];
  try {
    const obj = JSON.parse(jsonText.slice(start, end + 1));
    return Array.isArray(obj?.verdicts) ? obj.verdicts : [];
  } catch {
    return [];
  }
}

function parseCliVerdicts(stdout: string): Verdict[] {
  return extractVerdictArray(stdout) as Verdict[];
}

/** stdout(CLI エンベロープ)から先頭の JSON オブジェクトを寛容に取り出す(単体クロップ判定用)。 */
function extractJsonObject<T>(stdout: string): T | null {
  let text = stdout;
  try {
    const env = JSON.parse(stdout);
    if (env?.is_error) return null;
    if (typeof env?.result === 'string') text = env.result;
  } catch {
    /* エンベロープでなければ生テキスト */
  }
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  const jsonText = fenced ? fenced[1]! : text;
  const start = jsonText.indexOf('{');
  const end = jsonText.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(jsonText.slice(start, end + 1)) as T;
  } catch {
    return null;
  }
}

/** 1 枚のクロップ画像 + プロンプトを CLI(ローカル認証 `claude`)に渡し、JSON オブジェクトを取り出す。 */
export async function runClaudeCliJson<T>(png: Buffer, prompt: string, modelId: string): Promise<T | null> {
  const dir = await mkdtemp(path.join(tmpdir(), 'slophouse-crop-'));
  const imgPath = path.join(dir, 'crop.png');
  try {
    await writeFile(imgPath, png);
    const full = `次の画像ファイルを Read ツールで読み込んでください: ${imgPath}\n${prompt}`;
    const stdout = await runClaudeCli(full, modelId, dir);
    return extractJsonObject<T>(stdout);
  } catch {
    return null;
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

/** 1 枚のクロップ画像 + プロンプトを SDK に渡し、JSON オブジェクトを取り出す。 */
export async function judgeCropViaSdk<T>(png: Buffer, prompt: string, apiKey: string, modelId: string): Promise<T | null> {
  const client = new Anthropic({ apiKey });
  try {
    const resp = await client.messages.create({
      model: modelId,
      max_tokens: 1024,
      messages: [
        {
          role: 'user',
          content: [
            { type: 'image', source: { type: 'base64', media_type: 'image/png', data: png.toString('base64') } },
            { type: 'text', text: prompt },
          ],
        },
      ],
    });
    const text = resp.content.filter((b): b is Anthropic.TextBlock => b.type === 'text').map((b) => b.text).join('\n');
    return extractJsonObject<T>(text);
  } catch {
    return null;
  }
}

/**
 * 与えられた特徴群を CLI(ローカル認証の `claude`)で判定するコア。API キー不要。
 * runMethodBViaCli(B特徴のみ)と runLlmAll(全特徴)が共有する。
 */
async function judgeViaCli(artifact: GatherArtifact, features: FeatureDef[], modelId: string, io: IoOpts = { input: 'vision' }): Promise<Finding[]> {
  const img = fullPageImage(artifact);
  if (!img) return [];

  const { text: userText, withImage } = buildUserText(features, img, io);
  const dir = await mkdtemp(path.join(tmpdir(), 'slophouse-vlm-'));
  const imgPath = path.join(dir, 'page.png');
  try {
    const head = withImage ? [`次の画像ファイルを Read ツールで読み込んでください: ${imgPath}`] : [];
    const prompt = [
      ...head,
      userText,
      '',
      '判定できたら、次の形の JSON だけを出力してください(前後に説明文やコードフェンスは付けない):',
      '{"verdicts":[{"featureId":"...","present":true,"confidence":0.0,"rationale":"...","bbox":{"x":0,"y":0,"w":0,"h":0}}]}',
      'present=false の特徴は verdicts から省いて構いません。',
    ].join('\n');
    if (withImage) await writeFile(imgPath, img.buf);
    const stdout = await runClaudeCli(prompt, modelId, dir);
    const verdicts = parseCliVerdicts(stdout);
    return verdictsToFindings(verdicts, features, img.w, img.h, modelId);
  } catch {
    return [];
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

/**
 * method-B 判定をローカル認証の `claude` CLI 経由で実行する(ANTHROPIC_API_KEY 不要)。
 * フルページのスクショを一時ファイルに書き、CLI に Read させて JSON を返させる。
 * CLI 不在・特徴なし・失敗時は空配列(実行全体は止めない)。bbox マッピングは SDK と同一。
 */
export async function runMethodBViaCli(artifact: GatherArtifact, opts: RunMethodBOptions): Promise<Finding[]> {
  const features = selectFeatures(opts.enabled);
  if (features.length === 0) return [];
  return judgeViaCli(artifact, features, opts.modelId ?? DEFAULT_MODEL);
}

// ---- 実験: 全20特徴を LLM 判定する別経路(現行 A/B パイプラインとは独立・pipeline は不変) ----

export interface RunLlmAllOptions extends RunMethodBOptions {
  /** バックエンド。'auto'(既定)= キーがあれば SDK / 無ければ CLI。'sdk'/'cli' で固定も可。 */
  backend?: 'auto' | 'sdk' | 'cli';
  /** 入力モダリティ。'vision'(既定・スクショのみ) / 'dom'(DOM/CSS要約のみ) / 'both'。 */
  input?: LlmInput;
  /** input が 'dom'/'both' のとき同送する DOM/CSS 計算スタイル要約(harness が収集)。 */
  domText?: string;
}

/**
 * カタログ全特徴(method A/B を問わず全20)を LLM/VLM で判定する。現行の A/B 検出は一切呼ばず、
 * 「全部 LLM に判定させたら何を拾える/落とすか」を見る実験用。返る Finding はすべて method:'B'
 * (VLM 推定 bbox 付き)。バックエンドは SDK/CLI 自動選択。特徴なし・キーもCLIも無い場合は空配列。
 */
export async function runLlmAll(artifact: GatherArtifact, opts: RunLlmAllOptions = {}): Promise<Finding[]> {
  const features = FEATURES.filter((f) => !opts.enabled || opts.enabled(f.id));
  if (features.length === 0) return [];
  const modelId = opts.modelId ?? DEFAULT_MODEL;
  const apiKey = opts.apiKey ?? process.env.ANTHROPIC_API_KEY;
  const backend = opts.backend ?? 'auto';
  const io: IoOpts = { input: opts.input ?? 'vision', domText: opts.domText };
  const useSdk = backend === 'sdk' || (backend === 'auto' && !!apiKey);
  if (useSdk) {
    if (!apiKey) return [];
    return judgeViaSdk(artifact, features, apiKey, modelId, io);
  }
  if (await claudeCliAvailable()) return judgeViaCli(artifact, features, modelId, io);
  return [];
}

// ---- 実験: Set-of-Marks Prompting で LLM 判定の「位置」を DOM 精度にする ----
// 番号マーカーを焼き込んだフルページ画像を VLM に渡し、特徴ごとに該当する番号(mark_ids)を選ばせる。
// 番号 → その要素の DOM bbox に写像するので、枠は座標回帰でなく DOM 由来のピクセル精度になる。
// 判定(present)は LLM が担う点は runLlmAll と同じ。要素紐付きでない特徴は mark_ids:[] で枠なしにフォールバック。

/** 焼き込んだ番号マーカー1つ = 要素1つ。bbox はフルページ(doc)座標。 */
export interface SomMark {
  markId: number;
  selector: string;
  bbox: { x: number; y: number; w: number; h: number };
}

export interface SomInput {
  /** 番号マーカーを描き込んだフルページ PNG。 */
  png: Buffer;
  /** markId → 要素(selector/bbox)の対応表。 */
  marks: SomMark[];
}

interface SomVerdict {
  featureId: string;
  present: boolean;
  confidence: number;
  rationale: string;
  /** 該当する注記番号(複数可)。空/未指定はページ全体系 or 該当マークなし。 */
  mark_ids?: number[];
}

function somIntro(n: number): string {
  return `これは1枚の Web ページ全体のスクリーンショットで、${n} 個の要素にマゼンタの枠と左上の番号(1〜${n})が注記として描き込まれています。この番号はページの内容ではなく解析用の注記です。判定対象には含めないでください。`;
}

function somCriteria(): string[] {
  return [
    '以下の各「特徴(feature)」がこのページに存在するかを判定してください。',
    '各特徴について present(true/false)、confidence(0.0–1.0)、rationale(日本語で簡潔な根拠)を返します。',
    '過検出を避け、明確に該当する場合のみ present=true にしてください。',
    'present=true の特徴は、その特徴が現れている注記番号を mark_ids に列挙してください(複数箇所なら複数)。',
    '該当する番号の要素が無い、またはページ全体に及ぶ特徴(配色・全体構成など)は mark_ids を空配列 [] にしてください。',
  ];
}

/** SoM の verdict を Finding に変換。mark_id → その要素の DOM bbox を枠にする。 */
function somVerdictsToFindings(verdicts: SomVerdict[], features: FeatureDef[], marks: SomMark[], modelId: string): Finding[] {
  const known = new Set(features.map((f) => f.id));
  const byId = new Map(marks.map((m) => [m.markId, m]));
  const out: Finding[] = [];
  for (const v of verdicts) {
    if (!v || !known.has(v.featureId) || !v.present) continue;
    const def = getFeatureDef(v.featureId);
    const ids = Array.isArray(v.mark_ids) ? v.mark_ids : [];
    const nodes = ids
      .map((id) => byId.get(Number(id)))
      .filter((m): m is SomMark => !!m)
      .map((m) => ({ selector: m.selector, bbox: m.bbox }));
    const node = nodes[0];
    out.push({
      featureId: v.featureId,
      detectorId: 'vlm-som',
      title: def?.title ?? v.featureId,
      category: def?.category ?? 'visual',
      method: 'B',
      present: 1,
      specificity: def?.specificity ?? 'ai-specific',
      node,
      nodes: nodes.length ? nodes : undefined,
      evidence: { text: v.rationale || def?.title || v.featureId },
      uncertainty: {
        modelConfidence: typeof v.confidence === 'number' ? v.confidence : 0.5,
        rationale: v.rationale || '',
        modelId,
        promptVersion: PROMPT_VERSION,
      },
      suppressible: true,
    });
  }
  return out;
}

async function somViaSdk(png: Buffer, marks: SomMark[], features: FeatureDef[], apiKey: string, modelId: string): Promise<Finding[]> {
  const client = new Anthropic({ apiKey });
  const userText = [somIntro(marks.length), ...somCriteria(), '', '特徴一覧:', featureList(features)].join('\n');
  const tool: Anthropic.Tool = {
    name: 'report_features',
    description: '各特徴の判定結果を報告する',
    input_schema: {
      type: 'object',
      additionalProperties: false,
      required: ['verdicts'],
      properties: {
        verdicts: {
          type: 'array',
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['featureId', 'present', 'confidence', 'rationale'],
            properties: {
              featureId: { type: 'string' },
              present: { type: 'boolean' },
              confidence: { type: 'number' },
              rationale: { type: 'string' },
              mark_ids: {
                type: 'array',
                items: { type: 'integer' },
                description: 'この特徴が現れている注記番号。present=true のときのみ。該当なし/全体系は空配列。',
              },
            },
          },
        },
      },
    },
  };
  let resp: Anthropic.Message;
  try {
    resp = await client.messages.create({
      model: modelId,
      max_tokens: 4096,
      tools: [tool],
      tool_choice: { type: 'tool', name: 'report_features' },
      messages: [
        {
          role: 'user',
          content: [
            { type: 'image', source: { type: 'base64', media_type: 'image/png', data: png.toString('base64') } },
            { type: 'text', text: userText },
          ],
        },
      ],
    });
  } catch {
    return [];
  }
  const block = resp.content.find((b): b is Anthropic.ToolUseBlock => b.type === 'tool_use');
  const verdicts = (block?.input as { verdicts?: SomVerdict[] } | undefined)?.verdicts ?? [];
  return somVerdictsToFindings(verdicts, features, marks, modelId);
}

async function somViaCli(png: Buffer, marks: SomMark[], features: FeatureDef[], modelId: string): Promise<Finding[]> {
  const dir = await mkdtemp(path.join(tmpdir(), 'slophouse-som-'));
  const imgPath = path.join(dir, 'page.png');
  try {
    await writeFile(imgPath, png);
    const prompt = [
      `次の画像ファイルを Read ツールで読み込んでください: ${imgPath}`,
      somIntro(marks.length),
      ...somCriteria(),
      '',
      '特徴一覧:',
      featureList(features),
      '',
      '判定できたら、次の形の JSON だけを出力してください(前後に説明文やコードフェンスは付けない):',
      '{"verdicts":[{"featureId":"...","present":true,"confidence":0.0,"rationale":"...","mark_ids":[1,2]}]}',
      'present=false の特徴は verdicts から省いて構いません。',
    ].join('\n');
    const stdout = await runClaudeCli(prompt, modelId, dir);
    const verdicts = extractVerdictArray(stdout) as SomVerdict[];
    return somVerdictsToFindings(verdicts, features, marks, modelId);
  } catch {
    return [];
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

/**
 * Set-of-Marks 判定。番号を焼き込んだ画像(png)と markId→要素対応(marks)を受け取り、
 * 全特徴を LLM 判定して該当マークの DOM bbox を枠に持つ Finding を返す。バックエンドは SDK/CLI 自動選択。
 */
export async function runSomJudge(input: SomInput, opts: RunLlmAllOptions = {}): Promise<Finding[]> {
  const features = FEATURES.filter((f) => !opts.enabled || opts.enabled(f.id));
  if (features.length === 0) return [];
  const modelId = opts.modelId ?? DEFAULT_MODEL;
  const apiKey = opts.apiKey ?? process.env.ANTHROPIC_API_KEY;
  const backend = opts.backend ?? 'auto';
  const useSdk = backend === 'sdk' || (backend === 'auto' && !!apiKey);
  if (useSdk) {
    if (!apiKey) return [];
    return somViaSdk(input.png, input.marks, features, apiKey, modelId);
  }
  if (await claudeCliAvailable()) return somViaCli(input.png, input.marks, features, modelId);
  return [];
}

// ---- 案X: クリーン画像で判定 + DOM で位置解決(マークを画像に焼かない=自己汚染なし) ----
// 判定はマーク無しのフルページで行い(=いちばん質が良い)、位置は VLM が返す anchor_text / region を
// DOM 要素表に突き合わせて解決する。SoM のようにマークが判定を汚染しない。

/** DOM 要素の解決用テーブル(harness が live page から収集)。bbox はフルページ(doc)座標。 */
export interface AnchorEl {
  selector: string;
  text: string;
  bbox: { x: number; y: number; w: number; h: number };
}

interface AnchoredVerdict {
  featureId: string;
  present: boolean;
  confidence: number;
  rationale: string;
  anchor_text?: string | null;
  region?: { x: number; y: number; w: number; h: number } | null;
}

function anchoredCriteria(): string[] {
  return [
    '以下の各「特徴(feature)」がこのページに存在するかを判定してください。',
    '各特徴について present(true/false)、confidence(0.0–1.0)、rationale(日本語で簡潔な根拠)を返します。',
    '過検出を避け、明確に該当する場合のみ present=true にしてください。',
    'present=true の特徴には、位置特定のため次も返してください:',
    '  anchor_text: その特徴が現れている箇所の近くにある「短い可視テキスト」を原文のまま(見出し語・ボタン名・ラベル等、10〜25文字程度)。テキストが無い箇所は空文字 "" 。',
    '  region: その特徴の大まかな矩形。画像に対する 0.0–1.0 の割合で {x,y,w,h}(x,y=左上)。',
    'ページ全体に及ぶ特徴(配色・全体構成・背景色など)は anchor_text を ""、region を全体 {"x":0,"y":0,"w":1,"h":1} にしてください。',
  ];
}

const normText = (s: string): string => s.replace(/\s+/g, '').toLowerCase();

/** anchor_text → DOM 要素、無ければ region → 最も重なる要素にスナップ、それも無ければ region 生枠/なし。 */
function resolveAnchor(v: AnchoredVerdict, els: AnchorEl[], imgW: number, imgH: number): NonNullable<Finding['node']> | undefined {
  const at = (v.anchor_text || '').trim();
  if (at) {
    const a = normText(at);
    if (a.length >= 2) {
      let best: AnchorEl | undefined;
      let bestArea = Infinity;
      for (const e of els) {
        const t = normText(e.text || '');
        if (!t) continue;
        const hit = t.includes(a) || (a.length >= 6 && t.length >= 4 && a.includes(t));
        if (!hit) continue;
        const area = e.bbox.w * e.bbox.h;
        if (area < bestArea) { best = e; bestArea = area; }
      }
      if (best) return { selector: best.selector, bbox: best.bbox };
    }
  }
  const r = v.region;
  if (r && [r.x, r.y, r.w, r.h].every((n) => typeof n === 'number' && isFinite(n)) && r.w > 0 && r.h > 0) {
    let { x, y, w, h } = r;
    if (Math.max(x, y, w, h) > 1.5) { x /= imgW; y /= imgH; w /= imgW; h /= imgH; }
    const px = { x: x * imgW, y: y * imgH, w: w * imgW, h: h * imgH };
    if (px.w >= imgW * 0.9 && px.h >= imgH * 0.9) return undefined; // ページ全体 → 枠なし
    let best: AnchorEl | undefined;
    let bestScore = 0;
    for (const e of els) {
      const ix = Math.max(0, Math.min(px.x + px.w, e.bbox.x + e.bbox.w) - Math.max(px.x, e.bbox.x));
      const iy = Math.max(0, Math.min(px.y + px.h, e.bbox.y + e.bbox.h) - Math.max(px.y, e.bbox.y));
      const inter = ix * iy;
      if (inter <= 0) continue;
      const score = inter / (e.bbox.w * e.bbox.h); // 要素がどれだけ region に覆われるか
      if (score > bestScore) { bestScore = score; best = e; }
    }
    if (best && bestScore >= 0.3) return { selector: best.selector, bbox: best.bbox };
    const cx = Math.max(0, Math.min(imgW, px.x));
    const cy = Math.max(0, Math.min(imgH, px.y));
    const cw = Math.min(imgW - cx, px.w);
    const ch = Math.min(imgH - cy, px.h);
    if (cw > 0 && ch > 0) return { selector: '(VLM推定領域)', bbox: { x: Math.round(cx), y: Math.round(cy), w: Math.round(cw), h: Math.round(ch) } };
  }
  return undefined;
}

function anchoredVerdictsToFindings(verdicts: AnchoredVerdict[], features: FeatureDef[], els: AnchorEl[], imgW: number, imgH: number, modelId: string): Finding[] {
  const known = new Set(features.map((f) => f.id));
  const out: Finding[] = [];
  for (const v of verdicts) {
    if (!v || !known.has(v.featureId) || !v.present) continue;
    const def = getFeatureDef(v.featureId);
    const node = resolveAnchor(v, els, imgW, imgH);
    out.push({
      featureId: v.featureId,
      detectorId: 'vlm-anchored',
      title: def?.title ?? v.featureId,
      category: def?.category ?? 'visual',
      method: 'B',
      present: 1,
      specificity: def?.specificity ?? 'ai-specific',
      node,
      nodes: node ? [node] : undefined,
      evidence: { text: v.rationale || def?.title || v.featureId },
      uncertainty: {
        modelConfidence: typeof v.confidence === 'number' ? v.confidence : 0.5,
        rationale: v.rationale || '',
        modelId,
        promptVersion: PROMPT_VERSION,
      },
      suppressible: true,
    });
  }
  return out;
}

async function anchoredViaSdk(artifact: GatherArtifact, els: AnchorEl[], features: FeatureDef[], apiKey: string, modelId: string): Promise<Finding[]> {
  const img = fullPageImage(artifact);
  if (!img) return [];
  const client = new Anthropic({ apiKey });
  const userText = [
    `これは1枚の Web ページ全体(縦長)のスクリーンショットです。画像サイズは ${img.w}×${img.h} ピクセルです。`,
    ...anchoredCriteria(),
    '',
    '特徴一覧:',
    featureList(features),
  ].join('\n');
  const tool: Anthropic.Tool = {
    name: 'report_features',
    description: '各特徴の判定結果を報告する',
    input_schema: {
      type: 'object',
      additionalProperties: false,
      required: ['verdicts'],
      properties: {
        verdicts: {
          type: 'array',
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['featureId', 'present', 'confidence', 'rationale'],
            properties: {
              featureId: { type: 'string' },
              present: { type: 'boolean' },
              confidence: { type: 'number' },
              rationale: { type: 'string' },
              anchor_text: { type: 'string', description: '該当箇所の近傍の短い可視テキスト(原文)。無ければ ""。' },
              region: {
                type: 'object',
                additionalProperties: false,
                required: ['x', 'y', 'w', 'h'],
                properties: { x: { type: 'number' }, y: { type: 'number' }, w: { type: 'number' }, h: { type: 'number' } },
                description: '該当箇所の大まかな矩形(画像に対する 0.0–1.0 の割合)。',
              },
            },
          },
        },
      },
    },
  };
  let resp: Anthropic.Message;
  try {
    resp = await client.messages.create({
      model: modelId,
      max_tokens: 4096,
      tools: [tool],
      tool_choice: { type: 'tool', name: 'report_features' },
      messages: [
        {
          role: 'user',
          content: [
            { type: 'image', source: { type: 'base64', media_type: img.mediaType as 'image/png', data: img.b64 } },
            { type: 'text', text: userText },
          ],
        },
      ],
    });
  } catch {
    return [];
  }
  const block = resp.content.find((b): b is Anthropic.ToolUseBlock => b.type === 'tool_use');
  const verdicts = (block?.input as { verdicts?: AnchoredVerdict[] } | undefined)?.verdicts ?? [];
  return anchoredVerdictsToFindings(verdicts, features, els, img.w, img.h, modelId);
}

async function anchoredViaCli(artifact: GatherArtifact, els: AnchorEl[], features: FeatureDef[], modelId: string): Promise<Finding[]> {
  const img = fullPageImage(artifact);
  if (!img) return [];
  const dir = await mkdtemp(path.join(tmpdir(), 'slophouse-anc-'));
  const imgPath = path.join(dir, 'page.png');
  try {
    await writeFile(imgPath, img.buf);
    const prompt = [
      `次の画像ファイルを Read ツールで読み込んでください: ${imgPath}`,
      `これは1枚の Web ページ全体(縦長)のスクリーンショットで、画像サイズは ${img.w}×${img.h} ピクセルです。`,
      ...anchoredCriteria(),
      '',
      '特徴一覧:',
      featureList(features),
      '',
      '判定できたら、次の形の JSON だけを出力してください(前後に説明文やコードフェンスは付けない):',
      '{"verdicts":[{"featureId":"...","present":true,"confidence":0.0,"rationale":"...","anchor_text":"...","region":{"x":0,"y":0,"w":0,"h":0}}]}',
      'present=false の特徴は verdicts から省いて構いません。',
    ].join('\n');
    const stdout = await runClaudeCli(prompt, modelId, dir);
    const verdicts = extractVerdictArray(stdout) as AnchoredVerdict[];
    return anchoredVerdictsToFindings(verdicts, features, els, img.w, img.h, modelId);
  } catch {
    return [];
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

/**
 * 案X: クリーン画像で全特徴を LLM 判定し、present 特徴の位置を DOM 要素表(els)で解決する。
 * 画像にマークを焼かないので判定の自己汚染がない。位置は anchor_text 一致 → region スナップ の順。
 */
export async function runAnchoredJudge(artifact: GatherArtifact, els: AnchorEl[], opts: RunLlmAllOptions = {}): Promise<Finding[]> {
  const features = FEATURES.filter((f) => !opts.enabled || opts.enabled(f.id));
  if (features.length === 0) return [];
  const modelId = opts.modelId ?? DEFAULT_MODEL;
  const apiKey = opts.apiKey ?? process.env.ANTHROPIC_API_KEY;
  const backend = opts.backend ?? 'auto';
  const useSdk = backend === 'sdk' || (backend === 'auto' && !!apiKey);
  if (useSdk) {
    if (!apiKey) return [];
    return anchoredViaSdk(artifact, els, features, apiKey, modelId);
  }
  if (await claudeCliAvailable()) return anchoredViaCli(artifact, els, features, modelId);
  return [];
}

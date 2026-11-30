import { z } from 'zod';
import { pathToFileURL } from 'node:url';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

/** detectorId ごとの有効/無効。 */
export const RuleStateSchema = z.enum(['on', 'off']);
export type RuleState = z.infer<typeof RuleStateSchema>;

export const ConfigSchema = z.object({
  /** category -> enabled. Missing = enabled; only `false` disables. */
  categories: z.record(z.string(), z.boolean()).default({}),
  /** detectorId -> 'off' で検出を無効化。 */
  rules: z.record(z.string(), RuleStateSchema).default({}),
  vlm: z
    .object({
      enabled: z.boolean().default(false),
      /** バックエンド選択。'auto'(既定)= キーがあれば SDK / 無ければ `claude` CLI。 */
      backend: z.enum(['auto', 'sdk', 'cli']).default('auto'),
      /** 判定モデル(既定 claude-opus-4-8)。コスト重視なら 'haiku' 等に。 */
      model: z.string().optional(),
    })
    .default({ enabled: false, backend: 'auto' }),
  output: z
    .object({
      format: z.enum(['html', 'json', 'both']).default('html'),
      /** 明示の出力ベース。未設定なら dir/<timestamp>/report に格納する。 */
      path: z.string().optional(),
      /** 既定の格納先ディレクトリ(この下に実行ごとのタイムスタンプ dir を作る)。 */
      dir: z.string().default('slophouse-reports'),
    })
    .default({ format: 'html', dir: 'slophouse-reports' }),
});
export type SlophouseConfig = z.infer<typeof ConfigSchema>;
export type SlophouseConfigInput = z.input<typeof ConfigSchema>;

/** Typed helper for slophouse.config.ts authors. */
export function defineConfig(config: SlophouseConfigInput): SlophouseConfigInput {
  return config;
}

const CANDIDATES = [
  'slophouse.config.ts',
  'slophouse.config.js',
  'slophouse.config.mjs',
  'slophouse.config.json',
];

export async function loadConfig(
  explicit?: string,
  cwd: string = process.cwd(),
): Promise<{ config: SlophouseConfig; path?: string }> {
  let file = explicit ? path.resolve(cwd, explicit) : undefined;
  if (!file) {
    for (const name of CANDIDATES) {
      const candidate = path.join(cwd, name);
      if (existsSync(candidate)) {
        file = candidate;
        break;
      }
    }
  }
  let raw: unknown = {};
  if (file) {
    if (!existsSync(file)) throw new Error(`Config not found: ${file}`);
    if (file.endsWith('.json')) {
      raw = JSON.parse(await readFile(file, 'utf8'));
    } else {
      const mod = (await import(pathToFileURL(file).href)) as { default?: unknown };
      raw = mod.default ?? mod;
    }
  }
  return { config: ConfigSchema.parse(raw), path: file };
}

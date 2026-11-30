/**
 * ローカル認証の `claude` CLI を spawn するバックエンド(ANTHROPIC_API_KEY 不要)。
 * packages/detectors/src/method-b/judge.ts の CLI 経路と同一の起動方式(パッケージ境界のため再掲)。
 */
import { spawn } from 'node:child_process';

/** `claude` CLI が PATH にあり実行可能か(--version が成功するか)。 */
export function claudeCliAvailable(): Promise<boolean> {
  return new Promise((resolve) => {
    const child = spawn('claude', ['--version'], { stdio: 'ignore' });
    child.on('error', () => resolve(false));
    child.on('close', (code) => resolve(code === 0));
  });
}

/** `claude -p --output-format json` を stdin プロンプトで実行し stdout(JSON エンベロープ)を返す。 */
export function runClaudeCli(prompt: string, modelId: string, cwd: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      'claude',
      [
        '-p',
        '--output-format',
        'json',
        '--model',
        modelId,
        '--permission-mode',
        'acceptEdits',
        '--no-session-persistence',
        // machine-local の設定/メモリを混入させない
        '--setting-sources',
        'project',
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

/**
 * CLI の JSON エンベロープ(.result 内の最終テキスト)から `edits` 配列を寛容に取り出す。
 * detectors の extractVerdictArray と同じ考え方(コードフェンス除去 + 最外 {} を JSON パース)。
 */
export function extractEditsFromCli(stdout: string): unknown[] {
  let resultText = stdout;
  try {
    const env = JSON.parse(stdout) as { is_error?: boolean; result?: unknown };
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
    const obj = JSON.parse(jsonText.slice(start, end + 1)) as { edits?: unknown };
    return Array.isArray(obj?.edits) ? obj.edits : [];
  } catch {
    return [];
  }
}

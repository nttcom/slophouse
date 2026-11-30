/**
 * 純粋なユーティリティ(DOM 非依存)。LLM 出力のサニタイズと G1 のテキスト部分列判定。
 * ブラウザに依存しないためユニットテスト可能。
 */

/** body へのインライン上書きで許可するプロパティ(配色・背景のみ)。 */
export const BODY_DECL_ALLOWLIST = new Set(['background', 'background-color', 'background-image']);

/** style-override 用の declarations を文字列値だけに絞る。 */
export function sanitizeDecls(obj: Record<string, unknown> | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!obj) return out;
  for (const [k, v] of Object.entries(obj)) {
    const key = k.trim();
    if (key && typeof v === 'string' && v.trim() !== '') out[key] = v.trim();
  }
  return out;
}

/** :root カスタムプロパティ(-- で始まるキー)だけを残す。 */
export function filterRootVars(obj: Record<string, unknown> | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!obj) return out;
  for (const [k, v] of Object.entries(obj)) {
    const key = k.trim();
    if (key.startsWith('--') && typeof v === 'string' && v.trim() !== '') out[key] = v.trim();
  }
  return out;
}

/** body の宣言を許可リスト(背景系)だけに絞る。 */
export function filterBodyDecls(obj: Record<string, unknown> | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!obj) return out;
  for (const [k, v] of Object.entries(obj)) {
    const key = k.trim().toLowerCase();
    if (BODY_DECL_ALLOWLIST.has(key) && typeof v === 'string' && v.trim() !== '') out[key] = v.trim();
  }
  return out;
}

/** after が before の部分列か(順序を保った削除のみで得られるか)= G1 の中核判定。 */
export function isSubsequence(sub: string[], sup: string[]): boolean {
  let i = 0;
  for (const s of sup) {
    if (i < sub.length && sub[i] === s) i++;
  }
  return i === sub.length;
}

/** before の中に前方一致で見つからなかった after 要素(G1 違反の証拠)。 */
export function unmatchedAfter(afterTexts: string[], beforeTexts: string[]): string[] {
  let i = 0;
  const bad: string[] = [];
  for (const s of afterTexts) {
    let j = i;
    while (j < beforeTexts.length && beforeTexts[j] !== s) j++;
    if (j < beforeTexts.length) i = j + 1; // s を i 以降で発見 → 次の探索位置を進める
    else bad.push(s); // i 以降に s が無い = 追加/改変されたテキスト
  }
  return bad;
}

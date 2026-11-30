import { describe, expect, it } from 'vitest';
import {
  filterBodyDecls,
  filterRootVars,
  isSubsequence,
  sanitizeDecls,
  unmatchedAfter,
} from '../src/values';

describe('sanitizeDecls — style-override の値を文字列だけに絞る', () => {
  it('文字列値だけを残し、trim する', () => {
    expect(sanitizeDecls({ border: ' none ', 'box-shadow': 'none' })).toEqual({
      border: 'none',
      'box-shadow': 'none',
    });
  });

  it('空文字・非文字列・空キーは落とす', () => {
    expect(sanitizeDecls({ color: '', border: 42 as unknown as string, ' ': 'x' })).toEqual({});
  });

  it('undefined は空オブジェクト', () => {
    expect(sanitizeDecls(undefined)).toEqual({});
  });
});

describe('filterRootVars — -- で始まるキーだけ', () => {
  it('カスタムプロパティのみ残す', () => {
    expect(filterRootVars({ '--brand': '#222', color: 'red' })).toEqual({ '--brand': '#222' });
  });
});

describe('filterBodyDecls — 背景系だけ許可', () => {
  it('background / background-color / background-image のみ', () => {
    expect(
      filterBodyDecls({ background: '#fff', 'background-color': '#eee', color: 'red', margin: '0' }),
    ).toEqual({ background: '#fff', 'background-color': '#eee' });
  });

  it('キーは大小無視', () => {
    expect(filterBodyDecls({ Background: '#fff' })).toEqual({ background: '#fff' });
  });
});

describe('isSubsequence — G1 の中核(削除のみ・追加/改変なし)', () => {
  it('削除だけなら after は before の部分列', () => {
    expect(isSubsequence(['a', 'c'], ['a', 'b', 'c'])).toBe(true);
  });

  it('順序を保った完全一致も部分列', () => {
    expect(isSubsequence(['a', 'b'], ['a', 'b'])).toBe(true);
  });

  it('テキスト追加は部分列でない(G1 違反)', () => {
    expect(isSubsequence(['a', 'x', 'b'], ['a', 'b'])).toBe(false);
  });

  it('テキスト改変は部分列でない(G1 違反)', () => {
    expect(isSubsequence(['a', 'B'], ['a', 'b'])).toBe(false);
  });

  it('順序入れ替えは部分列でない', () => {
    expect(isSubsequence(['b', 'a'], ['a', 'b'])).toBe(false);
  });
});

describe('unmatchedAfter — G1 違反の証拠', () => {
  it('追加されたテキストを返す', () => {
    expect(unmatchedAfter(['a', 'x', 'b'], ['a', 'b'])).toEqual(['x']);
  });

  it('削除のみなら証拠なし', () => {
    expect(unmatchedAfter(['a'], ['a', 'b'])).toEqual([]);
  });
});

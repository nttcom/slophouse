import { describe, expect, it } from 'vitest';
import { FEATURE_IDS } from '@slophouse/core';
import { ALLOWED_OPS, allowedOpsFor, isStructuralUnsupported } from '../src/patch';

const GLOBAL_TOKEN_IDS = ['ai_color_palette', 'cream_beige_background'];
const STRUCTURAL_IDS = ['uniform_card_grid'];

describe('ALLOWED_OPS — 指紋→許可操作表', () => {
  it('カタログの全 featureId にエントリがある', () => {
    const missing = FEATURE_IDS.filter((id) => !(id in ALLOWED_OPS));
    expect(missing).toEqual([]);
  });

  it('エントリは既知の featureId のみ(タイポ検出)', () => {
    const known = new Set(FEATURE_IDS);
    const unknown = Object.keys(ALLOWED_OPS).filter((id) => !known.has(id));
    expect(unknown).toEqual([]);
  });

  it('global-token は画面レベル指紋だけに現れる', () => {
    const withGlobal = Object.entries(ALLOWED_OPS)
      .filter(([, e]) => e.operations.includes('global-token'))
      .map(([id]) => id)
      .sort();
    expect(withGlobal).toEqual([...GLOBAL_TOKEN_IDS].sort());
  });

  it('画面レベル指紋の操作は global-token が基本(ai_color_palette のみ style-override 併用可)', () => {
    expect(allowedOpsFor('ai_color_palette')).toEqual(['global-token', 'style-override']);
    expect(allowedOpsFor('cream_beige_background')).toEqual(['global-token']);
  });

  it('構造的レイアウトは修正不能(操作なし)', () => {
    for (const id of STRUCTURAL_IDS) {
      expect(isStructuralUnsupported(id)).toBe(true);
      expect(allowedOpsFor(id)).toEqual([]);
    }
  });

  it('ノードレベル指紋は style-override / node-delete のみ(global-token 混在なし)', () => {
    const special = new Set([...GLOBAL_TOKEN_IDS, ...STRUCTURAL_IDS]);
    for (const id of FEATURE_IDS) {
      if (special.has(id)) continue;
      const ops = allowedOpsFor(id);
      expect(ops.length).toBeGreaterThan(0);
      for (const op of ops) expect(['style-override', 'node-delete']).toContain(op);
    }
  });

  it('各エントリに remediation ヒントがある', () => {
    for (const [, e] of Object.entries(ALLOWED_OPS)) {
      expect(typeof e.hint).toBe('string');
      expect(e.hint.length).toBeGreaterThan(0);
    }
  });
});

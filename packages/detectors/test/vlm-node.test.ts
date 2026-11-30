import { describe, expect, it } from 'vitest';
import { vlmNode } from '../src/method-b/judge';

const W = 1280;
const H = 8000;

describe('vlmNode — VLM 正規化 bbox → フルページ px', () => {
  it('割合(0–1)をピクセルに変換する', () => {
    const n = vlmNode({ x: 0.5, y: 0.25, w: 0.5, h: 0.1 }, W, H);
    expect(n?.bbox).toEqual({ x: 640, y: 2000, w: 640, h: 800 });
    expect(n?.selector).toBe('(VLM推定領域)');
  });

  it('画面全体 {0,0,1,1} はフルサイズになる', () => {
    expect(vlmNode({ x: 0, y: 0, w: 1, h: 1 }, W, H)?.bbox).toEqual({ x: 0, y: 0, w: W, h: H });
  });

  it('範囲外にはみ出す矩形を画像内にクランプする', () => {
    const n = vlmNode({ x: 0.8, y: 0.9, w: 0.5, h: 0.5 }, W, H);
    expect(n?.bbox).toEqual({ x: 1024, y: 7200, w: 256, h: 800 });
  });

  it('モデルがピクセルで返した場合(>1.5)は画像寸法で正規化する保険', () => {
    const n = vlmNode({ x: 640, y: 2000, w: 320, h: 400 }, W, H);
    expect(n?.bbox).toEqual({ x: 640, y: 2000, w: 320, h: 400 });
  });

  it('bbox 無し / 不正値 / 面積ゼロは undefined(位置なしにフォールバック)', () => {
    expect(vlmNode(undefined, W, H)).toBeUndefined();
    expect(vlmNode(null, W, H)).toBeUndefined();
    expect(vlmNode({ x: 0.1, y: 0.1, w: 0, h: 0.2 }, W, H)).toBeUndefined();
    expect(vlmNode({ x: NaN, y: 0, w: 0.2, h: 0.2 }, W, H)).toBeUndefined();
  });
});

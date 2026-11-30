import { featureColor, type Finding } from '@slophouse/core';

/**
 * 検出ノードのハイライトオーバーレイ。
 *
 * 自己検出防止が最重要: このツールはページ自身のスタイルを測るため、
 * オーバーレイ自体がルールに拾われてはならない。二段構え:
 *  1. shadow DOM 内に全てを閉じ込める — 各ルールは document.querySelectorAll 走査で
 *     shadow root を貫通しないため、ボックス・ラベル・スタイルは構造的にスキャン不能。
 *     ホスト div 自体は zero-size・無装飾・pointer-events:none の不活性要素。
 *  2. スキャン前に detach() でホストごと DOM から外す — 構成上、自己検出を不可能にし、
 *     再スキャンの冪等性(2回実行で同一結果)を保証する。
 *
 * ボックスは bbox のページ座標(scrollX/Y 込み)に absolute 配置するため、
 * スクロール追従のリスナーは不要。フラッシュはオーバーレイ側の CSS keyframe で行い、
 * ページの DOM/スタイルは一切変異させない。
 */
export class OverlayManager {
  private readonly host: HTMLDivElement;
  private readonly layer: HTMLDivElement;
  private visible = true;

  constructor() {
    this.host = document.createElement('div');
    this.host.style.cssText =
      'position:absolute;left:0;top:0;width:0;height:0;pointer-events:none;z-index:2147483647;';
    const root = this.host.attachShadow({ mode: 'open' });
    const style = document.createElement('style');
    style.textContent = `
      .layer { position: absolute; left: 0; top: 0; pointer-events: none; }
      .box {
        position: absolute;
        box-sizing: border-box;
        border: 2px solid;
        border-radius: 2px;
        pointer-events: none;
      }
      .label {
        position: absolute;
        left: -2px;
        bottom: 100%;
        font: 11px/1.5 system-ui, sans-serif;
        color: #fff;
        padding: 0 6px;
        border-radius: 3px 3px 0 0;
        white-space: nowrap;
      }
      .flash { animation: slop-flash 1.5s ease-out; }
      @keyframes slop-flash {
        0%, 20%, 40% { outline: 4px solid #fff; outline-offset: 3px; filter: brightness(1.6); }
        10%, 30%    { outline: 4px solid transparent; outline-offset: 3px; filter: none; }
        100%        { outline: 4px solid transparent; filter: none; }
      }
    `;
    this.layer = document.createElement('div');
    this.layer.className = 'layer';
    root.append(style, this.layer);
  }

  /** スキャン前に必ず呼ぶ。ホストごと DOM から外し、自己検出を構成上不可能にする。 */
  detach(): void {
    this.host.remove();
  }

  attach(): void {
    if (!this.host.isConnected) document.documentElement.appendChild(this.host);
  }

  /** 検出結果からボックスを組み直して DOM に取り付ける。 */
  render(findings: Finding[]): void {
    this.layer.textContent = '';
    for (const f of findings) {
      const color = featureColor(f.featureId);
      (f.nodes ?? []).forEach((n, i) => {
        const box = document.createElement('div');
        box.className = 'box';
        box.dataset['key'] = `${f.featureId}:${i}`;
        box.style.cssText = `left:${n.bbox.x}px;top:${n.bbox.y}px;width:${n.bbox.w}px;height:${n.bbox.h}px;border-color:${color};background:color-mix(in srgb, ${color} 8%, transparent);`;
        const label = document.createElement('span');
        label.className = 'label';
        label.style.background = color;
        label.textContent = `${f.title} #${i + 1}`;
        box.appendChild(label);
        this.layer.appendChild(box);
      });
    }
    this.setVisible(this.visible);
    this.attach();
  }

  setVisible(visible: boolean): void {
    this.visible = visible;
    this.layer.style.display = visible ? '' : 'none';
  }

  /** 指定インスタンスのボックスを点滅させる(アニメーションはオーバーレイ側のみ)。 */
  flash(featureId: string, nodeIndex: number): void {
    const box = this.layer.querySelector<HTMLElement>(`[data-key="${featureId}:${nodeIndex}"]`);
    if (!box) return;
    box.classList.remove('flash');
    void box.offsetWidth; // reflow でアニメーションを再始動
    box.classList.add('flash');
  }

  clear(): void {
    this.layer.textContent = '';
    this.host.remove();
  }
}

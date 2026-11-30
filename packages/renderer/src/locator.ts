/**
 * 手動修正の視覚ロケータ。findings の bbox に findingId 番号の枠を描き、スクショ後に除去する。
 * eval/lib-compare.ts の drawSomMarks のボックス+タグ生成を、findings 駆動に置き換えたもの。
 * 描画→screenshot→removeFindingMarks の順で使う(bbox はフルページ CSS px = DPR1 スクショ px)。
 */
import type { Page } from 'playwright';
import type { Bbox } from '@slophouse/core';

export interface FindingMark {
  /** draft の findingId(例 'n0' / 'g0')。枠のタグ文字列になる。 */
  findingId: string;
  bbox: Bbox;
}

const MARK_CLASS = '__slop_find_mark';

/** findings の該当箇所にマゼンタの枠 + findingId タグを描く(ライブページ)。 */
export async function drawFindingMarks(page: Page, marks: FindingMark[]): Promise<void> {
  await page.evaluate(
    (args: { cls: string; marks: FindingMark[] }) => {
      for (const m of args.marks) {
        const b = m.bbox;
        const box = document.createElement('div');
        box.className = args.cls;
        box.setAttribute(
          'style',
          `position:absolute;left:${b.x}px;top:${b.y}px;width:${b.w}px;height:${b.h}px;` +
            'border:2px solid #ff00aa;box-sizing:border-box;z-index:2147483000;pointer-events:none',
        );
        const tag = document.createElement('div');
        tag.textContent = m.findingId;
        tag.setAttribute(
          'style',
          'position:absolute;left:0;top:0;background:#ff00aa;color:#fff;' +
            'font:700 12px/1.25 system-ui,sans-serif;padding:0 5px;border-radius:0 0 4px 0;pointer-events:none',
        );
        box.appendChild(tag);
        document.body.appendChild(box);
      }
    },
    { cls: MARK_CLASS, marks },
  );
}

/** drawFindingMarks で描いた枠を全て除去する。 */
export async function removeFindingMarks(page: Page): Promise<void> {
  await page.evaluate((cls: string) => {
    document.querySelectorAll('.' + cls).forEach((n) => n.remove());
  }, MARK_CLASS);
}

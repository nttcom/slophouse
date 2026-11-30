import { installDescribe, runMethodABrowser } from '@slophouse/detectors/browser';
import { score } from '@slophouse/scorer';
import type { AnalysisResult } from '@slophouse/core';
import { OverlayManager } from '../src/overlay';

/**
 * E2E ハーネス(chrome.* API 非依存)。content.ts と同じスキャン経路を
 * Playwright の addScriptTag から実行し、オーバーレイ表示中の再スキャンが
 * 冪等であること(自己検出なし)を検証できるようにする。
 */
interface E2EResult {
  first: AnalysisResult;
  second: AnalysisResult;
  resolvedElements: number;
  unresolvedElements: number;
  overlayBoxCount: number;
}

declare global {
  interface Window {
    __slopE2E: () => Promise<E2EResult>;
  }
}

window.__slopE2E = async (): Promise<E2EResult> => {
  installDescribe();
  const overlay = new OverlayManager();

  const run = async (): Promise<{ result: AnalysisResult; resolved: number; unresolved: number }> => {
    overlay.detach();
    const { findings, elements } = await runMethodABrowser();
    const result = score(findings);
    overlay.render(result.findings);
    const flat = elements.flat();
    return {
      result,
      resolved: flat.filter((e) => e !== null).length,
      unresolved: flat.filter((e) => e === null).length,
    };
  };

  const a = await run();
  const b = await run(); // オーバーレイ表示中の再スキャン(自己検出テスト)
  const host = document.documentElement.lastElementChild;
  const boxes = host?.shadowRoot ? host.shadowRoot.querySelectorAll('.box').length : 0;
  return {
    first: a.result,
    second: b.result,
    resolvedElements: a.resolved,
    unresolvedElements: a.unresolved,
    overlayBoxCount: boxes,
  };
};

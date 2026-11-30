import { installDescribe, runMethodABrowser } from '@slophouse/detectors/browser';
import { score } from '@slophouse/scorer';
import { OverlayManager } from './overlay';
import type { ContentRequest, ContentResponse } from './messages';

declare global {
  interface Window {
    __slophouseLoaded?: boolean;
  }
}

// パネルの「スキャン」のたびに executeScript されるため、二重注入をガードする
// (リスナー登録は最初の1回だけ)。
if (!window.__slophouseLoaded) {
  window.__slophouseLoaded = true;

  const overlay = new OverlayManager();
  /** featureId → 各インスタンスの live Element(スクロール/フラッシュ用)。 */
  let elementsByFeature = new Map<string, (Element | null)[]>();

  chrome.runtime.onMessage.addListener(
    (msg: ContentRequest, _sender, sendResponse: (r: ContentResponse) => void): boolean | undefined => {
      switch (msg.type) {
        case 'SLOP_SCAN':
          void (async () => {
            try {
              installDescribe();
              overlay.detach(); // 測定前に外す — オーバーレイの自己検出を構成上不可能にする
              const { findings, elements } = await runMethodABrowser();
              // score() はカタログ順に並べ替えるので、Element 対応表は featureId で引く
              // (method-A のみなので featureId は finding ごとに一意)。
              elementsByFeature = new Map(findings.map((f, i) => [f.featureId, elements[i] ?? []]));
              const result = score(findings);
              overlay.render(result.findings);
              sendResponse({ ok: true, result, url: location.href, scannedAt: new Date().toISOString() });
            } catch (e) {
              overlay.attach();
              sendResponse({ ok: false, error: e instanceof Error ? e.message : String(e) });
            }
          })();
          return true; // 非同期応答

        case 'SLOP_FOCUS': {
          const el = elementsByFeature.get(msg.featureId)?.[msg.nodeIndex] ?? null;
          if (el && el.isConnected) {
            el.scrollIntoView({ block: 'center', behavior: 'smooth' });
            overlay.flash(msg.featureId, msg.nodeIndex);
            sendResponse({ ok: true });
          } else {
            // SPA 再描画等で要素が消えた: スキャン時 bbox へのフォールバックスクロール
            window.scrollTo({ top: Math.max(0, msg.bbox.y - window.innerHeight / 2), behavior: 'smooth' });
            overlay.flash(msg.featureId, msg.nodeIndex);
            sendResponse({ ok: true, stale: true });
          }
          return undefined;
        }

        case 'SLOP_OVERLAY':
          overlay.setVisible(msg.visible);
          sendResponse({ ok: true });
          return undefined;

        case 'SLOP_CLEAR':
          overlay.clear();
          elementsByFeature = new Map();
          sendResponse({ ok: true });
          return undefined;
      }
    },
  );
}

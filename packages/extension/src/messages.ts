import type { AnalysisResult, Bbox } from '@slophouse/core';

/** panel → content のメッセージ(chrome.tabs.sendMessage)。 */
export type ContentRequest =
  | { type: 'SLOP_SCAN' }
  | { type: 'SLOP_FOCUS'; featureId: string; nodeIndex: number; bbox: Bbox }
  | { type: 'SLOP_OVERLAY'; visible: boolean }
  | { type: 'SLOP_CLEAR' };

export interface ScanOk {
  ok: true;
  result: AnalysisResult;
  url: string;
  scannedAt: string;
}

export interface Ok {
  ok: true;
  /** FOCUS で要素が消えていた(bbox へのフォールバックスクロールをした)場合 true。 */
  stale?: boolean;
}

export interface Err {
  ok: false;
  error: string;
}

export type ContentResponse = ScanOk | Ok | Err;

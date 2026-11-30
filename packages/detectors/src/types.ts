import type { Bbox, GatherArtifact } from '@slophouse/core';
import type { Page } from 'playwright';

/** Serializable descriptor returned by the injected window.__slopDescribe(el). */
export interface DescribeResult {
  tag: string;
  id?: string;
  classes: string[];
  selector: string;
  bbox: Bbox;
}

/** What a detector returns when its feature is present (x = 1). */
export type DetectorHit = DescribeResult & {
  /** Optional evidence-text override; defaults to the feature title. */
  note?: string;
};

export interface DetectContext {
  page: Page;
  artifact: GatherArtifact;
}

/**
 * 自己完結の in-page スキャン。Playwright の page.evaluate(toString シリアライズ)と
 * Chrome 拡張の content script の両方で実行されるため、モジュールスコープの値・関数を
 * 参照してはならない。参照してよい外部は window.__slopDescribe のみ
 * (renderer の INJECT_SCRIPT、またはブラウザエントリの installDescribe() が設置する)。
 */
export type ScanFn = () => Array<DescribeResult & { note?: string }>;

/** ルールの環境非依存な本体。Playwright 用は from-scan.ts の detectorFromScan で持ち上げる。 */
export interface BrowserRule {
  detectorId: string;
  featureId: string;
  /** in-page で note 未設定の hit に付けるフォールバック evidence 文。 */
  note: string;
  /** 発火に必要な最小 hit 数(「複数要素に反復」を必須にするルール用。既定 1)。 */
  minHits?: number;
  scan: ScanFn;
}

/** A deterministic DOM/CSS detector (method A). One file per rule. */
export interface MethodADetector {
  detectorId: string;
  featureId: string;
  /** 該当箇所を全件返す(存在しなければ空配列)。 */
  detect(ctx: DetectContext): Promise<DetectorHit[]>;
  /** Optional reversible DOM mutation removing the feature (before/after preview). */
  fix?(page: Page): Promise<void>;
}

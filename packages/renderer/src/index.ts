import { chromium, type Page } from 'playwright';
import sharp from 'sharp';
import { pathToFileURL } from 'node:url';
import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import type { Bbox, GatherArtifact, NodeInfo, ScreenshotRef } from '@slophouse/core';
import { INJECT_SCRIPT } from './inject';

export * from './locator';

export interface RenderOptions {
  engineVersion: string;
  viewport?: { width: number; height: number };
  settleMs?: number;
}

export interface RenderSession {
  artifact: GatherArtifact;
  /** Live page handle for detectors (getComputedStyle / getBoundingClientRect). */
  page: Page;
  /** Slice a region out of the already-captured full-page screenshot (no re-render). */
  cropFromFullPage(bbox: Bbox): Promise<ScreenshotRef>;
  /** Re-screenshot a live region — used for after-fix previews (Phase 1). */
  screenshotClip(bbox: Bbox): Promise<ScreenshotRef>;
  close(): Promise<void>;
}

type Target = { kind: 'url' | 'file'; url: string; value: string };

function classifyTarget(target: string): Target {
  if (/^https?:\/\//i.test(target)) return { kind: 'url', url: target, value: target };
  const abs = path.resolve(target);
  if (!existsSync(abs)) throw new Error(`Input not found: ${target}`);
  return { kind: 'file', url: pathToFileURL(abs).href, value: abs };
}

const toDataUri = (buf: Buffer): string => `data:image/png;base64,${buf.toString('base64')}`;

async function readSource(t: Target, page: Page): Promise<string> {
  if (t.kind === 'file') return readFile(t.value, 'utf8');
  return page.content();
}

async function collectNodes(page: Page): Promise<Record<string, NodeInfo>> {
  return page.evaluate(() => {
    const describe = (window as unknown as { __slopDescribe: (el: Element) => NodeDescriptor })
      .__slopDescribe;
    type NodeDescriptor = { selector: string; bbox: { x: number; y: number; w: number; h: number } };
    const out: Record<string, { selector: string; box: NodeDescriptor['bbox']; computed: Record<string, string> }> = {};
    const selectors = ['h1', 'h2', 'h3', 'header', '[class*="hero"]', 'section', 'button', 'a', '[class*="card"]'];
    const seen = new Set<Element>();
    let i = 0;
    for (const s of selectors) {
      for (const el of Array.from(document.querySelectorAll(s))) {
        if (seen.has(el) || i >= 60) continue;
        seen.add(el);
        i++;
        const d = describe(el);
        const cs = getComputedStyle(el);
        out[`${d.selector}#${i}`] = {
          selector: d.selector,
          box: d.bbox,
          computed: {
            fontFamily: cs.fontFamily,
            backgroundImage: cs.backgroundImage,
            borderRadius: cs.borderRadius,
            color: cs.color,
            backgroundColor: cs.backgroundColor,
          },
        };
      }
    }
    return out;
  });
}

/** ページ全体を段階スクロールして遅延読込 / IntersectionObserver 由来の出現を発火させる。 */
async function autoScroll(page: Page): Promise<void> {
  await page.evaluate(async () => {
    await new Promise<void>((resolve) => {
      let y = 0;
      let ticks = 0;
      const step = Math.max(200, Math.floor(window.innerHeight * 0.8));
      const timer = setInterval(() => {
        window.scrollTo(0, y);
        y += step;
        ticks += 1;
        if (y >= document.body.scrollHeight || ticks > 120) {
          clearInterval(timer);
          window.scrollTo(0, 0);
          resolve();
        }
      }, 80);
    });
  });
}

export async function render(target: string, opts: RenderOptions): Promise<RenderSession> {
  const t = classifyTarget(target);
  const viewport = opts.viewport ?? { width: 1280, height: 800 };
  const browser = await chromium.launch({
    args: ['--force-color-profile=srgb', '--hide-scrollbars', '--font-render-hinting=none'],
  });
  const context = await browser.newContext({
    viewport,
    deviceScaleFactor: 1,
    reducedMotion: 'reduce',
    locale: 'ja-JP',
    timezoneId: 'Asia/Tokyo',
  });
  await context.addInitScript(INJECT_SCRIPT);
  const page = await context.newPage();
  await page.goto(t.url, { waitUntil: 'load', timeout: 30_000 });

  // フォント確定を待つ(未確定だと描画/テキスト位置がズレる)。
  try {
    await page.evaluate(async () => {
      await document.fonts?.ready;
    });
  } catch {
    /* fonts API 無し等は無視 */
  }
  // 全体をスクロールして出現アニメ/遅延読込を発火 → 遅延ネットワークが落ち着くまで待つ(best-effort)。
  await autoScroll(page);
  try {
    await page.waitForLoadState('networkidle', { timeout: 10_000 });
  } catch {
    /* networkidle 未達でも続行 */
  }
  // スクロール出現ライブラリ(AOS 等)を最終状態へ強制し、スクロール挙動を無効化。
  // ※ animation:none は注入しない(出現アニメを開始状態=非表示で固定してしまうため)。
  await page.addStyleTag({
    content: [
      'html{scroll-behavior:auto!important}',
      '[data-aos],.aos-init,.aos-animate{opacity:1!important;transform:none!important}',
      '[class*="fade"],[class*="reveal"],[class*="animate"],[class*="appear"]{opacity:1!important;transform:none!important}',
    ].join(''),
  });
  await page.waitForTimeout(opts.settleMs ?? 400);

  // animations:'disabled' → 有限アニメは終了状態へ、無限アニメは初期状態へ固定(byte-stable)。
  const fullBuf = await page.screenshot({ fullPage: true, animations: 'disabled' });
  const fullMeta = await sharp(fullBuf).metadata();
  const fullPage: ScreenshotRef = {
    dataUri: toDataUri(fullBuf),
    w: fullMeta.width ?? viewport.width,
    h: fullMeta.height ?? viewport.height,
  };

  const artifact: GatherArtifact = {
    target: { kind: t.kind, value: t.value, finalUrl: page.url() },
    viewport: { width: viewport.width, height: viewport.height, dpr: 1 },
    screenshots: { fullPage },
    dom: { html: await readSource(t, page), nodes: await collectNodes(page) },
    engineVersion: opts.engineVersion,
  };

  const cropFromFullPage = async (bbox: Bbox): Promise<ScreenshotRef> => {
    const pad = 6;
    const left = Math.max(0, Math.floor(bbox.x - pad));
    const top = Math.max(0, Math.floor(bbox.y - pad));
    const width = Math.min(fullPage.w - left, Math.ceil(bbox.w + pad * 2));
    const height = Math.min(fullPage.h - top, Math.ceil(bbox.h + pad * 2));
    if (width <= 0 || height <= 0) return fullPage;
    const buf = await sharp(fullBuf).extract({ left, top, width, height }).png().toBuffer();
    return { dataUri: toDataUri(buf), w: width, h: height };
  };

  const screenshotClip = async (bbox: Bbox): Promise<ScreenshotRef> => {
    const clip = {
      x: Math.max(0, bbox.x),
      y: Math.max(0, bbox.y),
      width: Math.max(1, bbox.w),
      height: Math.max(1, bbox.h),
    };
    const buf = await page.screenshot({ clip });
    const m = await sharp(buf).metadata();
    return { dataUri: toDataUri(buf), w: m.width ?? clip.width, h: m.height ?? clip.height };
  };

  return {
    artifact,
    page,
    cropFromFullPage,
    screenshotClip,
    close: async () => {
      await context.close();
      await browser.close();
    },
  };
}

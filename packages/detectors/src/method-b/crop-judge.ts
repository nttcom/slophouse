/**
 * 方式B: 候補列挙 → 候補単体クロップで VLM に yes/no を問う(論文 §4.2)。
 * slop 特徴ごとの列挙ロジックで DOM から候補要素を収集し、候補の切り出し画像を VLM に入力して
 * slop 特徴の有無と判定の根拠を取得する。対象は 3 特徴:
 *  - meaningless_number_marker: 兄弟セクション群の同位置に連番テキスト(01/02/03, 1/2/3)を持つ
 *    小要素が反復しているグループを DOM で列挙。VLM に残るのは「構造上の必然がないか」の yes/no だけ。
 *  - primitive_shape_graphic: svg/img/canvas・CSSアート等の視覚アセットを一定サイズ以上で機械列挙。
 *    各候補を単体でクロップし VLM に「基本図形の寄せ集めか」を分類させる。inline SVG はプリミティブ
 *    要素比率で事前スコアし、明白に非該当を VLM 前に落として呼び出しを減らす。
 *  - unearned_badge: ピル/バッジ状の小要素(角丸+背景/枠線+短いテキスト)を DOM で列挙。
 *    「内容に根拠がない装飾か」の意味判断だけを VLM に委ねる。
 *
 * いずれも「候補=実 DOM 要素(selector/bbox)」なので nodePath 照合が効く。過検出は候補列挙の厳しさと
 * 単体クロップ判定で抑える。
 */
import { FEATURES, getFeatureDef } from '@slophouse/core';
import type { Finding } from '@slophouse/core';
import type { Page } from 'playwright';
import { claudeCliAvailable, PROMPT_VERSION, runClaudeCliJson, judgeCropViaSdk, DEFAULT_MODEL } from './judge';

/** 候補 1 件。selector/bbox は実 DOM 要素。context は VLM に添える近傍テキスト等。 */
export interface CropCandidate {
  selector: string;
  bbox: { x: number; y: number; w: number; h: number };
  /** VLM に添える文脈(番号マーカーなら近傍の見出し/連番、図形なら inline-SVG 統計など)。 */
  context?: string;
  /** DOM 事前スコア(0–1)。低いほど非該当らしい。undefined は事前判定なし。 */
  prescore?: number;
}

export interface CropJudgeOpts {
  backend?: 'auto' | 'sdk' | 'cli';
  apiKey?: string;
  modelId?: string;
}

/** yes/no 判定の生 verdict。 */
interface CropVerdict {
  present: boolean;
  confidence: number;
  rationale: string;
}

// ---- 候補列挙: meaningless_number_marker ------------------------------------

/**
 * 兄弟関係のセクション/カード群の同位置に、連番テキスト(01/02/03, 1/2/3, 一/二/三)を持つ小要素が
 * 反復しているグループを列挙する。各グループにつき代表候補 1 件(最初の連番要素)を返す。
 * 近傍の見出しテキストを context に添える。
 */
export async function enumerateNumberMarkerCandidates(page: Page): Promise<CropCandidate[]> {
  return page.evaluate(() => {
    const describe = (window as unknown as { __slopDescribe: (el: Element) => { selector: string; bbox: { x: number; y: number; w: number; h: number } } })
      .__slopDescribe;
    // 連番トークンの正規化: 全角数字→半角、ゼロ詰め除去。数値列を返す(非数値は null)。
    const toNum = (raw: string): number | null => {
      const s = raw
        .trim()
        .replace(/[０-９]/g, (d) => String('０１２３４５６７８９'.indexOf(d)))
        .replace(/[^0-9]/g, '');
      if (!s || s.length > 3) return null;
      return Number(s);
    };
    // 要素の「連番ラベルらしさ」: テキストが短く、主内容が数字。
    const numberLabel = (el: Element): number | null => {
      const t = (el.textContent || '').trim();
      if (t.length === 0 || t.length > 6) return null;
      // 数字が主(記号や 1 文字程度の付随のみ許容)
      if (!/^[\s#.\-_（(]*[0-9０-９]{1,3}[.\s)）]*$/.test(t)) return null;
      return toNum(t);
    };
    const out: { selector: string; bbox: { x: number; y: number; w: number; h: number }; context: string }[] = [];
    // 連番ラベルを持つ各「反復ブロック」(カード等)を、その共通の親(=グリッド/群コンテナ)にまとめる。
    // 群コンテナを候補にする理由: この特徴は「反復する番号ラベル」という群の性質で、GT も群コンテナに
    // 付いている(個別の番号要素ではない)。VLM 判定も群全体をクロップした方が「装飾か機能か」を見やすい。
    const groups = new Map<Element, { block: Element; n: number }[]>();
    for (const el of Array.from(document.querySelectorAll('body *'))) {
      const n = numberLabel(el);
      if (n === null) continue;
      const cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden') continue;
      const r = el.getBoundingClientRect();
      if (r.width < 8 || r.height < 8 || r.width > 400 || r.height > 400) continue;
      // 連番ラベルを内包する「反復ブロック」(カード/セクション)の親を辿る: 直近で兄弟が複数ある祖先。
      let block: Element = el;
      for (let p = el.parentElement, hop = 0; p && hop < 4; p = p.parentElement, hop++) {
        block = p;
        if (p.parentElement && p.parentElement.children.length >= 3) break;
      }
      const container = block.parentElement ?? document.body;
      const arr = groups.get(container) ?? [];
      arr.push({ block, n });
      groups.set(container, arr);
    }
    for (const [container, items] of groups) {
      if (items.length < 3) continue; // 反復は 3 件以上
      const nums = items.map((i) => i.n).sort((a, b) => a - b);
      // 昇順の連番(1,2,3… or 0,1,2… 、重複や飛びが少ない)か
      let seq = 0;
      for (let i = 1; i < nums.length; i++) if (nums[i]! - nums[i - 1]! === 1) seq++;
      if (seq < 2) continue; // 少なくとも 3 連
      // 候補 = 群コンテナ(GT と同じ粒度)。context = 近傍見出し(コンテナ内 or 直前の見出し)。
      let ctx = '';
      const head =
        container.querySelector('h1,h2,h3,h4,h5,h6') ??
        (() => {
          for (let p = container.previousElementSibling; p; p = p.previousElementSibling) {
            const h = p.matches?.('h1,h2,h3,h4,h5,h6') ? p : p.querySelector?.('h1,h2,h3,h4,h5,h6');
            if (h) return h;
          }
          return null;
        })();
      if (head) ctx = (head.textContent || '').trim().slice(0, 40);
      const d = describe(container);
      out.push({ selector: d.selector, bbox: d.bbox, context: `各ブロックに連番=${nums.join('/')}${ctx ? ` 見出し=「${ctx}」` : ''}` });
    }
    return out;
  });
}

// ---- 候補列挙: primitive_shape_graphic --------------------------------------

/**
 * 「一定サイズ以上の視覚アセット」を DOM で機械列挙する。対象は 4 種:
 *  1. svg/img/canvas — inline SVG はプリミティブ要素比率(rect/circle/… ÷ 全体)と path 数で事前スコア。
 *     SVG が親コンテナをほぼ占め、親に別の子(オーバーレイ等)がある場合は親を候補にする
 *     (GT/目視の注記はオーバーレイ側に付くことがあり、親なら親子±1 で照合できる)。
 *  2. CSS アート(コンテナ型) — 空の「図形 div」(テキストなし・背景色/角丸/枠線あり)が3個以上集まった
 *     コンテナ。div を寄せて描いたイラストはここで拾う。ネストは最内のコンテナだけ残す。
 *  3. CSS アート(単体型) — 空 div だが ::before/::after 擬似要素で描画しているもの。
 *  4. background-image(url) を持つ要素 — 画像実体は VLM 判定に委ねる(グラデーションのみは対象外)。
 * サイズ上限は「全幅級 or 面積過大」のみ(横長の装飾波形などを誤って落とさない)。
 */
export async function enumeratePrimitiveShapeCandidates(page: Page, minSize = 40): Promise<CropCandidate[]> {
  return page.evaluate((min) => {
    const describe = (window as unknown as { __slopDescribe: (el: Element) => { selector: string; bbox: { x: number; y: number; w: number; h: number } } })
      .__slopDescribe;
    const docW = Math.max(document.documentElement.scrollWidth, document.body.scrollWidth);
    const visible = (el: Element): boolean => {
      const cs = getComputedStyle(el);
      return cs.display !== 'none' && cs.visibility !== 'hidden' && parseFloat(cs.opacity || '1') >= 0.05;
    };
    const sizeOk = (r: DOMRect): boolean => {
      if (r.width < min || r.height < min) return false;
      if (r.width >= docW * 0.98) return false; // 全幅級(背景)は対象外
      if (r.width * r.height > 700_000) return false; // 面積過大(ヒーロー背景級)は対象外
      return true;
    };
    const out: { selector: string; bbox: { x: number; y: number; w: number; h: number }; context: string; prescore?: number }[] = [];
    const taken = new Set<Element>(); // 重複列挙防止(同一要素・親子二重)
    // 既出候補の内部要素は列挙しない(コンテナで代表済み。葉まで出すと同一図像で複数予測=FP になる)
    const insideTaken = (el: Element): boolean => {
      for (let p = el.parentElement; p; p = p.parentElement) if (taken.has(p)) return true;
      return false;
    };
    const push = (el: Element, context: string, prescore?: number): void => {
      if (taken.has(el) || insideTaken(el)) return;
      taken.add(el);
      const d = describe(el);
      out.push({ selector: d.selector, bbox: d.bbox, context, prescore });
    };

    // ---- 1. svg / img / canvas ----
    for (const el of Array.from(document.querySelectorAll('svg, img, canvas'))) {
      if (!visible(el)) continue;
      const r = el.getBoundingClientRect();
      if (!sizeOk(r)) continue;
      const tag = el.tagName.toLowerCase();
      let context = tag;
      let prescore: number | undefined;
      if (tag === 'svg') {
        const prim = el.querySelectorAll('rect, circle, ellipse, line, polygon, polyline').length;
        const paths = el.querySelectorAll('path').length;
        const total = prim + paths;
        if (total === 0) continue; // 空 svg
        // 基本図形が主体 & path が少ないほど「寄せ集め」らしい。
        const ratio = prim / Math.max(1, total);
        prescore = Math.max(0, Math.min(1, ratio * 0.7 + (paths <= 3 ? 0.3 : paths <= 8 ? 0.1 : 0)));
        context = `inline-svg prim=${prim} path=${paths}`;
        // SVG が親をほぼ占め、かつ SVG の 50% 以上を覆う兄弟(オーバーレイ)がいる場合のみ親へ格上げ
        // (注記はオーバーレイ側に付くことがあり、親なら親子±1 で照合できる。小さなタグ/バッジ程度の
        //  兄弟では格上げしない——SVG 内部が注記される通常ケースを 2 ホップに遠ざけてしまうため)。
        const p = el.parentElement;
        if (p && p.children.length >= 2) {
          const pr = p.getBoundingClientRect();
          const overlaid = Array.from(p.children).some((sib) => {
            if (sib === el) return false;
            const sr = sib.getBoundingClientRect();
            const ix = Math.max(0, Math.min(r.right, sr.right) - Math.max(r.left, sr.left));
            const iy = Math.max(0, Math.min(r.bottom, sr.bottom) - Math.max(r.top, sr.top));
            return ix * iy >= r.width * r.height * 0.5;
          });
          if (overlaid && pr.width > 0 && pr.height > 0 && (r.width * r.height) / (pr.width * pr.height) >= 0.85 && sizeOk(pr)) {
            push(p, `${context} (親コンテナ、SVG全面+オーバーレイ)`, prescore);
            continue;
          }
        }
      }
      push(el, context, prescore);
    }

    // ---- 2. CSS アート(コンテナ型): 図形 div が3個以上集まったコンテナ(最内のみ) ----
    const isShapeDiv = (el: Element): boolean => {
      if (el.children.length > 0) return false;
      if ((el.textContent || '').trim().length > 0) return false;
      const r = el.getBoundingClientRect();
      if (r.width < 6 || r.height < 6 || r.width > 400 || r.height > 400) return false;
      const cs = getComputedStyle(el);
      const hasBg = !!cs.backgroundColor && !/rgba?\(0,\s*0,\s*0,\s*0\)|transparent/.test(cs.backgroundColor);
      const hasBgImg = (cs.backgroundImage || 'none') !== 'none';
      const rounded = parseFloat(cs.borderRadius) > 0;
      const bordered = ['top', 'right', 'bottom', 'left'].some((s) => parseFloat(cs.getPropertyValue(`border-${s}-width`)) >= 1);
      return hasBg || hasBgImg || rounded || bordered;
    };
    const artContainers: { el: Element; shapes: number }[] = [];
    for (const el of Array.from(document.querySelectorAll('div, span, figure'))) {
      if (!visible(el)) continue;
      const r = el.getBoundingClientRect();
      if (!sizeOk(r)) continue;
      if ((el.textContent || '').trim().length > 10) continue; // 図像であってテキストブロックではない
      const shapes = Array.from(el.querySelectorAll('div, span')).filter(isShapeDiv).length;
      if (shapes >= 3) artContainers.push({ el, shapes });
    }
    // 最内のみ残す(祖先に同種コンテナがあるものを優先し、外側ラッパは落とす)
    for (const c of artContainers) {
      const hasInner = artContainers.some((o) => o !== c && c.el.contains(o.el));
      if (!hasInner) push(c.el, `css-art shapes=${c.shapes}`, Math.min(1, 0.3 + c.shapes * 0.1));
    }

    // ---- 3. CSS アート(単体型): 空 div を CSS で図形化したもの ----
    //  a) ::before/::after 擬似要素で描画  b) 単色背景+大きな角丸(円/楕円)の単体図形(b331 の皿など)
    //  blur フィルタ持ちは aurora ブロブ(別特徴)なので除外。
    for (const el of Array.from(document.querySelectorAll('div, span'))) {
      if (taken.has(el) || el.children.length > 0) continue;
      if ((el.textContent || '').trim().length > 0) continue;
      if (!visible(el)) continue;
      const r = el.getBoundingClientRect();
      if (!sizeOk(r)) continue;
      const cs = getComputedStyle(el);
      if (/blur\(/.test(cs.filter || '')) continue; // aurora ブロブは別特徴
      const drawn = ['::before', '::after'].filter((ps) => {
        const s = getComputedStyle(el, ps);
        if (!s || s.content === 'none') return false;
        const bg = !/rgba?\(0,\s*0,\s*0,\s*0\)|transparent/.test(s.backgroundColor || '') || (s.backgroundImage || 'none') !== 'none';
        return bg || parseFloat(s.borderTopWidth || '0') >= 1;
      }).length;
      const selfDrawn = (cs.backgroundImage || 'none') !== 'none';
      // 単体図形: 単色背景 + 角丸が短辺の 30% 以上(円/楕円/カプセル)
      const solidBg = !!cs.backgroundColor && !/rgba?\(0,\s*0,\s*0,\s*0\)|transparent/.test(cs.backgroundColor);
      const brRaw = (cs.borderRadius || '0').split(' ')[0] ?? '0';
      const brPx = brRaw.endsWith('%') ? (parseFloat(brRaw) / 100) * Math.min(r.width, r.height) : parseFloat(brRaw) || 0;
      const shapeLike = solidBg && brPx >= Math.min(r.width, r.height) * 0.3;
      if (drawn === 0 && !selfDrawn && !shapeLike) continue;
      push(el, `css-art pseudo=${drawn}${selfDrawn ? ' +bgImg' : ''}${shapeLike ? ' +円形' : ''}`, 0.6);
    }

    // ---- 4. background-image(url) 持ち ----
    for (const el of Array.from(document.querySelectorAll('body *'))) {
      if (taken.has(el)) continue;
      if (!visible(el)) continue;
      const cs = getComputedStyle(el);
      if (!/url\(/.test(cs.backgroundImage || '')) continue; // 画像実体のみ(グラデーション単独は対象外)
      const r = el.getBoundingClientRect();
      if (!sizeOk(r)) continue;
      push(el, 'background-image(url)');
    }
    return out;
  }, minSize);
}

// ---- 候補列挙: unearned_badge ------------------------------------------------

/**
 * ピル/バッジ状の小要素(短いテキスト + 角丸 + 背景色または枠線)を列挙する。
 * ボタン・リンク・フォーム部品は機能要素なので対象外。入れ子・重複は親側で代表させる。
 * 「根拠がない」かどうかの意味判断は VLM(cropJudge)に委ねる。
 */
export async function enumerateUnearnedBadgeCandidates(page: Page): Promise<CropCandidate[]> {
  return page.evaluate(() => {
    const describe = (window as unknown as { __slopDescribe: (el: Element) => { selector: string; bbox: { x: number; y: number; w: number; h: number } } })
      .__slopDescribe;
    const isTransparent = (c: string): boolean => {
      if (!c || c === 'transparent') return true;
      const n = (c.match(/[\d.]+/g) || []).map(Number);
      return n.length >= 4 && n[3]! < 0.05;
    };
    const out: { selector: string; bbox: { x: number; y: number; w: number; h: number }; context: string }[] = [];
    const taken: Element[] = [];
    for (const el of Array.from(document.querySelectorAll('span, div, p, small, em, b, strong, li'))) {
      const text = (el.textContent || '').trim();
      if (text.length < 1 || text.length > 40) continue;
      if (el.children.length > 2) continue; // アイコン程度は許容、複雑な構造はバッジでない
      const cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden') continue;
      const r = el.getBoundingClientRect();
      if (r.width < 24 || r.width > 360 || r.height < 14 || r.height > 56) continue;
      // ピル/バッジの見た目: 角丸が短辺の 25% 以上 + 背景色か可視枠線
      const brRaw = cs.borderTopLeftRadius || '0';
      const brPx = brRaw.endsWith('%') ? (parseFloat(brRaw) / 100) * Math.min(r.width, r.height) : parseFloat(brRaw) || 0;
      if (brPx < Math.min(r.width, r.height) * 0.25) continue;
      const hasBg = !isTransparent(cs.backgroundColor);
      const hasBorder = (parseFloat(cs.borderTopWidth) || 0) >= 1 && !isTransparent(cs.borderTopColor);
      if (!hasBg && !hasBorder) continue;
      // 対話要素(ボタン/リンク/フォーム)は機能要素なので除外
      if (el.closest('button, a, input, select, label')) continue;
      // 入れ子・重複の二重計上を防ぐ(先に取った要素と包含関係にあるものは落とす)
      if (taken.some((t) => t.contains(el) || el.contains(t))) continue;
      taken.push(el);
      const d = describe(el);
      out.push({ selector: d.selector, bbox: d.bbox, context: `バッジ文言=「${text}」` });
    }
    return out.slice(0, 10); // VLM 呼び出し上限
  });
}

// ---- クロップ VLM 判定 -------------------------------------------------------

const QUESTION: Record<string, string> = {
  meaningless_number_marker:
    'この画像は、反復する複数のブロック(カード/項目)から成る群で、各ブロックに連番(01, 02, 03… や 1, 2, 3…)が' +
    '付いています。この連番が順序・件数として構造上の必然がある(実行順が決まった手順のステップ、順位に意味がある' +
    'ランキング、カレンダーの日付など)なら present=false。内容が並列で順序を入れ替えても意味が変わらないなら、' +
    'その番号は装飾なので present=true。迷う場合(並列的な特徴紹介・作品一覧・トピック一覧に付いた番号など)は' +
    'present=true 寄りに判定してください。',
  primitive_shape_graphic:
    'この画像は 1 個の図像(アイコン/イラスト/装飾グラフィック)です。円・矩形・線・楕円・多角形などの' +
    '基本図形を組み合わせて構成された平面的な図なら present=true。抽象図形だけでなく、建物・食べ物・' +
    'グラフ・画面モックなどの【具象物を単純図形の組み合わせで描いた図】も present=true(AI 生成 UI に' +
    '頻出のスタイル)。SVG でも、div や擬似要素を CSS で図形化して重ねたものでも同じ。図像の上にラベルや' +
    '見出しの文字が重なっていても、下の図像が図形構成なら present=true。present=false にするのは、写真・' +
    '実写画像、文字だけの領域、ブランドロゴ、グラデーションや陰影で緻密に描き込まれた絵画調イラストです。',
  unearned_badge:
    'この画像はピル/バッジ状の小さな UI 要素です。表示している文言が、実在の認証・受賞・出典や' +
    '具体的な事実(件数・日付・カテゴリ・状態・バージョンなど)に根ざしているなら present=false。' +
    '「AI搭載」「次世代」「No.1」「プロ品質」「✨新登場」のように、内容に根拠のない装飾的な惹句・' +
    '自称なら present=true。誇張的・宣伝的な語で根拠の提示がないものは present=true 寄りに判定してください。',
};

/**
 * 候補を単体クロップして VLM に yes/no を問い、present=true の候補のみ Finding にする。
 * prescore が閾値未満の候補は VLM を呼ばずに落とす(呼び出し削減)。
 */
export async function cropJudge(
  page: Page,
  featureId: string,
  candidates: CropCandidate[],
  opts: CropJudgeOpts & { prescoreFloor?: number } = {},
): Promise<Finding[]> {
  const question = QUESTION[featureId];
  if (!question || candidates.length === 0) return [];
  const modelId = opts.modelId ?? DEFAULT_MODEL;
  const backend = opts.backend ?? 'auto';
  const apiKey = opts.apiKey ?? process.env.ANTHROPIC_API_KEY;
  const useSdk = backend === 'sdk' || (backend === 'auto' && !!apiKey);
  const floor = opts.prescoreFloor ?? 0;
  const def = getFeatureDef(featureId);
  const out: Finding[] = [];

  for (const c of candidates) {
    if (typeof c.prescore === 'number' && c.prescore < floor) continue; // 事前に非該当を落とす
    // 要素スクリーンショット(自動スクロール)を第一候補にする。page.screenshot({clip}) はビューポート外の
    // 領域を切り取れず例外になる(フォールド下の候補が全部落ちる)ため、clip はフォールバックのみ。
    let png: Buffer | null = null;
    try {
      png = (await page.locator(c.selector).first().screenshot({ timeout: 5_000 })) as Buffer;
    } catch {
      try {
        const clip = { x: Math.max(0, c.bbox.x), y: Math.max(0, c.bbox.y), width: Math.max(1, c.bbox.w), height: Math.max(1, c.bbox.h) };
        png = (await page.screenshot({ fullPage: true, clip })) as Buffer;
      } catch {
        continue;
      }
    }
    const prompt = [
      question,
      c.context ? `補足情報: ${c.context}` : '',
      '',
      'この 1 枚のクロップ画像だけを見て判定し、次の JSON だけを出力してください(前後に説明やコードフェンスは付けない):',
      '{"present":true,"confidence":0.0,"rationale":"..."}',
    ]
      .filter(Boolean)
      .join('\n');
    let v: CropVerdict | null = null;
    try {
      v = useSdk && apiKey ? await judgeCropViaSdk(png, prompt, apiKey, modelId) : (await claudeCliAvailable()) ? await runClaudeCliJson<CropVerdict>(png, prompt, modelId) : null;
    } catch {
      v = null;
    }
    if (!v || !v.present) continue;
    out.push({
      featureId,
      detectorId: 'vlm-crop',
      title: def?.title ?? featureId,
      category: def?.category ?? 'visual',
      method: 'B',
      present: 1,
      specificity: def?.specificity ?? 'ai-specific',
      node: { selector: c.selector, bbox: c.bbox },
      nodes: [{ selector: c.selector, bbox: c.bbox }],
      // レポートカード用の切り出し画像(論文 §4.3: カードには切り出し画像を掲載)
      crop: {
        dataUri: `data:image/png;base64,${png.toString('base64')}`,
        w: Math.max(1, Math.round(c.bbox.w)),
        h: Math.max(1, Math.round(c.bbox.h)),
      },
      evidence: { text: v.rationale || def?.title || featureId },
      uncertainty: {
        modelConfidence: typeof v.confidence === 'number' ? v.confidence : 0.5,
        rationale: v.rationale || '',
        modelId,
        promptVersion: PROMPT_VERSION,
      },
      suppressible: true,
    });
  }
  return out;
}

// ---- 方式B 実行(候補列挙 → クロップ判定) -----------------------------------

/** featureId → 候補列挙ロジック。features.ts で method:'B' の特徴はここに列挙器を持つ。 */
const ENUMERATORS: Record<string, (page: Page) => Promise<CropCandidate[]>> = {
  meaningless_number_marker: enumerateNumberMarkerCandidates,
  primitive_shape_graphic: (page) => enumeratePrimitiveShapeCandidates(page),
  unearned_badge: enumerateUnearnedBadgeCandidates,
};

export interface RunMethodBCropOptions extends CropJudgeOpts {
  /** false を返すと該当特徴をスキップ(config の off / カテゴリ無効)。 */
  enabled?: (featureId: string) => boolean;
}

/**
 * 方式B(論文 §4.2): method:'B' の各特徴について、候補列挙ロジックで DOM から候補要素を収集し、
 * 候補の切り出し画像を VLM に入力して有無と根拠を取得する。列挙器を持たない B 特徴はスキップ。
 * VLM の失敗は候補単位で握りつぶす(実行全体は止めない)。
 */
export async function runMethodBCrop(page: Page, opts: RunMethodBCropOptions = {}): Promise<Finding[]> {
  const out: Finding[] = [];
  for (const f of FEATURES.filter((f) => f.method === 'B')) {
    if (opts.enabled && !opts.enabled(f.id)) continue;
    const enumerate = ENUMERATORS[f.id];
    if (!enumerate) continue;
    let candidates: CropCandidate[] = [];
    try {
      candidates = await enumerate(page);
    } catch {
      candidates = []; // 列挙の失敗は該当特徴のみスキップ
    }
    out.push(...(await cropJudge(page, f.id, candidates, opts)));
  }
  return out;
}

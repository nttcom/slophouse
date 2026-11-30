import { featureColor, getFeatureDef, type Finding } from '@slophouse/core';
import { BROWSER_RULES } from '@slophouse/detectors/browser';
import { attentionLevel } from '@slophouse/scorer';
import type { ContentRequest, ContentResponse, ScanOk } from '../messages';

const summaryEl = document.getElementById('summary')!;
const listEl = document.getElementById('list')!;
const controlsEl = document.getElementById('controls')!;
const scanBtn = document.getElementById('scan') as HTMLButtonElement;
const overlayToggle = document.getElementById('overlay-toggle') as HTMLInputElement;
const clearBtn = document.getElementById('clear') as HTMLButtonElement;

let currentTabId: number | null = null;

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: { className?: string; text?: string } = {},
  children: (HTMLElement | SVGElement | string)[] = [],
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (attrs.className) node.className = attrs.className;
  if (attrs.text !== undefined) node.textContent = attrs.text;
  node.append(...children);
  return node;
}

function renderStatus(text: string): void {
  summaryEl.textContent = '';
  controlsEl.hidden = true;
  listEl.replaceChildren(el('div', { className: 'status', text }));
}

function renderError(text: string): void {
  summaryEl.textContent = '';
  controlsEl.hidden = true;
  listEl.replaceChildren(el('div', { className: 'error', text }));
}

/**
 * 注入失敗時のエラー + 権限付与ボタン。openPanelOnActionClick 経由では activeTab の
 * 付与が安定しないため、optional_host_permissions の <all_urls> をユーザー操作
 * (ボタンクリック)の中で要求するリカバリ経路を用意する。
 */
function renderInjectError(text: string): void {
  summaryEl.textContent = '';
  controlsEl.hidden = true;
  const btn = el('button', { className: 'grant-btn', text: 'すべてのサイトでのアクセスを許可して監査を実行' });
  btn.type = 'button';
  btn.addEventListener('click', () => {
    // permissions.request はユーザー操作の中で(await を挟まず)呼ぶ必要がある
    void chrome.permissions.request({ origins: ['<all_urls>'] }).then((granted) => {
      if (granted) void scan();
      else renderError('権限が許可されませんでした。ツールバーの Slophouse アイコンをクリックしてから「監査レポートを作成」を押す方法でも実行できます。');
    });
  });
  listEl.replaceChildren(el('div', { className: 'error', text }), el('div', { className: 'grant' }, [btn]));
}

async function sendToContent(msg: ContentRequest): Promise<ContentResponse> {
  if (currentTabId === null) return { ok: false, error: 'タブが未選択です。' };
  try {
    return (await chrome.tabs.sendMessage(currentTabId, msg)) as ContentResponse;
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

const instanceCount = (f: Finding): number => (f.nodes && f.nodes.length > 0 ? f.nodes.length : 1);

/** レポート(reporter)と同じ表示順: 検出数の多い指紋が先。 */
function sortByFeature(findings: Finding[]): Finding[] {
  return [...findings].sort((a, b) => instanceCount(b) - instanceCount(a) || a.title.localeCompare(b.title, 'ja'));
}

/**
 * セグメントストリップ: 15ルール=15マスの横帯。検出されたルールはその指紋の識別色、
 * 未検出は薄グレー。円ゲージと違い「スコア」ではなく棚卸し(どのルールが発火したか)を
 * そのまま可視化する。マスをクリックすると該当の監査行へジャンプ。
 */
function summaryStrip(findings: Finding[]): HTMLElement {
  const byFeature = new Map(findings.map((f) => [f.featureId, f]));
  const detected = byFeature.size;
  const instances = findings.reduce((s, f) => s + instanceCount(f), 0);
  const level = attentionLevel(detected, instances);

  const badge = el('div', { className: `level-badge b-${level.grade}`, text: level.label });
  const desc = el('div', { className: 'level-desc', text: level.desc });
  const stats = el('div', { className: `big-num c-${level.grade}` }, [
    el('b', { text: String(detected) }),
    el('span', { text: ` 特徴 ・ ` }),
    el('b', { text: String(instances) }),
    el('span', { text: ` 箇所 (全 ${BROWSER_RULES.length} ルール)` }),
  ]);

  const strip = el('div', { className: 'strip' });
  for (const rule of BROWSER_RULES) {
    const f = byFeature.get(rule.featureId);
    const title = getFeatureDef(rule.featureId)?.title ?? rule.featureId;
    const seg = el('button', { className: f ? 'seg hit' : 'seg' });
    seg.type = 'button';
    if (f) {
      seg.style.background = featureColor(rule.featureId);
      seg.title = `${title}(${instanceCount(f)} 箇所)— クリックで該当行へ`;
      seg.addEventListener('click', () => {
        const row = document.getElementById(`audit-${rule.featureId}`);
        if (!row) return;
        row.classList.add('open');
        row.scrollIntoView({ block: 'center', behavior: 'smooth' });
      });
    } else {
      seg.title = `${title}(検出なし)`;
      seg.disabled = true;
    }
    strip.appendChild(seg);
  }

  return el('div', { className: 'strip-wrap' }, [
    badge,
    desc,
    stats,
    strip,
    el('div', { className: 'strip-legend' }, [
      el('span', {}, [el('i', { className: 'i-hit' }), ' 検出(特徴色)']),
      el('span', {}, [el('i', { className: 'i-none' }), ' 検出なし']),
    ]),
  ]);
}

function auditRow(f: Finding): HTMLElement {
  const color = featureColor(f.featureId);
  const def = getFeatureDef(f.featureId);

  const dot = el('span', { className: 'dot' });
  dot.style.background = color;

  const head = el('button', { className: 'audit-head' }, [
    dot,
    el('span', { className: 'audit-title', text: f.title }),
    el('span', { className: 'count', text: `${instanceCount(f)} 箇所` }),
    el('span', { className: 'chev' }),
  ]);
  head.type = 'button';

  const nodes = el('ol', { className: 'nodes' });
  (f.nodes ?? []).forEach((n, i) => {
    const btn = el('button', { className: 'node-btn' }, [`${i + 1} `, el('code', { text: n.selector })]);
    btn.type = 'button';
    btn.addEventListener('click', () => {
      void sendToContent({ type: 'SLOP_FOCUS', featureId: f.featureId, nodeIndex: i, bbox: n.bbox });
    });
    nodes.appendChild(el('li', {}, [btn]));
  });

  const body = el('div', { className: 'audit-body' }, [
    el('p', { className: 'evidence', text: f.evidence.text }),
    ...(def?.suggestion ? [el('p', { className: 'suggestion', text: def.suggestion })] : []),
    nodes,
  ]);

  const row = el('div', { className: 'audit' }, [head, body]);
  row.id = `audit-${f.featureId}`;
  head.addEventListener('click', () => row.classList.toggle('open'));
  return row;
}

/** Lighthouse の「Passed audits」風: 発火しなかったルールの折りたたみ一覧。 */
function passedSection(findings: Finding[]): HTMLElement | null {
  const detected = new Set(findings.map((f) => f.featureId));
  const passed = BROWSER_RULES.filter((r) => !detected.has(r.featureId));
  if (passed.length === 0) return null;
  const rows = passed.map((r) => {
    const title = getFeatureDef(r.featureId)?.title ?? r.featureId;
    return el('div', { className: 'pass-row' }, [el('span', { className: 'pass-icon' }), el('span', { text: title })]);
  });
  const summary = el('summary', {}, [
    el('span', { text: '検出されなかった slop 特徴' }),
    el('span', { className: 'n', text: `(${passed.length})` }),
  ]);
  const details = el('details', { className: 'passed' }, [summary, ...rows]);
  return details;
}

function renderResult(res: ScanOk): void {
  const { result } = res;
  summaryEl.replaceChildren(
    summaryStrip(result.findings),
    el('div', { className: 'meta', text: res.url }),
    el('div', {
      className: 'meta',
      text: `${new Date(res.scannedAt).toLocaleString('ja-JP')} ・ 方式A(ルール)のみ`,
    }),
  );
  controlsEl.hidden = false;

  listEl.textContent = '';
  if (result.total === 0) {
    listEl.appendChild(el('div', { className: 'empty', text: '既知の slop 特徴は検出されませんでした。' }));
  } else {
    const ordered = sortByFeature(result.findings);
    const instances = ordered.reduce((s, f) => s + instanceCount(f), 0);
    listEl.appendChild(
      el('div', { className: 'section-h' }, [
        el('span', { text: '検出された slop 特徴' }),
        el('span', { className: 'n', text: `(${ordered.length} 特徴 ・ ${instances} 箇所)` }),
      ]),
    );
    for (const f of ordered) listEl.appendChild(auditRow(f));
  }
  const passed = passedSection(result.findings);
  if (passed) listEl.appendChild(passed);
}

async function scan(): Promise<void> {
  scanBtn.disabled = true;
  renderStatus('監査中…');
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab?.id) {
      renderError('アクティブなタブが見つかりません。');
      return;
    }
    currentTabId = tab.id;
    // 注意: activeTab のみの構成では、アイコンクリックで権限が付与されるまで tab.url は
    // undefined になる。URL での事前判定はせず、注入の失敗で判定する。
    try {
      await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['content.js'] });
    } catch (e) {
      const raw = e instanceof Error ? e.message : String(e);
      const url = tab.url ?? '(URL 取得不可 = 権限未付与)';
      const hints = [
        'このページには注入できませんでした。',
        `対象タブ: ${url}`,
        `詳細: ${raw}`,
        '',
        '下のボタンで一度アクセスを許可すれば、以降は「監査レポートを作成」だけで動きます。',
        '(chrome:// やウェブストア等の保護ページは許可しても検査できません。',
        ' ローカルファイル(file://)は chrome://extensions → Slophouse の「詳細」→',
        '「ファイルの URL へのアクセスを許可する」も必要です)',
      ];
      renderInjectError(hints.join('\n'));
      return;
    }
    const res = await sendToContent({ type: 'SLOP_SCAN' });
    if (!res.ok) {
      renderError(`監査に失敗しました: ${res.error}`);
      return;
    }
    overlayToggle.checked = true;
    renderResult(res as ScanOk);
  } finally {
    scanBtn.disabled = false;
  }
}

scanBtn.addEventListener('click', () => void scan());
overlayToggle.addEventListener('change', () => {
  void sendToContent({ type: 'SLOP_OVERLAY', visible: overlayToggle.checked });
});
clearBtn.addEventListener('click', () => {
  void sendToContent({ type: 'SLOP_CLEAR' });
  renderStatus('クリアしました。「監査レポートを作成」で再監査できます。');
});

renderStatus('「監査レポートを作成」を押すと、表示中のページを method-A ルール(14検出器)で監査します。');

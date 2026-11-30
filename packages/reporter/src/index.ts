import { FEATURES, FEATURE_SOURCE_LABELS, featureColor, getFeatureDef, type AnalysisResult, type Finding, type GatherArtifact } from '@slophouse/core';
import { attentionLevel } from '@slophouse/scorer';

export interface ReportInput {
  result: AnalysisResult;
  artifact: GatherArtifact;
}

const esc = (s: string): string =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

const instanceCount = (f: Finding): number => (f.nodes && f.nodes.length > 0 ? f.nodes.length : 1);

/** 指紋ごとにまとめて表示するための表示順。検出数の多い指紋が先。 */
function sortByFeature(findings: Finding[]): Finding[] {
  return [...findings].sort((a, b) => instanceCount(b) - instanceCount(a) || a.title.localeCompare(b.title, 'ja'));
}

function issueCard(f: Finding): string {
  const def = getFeatureDef(f.featureId);
  const color = featureColor(f.featureId);

  const method =
    f.method === 'B'
      ? `<span class="chip chip-b">方式B(VLM)</span>`
      : `<span class="chip chip-a">方式A(ルール)</span>`;

  const crop = f.crop?.dataUri
    ? `<img class="crop" src="${f.crop.dataUri}" alt="該当箇所" />`
    : `<blockquote class="quote">${esc(f.evidence.text)}</blockquote>`;

  const src =
    f.method === 'B'
      ? f.node
        ? '<span class="loc">位置は VLM 推定(下図の破線枠)</span>'
        : '<span class="loc">ソース位置なし(画面全体の判定)</span>'
      : f.node
        ? `<code class="src">${esc(f.node.selector)}${
            f.node.sourceLocation ? ` <span class="loc">@ ${f.node.sourceLocation.line}:${f.node.sourceLocation.column}</span>` : ''
          }</code>${
            f.node.sourceLocation ? `<pre class="snippet">${esc(f.node.sourceLocation.snippet)}</pre>` : ''
          }`
        : '<span class="loc">ソース位置なし(画面全体の判定)</span>';

  const evidence = f.crop?.dataUri ? `<p class="evidence">${esc(f.evidence.text)}</p>` : '';
  // 出典(論文 表1の出典欄): カタログの収集元 OSS。
  const origin = def?.sources?.length
    ? `<p class="origin">出典: ${def.sources.map((s) => esc(FEATURE_SOURCE_LABELS[s])).join(' · ')}</p>`
    : '';
  const suppress = `{ "rules": { "${esc(f.detectorId)}": "off" } }`;

  // 画面上の矩形(id=b-<featureId>-<i>)へのマッピング一覧。並び順は annotatedScreenshot と同一。
  const instances = f.nodes && f.nodes.length > 0 ? f.nodes : f.node ? [f.node] : [];
  const instList =
    instances.length > 0
      ? `<p class="inst-note">画面上の該当箇所(クリックで枠へ移動):</p><ol class="inst-list">${instances
          .map(
            (n, i) =>
              `<li><a href="#b-${esc(f.featureId)}-${i}">${i + 1}</a>${n.selector ? ` <code>${esc(n.selector)}</code>` : ''}${
                n.sourceLocation ? ` <span class="loc">@ ${n.sourceLocation.line}:${n.sourceLocation.column}</span>` : ''
              }</li>`
          )
          .join('')}</ol>`
      : '';

  return `
<details class="issue" id="f-${esc(f.featureId)}">
  <summary class="issue-head">
    <span class="dot" style="background:${color}"></span>
    <h3>${esc(f.title)}</h3>
    <span class="fcount">${instanceCount(f)} 箇所</span>
    ${method}
  </summary>
  <div class="issue-body">
    ${crop}
    <div class="issue-detail">
      ${evidence}
      ${origin}
      <div class="loc-block">${src}</div>
      ${def?.suggestion ? `<p class="suggest"><b>改善案:</b> ${esc(def.suggestion)}</p>` : ''}
      ${instList}
      <details class="suppress"><summary>この指摘を抑制する</summary><pre>${esc(suppress)}</pre></details>
    </div>
  </div>
</details>`;
}

/** 対象スクショ上に、bbox を持つ検出の該当箇所を指紋色の枠線で重ねる。 */
function annotatedScreenshot(artifact: GatherArtifact, findings: Finding[]): string {
  const ss = artifact.screenshots.fullPage;
  if (!ss?.dataUri || !ss.w || !ss.h) return '';
  const W = ss.w;
  const H = ss.h;
  const items = findings.flatMap((f) => {
    const ns = f.nodes && f.nodes.length > 0 ? f.nodes : f.node ? [f.node] : [];
    return ns.map((n) => ({ f, bbox: n.bbox }));
  });
  if (items.length === 0) return '';
  const hasVlm = items.some(({ f }) => f.method === 'B');
  const seq = new Map<string, number>(); // 同一指紋内の通し番号(= issueCard の inst-list と同じ順序)
  const boxes = items
    .map(({ f, bbox }) => {
      const i = seq.get(f.featureId) ?? 0;
      seq.set(f.featureId, i + 1);
      const color = featureColor(f.featureId);
      const vlm = f.method === 'B' ? ' box-vlm' : ''; // VLM 推定の矩形は破線で区別
      const style = `left:${((bbox.x / W) * 100).toFixed(3)}%;top:${((bbox.y / H) * 100).toFixed(3)}%;width:${((bbox.w / W) * 100).toFixed(3)}%;height:${((bbox.h / H) * 100).toFixed(3)}%;border-color:${color}`;
      return `<div class="box${vlm}" id="b-${esc(f.featureId)}-${i}" style="${style}"><a class="box-label" style="background:${color}" href="#f-${esc(f.featureId)}">${esc(f.title)}</a></div>`;
    })
    .join('');
  return `
  <h2 class="section">該当箇所(枠線 · 全 ${items.length} 箇所)</h2>
  ${hasVlm ? '<p class="shot-note">実線=方式A(ルール・DOM由来で正確) / 破線=VLM推定(位置は概算)</p>' : ''}
  <div class="shot"><img src="${ss.dataUri}" alt="対象画面(検出箇所を枠線表示)" /><div class="overlay">${boxes}</div></div>`;
}

/**
 * サマリ(Chrome 拡張のパネルと同じ意匠): 注意レベルのバッジ(種類と量で3段階)、
 * 実数、方式Aルールのセグメントストリップ(検出=特徴色 / 未検出=薄グレー)。
 * ストリップは方式Aルールの棚卸しなので、方式B(VLM)のみの特徴は数に含めて
 * マスには出さない。マスのクリックで該当カードへ移動する(既存のアンカースクリプトが処理)。
 */
function summarySection(findings: Finding[]): string {
  const methodA = FEATURES.filter((f) => f.method === 'A');
  const byFeature = new Map(findings.map((f) => [f.featureId, f]));
  const detected = byFeature.size;
  const instances = findings.reduce((s, f) => s + instanceCount(f), 0);
  const level = attentionLevel(detected, instances);
  const segs = methodA
    .map((def) => {
      const f = byFeature.get(def.id);
      if (!f) return `<span class="seg" title="${esc(def.title)}(検出なし)"></span>`;
      return `<a class="seg hit" href="#f-${esc(def.id)}" title="${esc(def.title)}(${instanceCount(f)} 箇所)" style="background:${featureColor(def.id)}"></a>`;
    })
    .join('');
  const extraB = findings.filter((f) => !methodA.some((d) => d.id === f.featureId)).length;
  return `
  <section class="summary">
    <div class="level-badge b-${level.grade}">${esc(level.label)}</div>
    <div class="level-desc">${esc(level.desc)}</div>
    <div class="big-num c-${level.grade}"><b>${detected}</b><span> 特徴 ・ </span><b>${instances}</b><span> 箇所 (全 ${methodA.length} ルール${extraB > 0 ? ` + VLM 判定 ${extraB} 特徴` : ''})</span></div>
    <div class="strip">${segs}</div>
    <div class="strip-legend"><span><i class="i-hit"></i> 検出(特徴色)</span><span><i class="i-none"></i> 検出なし</span></div>
  </section>`;
}

/** 発火しなかった方式Aルールの折りたたみ一覧(Lighthouse の Passed audits 風)。 */
function passedSection(findings: Finding[]): string {
  const detected = new Set(findings.map((f) => f.featureId));
  const passed = FEATURES.filter((f) => f.method === 'A' && !detected.has(f.id));
  if (passed.length === 0) return '';
  return `
  <details class="passed">
    <summary>検出されなかった slop 特徴 <span class="n">(${passed.length})</span></summary>
    ${passed.map((f) => `<div class="pass-row"><span class="pass-icon"></span><span>${esc(f.title)}</span></div>`).join('')}
  </details>`;
}

/**
 * 画像ロード後にオーバーレイの枠ラベルの重なりを解消する。ラベルは既定で枠の上端に置かれ、
 * 同じ行に並ぶ隣接枠でラベル同士が水平に衝突する。矩形を測って衝突するものを下方向へ
 * 段階的にずらし、空いた位置に落とす(可変個数・可変テキスト長に対応)。自己完結スクリプト。
 */
const LABEL_DECLUTTER_SCRIPT = `<script>
(function () {
  var run = function () {
    var overlaps = function (a, b) { return a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom; };
    var overlays = document.querySelectorAll('.overlay');
    for (var i = 0; i < overlays.length; i++) {
      var labels = Array.prototype.slice.call(overlays[i].querySelectorAll('.box-label'));
      labels.sort(function (x, y) {
        var rx = x.getBoundingClientRect(), ry = y.getBoundingClientRect();
        return (rx.top - ry.top) || (rx.left - ry.left);
      });
      var placed = [];
      for (var j = 0; j < labels.length; j++) {
        var r = labels[j].getBoundingClientRect();
        var step = r.height + 2, shift = 0, guard = 0;
        var box = function (dy) { return { left: r.left, right: r.right, top: r.top + dy, bottom: r.bottom + dy }; };
        while (guard++ < 60 && placed.some(function (p) { return overlaps(p, box(shift)); })) shift += step;
        if (shift) labels[j].style.transform = 'translateY(' + shift + 'px)';
        placed.push(box(shift));
      }
    }
  };
  if (document.readyState === 'complete') run();
  else window.addEventListener('load', run);
  // アンカー遷移(#f-… / #b-…): クリックを捕捉して自前でスクロールする。
  // 矩形(小要素)は画面中央合わせ、カード(details)は上端合わせ。閉じた details は開き、矩形は点滅させる。
  var goTo = function (id, updateHash) {
    var el = document.getElementById(id);
    if (!el) return;
    var d = el.tagName === 'DETAILS' ? el : el.closest('details');
    if (d && !d.open) d.open = true;
    var isBox = el.classList.contains('box');
    el.scrollIntoView({ behavior: 'smooth', block: isBox ? 'center' : 'start' });
    // 点滅はスクロール完了後に開始する(移動中に消費されると到着時に見えないため)。
    // scrollend はスムーズスクロール中に早発することがあるので、要素位置が数フレーム動かなく
    // なるまで rAF で監視してから点滅させる。保険で 2 秒後には必ず開始する。
    var flashed = false;
    var startFlash = function () {
      if (flashed) return;
      flashed = true;
      el.classList.remove('flash');
      void el.offsetWidth; // 連続クリックでもアニメーションを再始動させる
      el.classList.add('flash');
    };
    var lastTop = null;
    var stable = 0;
    var tick = function () {
      if (flashed) return;
      var t = el.getBoundingClientRect().top;
      stable = lastTop !== null && Math.abs(t - lastTop) < 1 ? stable + 1 : 0;
      lastTop = t;
      if (stable >= 3) { startFlash(); return; }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
    setTimeout(startFlash, 2000);
    if (updateHash && history.replaceState) history.replaceState(null, '', '#' + id);
  };
  document.addEventListener('click', function (e) {
    var a = e.target && e.target.closest ? e.target.closest('a[href^="#"]') : null;
    if (!a) return;
    e.preventDefault();
    goTo(a.getAttribute('href').slice(1), true);
  });
  var openTarget = function () { if (location.hash) goTo(location.hash.slice(1), false); };
  window.addEventListener('hashchange', openTarget);
  openTarget();
})();
</script>`;

export function renderReport({ result, artifact }: ReportInput): string {
  const ordered = sortByFeature(result.findings);
  const issues = ordered.map(issueCard).join('');
  const empty = ordered.length === 0 ? '<p class="empty">既知の slop 特徴は検出されませんでした。</p>' : '';
  const totalInstances = ordered.reduce((s, f) => s + instanceCount(f), 0);

  return `<!doctype html>
<html lang="ja">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Slophouse レポート — ${esc(artifact.target.value)}</title>
<style>
  :root { --fg:#22232e; --muted:#8a8a99; --line:#e6e6ef; --bg:#fff; --card:#fff; }
  * { box-sizing: border-box; }
  html { scroll-behavior: smooth; }
  body { margin:0; font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; color:var(--fg); background:var(--bg); line-height:1.6; }
  .wrap { max-width: 960px; margin: 0 auto; padding: 32px 20px 80px; }
  header.top h1 { font-size: 20px; margin: 0 0 4px; }
  header.top .target { color: var(--muted); font-size: 13px; word-break: break-all; }
  .note { background:var(--card); border:1px dashed var(--line); border-radius:12px; padding:12px 16px; margin:0 0 24px; font-size:12.5px; color:#555; }
  h2.section { font-size:14px; letter-spacing:.06em; color:var(--fg); margin:32px 0 12px; }
  .shot { position:relative; margin:0; }
  .shot img { display:block; width:100%; height:auto; border:1px solid var(--line); border-radius:8px; }
  .overlay { position:absolute; inset:0; pointer-events:none; }
  .box { position:absolute; border:2px solid; border-radius:3px; box-shadow:0 0 0 1px rgba(255,255,255,.35); }
  .box.box-vlm { border-style:dashed; } .box.box-vlm .box-label::after { content:' ~'; }
  .shot-note { font-size:12px; color:var(--muted); margin:0 0 8px; }
  .box-label { position:absolute; top:-15px; left:-2px; font-size:10px; font-weight:700; line-height:1.4; padding:0 5px; border-radius:3px 3px 0 0; white-space:nowrap; color:#fff; }
  a.box-label { pointer-events:auto; cursor:pointer; text-decoration:none; }
  @keyframes boxflash { 0%,100% { box-shadow:0 0 0 1px rgba(255,255,255,.35); } 50% { box-shadow:0 0 0 4px #fff, 0 0 0 8px rgba(34,35,46,.35); } }
  .box.flash { animation:boxflash .9s ease-in-out 3; }
  .dot { display:inline-block; width:10px; height:10px; border-radius:3px; flex:none; }
  .issue { background:var(--card); border:1px solid var(--line); border-radius:14px; padding:16px 18px; margin-bottom:14px; scroll-margin-top:16px; }
  .issue-head { display:flex; align-items:center; gap:10px; flex-wrap:wrap; cursor:pointer; list-style:none; }
  .issue-head::-webkit-details-marker { display:none; }
  .issue-head::before { content:''; flex:none; width:7px; height:7px; margin:0 5px 0 3px; border-right:1.5px solid #6b6b76; border-bottom:1.5px solid #6b6b76; transform:rotate(-45deg); }
  details[open] > .issue-head::before { transform:rotate(45deg); }
  .issue-head h3 { font-size:13px; font-weight:400; margin:0; }
  .fcount { font-size:11px; font-weight:400; color:var(--muted); font-variant-numeric:tabular-nums; }
  .chip { font-size:11px; padding:1px 8px; border-radius:6px; }
  .chip-a { background:#e8eef4; color:#3d5568; } .chip-b { background:#e7f0ea; color:#3e6b4f; }
  .issue-body { display:flex; gap:16px; margin-top:12px; align-items:flex-start; }
  .crop { flex:none; width:280px; height:200px; object-fit:scale-down; padding:8px; background:#fafafd; border:1px solid var(--line); border-radius:8px; }
  @media (max-width:640px) { .issue-body { flex-direction:column; } .crop { width:100%; } }
  .quote { margin:0; padding:10px 14px; background:#f2f2f7; border-left:3px solid var(--line); border-radius:6px; font-size:13px; max-width:340px; }
  .issue-detail { flex:1; min-width:0; }
  .evidence { margin:0 0 8px; font-size:14px; }
  .origin { margin:0 0 8px; font-size:12px; color:var(--muted); }
  .loc-block { margin:0 0 8px; }
  .src { display:block; font-size:12px; color:#4b4bd0; word-break:break-all; }
  .loc { color:var(--muted); }
  .snippet { background:#f2f2f7; border-radius:6px; padding:8px 10px; font-size:11px; overflow-x:auto; margin:6px 0; }
  .summary { display:flex; flex-direction:column; align-items:center; gap:6px; padding:16px 0 4px; }
  .level-badge { font-size:13px; font-weight:700; color:#fff; padding:3px 14px; border-radius:999px; }
  .b-pass { background:#0cce6b; } .b-average { background:#ffa400; } .b-fail { background:#ff4e42; }
  .c-pass { color:#0a9d54; } .c-average { color:#e37400; } .c-fail { color:#ff4e42; }
  .level-desc { font-size:12px; color:var(--muted); }
  .big-num { font-variant-numeric:tabular-nums; margin-top:10px; }
  .big-num b { font-size:28px; font-weight:600; }
  .big-num span { font-size:13px; color:var(--muted); }
  .strip { display:flex; gap:4px; padding:4px 0; }
  .seg { display:inline-block; width:20px; height:20px; border-radius:4px; background:#eef0f4; }
  a.seg.hit:hover { outline:2px solid #1a73e8; outline-offset:1px; }
  .strip-legend { display:flex; gap:14px; font-size:11px; color:var(--muted); }
  .strip-legend i { display:inline-block; width:9px; height:9px; border-radius:2px; margin-right:4px; }
  .strip-legend .i-hit { background:linear-gradient(135deg,#a33f3f 50%,#3f7aa3 50%); }
  .strip-legend .i-none { background:#eef0f4; }
  .section-n { color:var(--muted); font-weight:400; }
  .passed { margin-top:28px; border-top:1px solid var(--line); }
  .passed summary { cursor:pointer; padding:12px 0; font-size:13px; font-weight:600; }
  .passed .n { color:var(--muted); font-weight:400; }
  .pass-row { display:flex; gap:10px; align-items:center; padding:7px 0; border-top:1px solid var(--line); font-size:13px; color:var(--muted); }
  .pass-icon { width:10px; height:10px; border-radius:50%; background:#0cce6b; flex:none; }
  .suggest { font-size:13px; margin:0 0 8px; }
  .inst-note { font-size:12px; color:var(--muted); margin:10px 0 4px; }
  .inst-list { margin:0 0 10px; padding:0; list-style:none; display:grid; grid-template-columns:repeat(auto-fill, minmax(280px, 1fr)); gap:3px 16px; font-size:11.5px; }
  .inst-list a { color:#4b4bd0; text-decoration:none; font-weight:700; font-variant-numeric:tabular-nums; }
  .inst-list a:hover { text-decoration:underline; }
  .inst-list code { color:var(--muted); word-break:break-all; }
  .suppress summary { cursor:pointer; font-size:12px; color:var(--muted); }
  .suppress pre { background:#f2f2f7; border-radius:6px; padding:8px 10px; font-size:11px; }
  .empty { color:var(--muted); }
  footer { margin-top:40px; color:var(--muted); font-size:11px; }
</style>
</head>
<body>
<div class="wrap">
  <header class="top">
    <h1>Slophouse</h1>
    <div class="target">${esc(artifact.target.value)}</div>
  </header>

  ${summarySection(ordered)}
${annotatedScreenshot(artifact, ordered)}
  <h2 class="section">検出された slop 特徴${ordered.length > 0 ? ` <span class="section-n">(${ordered.length} 特徴 ・ ${totalInstances} 箇所 ・ 検出数順)</span>` : ''}</h2>
  ${empty}
  ${issues}
  ${passedSection(ordered)}

  <footer>
    engine: ${esc(result.meta.engineVersion)} · viewport ${artifact.viewport.width}×${artifact.viewport.height}
  </footer>
</div>
${LABEL_DECLUTTER_SCRIPT}
</body>
</html>`;
}

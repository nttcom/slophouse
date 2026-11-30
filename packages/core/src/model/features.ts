/**
 * Canonical feature taxonomy — the authoritative list of "slop" fingerprints Slophouse reports.
 * WISS 2026 論文の slop 特徴カタログ(表1、18項目)に準拠。出典は Impeccable(pbakaus/impeccable)、
 * Hallmark(Nutlope/hallmark)、kill-ai-slop(yetone/kill-ai-slop)の 3 OSS。
 *
 * 特徴の検出は method:'A'(決定的ルール)、'B'(VLM 判定)、'none'(カタログ収録のみ・検出対象外)。
 * 方式の割当は論文の表1の方式欄(A / B / –)と一致させる。
 */
export const FEATURE_CATEGORIES = [
  "visual",
  "typography",
  "layout",
  "copy",
] as const;
export type FeatureCategory = (typeof FEATURE_CATEGORIES)[number];

/** slop 特徴カタログの出典 OSS(論文 表1の I・H・K)。 */
export const FEATURE_SOURCES = ["impeccable", "hallmark", "kill-ai-slop"] as const;
export type FeatureSource = (typeof FEATURE_SOURCES)[number];

/** 出典の表示名(レポート記載用)。 */
export const FEATURE_SOURCE_LABELS: Record<FeatureSource, string> = {
  impeccable: "Impeccable",
  hallmark: "Hallmark",
  "kill-ai-slop": "kill-ai-slop",
};

export interface FeatureDef {
  id: string;
  /** Human-readable title shown in the report. */
  title: string;
  /** 自然言語の定義(レポート文言 & method-B の LLM プロンプト土台)。 */
  spec: string;
  category: FeatureCategory;
  /** Detection method: A = deterministic DOM/CSS, B = VLM/LLM-judge, none = 検出対象外(カタログ収録のみ)。 */
  method: "A" | "B" | "none";
  /** AI出力に特異的か、人間製にも広く分布するか(§4.1 メタデータ)。 */
  specificity: "ai-specific" | "also-human";
  /** 出典(論文 表1の出典欄)。 */
  sources: readonly FeatureSource[];
  /** 改善案(視覚系=スタイル修正 / ライティング系=リライト)。 */
  suggestion: string;
}

export const FEATURES: readonly FeatureDef[] = [
  // ---- slop 特徴カタログ(論文 表1の 18 項目) ----
  {
    // #1 青紫系の配色。旧 tailwind_default_indigo は本特徴に集約(青紫が主要色として使われている)。
    id: "ai_color_palette",
    title: "青紫系の色",
    spec: "紫・菫系が主要な色として使われている(青紫 色相240–288°の高彩度グラデや青紫の見出しテキスト。Tailwind 既定の indigo/violet を含む。ピンク/マゼンタは除く)。AI生成UIの最も代表的な配色の見せ札。",
    category: "visual",
    method: "A",
    specificity: "ai-specific",
    sources: ["impeccable", "hallmark", "kill-ai-slop"],
    suggestion:
      "青紫系の定番配色を避け、ブランド由来の意図した配色に置き換える。",
  },
  {
    // #3 グラデーションで塗った見出し(実装は見出しに限らずテキスト全般へ拡張)
    id: "gradient_text",
    title: "グラデーションで塗った見出し",
    spec: "見出しの文字自体をグラデーションで塗る(background-clip: text 等)。",
    category: "typography",
    method: "A",
    specificity: "ai-specific",
    sources: ["impeccable", "hallmark", "kill-ai-slop"],
    suggestion: "文字のグラデ塗りをやめ、単色+ウェイト/サイズで階層を作る。",
  },
  {
    // #10 暗背景上の有彩色の発光影(複数要素への反復を必須にする)
    id: "glowing_colored_shadow",
    title: "暗背景上の有彩色の発光影",
    spec: "暗い背景上の要素に、有彩色のにじむ影で発光表現を付す(複数要素に反復)。",
    category: "visual",
    method: "A",
    specificity: "ai-specific",
    sources: ["impeccable", "hallmark"],
    suggestion:
      "有彩色の発光シャドウを外し、控えめな無彩色の影または影なしにする。",
  },
  {
    // #16 同構造カードの等分グリッド。反復の同一性に一貫した基準を定められず、正解と不正解の
    // 境界を決めることが困難なため検出の対象外(論文 §4.2)。カタログには収録する。
    id: "uniform_card_grid",
    title: "同構造カードの等分グリッド",
    spec: "中身が入れ替え可能な同構造のカードが、等分の3列前後で反復する。",
    category: "layout",
    method: "none",
    specificity: "also-human",
    sources: ["hallmark", "kill-ai-slop"],
    suggestion: "等幅グリッドの定型を崩し、情報量に応じた不均等/段組にする。",
  },
  {
    // #11 見出し上部の角丸アイコンタイル
    id: "icon_tile_above_heading",
    title: "見出し上部の角丸アイコンタイル",
    spec: "角丸正方形のタイルに入れたアイコンを、見出しの直上に置く。",
    category: "layout",
    method: "A",
    specificity: "also-human",
    sources: ["impeccable", "hallmark", "kill-ai-slop"],
    suggestion:
      "角丸タイル入りアイコンの定型をやめ、アイコンなし/文中アイコン等の構成を検討する。",
  },
  {
    // #12 見出しの上のキッカーラベル
    id: "eyebrow_label",
    title: "見出しの上のキッカーラベル",
    spec: "字間を空けた全大文字の小ラベルを、見出しの直上に置く。",
    category: "layout",
    method: "A",
    specificity: "also-human",
    sources: ["impeccable", "hallmark", "kill-ai-slop"],
    suggestion:
      "見出し上のキッカーラベルを削るか、本当に必要な文脈だけに限定する。",
  },
  {
    // #13 各セクションに反復する番号ラベル
    id: "meaningless_number_marker",
    title: "各セクションに反復する番号ラベル",
    spec: "構造上の必然がないまま、セクション見出しごとに連番ラベルを付す。",
    category: "layout",
    method: "B",
    specificity: "also-human",
    sources: ["impeccable", "kill-ai-slop"],
    suggestion: "装飾的な連番マーカーを削除し、内容で節を区別する。",
  },
  {
    // #17 ネストカード
    id: "nested_card",
    title: "ネストカード",
    spec: "枠線や背景を持つカード状コンテナが入れ子になる。",
    category: "layout",
    method: "A",
    specificity: "ai-specific",
    sources: ["impeccable", "hallmark", "kill-ai-slop"],
    suggestion: "意味のないカードの入れ子を解消し、境界を1段にする。",
  },
  {
    // #5 カードの一辺の太いカラー枠線(グリッド反復を条件に)
    id: "card_one_sided_border",
    title: "カードの一辺の太いカラー枠線",
    spec: "カードの一辺だけに太い有彩色のボーダーを持つ(カードグリッドで反復)。",
    category: "visual",
    method: "A",
    specificity: "also-human",
    sources: ["impeccable", "hallmark", "kill-ai-slop"],
    suggestion:
      "カード片側のカラー枠線を外し、必要なら全周の控えめな境界にする。",
  },
  {
    // #6 すりガラス面。backdrop-filter: blur + 半透明背景のスタイル宣言で決定的に判定できる(方式A)。
    id: "purposeless_glassmorphism",
    title: "すりガラス面",
    spec: "半透明のすりガラス面(backdrop-blur)がページ全体で多用されている。",
    category: "visual",
    method: "A",
    specificity: "ai-specific",
    sources: ["hallmark", "kill-ai-slop"],
    suggestion:
      "すりガラス面の多用をやめ、背後に重なる内容がなければ通常の背景色にする。",
  },
  {
    // #18 装飾目的の大径グラデーション背景
    id: "aurora_blob_background",
    title: "大径グラデーション背景",
    spec: "ぼやけた有彩色の大きなグラデーション面が、装飾として背景に置かれる。",
    category: "visual",
    method: "A",
    specificity: "ai-specific",
    sources: ["impeccable", "hallmark", "kill-ai-slop"],
    suggestion:
      "装飾専用の大径グラデーション背景を外し、内容に根ざした背景にする。",
  },
  {
    // #7 アイコン代わりの絵文字
    id: "emoji_as_icon",
    title: "アイコン代わりの絵文字",
    spec: "UI 要素のアイコン位置に絵文字を置く。",
    category: "copy",
    method: "A",
    specificity: "ai-specific",
    sources: ["hallmark", "kill-ai-slop"],
    suggestion:
      "絵文字アイコンを、意味の通る SVG アイコンまたはテキストに置き換える。",
  },
  {
    // #8 基本図形を寄せ集めた図像。SVGの図形寄せ集めもラスターAI画像も含むため VLM 判定(B)。
    id: "primitive_shape_graphic",
    title: "基本図形を寄せ集めた図像",
    spec: "イラストやマスコットが、基本図形の寄せ集めで作られている(細部の破綻したラスター画像も含む)。",
    category: "visual",
    method: "B",
    specificity: "ai-specific",
    sources: ["impeccable", "hallmark", "kill-ai-slop"],
    suggestion:
      "図形寄せ集めのマスコットや破綻したAI画像をやめ、内容に即した図版/写真か省略にする。",
  },
  {
    // #9 意味を持たない装飾バッジ
    id: "unearned_badge",
    title: "意味を持たない装飾バッジ",
    spec: "内容に根拠のない装飾的なバッジ・ピル類が置かれている。",
    category: "visual",
    method: "B",
    specificity: "ai-specific",
    sources: ["hallmark", "kill-ai-slop"],
    suggestion:
      "根拠のない装飾バッジを削除し、実在する認証・実績のみ出典付きで示す。",
  },
  {
    // #2 クリーム/ベージュの背景色
    id: "cream_beige_background",
    title: "クリーム・ベージュ系の背景色",
    spec: "ページ背景が暖色系のクリームまたはベージュである。",
    category: "visual",
    method: "A",
    specificity: "also-human",
    sources: ["impeccable", "kill-ai-slop"],
    suggestion:
      "反射的なクリーム/ベージュ地をやめ、内容に根ざした背景色にする。",
  },
  {
    // #4 見出し中の一語だけのイタリック(新規・決定的ルール)
    id: "heading_italic_word",
    title: "見出し中の一語だけのイタリック",
    spec: "見出しの中で一語だけをイタリックに切り替えて強調する。",
    category: "typography",
    method: "A",
    specificity: "ai-specific",
    sources: ["hallmark", "kill-ai-slop"],
    suggestion:
      "見出し中の一語イタリックをやめ、単色+ウェイト/サイズで強調を作る。",
  },
  {
    // #14 細枠線＋広い落ち影の併用(新規・決定的ルール)
    id: "hairline_border_wide_shadow",
    title: "細枠線＋広い落ち影の併用",
    spec: "ヘアラインの枠線と、広く拡散した影を同一要素に併用する。",
    category: "visual",
    method: "A",
    specificity: "ai-specific",
    sources: ["impeccable", "kill-ai-slop"],
    suggestion:
      "ヘアライン枠線と広い落ち影の併用をやめ、境界か影のどちらか一方に絞る。",
  },
  {
    // #15 青紫グラデーションのヒーロー背景(新規・決定的ルール)
    id: "purple_gradient_hero",
    title: "青紫グラデーションのヒーロー背景",
    spec: "青紫系のグラデーションがヒーロー領域の背景に適用されている。",
    category: "visual",
    method: "A",
    specificity: "ai-specific",
    sources: ["impeccable", "hallmark", "kill-ai-slop"],
    suggestion:
      "青紫グラデのヒーロー背景を外し、ブランド由来の意図した背景に置き換える。",
  },
];

const BY_ID = new Map<string, FeatureDef>(FEATURES.map((f) => [f.id, f]));

export const FEATURE_IDS: readonly string[] = FEATURES.map((f) => f.id);

export function getFeatureDef(id: string): FeatureDef | undefined {
  return BY_ID.get(id);
}

/**
 * 指紋ごとの識別色。カタログ(FEATURE_IDS)の並び順に黄金角で色相を回すため、
 * どのレポート/UI でも同じ指紋は同じ色になる。白ラベル文字が読める明度に固定。
 */
export function featureColor(featureId: string): string {
  const i = FEATURE_IDS.indexOf(featureId);
  const hue = (((i < 0 ? FEATURE_IDS.length : i) * 137.508) % 360).toFixed(1);
  return `hsl(${hue} 45% 38%)`;
}

/** 検出器の featureId がすべて既知の特徴かを検査(不明 id はレジストリ不整合)。 */
export function checkKnownFeatures(featureIds: string[]): {
  unknown: string[];
} {
  return { unknown: featureIds.filter((id) => !BY_ID.has(id)) };
}

/**
 * 制約付きパッチの型と「指紋 → 許可操作」表(§5.2.1)。
 *
 * パッチは指摘箇所だけに構成的に及ぶことを保証するため、次の3操作に限る:
 *   - style-override: 対象ノードに一意属性を付与し、その属性だけを狙う宣言ブロックを追記する
 *     (::before/::after は content:none で相殺)。既存 CSS ルールは書き換えない。
 *   - node-delete:    装飾ノードそのものを削除する(テキスト/内容ノードは触らない)。
 *   - global-token:   :root / body のトークン(配色・背景色)だけを上書きする。
 * ノードは nodePath(<html> からの要素子インデックス列)で一意に指す(セレクタは複数当たりうる)。
 *
 * この Patch オブジェクトがそのまま機械可読な介入ログ(付録用)になる。
 */

/** documentElement からの子インデックス列。eval/pred-export.ts の resolveNodePaths と同一規約。 */
export type NodePath = number[];

/** LLM が選べる3操作。 */
export type OperationKind = 'style-override' | 'node-delete' | 'global-token';

/** SO: 一意属性 + その属性を狙う宣言ブロック(::before/::after も content:none で相殺可)。 */
export interface StyleOverrideOp {
  op: 'style-override';
  featureId: string;
  nodePath: NodePath;
  /** 付与する一意属性名(既定 data-slop-fix)。 */
  attr: string;
  /** 一意属性値(画面内で一意。例 "f3")。 */
  attrValue: string;
  /** [attr="value"] に !important で流し込む宣言(プロパティ→値)。 */
  declarations: Record<string, string>;
  /** true なら ::before/::after を content:none で無効化。 */
  cancelPseudo: boolean;
}

/** DEL: 装飾ノードを除去。削除前 outerHTML を監査用に残す。 */
export interface NodeDeleteOp {
  op: 'node-delete';
  featureId: string;
  nodePath: NodePath;
  /** 削除前の outerHTML(監査・復元用。適用時に採取)。 */
  removedOuterHtml?: string;
}

/** GT: :root / body のトークンのみ上書き(それ以外の CSS ルールは不変)。 */
export interface GlobalTokenOp {
  op: 'global-token';
  featureId: string;
  /** documentElement へインラインで設定するカスタムプロパティ(--brand 等)。 */
  rootVars?: Record<string, string>;
  /** body へインラインで設定する宣言(背景色など)。 */
  bodyDecls?: Record<string, string>;
}

/** 対象外/自動修正不能。検出はされたが patch は無い(ログには残す)。 */
export interface UnsupportedOp {
  op: 'unsupported';
  featureId: string;
  nodePath?: NodePath;
  reason:
    | 'out-of-scope-typography'
    | 'structural-layout'
    | 'unresolved-node'
    | 'llm-no-op'
    | 'author-skip'
    | 'invalid-operation';
  detail?: string;
}

export type PatchOp = StyleOverrideOp | NodeDeleteOp | GlobalTokenOp | UnsupportedOp;

/** 1画面ぶんの制約付きパッチ。これがそのまま機械可読な介入ログ。 */
export interface Patch {
  schemaVersion: 1;
  stimulusId: string;
  provenance: {
    modelId: string;
    promptVersion: string;
  };
  /** SO 用に追記する単一 <style> の id。 */
  styleTagId: string;
  ops: PatchOp[];
}

// ---- 指紋 → 許可操作表 -------------------------------------------------------

/**
 * 指紋種別ごとの決定的な既定修正(手動下書きの prefill に使う)。hint を機械化したもの。
 * declarations の値に含む __DOMINANT_TEXT__ / __DOMINANT_SURFACE__ は buildScaffold が
 * デザイン文脈(本文主要色 / 主要面色)で解決する。
 */
export interface DefaultRemediation {
  operation: OperationKind;
  /** style-override 用。 */
  declarations?: Record<string, string>;
  cancelPseudo?: boolean;
  /** global-token 用。 */
  rootVars?: Record<string, string>;
  bodyDecls?: Record<string, string>;
}

export interface AllowedOpEntry {
  /** 許可される操作集合(空 = 修正しない)。 */
  operations: OperationKind[];
  /** LLM への remediation ヒント。 */
  hint: string;
  /** 手動下書きの prefill に使う既定修正(操作+値)。 */
  default?: DefaultRemediation;
  /** 書体など、論文で明示的に修正対象外。 */
  outOfScope?: boolean;
  /** 構造的レイアウトで3操作では修正不能。検出はするが自動修正しない。 */
  structural?: boolean;
}

/**
 * featureId → 許可操作。プロンプト提示と LLM 出力の検証の両方に使う。
 * ・global-token は画面レベル指紋(配色・背景)のみ。
 * ・uniform_card_grid は構造的で3操作では不可 → 記録のみ(検出も対象外、method:'none')。
 */
export const ALLOWED_OPS: Record<string, AllowedOpEntry> = {
  // 画面レベル(global-token)。中立の :root var 名は画面依存のため buildScaffold が実測から具体化する。
  ai_color_palette: {
    // 既定は大域トークン置換。トークン外(インラインのリテラル色)の指摘ノードに限り
    // style-override の併用を許可する(2026-08-23 専門家承認。大域置換では原理的に届かないため)。
    operations: ['global-token', 'style-override'],
    hint: ':root/body の配色トークンを中立色へ置換する(Tailwind 既定 indigo/violet を含む)。',
    default: { operation: 'global-token', rootVars: {}, bodyDecls: {} },
  },
  cream_beige_background: {
    operations: ['global-token'],
    hint: 'body/:root の背景トークンを暖色クリームから中立の背景色へ置換する。',
    default: { operation: 'global-token', bodyDecls: { background: '#ffffff' } },
  },
  // ノードレベル(style-override)
  gradient_text: {
    operations: ['style-override'],
    hint: 'background-image:none; -webkit-text-fill-color:currentColor; color:<単色> で文字グラデを解除する。',
    default: {
      operation: 'style-override',
      declarations: {
        'background-image': 'none',
        '-webkit-text-fill-color': 'currentColor',
        color: '__DOMINANT_TEXT__',
      },
    },
  },
  glowing_colored_shadow: {
    operations: ['style-override'],
    hint: 'box-shadow:none で有彩色の発光を外す。',
    default: { operation: 'style-override', declarations: { 'box-shadow': 'none' } },
  },
  heading_italic_word: {
    operations: ['style-override'],
    hint: 'font-style:normal で見出し中一語のイタリックを解除する。',
    default: { operation: 'style-override', declarations: { 'font-style': 'normal' } },
  },
  hairline_border_wide_shadow: {
    operations: ['style-override'],
    hint: 'box-shadow:none で広い落ち影を外し、ヘアライン枠線だけ残す。',
    default: { operation: 'style-override', declarations: { 'box-shadow': 'none' } },
  },
  purple_gradient_hero: {
    operations: ['style-override'],
    hint: 'background-image:none にし、必要なら中立の背景色をヒーローに与える。',
    default: { operation: 'style-override', declarations: { 'background-image': 'none' } },
  },
  card_one_sided_border: {
    operations: ['style-override'],
    hint: 'border:none で片側カラー枠線を外す。',
    default: { operation: 'style-override', declarations: { border: 'none' } },
  },
  nested_card: {
    operations: ['style-override'],
    hint: 'border:none; box-shadow:none; background:transparent; border-radius:0 でカード見えを解消する。',
    default: {
      operation: 'style-override',
      declarations: { border: 'none', 'box-shadow': 'none', background: 'transparent', 'border-radius': '0' },
    },
  },
  purposeless_glassmorphism: {
    operations: ['style-override'],
    hint: 'backdrop-filter:none; background:<不透明色> でグラスモーフィズムを外す。',
    default: {
      operation: 'style-override',
      declarations: { 'backdrop-filter': 'none', background: '__DOMINANT_SURFACE__' },
    },
  },
  // ノードレベル(style-override か node-delete のどちらか)。既定は非破壊な style-override 側。
  aurora_blob_background: {
    operations: ['style-override', 'node-delete'],
    hint: 'background-image:none にするか、装飾専用ノードなら削除する。',
    default: { operation: 'style-override', declarations: { 'background-image': 'none' } },
  },
  // ノードレベル(node-delete)
  icon_tile_above_heading: {
    operations: ['node-delete'],
    hint: '着色角丸アイコンタイルのノードを削除する。',
    default: { operation: 'node-delete' },
  },
  eyebrow_label: {
    operations: ['node-delete'],
    hint: '見出し上のキッカーラベルのノードを削除する。',
    default: { operation: 'node-delete' },
  },
  meaningless_number_marker: {
    operations: ['node-delete'],
    hint: '装飾的なゼロ埋め連番マーカーのノードを削除する。',
    default: { operation: 'node-delete' },
  },
  emoji_as_icon: {
    operations: ['node-delete'],
    hint: 'アイコン代わりの絵文字ノードを削除する。',
    default: { operation: 'node-delete' },
  },
  primitive_shape_graphic: {
    operations: ['node-delete'],
    hint: '基本図形寄せ集め/破綻ラスターの装飾ノードを削除する。',
    default: { operation: 'node-delete' },
  },
  unearned_badge: {
    operations: ['node-delete'],
    hint: '由来のない印章・バッジのノードを削除する。',
    default: { operation: 'node-delete' },
  },
  // 修正不能(構造的)
  uniform_card_grid: { operations: [], hint: '構造的レイアウトで3操作では不可。', structural: true },
};

export function allowedOpsFor(featureId: string): OperationKind[] {
  return ALLOWED_OPS[featureId]?.operations ?? [];
}

/** 書体など、そもそも触らない指紋。 */
export function isOutOfScope(featureId: string): boolean {
  return ALLOWED_OPS[featureId]?.outOfScope === true;
}

/** 構造的で3操作では修正不能(検出はするが patch しない)指紋。 */
export function isStructuralUnsupported(featureId: string): boolean {
  return ALLOWED_OPS[featureId]?.structural === true;
}

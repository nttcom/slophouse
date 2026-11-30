import { Command } from "commander";
import path from "node:path";
import { loadConfig } from "./config";
import { analyze, type AnalyzeResult } from "./pipeline";
import { runFix, type FixResult } from "./fix";
import { runScaffold, type ScaffoldResult } from "./scaffold";
import { runApplyPatch, type ApplyPatchResult } from "./apply-patch";

function parseViewport(
  v: string | undefined,
): { width: number; height: number } | undefined {
  if (!v) return undefined;
  const m = /^(\d+)x(\d+)$/.exec(v);
  if (!m)
    throw new Error(
      `--viewport は WxH 形式で指定してください (例: 1280x800): ${v}`,
    );
  return { width: Number(m[1]), height: Number(m[2]) };
}

function printSummary(res: AnalyzeResult, configPath?: string): void {
  const spec = (s: string): string =>
    s === "ai-specific" ? "AI特異" : "人間にも分布";
  const lines: string[] = [];
  lines.push("");
  lines.push("  Slophouse");
  // 箇所数(nodes): 各特徴が画面内で何箇所発火したか。findings から featureId→箇所数を引く。
  const boxesOf = (title: string): number => {
    const f = res.result.findings.find((x) => x.title === title);
    return f ? (f.nodes?.length ?? 1) : 1;
  };
  const boxesTotal = res.result.findings.reduce((s, f) => s + (f.nodes?.length ?? 1), 0);
  lines.push(`  検出: ${res.result.total}種 / ${boxesTotal}箇所`);
  for (const f of res.result.findings)
    lines.push(
      `    • ${f.title} ×${boxesOf(f.title)}  (方式${f.method}・${spec(f.specificity)})`,
    );
  if (res.htmlPath) lines.push(`  レポート: ${res.htmlPath}`);
  if (res.jsonPath) lines.push(`  JSON: ${res.jsonPath}`);
  if (configPath) lines.push(`  config: ${configPath}`);
  lines.push("");
  console.log(lines.join("\n"));
}

const program = new Command();
program
  .name("slophouse")
  .description("slop 指紋の棚卸し Linter (Lighthouse 型)")
  .version("0.0.0");

program
  .command("analyze")
  .argument("<target>", "URL または HTML ファイルのパス")
  .option("-c, --config <path>", "設定ファイル")
  .option("-o, --output <path>", "出力先(拡張子は format に応じて調整)")
  .option("-f, --format <format>", "html | json | both")
  .option("--no-vlm", "方式B(VLM)を無効化")
  .option("--viewport <WxH>", "ビューポート (例 1280x800)")
  .action(async (target: string, opts: Record<string, string | boolean | undefined>) => {
    try {
      const { config, path: configPath } = await loadConfig(opts.config as string | undefined);
      if (opts.vlm === false) config.vlm.enabled = false; // --no-vlm: 方式B(VLM)を無効化
      const format = (opts.format ?? config.output.format) as
        | "html"
        | "json"
        | "both";
      // 未指定なら実行ごとにタイムスタンプ dir へ格納(上書きしない)。
      const ts = new Date().toISOString().slice(0, 19).replace("T", "_").replace(/:/g, "-");
      const output = (opts.output as string | undefined) ?? config.output.path ?? path.join(config.output.dir, ts, "report");
      const viewport = parseViewport(opts.viewport as string | undefined);

      const res = await analyze({
        target,
        config,
        output,
        format,
        viewport,
      });
      printSummary(res, configPath);
      process.exit(0);
    } catch (err) {
      console.error(`\n[slophouse] エラー: ${(err as Error).message}\n`);
      process.exit(2);
    }
  });

function printFixSummary(res: FixResult): void {
  const c = (r: { total: number }): string => `${r.total}件`;
  const opLabel: Record<string, string> = {
    "style-override": "スタイル上書き",
    "node-delete": "ノード削除",
    "global-token": "大域トークン置換",
    unsupported: "対象外/未適用",
  };
  const lines: string[] = [];
  lines.push("");
  lines.push("  Slophouse fix(制約付きパッチ介入)");
  lines.push(`  修正前: ${c(res.before)}`);
  lines.push(`  修正後: ${c(res.after)}  (${res.rounds} ラウンド${res.modelId ? ` / ${res.modelId}` : ""})`);
  const ops = res.patches.flatMap((p) => p.ops);
  const counts = new Map<string, number>();
  for (const op of ops) counts.set(op.op, (counts.get(op.op) ?? 0) + 1);
  for (const op of ops) {
    if (op.op === "unsupported") {
      lines.push(`    − [${op.featureId}] 未適用(${op.reason}${op.detail ? `: ${op.detail}` : ""})`);
    } else {
      lines.push(`    ✎ [${op.featureId}] ${opLabel[op.op] ?? op.op}`);
    }
  }
  const summary = [...counts.entries()].map(([k, n]) => `${opLabel[k] ?? k} ${n}`).join(" / ");
  if (summary) lines.push(`  操作内訳: ${summary}`);
  for (const f of res.after.findings) {
    lines.push(`    ✗ ${f.title} が残存`);
  }
  if (!res.domIdentityOk) lines.push("  ⚠ G1 違反により最終版を棄却(削除以外でテキストが増減/改変)");
  if (res.outPath) lines.push(`  修正後 index.html: ${res.outPath}`);
  else lines.push("  修正後: なし(適用できる編集がありませんでした)");
  lines.push(`  成果物(locator.png・report.html・before/after.png・patch.json): ${res.bundleDir}`);
  lines.push("");
  console.log(lines.join("\n"));
}

program
  .command("fix")
  .description("検出した指紋を LLM で修正し、修正版 HTML を書き出す")
  .argument("<target>", "HTML ファイルのパス(URL は不可)")
  .option("-c, --config <path>", "設定ファイル")
  .option("-o, --output <path>", "出力先(*.html かディレクトリ。既定: slophouse-reports/intervene/<id>/index.html)")
  .option("--in-place", "入力ファイルを直接上書きする")
  .option("--model <id>", "修正に使うモデル(既定: claude-opus-4-8)")
  .option("--max-rounds <n>", "修正→再解析の最大ラウンド数", "2")
  .option("--viewport <WxH>", "ビューポート (例 1280x800)")
  .action(async (target: string, opts: Record<string, string | boolean | undefined>) => {
    try {
      const { config } = await loadConfig(opts.config as string | undefined);
      const maxRounds = Number(opts.maxRounds ?? 2);
      if (!Number.isInteger(maxRounds) || maxRounds < 1) {
        throw new Error(`--max-rounds は1以上の整数で指定してください: ${opts.maxRounds}`);
      }
      const res = await runFix({
        target,
        config,
        output: opts.output as string | undefined,
        inPlace: opts.inPlace === true,
        modelId: opts.model as string | undefined,
        maxRounds,
        viewport: parseViewport(opts.viewport as string | undefined),
      });
      printFixSummary(res);
      process.exit(0);
    } catch (err) {
      console.error(`\n[slophouse] fix エラー: ${(err as Error).message}\n`);
      process.exit(2);
    }
  });

function printScaffoldSummary(res: ScaffoldResult): void {
  const lines: string[] = [];
  lines.push("");
  lines.push("  Slophouse scaffold(手動修正の下書き)");
  lines.push(`  検出: ${res.before.total}件`);
  lines.push(`  下書き: ${res.draftPath}`);
  lines.push(`    → 編集する op: ${res.opCount}件 / 対象外(skip): ${res.skipCount}件`);
  lines.push(`  ロケータ画像(枠番号=findingId): ${res.locatorPath}`);
  lines.push(`  詳細レポート: ${res.reportPath}`);
  lines.push("");
  lines.push(`  編集後: slophouse apply-patch <target> --patch ${res.draftPath}`);
  lines.push("");
  console.log(lines.join("\n"));
}

function printApplyPatchSummary(res: ApplyPatchResult): void {
  const opLabel: Record<string, string> = {
    "style-override": "スタイル上書き",
    "node-delete": "ノード削除",
    "global-token": "大域トークン置換",
    unsupported: "未適用",
  };
  const counts = new Map<string, number>();
  for (const op of res.patch.ops) counts.set(op.op, (counts.get(op.op) ?? 0) + 1);
  const lines: string[] = [];
  lines.push("");
  lines.push("  Slophouse apply-patch(手動パッチ適用)");
  const summary = [...counts.entries()].map(([k, n]) => `${opLabel[k] ?? k} ${n}`).join(" / ");
  lines.push(`  操作内訳: ${summary}`);
  if (res.domIdentityOk) lines.push("  G1(テキスト不変): ok");
  else lines.push(`  ⚠ G1 違反: ${res.domIdentityViolations.join(" | ")}`);
  if (res.skipped.length > 0) {
    for (const s of res.skipped) lines.push(`    − 適用不可(${s.reason}): ${JSON.stringify(s.op).slice(0, 80)}`);
  }
  if (res.reaudit) {
    const r = res.reaudit;
    lines.push(`  再監査: 前 ${r.beforeCount} → 後 ${r.afterCount}件`);
    lines.push(`    対象で残存: ${r.targetedRemaining.length ? r.targetedRemaining.join(", ") : "なし"}`);
    lines.push(`    新規出現: ${r.newFingerprints.length ? r.newFingerprints.join(", ") : "なし"}`);
  }
  lines.push(`  修正後 index.html: ${res.outPath}`);
  lines.push(`  成果物: ${res.outDir}`);
  lines.push("");
  console.log(lines.join("\n"));
}

program
  .command("scaffold")
  .description("手動修正の下書き(patch.draft.mjs)+ ロケータ画像 + レポートを生成する")
  .argument("<target>", "HTML ファイルのパス(URL は不可)")
  .option("-c, --config <path>", "設定ファイル")
  .option("-o, --output <dir>", "出力ディレクトリ(既定: slophouse-reports/intervene/<id>/)")
  .option("--no-vlm", "方式B(VLM)を無効化")
  .option("--viewport <WxH>", "ビューポート (例 1280x800)")
  .action(async (target: string, opts: Record<string, string | boolean | undefined>) => {
    try {
      const { config } = await loadConfig(opts.config as string | undefined);
      if (opts.vlm === false) config.vlm.enabled = false;
      const res = await runScaffold({
        target,
        config,
        output: opts.output as string | undefined,
        viewport: parseViewport(opts.viewport as string | undefined),
      });
      printScaffoldSummary(res);
      process.exit(0);
    } catch (err) {
      console.error(`\n[slophouse] scaffold エラー: ${(err as Error).message}\n`);
      process.exit(2);
    }
  });

program
  .command("apply-patch")
  .description("手動下書き(patch.draft.mjs)を機械適用し、修正後 index.html を書き出す")
  .argument("<target>", "元の HTML ファイルのパス(URL は不可)")
  .requiredOption("--patch <file>", "編集済みの下書き(patch.draft.mjs)")
  .option("-c, --config <path>", "設定ファイル")
  .option("-o, --output <dir>", "出力ディレクトリ(既定: slophouse-reports/intervene/<id>/)")
  .option("--no-vlm", "再監査の方式B(VLM)を無効化")
  .option("--no-reaudit", "適用後の再監査をスキップ(反復を速く)")
  .option("--viewport <WxH>", "ビューポート (例 1280x800)")
  .action(async (target: string, opts: Record<string, string | boolean | undefined>) => {
    try {
      const { config } = await loadConfig(opts.config as string | undefined);
      if (opts.vlm === false) config.vlm.enabled = false;
      const res = await runApplyPatch({
        target,
        patchPath: opts.patch as string,
        config,
        output: opts.output as string | undefined,
        viewport: parseViewport(opts.viewport as string | undefined),
        reaudit: opts.reaudit !== false,
      });
      printApplyPatchSummary(res);
      process.exit(res.domIdentityOk ? 0 : 1);
    } catch (err) {
      console.error(`\n[slophouse] apply-patch エラー: ${(err as Error).message}\n`);
      process.exit(2);
    }
  });

program.parseAsync(process.argv);

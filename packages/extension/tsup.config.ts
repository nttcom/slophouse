import { defineConfig } from 'tsup';

/**
 * MV3 用に3エントリを素の IIFE で出す(content script は ESM 不可)。
 * workspace パッケージ(raw TS export)と zod を含め全て同梱する。
 * playwright / @anthropic-ai/sdk は detectors の "./browser" サブパスからは
 * 到達しないため、バンドルに混入したらそれ自体が import 違反のシグナル。
 */
export default defineConfig({
  entry: {
    background: 'src/background.ts',
    content: 'src/content.ts',
    panel: 'src/panel/main.ts',
  },
  format: ['iife'],
  platform: 'browser',
  target: 'chrome120',
  outDir: 'dist',
  publicDir: 'public',
  outExtension: () => ({ js: '.js' }),
  splitting: false,
  clean: true,
  minify: false,
  sourcemap: true,
  noExternal: [/.*/],
});

import { defineConfig } from '@slophouse/cli/config';

export default defineConfig({
  categories: { visual: true, typography: true, layout: true, copy: true },
  rules: {
    // detectorId -> 'on' | 'off'(未指定は on)
    'ai-color-palette': 'on',
    'emoji-as-icon': 'on',
  },
  // 方式B(VLM 判定)。enabled:true で毎回の analyze で VLM を呼ぶ(コスト発生。単発で切るなら --no-vlm)。
  // backend:'auto' = ANTHROPIC_API_KEY があれば SDK、無ければローカル認証の `claude` CLI を自動選択。
  // 手元で CLI を使う場合はキー不要。コスト重視なら model:'haiku'。
  vlm: { enabled: true, backend: 'auto' },
  output: { format: 'html' },
});

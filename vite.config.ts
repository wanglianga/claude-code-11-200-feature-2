import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// 相对 base：产物可由 nginx 托管在根路径或任意子目录。
// 验收脚本 scripts/brightness-check.mjs 会在 4199 端口自行启动 preview。
export default defineConfig({
  base: './',
  plugins: [react()],
  server: { host: '127.0.0.1', port: 5173 },
  preview: { host: '127.0.0.1', port: 4199 },
});

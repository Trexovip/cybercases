import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';
const r = p => fileURLToPath(new URL(p, import.meta.url));
const shim = n => r(`./src/shims/${n}`);

export default defineConfig({
  base: './',
  plugins: [react()],
  resolve: {
    dedupe: ['react', 'react-dom', 'react-router-dom', 'zod'],
    alias: [
      { find: '@server', replacement: r('../server') },
      { find: '@client', replacement: r('../client') },
      { find: /^node:fs$|^fs$/, replacement: shim('fs.js') },
      { find: /^node:path$|^path$/, replacement: shim('path.js') },
      { find: /^node:url$|^url$/, replacement: shim('url.js') },
      { find: /^node:crypto$|^crypto$/, replacement: shim('crypto.js') },
      { find: /^express$/, replacement: shim('express.js') },
      { find: /^pg$/, replacement: shim('pg.js') },
      { find: /^multer$/, replacement: shim('multer.js') },
      { find: /^jsonwebtoken$/, replacement: shim('jsonwebtoken.js') },
      { find: /^bcryptjs$/, replacement: shim('bcryptjs.js') },
      { find: /^(helmet|cors|cookie-parser|express-rate-limit)$/, replacement: shim('passthrough.js') },
      { find: /^nodemailer$/, replacement: shim('nodemailer.js') },
      { find: /^mailparser$/, replacement: shim('mailparser.js') },
      { find: /^imapflow$/, replacement: shim('imapflow.js') },
      { find: /^exceljs$/, replacement: shim('exceljs.js') },
      { find: /^@anthropic-ai\/sdk$/, replacement: shim('anthropic.js') },
      { find: /^dotenv\/config$/, replacement: shim('empty.js') },
      { find: /.*\/secret\.js$/, replacement: shim('secret.js') }
    ]
  },
  define: { 'process.env': 'globalThis.process.env' },
  optimizeDeps: { exclude: ['@electric-sql/pglite'] },
  build: { target: 'es2022', outDir: 'dist', assetsInlineLimit: 0, chunkSizeWarningLimit: 4000 },
  esbuild: { target: 'es2022' }
});

// Node globals the server code expects, provided in the browser. Imported first.
import { Buffer } from 'buffer';
globalThis.Buffer = Buffer;
globalThis.global = globalThis;
globalThis.setImmediate = globalThis.setImmediate || ((fn, ...a) => setTimeout(() => fn(...a), 0));
globalThis.process = {
  env: { DEMO_MODE: 'true', DEMO_PASSWORD: 'Demo@1234', NODE_ENV: 'development', JWT_SECRET: 'browser-demo', SMTP_HOST: 'console', WHATSAPP_PROVIDER: 'console',
    UPLOAD_DIR: '/uploads', APP_URL: 'https://claude.ai', SESSION_HOURS: '12' },
  argv: ['node', 'demo', '--yes'], platform: 'browser', version: 'v22.0.0', versions: {},
  exit(code) { throw new Error('process.exit(' + code + ')'); },
  on() {}, cwd: () => '/', nextTick: (fn, ...a) => queueMicrotask(() => fn(...a))
};

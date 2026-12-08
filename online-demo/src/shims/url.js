export const fileURLToPath = u => { try { return new URL(u).pathname; } catch { return '/src/index.js'; } };
export default { fileURLToPath };

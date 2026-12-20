import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const engine = (file: string) => fileURLToPath(new URL(`./src/engine/${file}`, import.meta.url));

export default defineConfig({
  resolve: {
    // The next-major engine API, which is not published yet.
    alias: [
      { find: /^@accordproject\/template-engine$/, replacement: engine('index.ts') },
      { find: /^@accordproject\/template-engine\/factories$/, replacement: engine('factories.ts') },
    ],
  },
  test: { globals: true, include: ['test/**/*.test.ts', 'samples/*/test/**/*.test.ts'], testTimeout: 60_000, hookTimeout: 60_000 },
});

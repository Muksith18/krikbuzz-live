import { defineConfig } from 'tsup';

// Bundle the server (and the workspace `shared` package) into one ESM file.
export default defineConfig({
  entry: ['src/index.ts'],
  format: ['esm'],
  platform: 'node',
  target: 'node22',
  outDir: 'dist',
  clean: true,
  sourcemap: true,
  noExternal: ['@krikbuzz/shared'],
  // migrations are read from disk at runtime
  publicDir: false,
});

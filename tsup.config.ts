import { defineConfig } from 'tsup';

export default defineConfig({
  entry: {
    cli: 'src/entrypoints/cli.tsx',
  },
  format: ['esm'],
  target: 'node18',
  platform: 'node',
  sourcemap: true,
  clean: true,
  dts: false,
  splitting: false,
  banner: {
    js: '#!/usr/bin/env node',
  },
  external: ['keytar'],
  esbuildOptions(options) {
    options.jsx = 'automatic';
  },
});

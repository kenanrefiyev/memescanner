import { build } from 'esbuild';

/** Bundles main, preload and backend into single files, so the packaged app needs no node_modules. */
await build({
  entryPoints: {
    main: 'electron/main.ts',
    preload: 'electron/preload.ts',
    backend: 'backend/index.ts',
    'live-check': 'scripts/live-check.ts',
  },
  outdir: 'dist-electron',
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node24',
  external: ['electron'],
  legalComments: 'none',
  logLevel: 'warning',
});

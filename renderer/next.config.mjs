import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));

/** Static export: the finished files are packed into the app and served from inside it, not from a web server. */
export default {
  output: 'export',
  images: { unoptimized: true },
  turbopack: { root },
  devIndicators: false,
};

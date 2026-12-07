// Lets a plain `node` child process run the backend's TypeScript sources as they are (T129.1, the
// race test of the free cards): Node strips the types itself, and this hook sends an import of
// "./x.js" written inside a .ts file to "./x.ts", as the TypeScript compiler does at build time.
// Used with: node [--experimental-strip-types] --import ./tests/fixtures/ts-loader.mjs <script>

import { register } from 'node:module';

const hooks = `
export async function resolve(specifier, context, next) {
  if (specifier.startsWith('.') && specifier.endsWith('.js') && context.parentURL && context.parentURL.endsWith('.ts')) {
    try {
      return await next(specifier.slice(0, -3) + '.ts', context);
    } catch {
      // a real .js file: fall through
    }
  }
  return next(specifier, context);
}`;
register(`data:text/javascript,${encodeURIComponent(hooks)}`);

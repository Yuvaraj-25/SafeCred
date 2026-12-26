/* Test-only module hooks. The backend is TypeScript (the api folder) and imports its own files
   with ".js" names, as Vercel and the TypeScript compiler expect. Node runs the .ts files
   directly (built-in type stripping); this hook just points "./x.js" at "./x.ts" when only the
   .ts file exists. Production never uses this file. */
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export async function resolve(specifier, context, next) {
  if (specifier.startsWith('.') && specifier.endsWith('.js') && context.parentURL && context.parentURL.startsWith('file:')) {
    const asTs = new URL(specifier.slice(0, -3) + '.ts', context.parentURL);
    const asJs = new URL(specifier, context.parentURL);
    if (!existsSync(fileURLToPath(asJs)) && existsSync(fileURLToPath(asTs))) return next(asTs.href, context);
  }
  return next(specifier, context);
}

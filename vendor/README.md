# Vendored files

## supabase-auth-2.119.2.js
- Source: npm package `@supabase/auth-js@2.119.2` (MIT), npm integrity `sha512-zWi7pGT6XIMWG0Ja5Unvsv9ixwgLTq/pnWNzGVwVXlr/onraf3v4VwepCFSlxGrvNyKRmhn7O6e4CHF1TJg73Q==`
- Built with esbuild 0.28.2, unmodified, from this entry file:
  ```js
  import { AuthClient } from '@supabase/auth-js';
  window.FMAuthClient = AuthClient;
  ```
  `npx esbuild entry.mjs --bundle --minify --format=iife --target=es2017 --legal-comments=eof`, then the two-line licence header was prepended.
- SHA-256 of the committed file: `70d4a7ea528c5f07d09dfeb9434818e010c8e2c2828b3ae5cb3f4f00ea97c287`

Check: `sha256sum vendor/supabase-auth-2.119.2.js` must print the hash above. To update, rebuild from the new npm version, rename the file with the new version and update `LIB` in `raven-app.js`.

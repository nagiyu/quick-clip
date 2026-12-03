import { defineConfig, globalIgnores } from 'eslint/config';
import base from '@nagiyu/eslint-config/base';
import next from '@nagiyu/eslint-config-next';
import noRestrictedMui from '@nagiyu/ui/eslint';

const eslintConfig = defineConfig([
  ...base,
  ...next,
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    '.next/**',
    'out/**',
    'build/**',
    'next-env.d.ts',
  ]),
  noRestrictedMui,
]);

export default eslintConfig;

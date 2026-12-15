// Lint for the Core (TypeScript, Node), the interface (TypeScript, React) and the tools (plain Node modules).
// The type-checked rules run on the two TypeScript projects; the tools get the plain recommended set.
import js from '@eslint/js';
import globals from 'globals';
import reactHooks from 'eslint-plugin-react-hooks';
import tseslint from 'typescript-eslint';

// A parameter or a caught error that is deliberately not used starts with an underscore.
const UNUSED = { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrorsIgnorePattern: '^_' };

export default tseslint.config(
  { ignores: ['**/dist/**', 'node_modules/**', 'var/**', 'docs/**', 'ui/vite.config.ts'] },
  js.configs.recommended,
  {
    files: ['core/**/*.ts'],
    extends: [...tseslint.configs.recommendedTypeChecked],
    languageOptions: { parserOptions: { project: './tsconfig.json', tsconfigRootDir: import.meta.dirname }, globals: globals.node },
    rules: {
      '@typescript-eslint/no-unused-vars': ['error', UNUSED],
      // node:test runs and reports a test itself; the promise `test()` returns is for nested tests only.
      '@typescript-eslint/no-floating-promises': ['error', { allowForKnownSafeCalls: [{ from: 'package', package: 'node:test', name: ['test', 'before', 'after', 'beforeEach', 'afterEach'] }] }],
    },
  },
  {
    files: ['ui/src/**/*.{ts,tsx}'],
    extends: [...tseslint.configs.recommendedTypeChecked],
    plugins: { 'react-hooks': reactHooks },
    languageOptions: { parserOptions: { project: './ui/tsconfig.json', tsconfigRootDir: import.meta.dirname }, globals: globals.browser },
    rules: { ...reactHooks.configs.recommended.rules, '@typescript-eslint/no-unused-vars': ['error', UNUSED] },
  },
  {
    rules: {
      // This code removes control characters from what it shows and stores: its patterns name them on purpose.
      'no-control-regex': 'off',
      // Tests and patterns hold a byte-order mark and odd spaces on purpose, to prove they are handled.
      'no-irregular-whitespace': ['error', { skipStrings: true, skipTemplates: true, skipRegExps: true, skipComments: true }],
      // A method of an asynchronous interface is async whether or not this implementation has something to wait for.
      '@typescript-eslint/require-await': 'off',
    },
  },
  {
    files: ['tools/**/*.mjs', 'eslint.config.mjs'],
    languageOptions: { globals: { ...globals.node, ...globals.browser } },
    rules: { 'no-unused-vars': ['error', UNUSED] },
  },
);

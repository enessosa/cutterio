import js from '@eslint/js';
import { defineConfig } from 'eslint/config';
import tseslint from 'typescript-eslint';

export default defineConfig(
  { ignores: ['dist/', 'data/'] },
  { files: ['**/*.{js,ts}'], extends: [js.configs.recommended, tseslint.configs.recommended] },
  { files: ['test/**/*.js'], languageOptions: { globals: { fetch: 'readonly', process: 'readonly', URL: 'readonly' } } },
);

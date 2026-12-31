import js from '@eslint/js';
import prettier from 'eslint-config-prettier';
import { config, configs } from 'typescript-eslint';

export default config(js.configs.recommended, configs.recommended, prettier, {
  rules: {
    '@typescript-eslint/no-unused-vars': [
      'error',
      { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
    ],
    eqeqeq: 'error',
    'object-shorthand': 'error',
    'prefer-const': 'error',
  },
});

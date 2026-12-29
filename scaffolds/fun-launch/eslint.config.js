import config from '@meteora-invent/config-eslint';
import next from '@next/eslint-plugin-next';
import reactHooks from 'eslint-plugin-react-hooks';

export default [
  { ignores: ['.next', 'next-env.d.ts'] },
  ...config,
  reactHooks.configs.flat.recommended,
  next.configs['core-web-vitals'],
  {
    // Token icons come from any host, so next/image cannot optimize them.
    rules: { '@next/next/no-img-element': 'off' },
  },
];

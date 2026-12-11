import nextCoreWebVitals from 'eslint-config-next/core-web-vitals';
import nextTypescript from 'eslint-config-next/typescript';

/** eslint-config-next ships flat configs, so they are spread in directly. */
const config = [
  {
    ignores: [
      '.next/**',
      'node_modules/**',
      'lib/db/migrations/**',
      'next-env.d.ts',
      'data/**',
    ],
  },
  ...nextCoreWebVitals,
  ...nextTypescript,
  {
    files: ['components/**/*.{ts,tsx}', 'app/**/page.tsx'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['@/lib/db', '@/lib/db/*'],
              message:
                'Components and pages must not import lib/db; use lib/domain, lib/queries, or lib/actions.',
            },
          ],
        },
      ],
    },
  },
  {
    settings: {
      react: {
        version: '19.3.0',
      },
    },
  },
];

export default config;

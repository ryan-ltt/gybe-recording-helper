// Strict, type-aware lint rules, tuned against the usual failure modes of
// generated code: `any` escape hatches, unhandled promises, non-null `!`,
// truthiness checks on non-booleans, and long branchy functions.
import js from '@eslint/js';
import tseslint from 'typescript-eslint';

export default tseslint.config(
    { ignores: ['dist', 'node_modules', '**/*.cjs', 'supabase'] },   // supabase/functions is Deno code, deployed separately
    js.configs.recommended,
    ...tseslint.configs.strictTypeChecked,
    ...tseslint.configs.stylisticTypeChecked,
    {
        languageOptions: { parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname } },
        rules: {
            '@typescript-eslint/no-explicit-any': 'error',
            '@typescript-eslint/no-non-null-assertion': 'error',
            '@typescript-eslint/no-floating-promises': 'error',
            '@typescript-eslint/strict-boolean-expressions': ['error', { allowString: true, allowNumber: false, allowNullableObject: true }],
            '@typescript-eslint/switch-exhaustiveness-check': 'error',
            '@typescript-eslint/consistent-type-definitions': ['error', 'type'],
            '@typescript-eslint/restrict-template-expressions': ['error', { allowNumber: true }],
            '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
            eqeqeq: 'error',
            'no-console': ['error', { allow: ['error', 'log'] }],
            complexity: ['error', 12],
            'max-depth': ['error', 3],
            'max-params': ['error', 4],
            'max-lines-per-function': ['error', { max: 60, skipBlankLines: true, skipComments: true }],
            'max-lines': ['error', { max: 400, skipBlankLines: true, skipComments: true }],
        },
    },
    { files: ['eslint.config.js'], ...tseslint.configs.disableTypeChecked },
);

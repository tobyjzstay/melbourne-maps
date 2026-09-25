import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";
import eslintConfigPrettier from "eslint-config-prettier/flat";
import perfectionist from "eslint-plugin-perfectionist";
import { defineConfig, globalIgnores } from "eslint/config";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    // Gitignored build output: `data/` is the ingested GTFS store plus ad-hoc probe scripts, and
    // `generated/` is written by `pnpm generate:derived`. Neither is hand-edited, so a finding in
    // either is a finding about a generator, not about code anyone can fix in place.
    "data/**",
    "generated/**",
  ]),
  {
    files: ["**/*.ts", "**/*.tsx", "**/*.mts"],
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    plugins: { perfectionist },
    rules: {
      // Alphabetical order for the things a component DECLARES — its JSX attributes and the members of a
      // props type. One order means a prop has one place to be, so adding one is never a judgement call and
      // a diff never reshuffles a list to make room. Both fixers carry a member's leading comment along
      // with it, which matters here: most of these types are more comment than code.
      //
      // Plain alphabetical, deliberately: no reservedFirst (`key`/`ref` sort where their names fall) and no
      // callbacksLast. A rule with exceptions is one you have to remember.
      //
      // NOT perfectionist/sort-jsx-props, which does the same job — one rule per kind of node, or the two
      // disagree and the fixers fight. JSX is react's, types are perfectionist's.
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_" },
      ],
      "react/jsx-sort-props": ["error", { ignoreCase: true }],
      "perfectionist/sort-object-types": [
        "error",
        { ignoreCase: true, type: "alphabetical" },
      ],
      "perfectionist/sort-interfaces": [
        "error",
        { ignoreCase: true, type: "alphabetical" },
      ],
      "@typescript-eslint/prefer-nullish-coalescing": [
        "error",
        {
          ignoreBooleanCoercion: true,
          ignoreMixedLogicalExpressions: true,
          ignorePrimitives: { string: true },
        },
      ],
    },
  },
  // Must be LAST: turns off ESLint rules that conflict with Prettier's formatting.
  eslintConfigPrettier,
]);

export default eslintConfig;

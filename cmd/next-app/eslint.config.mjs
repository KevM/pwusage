import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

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
    "scripts/**",
    "*.js",
    ".vitest_cache/**",
    ".vitest_tmp/**"
  ]),
  {
    // Keyboard access. The jsx-a11y plugin is registered by eslint-config-next.
    // Its label rules are left out: they crash with this repo's minimatch override.
    files: ["src/**/*.tsx"],
    rules: {
      "jsx-a11y/click-events-have-key-events": "error",
      "jsx-a11y/no-static-element-interactions": "error",
      "jsx-a11y/no-noninteractive-element-interactions": "error",
      "jsx-a11y/no-noninteractive-tabindex": ["error", { roles: ["tabpanel", "region"] }],
      "jsx-a11y/interactive-supports-focus": "error",
      "jsx-a11y/tabindex-no-positive": "error",
      "jsx-a11y/anchor-is-valid": "error",
      "no-restricted-syntax": ["error", {
        selector: "JSXElement[openingElement.name.name=/^(Link|a)$/] > JSXElement > JSXOpeningElement[name.name='Button']:not(:has(JSXAttribute[name.name='renderAs']))",
        message: "A button inside a link is two tab stops and invalid HTML. Pass renderAs=\"span\" to the Button.",
      }],
    }
  }
]);

export default eslintConfig;

import js from "@eslint/js";
import css from "@eslint/css";
import tseslint from "typescript-eslint";

const HEX = "/#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})(?![\\w-])/i";
const DESIGN_TOKEN_MESSAGE = "Use a design token instead of a hard-coded hex color. See docs/design/DESIGN.md.";
const SCRIPT_FILES = ["**/*.{js,mjs,cjs,ts,tsx,mts,cts}"];
const HEX_IN_SCRIPT = [
  { selector: `Literal[value=${HEX}]`, message: DESIGN_TOKEN_MESSAGE },
  { selector: `TemplateElement[value.raw=${HEX}]`, message: DESIGN_TOKEN_MESSAGE },
];

export default tseslint.config(
  {
    ignores: [".agents/**", "**/dist/**", "**/node_modules/**", "apps/desktop/build/**", "apps/desktop/release/**"],
  },
  {
    files: SCRIPT_FILES,
    ...js.configs.recommended,
  },
  ...tseslint.configs.recommended.map((config) => config.files ? config : { ...config, files: SCRIPT_FILES }),
  {
    files: ["**/*.mjs"],
    languageOptions: {
      globals: {
        console: "readonly",
        process: "readonly",
      },
    },
  },
  {
    files: SCRIPT_FILES,
    rules: {
      "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_" }],
      "@typescript-eslint/no-explicit-any": "warn",
    },
  },
  {
    files: ["apps/web/src/**/*.{ts,tsx}"],
    rules: {
      "no-restricted-syntax": ["error", ...HEX_IN_SCRIPT],
    },
  },
  {
    // Brand artwork: Google sign-in mark keeps its original colors.
    files: ["apps/web/src/components/GoogleLogo.tsx"],
    rules: { "no-restricted-syntax": "off" },
  },
  {
    // Brand artwork: Claude Code and model source marks keep their original colors.
    files: ["apps/web/src/desktop-setup/ModelSourceIcon.tsx"],
    rules: { "no-restricted-syntax": "off" },
  },
  {
    // Brand artwork: ribbon avatar palettes are chosen artwork colors.
    files: ["apps/web/src/lib/ribbon-avatar.ts"],
    rules: { "no-restricted-syntax": "off" },
  },
  {
    // User-picked colors: the ten team color choices.
    files: ["apps/web/src/lib/team-color.ts"],
    rules: { "no-restricted-syntax": "off" },
  },
  {
    files: ["apps/web/src/**/*.css"],
    plugins: { css },
    language: "css/css",
    rules: {
      "no-restricted-syntax": [
        "error",
        { selector: "Hash", message: DESIGN_TOKEN_MESSAGE },
        { selector: `Declaration Raw[value=${HEX}]`, message: DESIGN_TOKEN_MESSAGE },
      ],
    },
  },
  {
    // Brand artwork: the Pi mark keeps its --pi-mark-* colors in this file.
    files: ["apps/web/src/desktop-setup/ModelPicker.css"],
    rules: {
      "no-restricted-syntax": [
        "error",
        { selector: "Hash", message: DESIGN_TOKEN_MESSAGE },
        { selector: `Declaration:not([property=/^--pi-mark-/]) Raw[value=${HEX}]`, message: DESIGN_TOKEN_MESSAGE },
      ],
    },
  },
  {
    // Tests may use literal colors in fixtures.
    files: ["apps/web/src/**/*.test.*"],
    rules: { "no-restricted-syntax": "off" },
  },
);

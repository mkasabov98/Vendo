const js = require("@eslint/js");
const globals = require("globals");
const tseslint = require("typescript-eslint");
const { defineConfig } = require("eslint/config");

module.exports = defineConfig([
    {
        files: ["**/*.js", "**/*.cjs"],
        languageOptions: {
            ecmaVersion: "latest",
            sourceType: "script",
            globals: {
                ...globals.node,
            },
        },
        rules: {},
    },

    {
        files: ["**/*.{js,cjs}"],
        plugins: { js },
        extends: ["js/recommended"],
    },
    ...tseslint.configs.recommended,

    {
        // Use lib/logger: console output has no level, id or sanitizer (ERROR-LOGGING-PLAN.md 3.1).
        files: ["src/**/*.ts"],
        ignores: ["src/seed.ts", "src/seed-guard.ts", "src/scripts/**", "src/**/*.test.ts"],
        rules: { "no-console": "error" },
    },
]);

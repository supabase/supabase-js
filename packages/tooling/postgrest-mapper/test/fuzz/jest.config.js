const base = require('../../jest.config.js')

// The fuzzer runs under Jest only for its TypeScript and module shims (oxc-parser and pg-parser are ESM-only); it is
// matched here and by no other configuration, so the default `jest` run never sees it.
module.exports = {
  ...base,
  rootDir: '../..',
  testMatch: ['<rootDir>/test/fuzz/**/*.fuzz.ts'],
  testTimeout: 86_400_000,
}

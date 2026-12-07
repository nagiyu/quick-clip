import type { Config } from '@jest/types';

const config: Config.InitialOptions = {
  preset: 'ts-jest',
  testEnvironment: 'node',
  roots: ['<rootDir>/tests'],
  testMatch: ['**/*.test.ts'],
  modulePathIgnorePatterns: ['<rootDir>/../package.json'],
  coverageDirectory: 'coverage',
  // ブラウザを動かす撮影の本体は、撮り直しで確かめる。単体テストで確かめるのは、決め事を持つ spec-screenshot.ts だけ
  collectCoverageFrom: ['src/spec-screenshot.ts'],
  coverageThreshold: {
    global: {
      branches: 80,
      functions: 80,
      lines: 80,
      statements: 80,
    },
  },
};

export default config;

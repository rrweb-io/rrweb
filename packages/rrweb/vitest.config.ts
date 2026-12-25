/// <reference types="vitest" />
import { defineProject, mergeConfig } from 'vitest/config';
import configShared from '../../vitest.shared.mts';

export default mergeConfig(
  configShared,
  defineProject({
    test: {
      globals: true,
      // Chrome can take longer than 10s to exit when suites run in parallel.
      hookTimeout: 30_000,
      exclude: ['test/record/monkey-patched.test.ts'],
    },
  }),
);

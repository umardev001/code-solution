import { defineConfig } from 'vitest/config';
import { BaseSequencer, type TestSpecification } from 'vitest/node';

/** Run spec files in name order so zz-coverage runs last and can check every endpoint was hit. */
class NameSequencer extends BaseSequencer {
  async sort(files: TestSpecification[]) {
    return [...files].sort((a, b) => a.moduleId.localeCompare(b.moduleId));
  }
  async shard(files: TestSpecification[]) {
    return files;
  }
}

export default defineConfig({
  test: {
    include: ['specs/**/*.test.ts'],
    globalSetup: ['./lib/global-setup.ts'],
    // one server, shared database: spec files run one after another
    fileParallelism: false,
    sequence: { sequencer: NameSequencer },
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});

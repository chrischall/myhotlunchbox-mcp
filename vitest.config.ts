import { configDefaults, defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // Claude Code puts each agent worktree, a full copy of the repo, under .claude/worktrees/: without this a
    // root `vitest run` runs every copy's tests too.
    exclude: [...configDefaults.exclude, '**/.claude/**'],
    // Forces the token cache off, pins its path into a temp dir, and fails the
    // suite if anything reached the real ~/.myhotlunchbox-mcp — see tests/_setup.ts.
    setupFiles: ['./tests/_setup.ts'],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'html'],
    },
  },
});

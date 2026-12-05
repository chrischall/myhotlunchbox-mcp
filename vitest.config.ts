import { defineFleetConfig } from '@chrischall/mcp-utils/test/vitest';

// Forces the token cache off, pins its path into a temp dir, and fails the
// suite if anything reached the real ~/.myhotlunchbox-mcp — see tests/_setup.ts.
// defineFleetConfig always excludes the `.claude/**` agent worktrees.
export default defineFleetConfig({
  setupFiles: ['./tests/_setup.ts'],
  test: { coverage: { provider: 'v8', reporter: ['text', 'html'] } },
});

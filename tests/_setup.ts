// Suite-wide guard: no test may touch the developer's real token cache.
//
// `createTokenCache` resolves its path from MCP_DATA_DIR/HOME, so any test with
// MYHOTLUNCHBOX_USERNAME + MYHOTLUNCHBOX_PASSWORD set would read and write
// ~/.myhotlunchbox-mcp/token.json — non-hermetic, order-dependent, and able to
// leave a real file behind.
//
// Three guards, and the third is the one that actually holds:
//   1. The cache is OFF by default, so the ordinary suite never constructs one.
//   2. Its path is pinned into a temp dir, so a test that turns the cache ON to
//      exercise it still cannot reach $HOME.
//   3. A tripwire that FAILS the suite if the real home directory was touched
//      (mcp-utils' installHomeLeakGuard: a cache that existed before the suite
//      is the developer's live session, never deleted; one the suite created is
//      removed so the next run fails on its own leak).
//
// The first two work through process.env, which a client handed an INJECTED
// env bypasses, falling back to os.homedir() — so the third asserts the
// outcome rather than the mechanism.
import { join } from 'node:path';
import { installHomeLeakGuard, isolateStateDir } from '@chrischall/mcp-utils/test';

const { realHome } = isolateStateDir({
  prefix: 'mhlb-test-cache-',
  env: {
    MYHOTLUNCHBOX_TOKEN_CACHE: 'false',
    MYHOTLUNCHBOX_TOKEN_FILE: (dir) => join(dir, 'token.json'),
  },
});
installHomeLeakGuard({ home: realHome, stateDirs: ['.myhotlunchbox-mcp'], removeCreated: true });

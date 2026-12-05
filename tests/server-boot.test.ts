import { join } from 'node:path';
import { defineServerBootSuite } from '@chrischall/mcp-utils/test';

// The npm bin boots with node_modules; the .mcpb bundle boots alone in a temp
// dir with NO node_modules. No credentials: the deferred-config-error pattern
// must still let it boot. A floor, not an exact count — index.test.ts owns the
// roster.
defineServerBootSuite({
  root: join(import.meta.dirname, '..'),
  minTools: 34,
  mustInclude: ['mhlb_whoami', 'mhlb_healthcheck'],
  blankEnv: ['MYHOTLUNCHBOX_USERNAME', 'MYHOTLUNCHBOX_PASSWORD'],
});

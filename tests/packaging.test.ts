import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  checkManifestRoster,
  checkPackaging,
  checkReleaseFiles,
  versionSyncTest,
} from '@chrischall/mcp-utils/test';
import { allTools } from './index.test.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = <T>(file: string): T => JSON.parse(readFileSync(join(root, file), 'utf8')) as T;

const pkg = read<{ bin: Record<string, string> }>('package.json');

describe('packaging (mcp-utils checkPackaging)', () => {
  // repository.url (npm provenance rejects a publish without it), files carries
  // dist + skills + mint.yaml, one bin, plugin.json `mcpServers` (never `mcp`)
  // at a real file, .mcp.json launching `npx -y <pkg>` (never dist/), the
  // server.json description within the registry's 100 chars and its identifier,
  // and the mcpb manifest schema.
  it('passes every publish-time invariant', () => {
    expect(checkPackaging({ root })).toEqual([]);
  });

  it('points bin at the tsc entry point, not dist/src', () => {
    expect(pkg.bin['myhotlunchbox-mcp']).toBe('dist/index.js');
  });
});

describe('version sync', () => {
  it('keeps every x-release-please-version marker on package.json#version', () => {
    expect(versionSyncTest({ srcDir: join(root, 'src'), pkgPath: join(root, 'package.json') })).toEqual([]);
  });

  it('registers every version-bearing file with release-please, each on the package version', () => {
    expect(checkReleaseFiles({ root, versionFiles: ['src/version.ts'] })).toEqual([]);
  });
});

describe('manifest tool roster', () => {
  it('names exactly the registered tools, each with a description', async () => {
    expect(checkManifestRoster({ root, registered: await allTools() })).toEqual([]);
  });
});

describe('.mcpb manifest', () => {
  const manifest = read<{
    server: { mcp_config: { env: Record<string, string> } };
    user_config: Record<string, { type: string; required?: boolean; default?: unknown }>;
  }>('manifest.json');

  // Without a field for it, a Claude Desktop install could never choose where
  // the print tools write their PDFs.
  it('exposes the report output directory as an optional user setting', () => {
    const entry = Object.entries(manifest.server.mcp_config.env).find(([k]) => k === 'MYHOTLUNCHBOX_OUTPUT_DIR');
    expect(entry).toBeDefined();
    const key = /\$\{user_config\.(\w+)\}/.exec(entry![1])?.[1];
    expect(key && manifest.user_config[key]).toMatchObject({ type: 'directory', required: false });
  });

  // src/token-cache.ts reads it (parseBoolEnv, default true); without an
  // entry a .mcpb install could never turn the on-disk cache off.
  it('exposes the token-cache switch as an optional boolean defaulting on', () => {
    const entry = Object.entries(manifest.server.mcp_config.env).find(([k]) => k === 'MYHOTLUNCHBOX_TOKEN_CACHE');
    expect(entry).toBeDefined();
    const key = /\$\{user_config\.(\w+)\}/.exec(entry![1])?.[1];
    expect(key && manifest.user_config[key]).toMatchObject({ type: 'boolean', required: false, default: true });
  });
});

import {
  createFileStatePersistence,
  isBearerTokens,
  resolveStateFile,
  type BearerTokens,
  type SyncStatePersistence,
  credentialBinding,
  reportCacheWriteFailure as sharedReportCacheWriteFailure,
} from '@chrischall/mcp-utils/session';
import { parseBoolEnv } from '@chrischall/mcp-utils';
import { loadConfig } from './config.js';

/** Where the OAuth token pair is cached between runs. */
export function tokenCachePath(env: NodeJS.ProcessEnv = process.env): string {
  return resolveStateFile({
    env,
    envVar: 'MYHOTLUNCHBOX_TOKEN_FILE',
    subdir: '.myhotlunchbox-mcp',
    fileName: 'token.json',
  });
}

/**
 * The token cache, or `null` when it is off or there are no credentials to
 * bind a record to.
 *
 * A restart currently spends a full password grant for a token that is usually
 * still valid — and, when it is not, a refresh would have done. Caching turns
 * the first case into nothing and the second into one refresh, which matters on
 * a host where a child idles out after ten minutes and every start is cold.
 *
 * The record is bound to the credentials and origin that minted it, so changing
 * any of them discards it rather than leaving a token from the old password in play. Only a
 * salted digest is written; neither value reaches the file.
 */
export function createTokenCache(
  env: NodeJS.ProcessEnv = process.env,
): SyncStatePersistence<BearerTokens> | null {
  if (!parseBoolEnv('MYHOTLUNCHBOX_TOKEN_CACHE', { env, default: true })) return null;
  const { username, password, baseUrl } = loadConfig(env);
  // NUL-joined (login case-folded, password verbatim), so a space in the
  // password cannot shift the boundary between halves. The origin is bound
  // too: a token pair minted against one base URL must never be replayed as a
  // Bearer to another (a capture proxy, a typo). Null — no cache — when either
  // credential is missing.
  const boundTo = credentialBinding('password', username, password, baseUrl);
  if (boundTo === null) return null;

  return createFileStatePersistence<BearerTokens>({
    filePath: tokenCachePath(env),
    boundTo,
    // Only a token pair is ever stored — never the username or password.
    validate: (raw) => (isBearerTokens(raw) ? raw : null),
  });
}

/**
 * Report a cache write that failed (mcp-utils' shared stderr reporter). Not
 * fatal: the tokens are re-mintable from the credentials in the environment,
 * so a lost write costs the next start a login rather than access.
 */
export const reportCacheWriteFailure = sharedReportCacheWriteFailure('myhotlunchbox-mcp', {
  what: 'the OAuth tokens',
  consequence: 'log in again',
});

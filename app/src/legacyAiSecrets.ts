import { deleteSecret } from 'tacendum-crypto';
import { session } from './session';

/** Names builds up to 34 used for the writing assistant's two provider keys
 * and its preference. Nothing writes them any more; they are only deleted. */
export const LEGACY_AI_SECRET_NAMES = [
  'aiWriting.openai',
  'aiWriting.anthropic',
  'aiWriting.external',
] as const;

/**
 * Delete the three stored values by name. Runs on every launch before the
 * lock verdict, and after a confirmed account deletion.
 *
 * Never throws: each delete is attempted even after another one fails, and
 * every name not deleted is reported in `failed` so the caller can ignore it
 * and let the next launch try again. Deleting a name that was never stored
 * succeeds on both platforms.
 *
 * A duress session never touches the real secure storage: no native call is
 * made unless the session is real, and a session that turns to duress while
 * a delete is in flight begins no further one.
 */
export async function purgeLegacyAiSecrets(): Promise<{ failed: string[] }> {
  const failed: string[] = [];
  for (const name of LEGACY_AI_SECRET_NAMES) {
    if (session.mode !== 'real') {
      failed.push(name);
      continue;
    }
    try {
      await deleteSecret(name);
    } catch {
      failed.push(name);
    }
  }
  return { failed };
}

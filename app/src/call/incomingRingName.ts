import { readSharedState } from 'tacendum-crypto';
import { SELF_ID_FILE } from '../nse';
import { shortId } from '../person';
import { withSenderPreviewPermission } from '../previews';
import { session } from '../session';

/** An incoming system ring names the caller only under the message preview policy. */
export async function withIncomingRingName(
  peerId: string,
  lookup: (peerId: string) => Promise<string>,
  submit: (name: string) => Promise<void> | undefined,
  updateOnly = false,
): Promise<void> {
  if (session.mode !== 'real') return;
  const epoch = session.epoch;
  const stored = await lookup(peerId).catch(() => '');
  const name = stored === shortId(peerId) ? '' : stored;
  if (session.epoch !== epoch || (updateOnly && !name)) return;
  if (!name) {
    await submit('');
    return;
  }

  const selfId = await readSharedState(SELF_ID_FILE).catch(() => null);
  let submitted: Promise<void> | undefined;
  await withSenderPreviewPermission(async allowed => {
    if (session.epoch !== epoch) return;
    submitted = submit(allowed && selfId ? name : '');
    // Issue the call under the policy, but let a slow system report finish
    // outside the lease queue so it cannot hold up a later lock.
    void submitted?.catch(() => undefined);
  });
  await submitted;
}

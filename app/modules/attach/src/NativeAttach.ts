import type { TurboModule } from 'react-native';
import { TurboModuleRegistry } from 'react-native';

/**
 * TurboModule spec for attachments beyond photos (codegen input).
 *
 * Three jobs JS cannot do, and the properties that make them safe:
 *
 *  - `pickDocument` enforces the size cap NATIVELY, before the bytes exist in
 *    JS at all: a 2 GB video picked by accident is refused by a stat() call,
 *    never materialised as a base64 string that would take the runtime down.
 *  - `currentLocation` is a ONE-SHOT read. No monitoring, no significant-
 *    change subscription, nothing that outlives the promise — the app never
 *    holds a standing claim on where the person is.
 *  - `previewFile` writes the decrypted bytes to a private temp file only for
 *    the lifetime of the QuickLook presentation, and deletes it on dismiss.
 *
 * Nothing in this module touches the network.
 */

export interface PickedDocument {
  /** Display filename, as the provider names it. */
  name: string;
  /** Byte size on disk (what was actually read). */
  size: number;
  /** Preferred MIME type, or application/octet-stream when unknown. */
  mime: string;
  /** The file's bytes, base64. Present only when size <= the cap passed in. */
  dataB64: string;
}

export interface PickedLocation {
  lat: number;
  lng: number;
  /** Horizontal accuracy in metres, as CoreLocation reports it. */
  acc: number;
}

export interface Spec extends TurboModule {
  /**
   * Resolves null on cancellation, including loss of the host scene on
   * iOS. Both platforms reject 'too_large' above maxBytes, 'read_failed'
   * when the file cannot be read, 'busy' during another pick or preview,
   * and 'no_ui' without a host. On iOS, 'present_failed' means the
   * picker did not appear, with a watchdog after 5 seconds.
   * Android rejects 'present_failed' if the activity launch fails and
   * 'cancelled' if the runtime goes away.
   */
  pickDocument(maxBytes: number): Promise<PickedDocument | null>;

  /**
   * One position, once, with When-In-Use authorisation requested on demand.
   * Rejects 'denied' when authorisation is refused and 'timeout' after
   * `timeoutMs` without a fix.
   */
  currentLocation(timeoutMs: number): Promise<PickedLocation>;

  /**
   * Present the bytes under name from a private temporary file. Both
   * platforms reject 'busy' during another pick or preview, 'no_ui'
   * without a host, 'bad_data' for invalid base64, and 'write_failed'
   * if the file cannot be written. On iOS 'present_failed' means the
   * preview did not appear, with a watchdog after 5 seconds. 'revoked'
   * means an in-flight preview was dismissed or its host scene disconnected.
   * Android rejects 'present_failed' if the activity launch fails and
   * 'cancelled' if presentation is revoked or the runtime goes away.
   */
  previewFile(dataB64: string, name: string): Promise<void>;

  /**
   * Dismiss the owned preview and remove its file. On iOS this waits for
   * the earlier picker-copy sweep and gives UIKit up to 3 seconds to
   * confirm dismissal before removing the file anyway. It rejects
   * 'dismiss_unconfirmed' if a preview is still on screen (the next call
   * retries it), 'remove_failed' if its file remains, or 'sweep_failed'
   * if the picker-copy sweep fails. Android waits behind any preview
   * write and rejects 'dismiss_failed' if an ended preview's file remains,
   * or 'cancelled' if its worker has shut down.
   */
  dismissPreview(): Promise<void>;

  /**
   * Release a local picker copy. The name and location, not a creation
   * record, establish ownership. Provider data is never removed.
   * On iOS it rejects 'release_failed' only when an owned picker copy
   * could not be removed. On Android, a release also removes every other
   * photo-picker copy directly in the app cache, including the full-size copy
   * the picker never reports. Call it only after a pick has ended, and
   * before the next one starts. Android rejects 'release_failed' when
   * an owned copy could not be removed or the cache could not be listed,
   * and 'cancelled' if its worker has shut down.
   */
  releasePickedPhoto(uri: string): Promise<void>;
}

export default TurboModuleRegistry.getEnforcing<Spec>('Attach');

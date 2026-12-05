/**
 * The three parity vector files publish only what a reader needs to trust
 * them: which side produced the vectors, how, and against which library
 * version. Facts about one particular mint (when it ran, on which simulator,
 * at which commit, from which build archive) are not part of the files, and a
 * regenerated file that brings one of them back fails here.
 *
 * For each file: `provenance` has exactly the listed keys, and neither `note`
 * nor any `provenance` value contains an ISO date, a simulator identifier
 * (8-4-4-4-12 hex groups) or a commit-like token (7 to 40 lowercase hex
 * characters with at least one digit and one letter).
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const PROVENANCE_KEYS: Record<string, string[]> = {
  'blobvectors.json': ['appSide', 'generator', 'libSignalClientPod'],
  'pinvectors.json': ['generator', 'iosSide', 'libSignalClientPod'],
  'linkvectors-swift.json': ['device', 'iosSide', 'libSignalClientPod'],
};

const ISO_DATE = /\d{4}-\d{2}-\d{2}/;
const SIMULATOR_ID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

/** Every run of letters and digits that is 7 to 40 lowercase hex characters
 * with at least one digit and one letter: the shape of a full or shortened
 * commit id. */
function commitLikeTokens(text: string): string[] {
  return (text.match(/[0-9A-Za-z]+/g) ?? []).filter(
    (token) => /^[0-9a-f]{7,40}$/.test(token) && /[0-9]/.test(token) && /[a-f]/.test(token),
  );
}

interface VectorFile {
  note: unknown;
  provenance: Record<string, unknown>;
}

function load(name: string): VectorFile {
  return JSON.parse(
    readFileSync(fileURLToPath(new URL(`../${name}`, import.meta.url)), 'utf8'),
  ) as VectorFile;
}

describe('the parity vector files carry no facts about a single mint', () => {
  for (const [name, keys] of Object.entries(PROVENANCE_KEYS)) {
    describe(name, () => {
      it('provenance has exactly the published keys', () => {
        const file = load(name);
        expect(Object.keys(file.provenance).sort()).toEqual([...keys].sort());
      });

      it('the note and every provenance value name no date, simulator identifier or commit', () => {
        const file = load(name);
        expect(typeof file.note).toBe('string');
        const texts: [string, string][] = [
          ['note', String(file.note)],
          ...Object.entries(file.provenance).map(([key, value]): [string, string] => [
            `provenance.${key}`,
            String(value),
          ]),
        ];
        for (const [where, text] of texts) {
          expect(text, `${name} ${where}`).not.toMatch(ISO_DATE);
          expect(text, `${name} ${where}`).not.toMatch(SIMULATOR_ID);
          expect(commitLikeTokens(text), `${name} ${where}`).toEqual([]);
        }
      });
    });
  }
});

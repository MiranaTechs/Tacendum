import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';

/**
 * `state` and `locks` are the directories every account in a home shares
 * (`<home>/state/<name>`, `<home>/locks`). An account under either name — in
 * any case, since a case-insensitive filesystem makes `State` and `state` one
 * directory — would keep its keys inside a directory other accounts use, and
 * removing "its" directory would remove theirs. New accounts cannot take
 * them; an account that already exists under one keeps working.
 */

process.env.TACENDUM_HOME = mkdtempSync(join(tmpdir(), 'tacendum-reserved-'));
const { clientDir, stateDir } = await import('../src/config.js');

let home: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'tacendum-reserved-'));
  process.env.TACENDUM_HOME = home;
});

describe('the shared directory names', () => {
  for (const name of ['state', 'locks', 'State', 'LOCKS', 'sTaTe']) {
    it(`"${name}" cannot be a new account`, () => {
      expect(() => clientDir(name)).toThrow(/reserved/);
      expect(() => stateDir(name)).toThrow(/reserved/);
    });
  }

  it('the refusal never repeats the name it refused', () => {
    let message = '';
    try {
      clientDir('sTaTe');
    } catch (err) {
      message = (err as Error).message;
    }
    expect(message).toContain('reserved');
    expect(message).not.toContain('sTaTe');
  });

  it('an account that already exists under one of them keeps working', () => {
    mkdirSync(join(home, 'State'), { recursive: true });
    writeFileSync(join(home, 'State', 'profile.json'), '{}');
    expect(clientDir('State')).toBe(join(home, 'State'));
  });

  it('names that only contain them are ordinary names', () => {
    expect(clientDir('state-machine')).toBe(join(home, 'state-machine'));
    expect(clientDir('mylocks')).toBe(join(home, 'mylocks'));
  });
});

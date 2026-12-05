import { describe, expect, it } from 'vitest';
import { maySpool, renderBody } from '../src/render.js';

/**
 * What a received file leaves behind. The line a person sees for it is output
 * only: the message log keeps no row for it, so nothing about the file — not
 * even that line — is on disk unless `--save-dir` saved the file itself. The
 * README and `tacendum --help` both say so.
 */

/** A file message as `send --attach` composes it (send.ts); the values are
 * synthetic. */
const FILE_BODY = JSON.stringify({
  tcm: 'file',
  att: '01ARZ3NDEKTSV4RRFFQ69G5FAV',
  key: `${'A'.repeat(43)}=`,
  name: 'report.pdf',
  size: 3,
  mime: 'application/octet-stream',
});

describe('a received file', () => {
  it('is shown as its name and size, never its attachment id or key', () => {
    const rendered = renderBody(FILE_BODY);
    expect(rendered).toEqual({ tcm: 'file', carrier: false, text: '[file report.pdf (3 bytes)]' });
    expect(rendered.text).not.toContain('01ARZ3NDEKTSV4RRFFQ69G5FAV');
  });

  it('leaves no row in the message log: the line is output only', () => {
    expect(maySpool(renderBody(FILE_BODY))).toBe(false);
  });

  it('while a plain message is kept, as decrypted text', () => {
    const rendered = renderBody('the build is green');
    expect(rendered.text).toBe('the build is green');
    expect(maySpool(rendered)).toBe(true);
  });
});

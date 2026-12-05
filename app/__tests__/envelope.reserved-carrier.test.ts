/**
 * THE RESERVED-CARRIER RULE, against the shared vectors.
 *
 * Reserved `x.` controls stay out of message storage and previews across
 * supported paths and encodings. The vectors cover JSON whitespace after
 * the discriminator's colon, a truncated kind, and controls inside room or
 * device wrappers. Text with an upper-case `TCM` or `X.` stays text.
 *
 * The vectors live in fixtures/reserved-carrier-vectors.json, shared with the
 * notification code on both platforms, which carries the same rule.
 */

import {
  RESERVED_CARRIER_MAX_WRAPPERS,
  declaresReservedCarrier,
  displayText,
  isCarrierEnvelope,
  isReservedCarrierBody,
  previewFor,
  readDeclaredKind,
} from '../src/envelope';

interface Vector {
  name: string;
  body: string;
  reserved: boolean;
  kind: string | null;
}
const fixture = require('./fixtures/reserved-carrier-vectors.json') as {
  maxWrappers: number;
  vectors: Vector[];
};
const cases = fixture.vectors.map(v => [v.name, v] as const);

describe('the shared vectors', () => {
  it('state the nesting bound this build uses', () => {
    expect(fixture.maxWrappers).toBe(RESERVED_CARRIER_MAX_WRAPPERS);
  });

  it('cover every shape the rule distinguishes', () => {
    const names = fixture.vectors.map(v => v.name);
    expect(new Set(names).size).toBe(names.length);
    const reserved = fixture.vectors.filter(v => v.reserved);
    // Spaced, cut short, wrapped and nested carriers, and ordinary upper-case
    // text, each at least once.
    expect(reserved.some(v => /^\{"tcm":[ \t\r\n]+"x\./.test(v.body))).toBe(true);
    expect(reserved.some(v => v.kind !== null && !v.body.includes(`"${v.kind}"`))).toBe(true);
    expect(reserved.filter(v => v.kind === 'grp.msg' || v.kind === 'dev.msg').length).toBeGreaterThanOrEqual(5);
    expect(
      fixture.vectors.some(v => !v.reserved && v.body.startsWith('{"TCM":')),
    ).toBe(true);
  });

  it.each(cases)('%s: the declared kind', (_name, v) => {
    expect(readDeclaredKind(v.body)?.kind ?? null).toBe(v.kind);
  });

  it.each(cases)('%s: the rule', (_name, v) => {
    expect(isReservedCarrierBody(v.body)).toBe(v.reserved);
  });
});

describe('the body’s own kind, without looking into a wrapper', () => {
  it.each(cases)('%s', (_name, v) => {
    expect(declaresReservedCarrier(v.body)).toBe(
      v.kind !== null && v.kind.startsWith('x.'),
    );
  });
});

describe('what a reserved carrier reads as', () => {
  it.each(cases.filter(([, v]) => v.reserved))(
    '%s: no words, no preview, and a carrier',
    (_name, v) => {
      expect(displayText(v.body)).toBe('');
      expect(previewFor(v.body)).toBe('');
      expect(isCarrierEnvelope(v.body)).toBe(true);
    },
  );

  it('ordinary text that only looks like a control keeps its words', () => {
    for (const body of [
      '{"TCM":"x.approval","id":"01REQ000000000000000000000"}',
      'it said {"tcm":"x.approval"} and stopped',
      ' {"tcm":"x.approval"}',
    ]) {
      expect(displayText(body)).toBe(body);
      expect(previewFor(body)).toBe(body);
      expect(isCarrierEnvelope(body)).toBe(false);
    }
  });
});

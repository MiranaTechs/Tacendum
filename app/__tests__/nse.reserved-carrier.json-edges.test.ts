/**
 * THE RESERVED-CARRIER RULE ON JSON THAT READERS DISAGREE ABOUT.
 *
 * The app reads the kind a body declares with JavaScript's own JSON parser
 * (`readDeclaredKind` in envelope.ts). The iOS notification-service extension
 * cannot run JavaScript, so it carries its own reader of the same rule
 * (`JSONCodeUnits` in app/ios/TacendumNSE/NotificationService.swift), and the
 * platform's JSONSerialization would not have done: it refuses some JSON that
 * JSON.parse accepts (a lone surrogate escape, a number beyond a double) and
 * keeps the first of two equal keys where JSON.parse keeps the last. Each such
 * difference would let the lock screen answer a body differently from the
 * thread.
 *
 * fixtures/reserved-carrier-json-edges.json holds one body per difference,
 * with the app's answers. This suite proves they are the app's answers; the
 * extension's host check (app/ios/TacendumNSE/tests/main.swift) reads the
 * same file and proves the extension gives them too.
 */

import {
  RESERVED_CARRIER_MAX_WRAPPERS,
  isReservedCarrierBody,
  readDeclaredKind,
} from '../src/envelope';

interface Vector {
  name: string;
  body: string;
  reserved: boolean;
  kind: string | null;
}
const fixture = require('./fixtures/reserved-carrier-json-edges.json') as {
  maxWrappers: number;
  vectors: Vector[];
};
const cases = fixture.vectors.map(v => [v.name, v] as const);

describe('the JSON edge bodies', () => {
  it('state the nesting bound this build uses', () => {
    expect(fixture.maxWrappers).toBe(RESERVED_CARRIER_MAX_WRAPPERS);
  });

  it('hold the differences they are named for, with both answers', () => {
    const names = fixture.vectors.map(v => v.name);
    expect(new Set(names).size).toBe(names.length);
    const bodies = fixture.vectors.map(v => v.body);
    // Two equal keys, a lone surrogate escape, a number beyond a double, and
    // nesting deeper than any call stack would want to follow.
    expect(bodies.some(b => /"tcm":"[^"]*","tcm":/.test(b))).toBe(true);
    expect(bodies.some(b => b.includes('\\ud800'))).toBe(true);
    expect(bodies.some(b => b.includes('1e400'))).toBe(true);
    expect(bodies.some(b => b.includes('['.repeat(1000)))).toBe(true);
    expect(fixture.vectors.some(v => v.reserved)).toBe(true);
    expect(fixture.vectors.some(v => !v.reserved)).toBe(true);
  });

  it.each(cases)('%s: the declared kind', (_name, v) => {
    expect(readDeclaredKind(v.body)?.kind ?? null).toBe(v.kind);
  });

  it.each(cases)('%s: the rule', (_name, v) => {
    expect(isReservedCarrierBody(v.body)).toBe(v.reserved);
  });
});

import {
  aiOriginOf,
  encodeEnvelope,
  isCarrierEnvelope,
  parseEnvelope,
  rewriteBody,
} from '../src/envelope';

/**
 * The Art. 50 AI-origin marker on the app's parse side. What this file holds
 * down (how marked text parses, reads and previews, and the parser's
 * tolerance of unknown fields, are pinned in legacy-agent-frames.test.ts):
 *
 *  1. Marked bare text (`msg`) is encodable by this build.
 *  2. The room wrapper carries the marker (grp.msg `ai`) so a bare-text `b`
 *     stays renderable on every pre-marker build; `edit` and `x.typing`
 *     carry it too without changing their behaviour.
 *  3. An edit applied to a marked `msg` row REWRITES THE WORDS AND KEEPS THE
 *     WRAPPER — an agent correcting itself must not shed its own disclosure.
 */

const ULID = '01ARZ3NDEKTSV4RRFFQ69G5FAV';
const MSG = '{"tcm":"msg","text":"the build is green","ai":true}';

describe('the msg kind (marked bare text)', () => {
  it('is encodable — the cannot-parse⇒cannot-encode invariant covers it', () => {
    const bytes = encodeEnvelope({ tcm: 'msg', text: 'ok', ai: true });
    expect(parseEnvelope(bytes)).toEqual({ tcm: 'msg', text: 'ok', ai: true });
  });
});

describe('the marker on the kinds the agent lane composes', () => {
  it('grp.msg retains the wrapper marker', () => {
    const wrapped = parseEnvelope(
      JSON.stringify({
        tcm: 'grp.msg',
        g: ULID,
        m: ULID,
        rd: 'AAAAAAAAAAA',
        sq: 1,
        b: 'bare words',
        ai: true,
      }),
    );
    expect(wrapped?.tcm).toBe('grp.msg');
    expect(aiOriginOf(wrapped)).toBe(true);
  });

  it('edit retains the marker; x.typing retains it; neither changes its behaviour', () => {
    const edit = parseEnvelope(
      JSON.stringify({ tcm: 'edit', ref: ULID, text: 'corrected', ai: true }),
    );
    expect(edit?.tcm).toBe('edit');
    expect(aiOriginOf(edit)).toBe(true);
    const typing = parseEnvelope(
      JSON.stringify({ tcm: 'x.typing', state: 'start', ai: true }),
    );
    expect(typing?.tcm).toBe('x.typing');
    expect(aiOriginOf(typing)).toBe(true);
    // Still a carrier by namespace — the marker never makes chatter visible.
    expect(isCarrierEnvelope('{"tcm":"x.typing","state":"start","ai":true}')).toBe(true);
  });

  it('a human envelope without the field reads unmarked — absence is the claim', () => {
    expect(aiOriginOf(parseEnvelope('{"tcm":"shot"}'))).toBe(false);
    expect(aiOriginOf(null)).toBe(false);
  });
});

describe('rewriteBody keeps the wrapper on a marked msg row', () => {
  it('an edit applied to a msg body rewrites the words inside the envelope, marker intact', () => {
    const rewritten = rewriteBody(MSG, 'the build is green, and deployed');
    const env = parseEnvelope(rewritten);
    expect(env).toEqual({ tcm: 'msg', text: 'the build is green, and deployed', ai: true });
  });

  it('an unmarked msg body keeps its envelope too — the wrapper is the kind, not the marker', () => {
    const rewritten = rewriteBody('{"tcm":"msg","text":"before"}', 'after');
    expect(parseEnvelope(rewritten)).toEqual({ tcm: 'msg', text: 'after' });
  });
});

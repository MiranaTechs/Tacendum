/**
 * Account deletion's one refusal, through the REAL response parse.
 *
 * `DELETE /v1/account` refuses an owner whose account still has machines
 * with `409 crew_not_empty`. That code is not in the shared error enum the
 * app parses every error body with, so without an app-side reading the
 * refusal arrived with no code at all and could not be told from any other
 * failure. These tests script `fetch` itself, so the parse under test is the
 * one the phone performs, and every body they script is the one the server
 * writes — the first test reads the server's own source to prove it.
 */

import {
  ApiRequestError,
  apiDeleteAccount,
  apiIntegrationRevoke,
  crewCountFromDetail,
  isCrewNotEmpty,
} from '../src/api';

const { readFileSync } = require('fs') as {
  readFileSync: (path: string, encoding: string) => string;
};
const HANDLERS = `${__dirname}/../../packages/server/src/handlers`;
const serverSource = (file: string): string => readFileSync(`${HANDLERS}/${file}`, 'utf8');

/** The route's refusal, as `crewNotEmptyResult` in handlers/account.ts writes
 * it: status 409, and this body. */
function crewNotEmptyBody(count: number) {
  return {
    error: {
      code: 'crew_not_empty',
      detail:
        `this account owns a crew with ${count} adopted member${count === 1 ? '' : 's'}; ` +
        'revoke each adopted agent by its ULID (DELETE /v1/integrations/{userId}) before deleting the account',
    },
  };
}

/** `rateLimitedResult` in handlers/http.ts: status 429, a `retry-after`
 * header in whole seconds, and this body. Account deletion and machine
 * disconnects share one allowance (`acct-delete:{userId}`). */
const RATE_LIMITED_BODY = {
  error: { code: 'rate_limited', detail: 'too many requests; slow down' },
};

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

/** Script one answer; returns the body reader so a test can count reads. */
function scriptFetch(
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
): jest.Mock {
  const json = jest.fn(async () => {
    if (body === undefined) throw new SyntaxError('Unexpected end of JSON input');
    return body;
  });
  globalThis.fetch = jest.fn(async () => ({
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (name: string) => headers[name.toLowerCase()] ?? null },
    json,
  })) as unknown as typeof fetch;
  return json;
}

async function rejection(p: Promise<unknown>): Promise<ApiRequestError> {
  const err = await p.then(
    () => null,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(ApiRequestError);
  return err as ApiRequestError;
}

const MACHINE = '01SYNTHET1CMACH1NE0000000A';

test('the scripted bodies are the ones the server writes', () => {
  const account = serverSource('account.ts');
  expect(account).toContain('statusCode: 409');
  expect(account).toContain("code: 'crew_not_empty'");
  expect(account).toContain(
    "`this account owns a crew with ${count} adopted member${count === 1 ? '' : 's'}; ` +",
  );
  expect(account).toContain(
    "'revoke each adopted agent by its ULID (DELETE /v1/integrations/{userId}) before deleting the account'",
  );
  // The phrase the count is read from, reproduced from that template.
  expect(crewCountFromDetail(crewNotEmptyBody(3).error.detail)).toBe(3);

  const http = serverSource('http.ts');
  expect(http).toContain("statusCode: 429");
  expect(http).toContain("'retry-after': String(retryAfterSeconds)");
  expect(http).toContain("error: { code: 'rate_limited', detail: 'too many requests; slow down' }");

  const integrations = serverSource('integrations.ts');
  expect(integrations).toContain("errorResult(404, 'not_found', 'no such integration')");
  expect(integrations).toContain(
    "errorResult(403, 'not_integration_owner', 'not an integration you own')",
  );
});

describe('the refusal to delete an account that still has machines', () => {
  test.each([1, 2, 8])('arrives as itself, with the count the server gave (%i)', async count => {
    scriptFetch(409, crewNotEmptyBody(count));
    const err = await rejection(apiDeleteAccount('tok'));
    expect(err.status).toBe(409);
    expect(err.code).toBe('crew_not_empty');
    expect(isCrewNotEmpty(err)).toBe(true);
    expect(crewCountFromDetail(err.message)).toBe(count);
  });

  test('a body that only looks like it is not taken for it', async () => {
    const oversized = crewNotEmptyBody(2);
    oversized.error.detail = 'x'.repeat(1001);
    scriptFetch(409, oversized);
    const err = await rejection(apiDeleteAccount('tok'));
    expect(err.code).toBeUndefined();
    expect(isCrewNotEmpty(err)).toBe(false);
    expect(isCrewNotEmpty(new Error('crew_not_empty'))).toBe(false);
    expect(crewCountFromDetail('no count here')).toBeNull();
  });

  test('the body is read once', async () => {
    const json = scriptFetch(409, crewNotEmptyBody(2));
    await rejection(apiDeleteAccount('tok'));
    expect(json).toHaveBeenCalledTimes(1);
  });
});

describe('every other answer reads as it did', () => {
  test('a 429 carries its code and its Retry-After', async () => {
    const json = scriptFetch(429, RATE_LIMITED_BODY, { 'retry-after': '42' });
    const err = await rejection(apiDeleteAccount('tok'));
    expect(err.status).toBe(429);
    expect(err.code).toBe('rate_limited');
    expect(err.retryAfterSeconds).toBe(42);
    expect(isCrewNotEmpty(err)).toBe(false);
    expect(json).toHaveBeenCalledTimes(1);
  });

  test("the disconnect route's refusals arrive as themselves", async () => {
    scriptFetch(403, { error: { code: 'not_integration_owner', detail: 'not an integration you own' } });
    const refused = await rejection(apiIntegrationRevoke('tok', MACHINE));
    expect([refused.status, refused.code]).toEqual([403, 'not_integration_owner']);

    scriptFetch(404, { error: { code: 'not_found', detail: 'no such integration' } });
    const gone = await rejection(apiIntegrationRevoke('tok', MACHINE));
    expect([gone.status, gone.code]).toEqual([404, 'not_found']);
  });

  test('a body that is not JSON leaves the status alone, read once', async () => {
    const json = scriptFetch(502, undefined);
    const err = await rejection(apiDeleteAccount('tok'));
    expect(err.status).toBe(502);
    expect(err.code).toBeUndefined();
    expect(err.message).toBe('502');
    expect(json).toHaveBeenCalledTimes(1);
  });

  test('204 resolves clean', async () => {
    scriptFetch(204, undefined);
    await expect(apiDeleteAccount('tok')).resolves.toBeUndefined();
    await expect(apiIntegrationRevoke('tok', MACHINE)).resolves.toBeUndefined();
  });
});

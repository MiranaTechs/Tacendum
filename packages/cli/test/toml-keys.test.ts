import { describe, expect, it } from 'vitest';
import { planCodexConfig, type HostPlan } from '../src/teardown-hosts.js';
import {
  parseAssignmentKeyLine,
  parseTableHeaderLine,
  scanTomlStructure,
  splitTomlLines,
} from '../src/toml-keys.js';

/**
 * TOML key identity and line structure, as teardown reads the Codex
 * configuration file.
 *
 * Two kinds of mistake would make a line-based edit remove what it must not:
 * reading one key spelled another way as a different key (or a different key
 * as ours), and reading text inside a multiline string or array as syntax.
 * The negative cases below are the ones where teardown must find nothing of
 * its own, or refuse, and change no byte.
 */

const NODE = '/usr/local/bin/node';
const ENTRY = '/opt/tacendum/packages/cli/dist/main.js';
const LEGACY = '/home/fixture/.codex/hooks/tacendum-notify.py';
const OUR_TABLE_BODY = `command = "${NODE}"\nargs = ["${ENTRY}", "mcp", "--account", "fixture-one"]\n`;

function codex(text: string): HostPlan {
  return planCodexConfig(text, LEGACY);
}

function expectUntouched(plan: HostPlan): void {
  expect(plan.change).toBe('none');
  expect(plan.splices).toEqual([]);
  expect(plan.entries).toEqual([]);
  expect(plan.next).toBeUndefined();
}

describe('key identity: one table, many spellings', () => {
  const sameKey = [
    '[mcp_servers.tacendum]',
    '[mcp_servers."tacendum"]',
    '["mcp_servers".tacendum]',
    '["mcp_servers"."tacendum"]',
    "['mcp_servers'.'tacendum']",
    '[ mcp_servers . tacendum ]',
    '[mcp_servers.tacendum] # pinned by hand',
    '["mcp_servers"."\\u0074acendum"]',
  ];
  for (const header of sameKey) {
    it(`${header} names mcp_servers.tacendum, and an installed table under it is removed`, () => {
      expect(parseTableHeaderLine(header)).toEqual({ path: ['mcp_servers', 'tacendum'], array: false });
      const input = `model = "x"\n\n${header}\n${OUR_TABLE_BODY}`;
      const plan = codex(input);
      expect(plan.entries).toEqual([{ kind: 'codex-mcp-table', account: 'fixture-one' }]);
      expect(plan.next).toBe('model = "x"\n');
    });
  }

  it('a quoted key containing the dot, ["mcp_servers.tacendum"], is a different key and is never touched', () => {
    expect(parseTableHeaderLine('["mcp_servers.tacendum"]')).toEqual({
      path: ['mcp_servers.tacendum'],
      array: false,
    });
    expectUntouched(codex(`["mcp_servers.tacendum"]\n${OUR_TABLE_BODY}`));
  });

  it('a quoted "notify" is the same top-level key as notify', () => {
    expect(parseAssignmentKeyLine('"notify" = ["x"]')).toEqual(['notify']);
    expect(parseAssignmentKeyLine("'notify' = ['x']")).toEqual(['notify']);
    const input = `"notify" = ["${NODE}", "${ENTRY}", "notify", "--hook", "codex", "--account", "fixture-one"]\nmodel = "x"\n`;
    const plan = codex(input);
    expect(plan.entries).toEqual([{ kind: 'codex-notify', account: 'fixture-one' }]);
    expect(plan.next).toBe('model = "x"\n');
  });

  it('an escape TOML does not define makes a key unreadable, never "absent"', () => {
    expect(parseTableHeaderLine('["mcp_servers"."\\qtacendum"]')).toBeNull();
    expect(parseAssignmentKeyLine('"no\\qtify" = 1')).toBeNull();
  });
});

describe('the same key in a form a table cannot take: refused, nothing changed', () => {
  const refused: Array<[string, string]> = [
    ['an inline tacendum under [mcp_servers]', '[mcp_servers]\ntacendum = { command = "/stale", args = [] }\n'],
    ['a quoted inline "tacendum" under [mcp_servers]', '[mcp_servers]\n"tacendum" = { command = "/stale", args = [] }\n'],
    ['a top-level dotted mcp_servers.tacendum.command', 'mcp_servers.tacendum.command = "/stale"\n'],
    ['a top-level inline mcp_servers table naming tacendum', 'mcp_servers = { tacendum = { command = "/stale" } }\n'],
    ['an [[mcp_servers.tacendum]] array of tables', `[[mcp_servers.tacendum]]\n${OUR_TABLE_BODY}`],
    ['an [[mcp_servers]] array of tables', '[[mcp_servers]]\nname = "x"\n'],
  ];
  for (const [what, input] of refused) {
    it(what, () => {
      const plan = codex(input);
      expect(plan.refusal).toBeDefined();
      expect(plan.change).toBe('none');
      expect(plan.splices).toEqual([]);
    });
  }
});

describe('multiline values are content, never syntax', () => {
  it('a header-looking line and our table body inside a """string""" are prose', () => {
    const input = ['[mcp_servers.other]', 'notes = """', '[mcp_servers.tacendum]', OUR_TABLE_BODY, '"""', 'command = "/bin/other"', ''].join('\n');
    const plan = codex(input);
    expectUntouched(plan);
    expect(plan.refusal).toBeUndefined();
  });

  it("the same shape in a '''literal''' string is prose too", () => {
    const input = ["x = '''", '[mcp_servers.tacendum]', OUR_TABLE_BODY, "'''", ''].join('\n');
    const plan = codex(input);
    expectUntouched(plan);
    expect(plan.refusal).toBeUndefined();
  });

  it('a notify line inside a docstring is prose: not ours, not refused', () => {
    const input = [
      'doc = """',
      `notify = ["${NODE}", "${ENTRY}", "notify", "--hook", "codex", "--account", "fixture-one"]`,
      '"""',
      '',
    ].join('\n');
    const plan = codex(input);
    expectUntouched(plan);
    expect(plan.refusal).toBeUndefined();
  });

  it('a reflowed array that holds a header-looking line does not end the table early', () => {
    const input = [
      '[mcp_servers.other]',
      'args = [',
      '  "[mcp_servers.tacendum]",',
      ']',
      'command = "/bin/other"',
      '',
    ].join('\n');
    expectUntouched(codex(input));
  });

  it('escapes do not fool the lexer: \\" does not close a string, and # inside one is no comment', () => {
    const input = 'x = "a\\"# not a comment [mcp_servers.tacendum]"\ny = 1\n';
    const plan = codex(input);
    expectUntouched(plan);
    expect(plan.refusal).toBeUndefined();
  });

  it('a file that ends inside an unterminated multiline value is refused', () => {
    for (const input of ['x = """\nnever closed\n', 'x = [\n  "never closed",\n']) {
      const plan = codex(input);
      expect(plan.refusal, input).toContain('unterminated');
      expect(plan.change).toBe('none');
    }
  });
});

describe('the lexer itself', () => {
  it('maps continuation lines as non-structural and closes correctly', () => {
    const lines = ['a = """', '[not.a.header]', '"""', 'b = [', '  [1, 2],', ']', '[real]', 'c = 1'];
    const scan = scanTomlStructure(lines);
    expect(scan.structural).toEqual([true, false, false, true, false, false, true, true]);
    expect(scan.openAtEof).toBe(false);
    expect(scan.malformedAt).toBeNull();
  });

  it('flags an unterminated single-line string as malformed instead of guessing', () => {
    expect(scanTomlStructure(['x = "never closed', 'y = 1']).malformedAt).toBe(0);
  });

  it('a close bracket with nothing open is malformed', () => {
    expect(scanTomlStructure(['x = ]']).malformedAt).toBe(0);
  });

  it('splitTomlLines: LF, CRLF, and mixed', () => {
    expect(splitTomlLines('a\nb\n')).toEqual({ lines: ['a', 'b', ''], eol: '\n' });
    expect(splitTomlLines('a\r\nb\r\n')).toEqual({ lines: ['a', 'b', ''], eol: '\r\n' });
    expect(splitTomlLines('a\r\nb\n')).toBeNull();
    expect(splitTomlLines('a\rb\n')).toBeNull();
  });
});

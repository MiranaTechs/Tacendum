import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  applySplices,
  checkPlan,
  EDITED_HOOK_NOTE,
  EDITED_MCP_NOTE,
  EDITED_SKILL_NOTE,
  FOREIGN_TABLE_NOTE,
  INSTALLED_VOICE_BODIES,
  installedSkillText,
  installedVoiceBlock,
  isLegacyDispatcher,
  LONE_SUBTABLE_NOTE,
  FOREIGN_MCP_NOTE,
  NOTIFY_LOOKALIKE_NOTE,
  ownedHookCommand,
  parseCodexNotifyArgv,
  parseTomlStringAssignment,
  parseUnitName,
  PASTED_COMMENT_NOTE,
  planClaudeSettings,
  planCodexConfig,
  planCursorHooks,
  planGeminiSettings,
  planMcpServersJson,
  planSkillFile,
  planVoiceMarkdown,
  plistDeclaresLabel,
  replan,
  reportClaudeJson,
  tomlBasicString,
  UNRECOGNIZED_PERMISSION_REMEDY,
  unitOwnership,
  unitTacendumHome,
  type HostPlan,
  type UnitName,
} from '../src/teardown-hosts.js';
import { scanTomlStructure, splitTomlLines } from '../src/toml-keys.js';

/**
 * The teardown planner, against frozen copies of what earlier versions'
 * installers wrote (`fixtures/teardown/`) and against hand-formatted files an
 * operator could have edited since.
 *
 * Fixtures hold placeholders for machine paths; `load` fills them with
 * plain example paths, so a loaded fixture is exactly what an install on a
 * machine with those paths wrote.
 */

const FIXTURES = fileURLToPath(new URL('./fixtures/teardown/', import.meta.url));
const NODE = '/usr/local/bin/node';
const ENTRY = '/opt/tacendum/packages/cli/dist/main.js';
const HOME = '/home/fixture';
const LEGACY = `${HOME}/.codex/hooks/tacendum-notify.py`;
const DISPATCHER_SHA256 = '33fdb06e783951f28fdf399f6035efa3182c48a0f383477690ad30664055c373';

function load(name: string): string {
  return readFileSync(join(FIXTURES, name), 'utf8')
    .split('@@NODE@@')
    .join(NODE)
    .split('@@ENTRY@@')
    .join(ENTRY)
    .split('@@HOME@@')
    .join(HOME);
}

const crlf = (text: string): string => text.replace(/\n/g, '\r\n');

/** The notify command an install wrote for one host, exactly. */
const notifyCommand = (tag: string, account = 'fixture-one'): string =>
  `${NODE} ${ENTRY} notify --hook ${tag} --account ${account}`;

/** The hook objects the installers wrote, field for field. */
const claudeHook = (account = 'fixture-one'): Record<string, unknown> => ({
  type: 'command',
  command: notifyCommand('claude', account),
  async: true,
  timeout: 10,
});
const geminiHook = (account = 'fixture-one'): Record<string, unknown> => ({
  type: 'command',
  command: notifyCommand('gemini', account),
  timeout: 10000,
});

/** The installer inserted the notify line and a blank line before the first
 * table; removing the line leaves that blank line behind. */
const CODEX_AFTER = load('codex-config.pristine.toml').replace(
  '\n\n[profiles.fixture]',
  '\n\n\n[profiles.fixture]',
);

function codex(text: string): HostPlan {
  return planCodexConfig(text, LEGACY);
}

/** The removed text of every splice, in order. */
function removed(input: string, plan: HostPlan): string[] {
  return plan.splices.map(s => input.slice(s.start, s.end));
}

/** The checks every successful plan must pass. */
function expectSound(input: string, plan: HostPlan): void {
  expect(plan.refusal).toBeUndefined();
  expect(plan.next).toBeDefined();
  expect(applySplices(input, plan.splices)).toBe(plan.next);
  const again = replan(plan, plan.next as string);
  expect(again.refusal).toBeUndefined();
  expect(again.entries).toEqual([]);
  expect(again.change).toBe('none');
  expect(checkPlan(input, plan)).toBeNull();
}

function managedLine(plan: object, node = NODE, entry = ENTRY): string {
  const encoded = Buffer.from(JSON.stringify(plan), 'utf8').toString('base64url');
  return `notify = [${[node, entry, 'codex-notify-dispatch', '--plan-v1', encoded]
    .map(s => JSON.stringify(s))
    .join(', ')}]`;
}

describe('every frozen installer fixture round-trips', () => {
  const cases: Array<{
    name: string;
    plan: (text: string) => HostPlan;
    entries: Array<[string, string | null]>;
    change: HostPlan['change'];
    after?: string;
    transform?: (text: string) => string;
  }> = [
    {
      name: 'claude-settings.installed.json',
      plan: planClaudeSettings,
      entries: [['notify-hook', 'fixture-one'], ['notify-hook', 'fixture-one']],
      change: 'rewrite',
      after: load('claude-settings.pristine.json'),
    },
    {
      name: 'claude-settings.permission.installed.json',
      plan: planClaudeSettings,
      entries: [
        ['notify-hook', 'fixture-one'],
        ['notify-hook', 'fixture-one'],
        ['permission-hook', 'fixture-one'],
      ],
      change: 'rewrite',
      after: load('claude-settings.pristine.json'),
    },
    {
      name: 'claude-settings.fresh.installed.json',
      plan: planClaudeSettings,
      entries: [
        ['notify-hook', 'fixture-one'],
        ['notify-hook', 'fixture-one'],
        ['permission-hook', 'fixture-one'],
      ],
      change: 'delete',
    },
    {
      name: 'gemini-settings.installed.json',
      plan: planGeminiSettings,
      entries: [['notify-hook', 'fixture-one']],
      change: 'rewrite',
      after: load('gemini-settings.pristine.json'),
    },
    {
      name: 'cursor-hooks.installed.json',
      plan: planCursorHooks,
      entries: [['notify-hook', 'fixture-one'], ['notify-hook', 'fixture-one']],
      change: 'rewrite',
      after: load('cursor-hooks.pristine.json'),
    },
    {
      name: 'cursor-hooks.fresh.installed.json',
      plan: planCursorHooks,
      entries: [['notify-hook', 'fixture-one'], ['notify-hook', 'fixture-one']],
      change: 'rewrite',
      after: '{\n  "version": 1\n}\n',
    },
    {
      name: 'codex-config.installed.toml',
      plan: codex,
      entries: [['codex-notify', 'fixture-one']],
      change: 'rewrite',
      after: CODEX_AFTER,
    },
    {
      name: 'codex-config.installed.toml',
      plan: codex,
      entries: [['codex-notify', 'fixture-one']],
      change: 'rewrite',
      after: crlf(CODEX_AFTER),
      transform: crlf,
    },
    {
      name: 'codex-config.foreign-notify.installed.toml',
      plan: codex,
      entries: [['codex-notify', 'fixture-one']],
      change: 'rewrite',
      after: load('codex-config.foreign-notify.pristine.toml'),
    },
    {
      name: 'codex-config.legacy.installed.toml',
      plan: codex,
      entries: [['codex-notify', 'fixture-one']],
      change: 'rewrite',
      after:
        'model = "fixture-model"\n' +
        'notify = ["/usr/bin/env", "NOTIFIER_CHANNEL=fixture", "/usr/local/bin/notifier", "--from-codex"]\n',
    },
    {
      name: 'codex-config.mcp.installed.toml',
      plan: codex,
      entries: [['codex-notify', 'fixture-one'], ['codex-mcp-table', 'fixture-one']],
      change: 'rewrite',
      after: CODEX_AFTER,
    },
    {
      name: 'claude-desktop-config.installed.json',
      plan: planMcpServersJson,
      entries: [['mcp-server', 'fixture-one']],
      change: 'rewrite',
      after: load('claude-desktop-config.pristine.json'),
    },
    {
      name: 'project-mcp.installed.json',
      plan: planMcpServersJson,
      entries: [['mcp-server', 'fixture-one']],
      change: 'delete',
    },
    {
      name: 'skill-crew-chat.installed.md',
      plan: planSkillFile,
      entries: [['skill-file', null]],
      change: 'delete',
      after: '',
    },
    {
      name: 'agents.installed.md',
      plan: planVoiceMarkdown,
      entries: [['voice-block', null]],
      change: 'rewrite',
      after: load('agents.pristine.md'),
    },
    {
      name: 'gemini-md.fresh.installed.md',
      plan: planVoiceMarkdown,
      entries: [['voice-block', null]],
      change: 'delete',
      after: '',
    },
  ];

  for (const c of cases) {
    it(`${c.name}${c.transform ? ' (CRLF)' : ''}`, () => {
      const input = (c.transform ?? ((t: string) => t))(load(c.name));
      const plan = c.plan(input);
      // The entries, by kind and account.
      expect(plan.entries.map(e => [e.kind, e.account])).toEqual(c.entries);
      expect(plan.change).toBe(c.change);
      // Then: the splices rebuild the result, the result plans to nothing,
      // the JSON semantic check and every other pre-write check pass
      expectSound(input, plan);
      if (c.after !== undefined) expect(plan.next).toBe(c.after);
    });
  }

  it('a removed TOML range holds only the owned lines and blank lines', () => {
    const input = load('codex-config.mcp.installed.toml');
    const plan = codex(input);
    const lines = removed(input, plan)
      .join('')
      .split('\n')
      .filter(line => line.trim() !== '');
    expect(lines).toEqual([
      expect.stringMatching(/^notify = \[.*codex-notify-dispatch/) as unknown as string,
      '[mcp_servers.tacendum]',
      expect.stringMatching(/^# As configured here the tacendum MCP server/) as unknown as string,
      `command = "${NODE}"`,
      `args = ["${ENTRY}", "mcp", "--account", "fixture-one"]`,
    ]);
  });

  it('a removed Markdown range is exactly the block and its line endings', () => {
    const input = load('agents.installed.md');
    const plan = planVoiceMarkdown(input);
    const [cut] = removed(input, plan);
    expect(cut?.startsWith('\n<!-- tacendum:crew-voice:begin -->\n')).toBe(true);
    expect(cut?.endsWith('<!-- tacendum:crew-voice:end -->\n')).toBe(true);
  });
});

describe('hand-formatted files keep every byte outside the removed entries', () => {
  it('tabs, CRLF, escapes, exponents, hooks first, our group in the middle', () => {
    // `1e1` is the number the installer wrote as 10, spelled another way.
    const ours = `{"hooks": [{"type": "command", "command": "${notifyCommand('claude')}", "async": true, "timeout": 1e1}]}`;
    const input =
      '{\r\n\t"hooks": {\r\n\t\t"Stop": [\r\n' +
      '\t\t\t{"hooks": [{"type": "command", "command": "/usr/local/bin/notifier caf\\u00e9"}]},\r\n' +
      `\t\t\t${ours},\r\n` +
      '\t\t\t{"matcher": "x", "hooks": [{"type": "command", "command": "/usr/local/bin/other"}]}\r\n' +
      '\t\t]\r\n\t},\r\n\t"model": "fixture-model",\r\n\t"limit": 1e3\r\n}\r\n';
    const plan = planClaudeSettings(input);
    expectSound(input, plan);
    expect(plan.next).toBe(input.replace(`,\r\n\t\t\t${ours}`, ''));
  });

  it('our entry first, only, and last; a group keeps its foreign hook', () => {
    const notifier = '{"type":"command","command":"/usr/local/bin/notifier"}';
    const ourHook = JSON.stringify(claudeHook());
    const matcher = '"matcher":"permission_prompt|idle_prompt|agent_needs_input"';
    const first = `{"hooks":{"Stop":[{"hooks":[${ourHook}]},{"hooks":[${notifier}]}],"Notification":[{${matcher},"hooks":[${ourHook}]}]},"z":0}`;
    const plan = planClaudeSettings(first);
    expectSound(first, plan);
    expect(plan.next).toBe(`{"hooks":{"Stop":[{"hooks":[${notifier}]}]},"z":0}`);

    const grouped = `{"hooks":{"Stop":[{"hooks":[${notifier},${ourHook}]}]}}`;
    const groupedPlan = planClaudeSettings(grouped);
    expectSound(grouped, groupedPlan);
    expect(groupedPlan.next).toBe(`{"hooks":{"Stop":[{"hooks":[${notifier}]}]}}`);

    const cursor =
      '{"version":1,"hooks":{"stop":[{"command":"/usr/local/bin/notifier"},' +
      `{"command":"${notifyCommand('cursor', 'fixture-two')}"}],` +
      `"afterAgentResponse":[{"command":"${notifyCommand('cursor', 'fixture-two')}"}]}}`;
    const cursorPlan = planCursorHooks(cursor);
    expectSound(cursor, cursorPlan);
    expect(cursorPlan.next).toBe('{"version":1,"hooks":{"stop":[{"command":"/usr/local/bin/notifier"}]}}');
    expect(cursorPlan.entries.map(e => e.account)).toEqual(['fixture-two', 'fixture-two']);
  });

  it('an element with its own foreign command loses only its inner hook that is ours', () => {
    const input = JSON.stringify({
      hooks: {
        Stop: [
          {
            command: '/usr/local/bin/notifier',
            hooks: [claudeHook(), { type: 'command', command: '/usr/local/bin/other' }],
          },
        ],
      },
    });
    const plan = planClaudeSettings(input);
    expectSound(input, plan);
    expect(JSON.parse(plan.next as string)).toEqual({
      hooks: {
        Stop: [
          { command: '/usr/local/bin/notifier', hooks: [{ type: 'command', command: '/usr/local/bin/other' }] },
        ],
      },
    });
  });

  it('a foreign notify that is not argv is left alone while our MCP table goes', () => {
    const input = [
      "notify = 'not argv'",
      '',
      '[mcp_servers.tacendum]',
      `command = "${NODE}"`,
      `args = ["${ENTRY}", "mcp", "--account", "fixture-one"]`,
      '',
    ].join('\n');
    const plan = codex(input);
    expectSound(input, plan);
    expect(plan.next).toBe("notify = 'not argv'\n");
  });

  it('a // and a /* */ comment inside a removed range are both kept, in order', () => {
    const input = [
      '{',
      '  // operator settings',
      '  "hooks": {',
      '    "AfterAgent": [',
      `      { /* inline note */ "hooks": [ { "type": "command", "command": "${notifyCommand('gemini')}", "timeout": 10000 } ] }, // ours`,
      '      { "hooks": [ { "type": "command", "command": "/usr/local/bin/notifier" } ] }',
      '    ]',
      '  }',
      '}',
      '',
    ].join('\n');
    const plan = planGeminiSettings(input);
    expectSound(input, plan);
    const next = plan.next as string;
    const inline = next.indexOf('/* inline note */');
    const trailing = next.indexOf('// ours\n');
    expect(inline).toBeGreaterThan(next.indexOf('// operator settings'));
    expect(trailing).toBeGreaterThan(inline);
    expect(next).not.toContain('fixture-one');
    expect(next).toContain('/usr/local/bin/notifier');
  });
});

describe('recognition', () => {
  // Exactly the argv an install wrote: the node that ran it, the CLI's built
  // file, and the subcommand with its arguments and nothing else.
  const owned: Array<[string, 'claude' | 'gemini' | 'cursor', string, string]> = [
    [notifyCommand('claude'), 'claude', 'notify-hook', 'fixture-one'],
    [notifyCommand('cursor', 'fixture-two'), 'cursor', 'notify-hook', 'fixture-two'],
    [`${NODE} ${ENTRY} claude-permission --account fixture-one --approvals 35`, 'claude', 'permission-hook', 'fixture-one'],
    [
      `${NODE} /usr/local/lib/node_modules/@tacendum/cli/dist/main.js notify --hook claude --account fixture-one`,
      'claude',
      'notify-hook',
      'fixture-one',
    ],
    [
      "'/opt/Example Tools/node/bin/node' '/opt/Example Tools/packages/cli/dist/main.js' claude-permission --account fixture-one --approvals 35",
      'claude',
      'permission-hook',
      'fixture-one',
    ],
    [
      "'/opt/Example Tools/node/bin/node' '/opt/Example Tools/packages/cli/dist/main.js' notify --hook claude --account fixture-one",
      'claude',
      'notify-hook',
      'fixture-one',
    ],
    [
      "'/opt/O'\\''Neill Tools/node' '/opt/O'\\''Neill Tools/packages/cli/dist/main.js' claude-permission --account fixture-one --approvals 35",
      'claude',
      'permission-hook',
      'fixture-one',
    ],
    [
      "'/opt/O'\\''Neill Tools/node' '/opt/O'\\''Neill Tools/packages/cli/dist/main.js' notify --hook gemini --account fixture-one",
      'gemini',
      'notify-hook',
      'fixture-one',
    ],
  ];
  for (const [command, tag, kind, account] of owned) {
    it(`owned: ${command}`, () => {
      expect(ownedHookCommand(command, tag)).toEqual({ kind, account });
    });
  }

  // Forms no install wrote. The notify lookalikes are left (and their
  // account held back); a permission command in any of them is a claim.
  const notOurs: Array<[string, 'claude' | 'gemini' | 'cursor', string]> = [
    ['tacendum notify --hook claude --account fixture-one', 'claude', 'lookalike'],
    [`${NODE} /opt/other/main.js notify --hook claude --account fixture-one`, 'claude', 'lookalike'],
    [`${NODE} /opt/other/dist/main.js notify --hook claude --account fixture-one`, 'claude', 'lookalike'],
    [`/bin/sh ${ENTRY} notify --hook claude --account fixture-one`, 'claude', 'lookalike'],
    [`${NODE} ${ENTRY} notify --hook claude --account fixture-one --title quiet`, 'claude', 'lookalike'],
    [`${NODE} ${ENTRY} notify --hook gemini --account fixture-one`, 'claude', 'lookalike'],
    [`node ${ENTRY} notify --hook claude --account fixture-one`, 'claude', 'lookalike'],
    [`${NODE} ${ENTRY} claude-permission --account fixture-one`, 'claude', 'claims-permission'],
    [`${NODE} ${ENTRY} claude-permission --approvals 35 --account fixture-two`, 'claude', 'claims-permission'],
    [`${NODE} /opt/other/main.js claude-permission --account fixture-one --approvals 35`, 'claude', 'claims-permission'],
  ];
  for (const [command, tag, kind] of notOurs) {
    it(`not an installer's form (${kind}): ${command}`, () => {
      expect(ownedHookCommand(command, tag).kind).toBe(kind);
    });
  }

  it('another program’s notify --hook is not ours, and its file is untouched', () => {
    const command = '/usr/local/bin/acme notify --hook claude --account x';
    expect(ownedHookCommand(command, 'claude')).toEqual({ kind: 'lookalike', account: 'x' });
    const input = JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command }] }] } });
    const plan = planClaudeSettings(input);
    expect(plan.change).toBe('none');
    expect(plan.splices).toEqual([]);
    expect(plan.refusal).toBeUndefined();
    expect(plan.notes).toEqual([NOTIFY_LOOKALIKE_NOTE]);
    expect(plan.heldAccounts).toEqual(['x']);
  });

  it('a notify hook in a form an install never wrote is left, with a note that it looks like one, and its account is held', () => {
    for (const command of [
      `"${NODE}" "${ENTRY}" notify --hook claude --account fixture-one`,
      `TACENDUM_HOME=/opt/example ${NODE} ${ENTRY} notify --hook claude --account fixture-one`,
    ]) {
      const input = JSON.stringify({
        hooks: {
          Stop: [{ hooks: [{ type: 'command', command }] }],
          Notification: [{ hooks: [{ type: 'command', command }] }],
        },
      });
      const plan = planClaudeSettings(input);
      expect(plan.change, command).toBe('none');
      expect(plan.entries).toEqual([]);
      expect(plan.notes).toEqual([NOTIFY_LOOKALIKE_NOTE]);
      expect(plan.heldAccounts).toEqual(['fixture-one']);
    }
    // Beside an entry that is ours, the note rides along with the edit.
    const input = JSON.stringify({
      hooks: {
        Stop: [
          { hooks: [claudeHook()] },
          { hooks: [{ type: 'command', command: `"${NODE}" "${ENTRY}" notify --hook claude --account fixture-two` }] },
        ],
      },
    });
    const plan = planClaudeSettings(input);
    expect(plan.entries).toEqual([{ kind: 'notify-hook', account: 'fixture-one' }]);
    expect(plan.notes).toEqual([NOTIFY_LOOKALIKE_NOTE]);
    expect(plan.heldAccounts).toEqual(['fixture-two']);
    expectSound(input, plan);
  });

  it('the remedy for an unrecognized permission hook says to put back a hook that was not ours', () => {
    expect(UNRECOGNIZED_PERMISSION_REMEDY).toContain(
      "If that hook is not Tacendum's, put it back afterwards.",
    );
  });

  it('an MCP server named tacendum that runs something else is left and reported', () => {
    const input = JSON.stringify({ mcpServers: { tacendum: { command: 'docker', args: ['run', 'tacendum'] } } });
    const plan = planMcpServersJson(input);
    expect(plan.change).toBe('none');
    expect(plan.notes).toEqual([FOREIGN_MCP_NOTE]);
  });

  it('TOML lookalikes inside multiline strings are content, not entries', () => {
    const input = [
      'description = """',
      '[mcp_servers.tacendum]',
      `notify = ["${NODE}", "${ENTRY}", "notify", "--hook", "codex", "--account", "fixture-one"]`,
      '"""',
      '',
    ].join('\n');
    const plan = codex(input);
    expect(plan.change).toBe('none');
    expect(plan.refusal).toBeUndefined();
  });

  it('markers quoted inside a sentence are never edited', () => {
    const input = 'Never type <!-- tacendum:crew-voice:begin --> into this file.\n';
    const plan = planVoiceMarkdown(input);
    expect(plan.change).toBe('none');
    expect(plan.splices).toEqual([]);
    expect(plan.refusal).toBeDefined();
  });

  const unrecognized = [
    'tacendum claude-permission --account fixture-one --approvals 35 --verbose',
    'tacendum claude-permission --approvals 35',
    'tacendum claude-permission --account fixture-one --approvals 0',
    'tacendum claude-permission --account fixture-one --approvals 35 --mode strict',
    `/usr/bin/env ${NODE} ${ENTRY} claude-permission --account fixture-one`,
    'sh -c "tacendum claude-permission --account fixture-one"',
  ];
  it('a permission command nested beside a flat command is still seen', () => {
    const input = JSON.stringify({
      hooks: {
        PermissionRequest: [
          {
            command: '/usr/local/bin/notifier',
            hooks: [{ type: 'command', command: 'tacendum claude-permission --account fixture-one --approvals 0' }],
          },
        ],
      },
    });
    expect(planClaudeSettings(input).refusal).toBe(UNRECOGNIZED_PERMISSION_REMEDY);
  });

  it('only the Claude settings file is judged for permission hooks', () => {
    const input = JSON.stringify({
      hooks: { AfterAgent: [{ hooks: [{ type: 'command', command: 'tacendum claude-permission --mode x' }] }] },
    });
    const plan = planGeminiSettings(input);
    expect(plan.refusal).toBeUndefined();
    expect(plan.change).toBe('none');
  });

  for (const command of unrecognized) {
    it(`an unrecognized permission hook blocks everything: ${command}`, () => {
      const input = JSON.stringify({
        hooks: {
          Stop: [{ hooks: [{ type: 'command', command: 'tacendum notify --hook claude --account fixture-one' }] }],
          PermissionRequest: [{ hooks: [{ type: 'command', command, timeout: 600 }] }],
        },
      });
      const plan = planClaudeSettings(input);
      expect(plan.refusal).toBe(UNRECOGNIZED_PERMISSION_REMEDY);
      expect(plan.blocksAll).toBe(true);
      expect(plan.change).toBe('none');
      expect(plan.splices).toEqual([]);
    });
  }

  it('[mcp_servers."tacendum"] is the same table, and it is removed', () => {
    const input = [
      'model = "fixture-model"',
      '',
      '[mcp_servers."tacendum"]',
      `command = "${NODE}"`,
      `args = ["${ENTRY}", "mcp", "--account", "fixture-one"]`,
      '',
    ].join('\n');
    const plan = codex(input);
    expect(plan.entries).toEqual([{ kind: 'codex-mcp-table', account: 'fixture-one' }]);
    expectSound(input, plan);
    expect(plan.next).toBe('model = "fixture-model"\n');
  });
});

describe('an installed entry someone changed afterwards is left, said, and holds its account back', () => {
  const settings = (stop: unknown[], extra: Record<string, unknown> = {}): string =>
    JSON.stringify({ hooks: { Stop: stop, ...extra } }, null, 2);

  const edited: Array<[string, string]> = [
    ['a group with a key the installer never wrote', settings([{ matcher: 'mine', hooks: [claudeHook()] }])],
    ['a hook whose timeout was changed', settings([{ hooks: [{ ...claudeHook(), timeout: 30 }] }])],
    ['a hook with an added field', settings([{ hooks: [{ ...claudeHook(), statusMessage: 'mine' }] }])],
    ['our command written flat on the list element', settings([{ type: 'command', command: notifyCommand('claude') }])],
    ['our hook moved to a list the installer never wrote', JSON.stringify({ hooks: { SubagentStop: [{ hooks: [claudeHook()] }] } })],
    [
      'the Notification group with its matcher changed',
      JSON.stringify({ hooks: { Notification: [{ matcher: 'idle_prompt', hooks: [claudeHook()] }] } }),
    ],
  ];
  for (const [what, input] of edited) {
    it(`Claude Code settings: ${what}`, () => {
      const plan = planClaudeSettings(input);
      expect(plan.refusal).toBeUndefined();
      expect(plan.change).toBe('none');
      expect(plan.entries).toEqual([]);
      expect(plan.notes).toEqual([EDITED_HOOK_NOTE]);
      expect(plan.heldAccounts).toEqual(['fixture-one']);
    });
  }

  it('an edited hook stays while an untouched one beside it goes', () => {
    const input = settings([{ hooks: [{ ...claudeHook(), timeout: 30 }] }, { hooks: [claudeHook('fixture-two')] }]);
    const plan = planClaudeSettings(input);
    expectSound(input, plan);
    expect(plan.entries).toEqual([{ kind: 'notify-hook', account: 'fixture-two' }]);
    expect(plan.heldAccounts).toEqual(['fixture-one']);
    expect(JSON.parse(plan.next as string)).toEqual({ hooks: { Stop: [{ hooks: [{ ...claudeHook(), timeout: 30 }] }] } });
  });

  it('a permission hook with its exact command but a changed field is a claim that stops everything', () => {
    const permission = {
      type: 'command',
      command: `${NODE} ${ENTRY} claude-permission --account fixture-one --approvals 35`,
      timeout: 60,
    };
    const plan = planClaudeSettings(JSON.stringify({ hooks: { PermissionRequest: [{ hooks: [permission] }] } }));
    expect(plan.refusal).toBe(UNRECOGNIZED_PERMISSION_REMEDY);
    expect(plan.blocksAll).toBe(true);
  });

  it('Gemini: the old Stop group form is ours; a hook with an added field is not', () => {
    const old = JSON.stringify({ hooks: { Stop: [{ hooks: [{ ...claudeHook(), command: notifyCommand('gemini') }] }] } });
    const oldPlan = planGeminiSettings(old);
    expectSound(old, oldPlan);
    expect(oldPlan.entries).toEqual([{ kind: 'notify-hook', account: 'fixture-one' }]);

    const changed = JSON.stringify({ hooks: { AfterAgent: [{ hooks: [{ ...geminiHook(), name: 'mine' }] }] } });
    const plan = planGeminiSettings(changed);
    expect(plan.change).toBe('none');
    expect(plan.notes).toEqual([EDITED_HOOK_NOTE]);
    expect(plan.heldAccounts).toEqual(['fixture-one']);
  });

  it('Cursor: a flat entry with an added field is left', () => {
    const input = JSON.stringify({
      version: 1,
      hooks: { stop: [{ command: notifyCommand('cursor'), timeout: 5 }] },
    });
    const plan = planCursorHooks(input);
    expect(plan.change).toBe('none');
    expect(plan.notes).toEqual([EDITED_HOOK_NOTE]);
    expect(plan.heldAccounts).toEqual(['fixture-one']);
  });

  it('MCP JSON: an entry with the installer’s command and arguments plus another field is left and holds its account', () => {
    const input = JSON.stringify({
      mcpServers: {
        tacendum: { command: NODE, args: [ENTRY, 'mcp', '--account', 'fixture-one'], env: { NAME: 'x' } },
      },
    });
    const plan = planMcpServersJson(input);
    expect(plan.change).toBe('none');
    expect(plan.notes).toEqual([EDITED_MCP_NOTE]);
    expect(plan.heldAccounts).toEqual(['fixture-one']);
  });

  it('MCP JSON: a same-name entry that runs another program, or the CLI some other way, is not ours and holds nothing', () => {
    for (const tacendum of [
      { command: '/usr/local/bin/other-server', args: ['mcp', '--account', 'fixture-one'] },
      { command: NODE, args: ['/opt/other/main.js', 'mcp', '--account', 'fixture-one'] },
      { command: 'node', args: [ENTRY, 'mcp', '--account', 'fixture-one'] },
      { command: ENTRY, args: ['mcp', '--account', 'fixture-one'] },
    ]) {
      const plan = planMcpServersJson(JSON.stringify({ mcpServers: { tacendum } }));
      expect(plan.change, JSON.stringify(tacendum)).toBe('none');
      expect(plan.notes).toEqual([FOREIGN_MCP_NOTE]);
      expect(plan.heldAccounts ?? []).toEqual([]);
    }
  });

  it('~/.claude.json: only an entry with the installer’s command and arguments is reported', () => {
    const ours = { type: 'stdio', command: NODE, args: [ENTRY, 'mcp', '--account', 'fixture-one'], env: {} };
    const report = reportClaudeJson(
      JSON.stringify({
        mcpServers: { tacendum: { command: 'docker', args: ['run', 'tacendum'] } },
        projects: {
          '/home/fixture/work': { mcpServers: { tacendum: ours } },
          '/home/fixture/other': { mcpServers: { tacendum: { command: '/usr/local/bin/tacendum-proxy' } } },
        },
      }),
    );
    expect(report.found).toEqual(['/home/fixture/work']);
  });

  it('the skill file goes only when it is exactly what an install wrote', () => {
    const installed = load('skill-crew-chat.installed.md');
    expect(installed).toBe(installedSkillText(INSTALLED_VOICE_BODIES[2] as string));
    for (const body of INSTALLED_VOICE_BODIES.slice(1)) {
      const text = installedSkillText(body);
      expect(planSkillFile(text).change).toBe('delete');
      expect(planSkillFile(crlf(text)).change).toBe('delete');
    }
    for (const text of [
      `${installed}\n## My own notes\n\nKeep these.\n`,
      installed.replace('rough ETA', 'rough estimate'),
    ]) {
      const plan = planSkillFile(text);
      expect(plan.change).toBe('none');
      expect(plan.entries).toEqual([]);
      expect(plan.notes).toEqual([EDITED_SKILL_NOTE]);
    }
  });

  it('every shipped instruction block is removed; prose inside the markers is not', () => {
    for (const body of INSTALLED_VOICE_BODIES) {
      const input = `# Mine\n\n${installedVoiceBlock(body)}\n`;
      const plan = planVoiceMarkdown(input);
      expectSound(input, plan);
      expect(plan.next).toBe('# Mine\n');
      const crlfInput = crlf(input);
      expect(planVoiceMarkdown(crlfInput).next).toBe('# Mine\r\n');
    }
    const block = installedVoiceBlock(INSTALLED_VOICE_BODIES[2] as string);
    for (const fenced of [
      block.replace('rough ETA', 'rough estimate'),
      block.replace('<!-- tacendum:crew-voice:end -->', 'My own rule: always cite tickets.\n<!-- tacendum:crew-voice:end -->'),
    ]) {
      const input = `# Mine\n\n${fenced}\n`;
      const plan = planVoiceMarkdown(input);
      expect(plan.refusal).toContain('not exactly what an install wrote');
      expect(plan.change).toBe('none');
    }
  });
});

describe('refusals are fixed sentences that change nothing and quote nothing', () => {
  const CANARY = 'teardowncanaryalpha';
  const cases: Array<[string, () => HostPlan]> = [
    ['invalid JSON', () => planClaudeSettings(`{"hooks": ${CANARY}}`)],
    ['a root that is not an object', () => planGeminiSettings(`["${CANARY}"]`)],
    ['hooks that is not an object', () => planCursorHooks(`{"hooks": "${CANARY}"}`)],
    ['a hook list that is not a list', () => planClaudeSettings(`{"hooks": {"Stop": {"${CANARY}": 1}}}`)],
    ['TOML with mixed line endings', () => codex(`a = "${CANARY}"\r\nb = 1\n`)],
    ['an unterminated TOML string', () => codex(`a = "${CANARY}\n`)],
    ['a dotted mcp_servers.tacendum key', () => codex(`mcp_servers.tacendum.command = "${CANARY}"\n`)],
    ['an array of mcp_servers tables', () => codex(`[[mcp_servers]]\nname = "${CANARY}"\n`)],
    [
      'a lone begin marker',
      () => planVoiceMarkdown(`<!-- tacendum:crew-voice:begin -->\n${CANARY}\n`),
    ],
    [
      'duplicated markers',
      () =>
        planVoiceMarkdown(
          `<!-- tacendum:crew-voice:begin -->\n## Chatting with your operator (tacendum crew-chat)\n${CANARY}\n<!-- tacendum:crew-voice:end -->\n<!-- tacendum:crew-voice:begin -->\n<!-- tacendum:crew-voice:end -->\n`,
        ),
    ],
    [
      'reversed markers',
      () =>
        planVoiceMarkdown(
          `<!-- tacendum:crew-voice:end -->\n${CANARY}\n<!-- tacendum:crew-voice:begin -->\n`,
        ),
    ],
    [
      'a marker pair around text teardown did not write',
      () =>
        planVoiceMarkdown(
          `<!-- tacendum:crew-voice:begin -->\n${CANARY}\n<!-- tacendum:crew-voice:end -->\n`,
        ),
    ],
  ];
  for (const [what, plan] of cases) {
    it(what, () => {
      const p = plan();
      expect(p.refusal).toBeDefined();
      expect(p.refusal).not.toContain(CANARY);
      expect(p.change).toBe('none');
      expect(p.splices).toEqual([]);
      expect(p.next).toBeUndefined();
    });
  }

  it('every Claude settings refusal holds every account back', () => {
    expect(planClaudeSettings(`{"hooks": ${CANARY}}`).blocksAll).toBe(true);
    expect(planGeminiSettings(`{"hooks": ${CANARY}}`).blocksAll).toBeUndefined();
  });

  it('a refusal names the file when given its path', () => {
    const p = planCursorHooks('{', '/home/fixture/.cursor/hooks.json');
    expect(p.refusal).toBe('/home/fixture/.cursor/hooks.json is not valid JSON; teardown changed nothing in it');
  });
});

describe('the Codex notifier is restored exactly, through a TOML encoder that cannot break the file', () => {
  const wrap = (previous: unknown[]): string =>
    `model = "fixture-model"\n${managedLine({ v: 1, account: 'fixture-one', previous })}\n\n[profiles.fixture]\nmodel = "x"\n`;

  it('a previous notifier without environment comes back as itself', () => {
    const input = wrap([{ argv: ['/usr/local/bin/notifier', '--from', 'codex'] }]);
    const plan = codex(input);
    expectSound(input, plan);
    expect(plan.intendedNotifyArgv).toEqual(['/usr/local/bin/notifier', '--from', 'codex']);
    expect(plan.restoredEnvCount).toBe(0);
    expect(plan.next).toContain('notify = ["/usr/local/bin/notifier", "--from", "codex"]\n');
  });

  it('a previous notifier with environment comes back through /usr/bin/env, counted and never quoted', () => {
    const input = wrap([
      { argv: ['/usr/local/bin/notifier'], env: { CHANNEL_NAME: 'quietvalueone', SECOND_NAME: 'quietvaluetwo' } },
    ]);
    const plan = codex(input);
    expectSound(input, plan);
    expect(plan.intendedNotifyArgv).toEqual([
      '/usr/bin/env',
      'CHANNEL_NAME=quietvalueone',
      'SECOND_NAME=quietvaluetwo',
      '/usr/local/bin/notifier',
    ]);
    expect(plan.restoredEnvCount).toBe(2);
    const words = JSON.stringify({ refusal: plan.refusal, notes: plan.notes, entries: plan.entries });
    for (const secret of ['CHANNEL_NAME', 'SECOND_NAME', 'quietvalueone', 'quietvaluetwo']) {
      expect(words).not.toContain(secret);
    }
  });

  const tricky = ['line\nbreak', 'tab\there', 'say "hi"', 'back\\slash', 'ctl\u0001x', 'del\u007fx', 'café 日本'];
  it('newline, tab, quote, backslash, U+0001, U+007F and non-ASCII round-trip in argv and environment', () => {
    const input = wrap([{ argv: ['/usr/local/bin/notifier', ...tricky], env: { TRICKY: tricky.join('|') } }]);
    const plan = codex(input);
    expectSound(input, plan);
    const expected = ['/usr/bin/env', `TRICKY=${tricky.join('|')}`, '/usr/local/bin/notifier', ...tricky];
    expect(plan.intendedNotifyArgv).toEqual(expected);
    const next = plan.next as string;
    const notifyLine = next.split('\n').find(l => l.startsWith('notify = ')) as string;
    expect(parseCodexNotifyArgv(notifyLine)).toEqual(expected);
    const split = splitTomlLines(next);
    expect(split).not.toBeNull();
    const scan = scanTomlStructure((split as { lines: string[] }).lines);
    expect(scan.malformedAt).toBeNull();
    expect(scan.openAtEof).toBe(false);
    for (const s of tricky) {
      const encoded = tomlBasicString(s) as string;
      // No raw control character survives the encoder.
      expect([...encoded].some(ch => ch.charCodeAt(0) < 0x20 || ch.charCodeAt(0) === 0x7f)).toBe(false);
      expect(parseTomlStringAssignment(`x = ${encoded}`)).toBe(s);
    }
  });

  it('an unpaired surrogate is a refusal', () => {
    expect(tomlBasicString('a\ud800b')).toBeNull();
    expect(tomlBasicString('a\udc00b')).toBeNull();
    expect(tomlBasicString('a😀b')).toBe('"a😀b"');
    const plan = codex(wrap([{ argv: ['/usr/local/bin/notifier', 'a\ud800b'] }]));
    expect(plan.refusal).toBeDefined();
    expect(plan.change).toBe('none');
  });

  it('a previous notifier whose program contains "=" cannot go through env: refusal', () => {
    const plan = codex(wrap([{ argv: ['/opt/a=b/notifier'], env: { CHANNEL_NAME: 'x' } }]));
    expect(plan.refusal).toBeDefined();
    expect(plan.change).toBe('none');
  });

  it('no previous notifier: the assignment goes', () => {
    const input = wrap([]);
    const plan = codex(input);
    expectSound(input, plan);
    expect(plan.next).toBe('model = "fixture-model"\n\n[profiles.fixture]\nmodel = "x"\n');
    expect(plan.intendedNotifyArgv).toBeUndefined();
  });

  it('the direct form goes', () => {
    const input = `notify = ["${NODE}", "${ENTRY}", "notify", "--hook", "codex", "--account", "fixture-two"]\nmodel = "x"\n`;
    const plan = codex(input);
    expect(plan.entries).toEqual([{ kind: 'codex-notify', account: 'fixture-two' }]);
    expectSound(input, plan);
    expect(plan.next).toBe('model = "x"\n');
  });

  it('a reflowed multi-line notify goes whole', () => {
    const input = [
      'notify = [',
      `  "${NODE}",`,
      `  "${ENTRY}",`,
      '  "notify", "--hook", "codex", "--account", "fixture-one",',
      ']',
      'model = "x"',
      '',
    ].join('\n');
    const plan = codex(input);
    expectSound(input, plan);
    expect(plan.next).toBe('model = "x"\n');
  });

  it('a notifier still running the hand-installed script blocks every account, and the refusal gives the remedy', () => {
    const path = `${HOME}/.codex/config.toml`;
    const plan = planCodexConfig(load('codex-config.legacy.pristine.toml'), LEGACY, path);
    expect(plan.refusal).toBe(
      `${path} still runs the hand-installed Tacendum notifier script, so teardown changed ` +
        'nothing. Replace its notify line with your previous notifier (a copy of config.toml ' +
        'made before Tacendum was installed holds it), or delete that line, then run teardown ' +
        'again',
    );
    expect(plan.blocksAll).toBe(true);
    expect(plan.legacyDispatcherWired).toBe(true);
    expect(plan.change).toBe('none');
  });

  it('a file holding only our notifier is deleted', () => {
    const input = `${managedLine({ v: 1, account: 'fixture-one', previous: [] })}\n`;
    const plan = codex(input);
    expect(plan.change).toBe('delete');
    expectSound(input, plan);
  });
});

describe('Codex MCP tables', () => {
  const table = [
    '[mcp_servers.tacendum]',
    `command = "${NODE}"`,
    `args = ["${ENTRY}", "mcp", "--account", "fixture-one"]`,
  ].join('\n');

  it('a table someone gave a [mcp_servers.tacendum.*] sub-table is left whole, and its account is held', () => {
    // No installer wrote a sub-table: whatever is in it was added by hand.
    const input = `model = "x"\n\n${table}\n\n[mcp_servers.tacendum.env]\nTOKEN_NAME = "quietvalue"\n\n[profiles.fixture]\nmodel = "y"\n`;
    const plan = codex(input);
    expect(plan.change).toBe('none');
    expect(plan.splices).toEqual([]);
    expect(plan.refusal).toContain('changed after it was installed');
    expect(plan.entries).toEqual([{ kind: 'codex-mcp-table', account: 'fixture-one' }]);
  });

  it('a table with a field the installer never wrote is left whole', () => {
    for (const extra of ['startup_timeout_sec = 30', 'env = { TOKEN_NAME = "quietvalue" }', '# my own note']) {
      const input = `model = "x"\n\n[mcp_servers.tacendum]\ncommand = "${NODE}"\n${extra}\nargs = ["${ENTRY}", "mcp", "--account", "fixture-one"]\n`;
      const plan = codex(input);
      expect(plan.change, extra).toBe('none');
      expect(plan.refusal, extra).toContain('changed after it was installed');
    }
  });

  it('a table that runs the CLI with other arguments is left whole', () => {
    const input = `[mcp_servers.tacendum]\ncommand = "${NODE}"\nargs = ["${ENTRY}", "mcp", "--account", "fixture-one", "--notify-owner"]\n`;
    const plan = codex(input);
    expect(plan.change).toBe('none');
    expect(plan.refusal).toContain('changed after it was installed');
  });

  it('a sub-table with no owned table above it is left and reported', () => {
    const input = 'model = "x"\n\n[mcp_servers.tacendum.env]\nTOKEN_NAME = "quietvalue"\n';
    const plan = codex(input);
    expect(plan.change).toBe('none');
    expect(plan.notes).toEqual([LONE_SUBTABLE_NOTE]);
  });

  it('comments after the last assignment stay; at end of file the blank line before the header goes', () => {
    const middle = `model = "x"\n\n${table}\n\n# notes about the next table\n[profiles.fixture]\nmodel = "y"\n`;
    const middlePlan = codex(middle);
    expectSound(middle, middlePlan);
    expect(middlePlan.next).toBe('model = "x"\n\n# notes about the next table\n[profiles.fixture]\nmodel = "y"\n');

    const last = `model = "x"\n\n${table}\n`;
    const lastPlan = codex(last);
    expectSound(last, lastPlan);
    expect(lastPlan.next).toBe('model = "x"\n');
  });

  it('a table whose command is the CLI file itself, which no installer wrote, is left and reported', () => {
    const input = `[mcp_servers.tacendum]\ncommand = "/opt/Example Tools/packages/cli/dist/main.js"\nargs = ["mcp", "--account", "fixture-one"]\n`;
    const plan = codex(input);
    expect(plan.entries).toEqual([]);
    expect(plan.change).toBe('none');
    expect(plan.notes).toEqual([FOREIGN_TABLE_NOTE]);
  });

  it('the installer’s own comment line inside the table goes with it', () => {
    const input = `model = "x"\n\n[mcp_servers.tacendum]\n# The tacendum MCP server has no send capability and makes no network calls.\ncommand = "${NODE}"\nargs = ["${ENTRY}", "mcp", "--account", "fixture-one"]\n`;
    const plan = codex(input);
    expectSound(input, plan);
    expect(plan.next).toBe('model = "x"\n');
  });

  it('comment lines left from a pasted printed block are named, never removed', () => {
    const input = [
      'model = "x"',
      '',
      `# merge into: ${HOME}/.codex/config.toml`,
      '# As configured here the tacendum MCP server has no send capability and makes no network calls.',
      table,
      '',
    ].join('\n');
    const plan = codex(input);
    expectSound(input, plan);
    expect(plan.notes).toEqual([PASTED_COMMENT_NOTE]);
    expect(plan.next).toContain(`# merge into: ${HOME}/.codex/config.toml\n`);
    expect(PASTED_COMMENT_NOTE).toContain('# merge into:');
    // The installer's own comment line between the table's header and its
    // last setting goes with the table (the test above); the note says that
    // is the only place a comment line is removed.
    expect(PASTED_COMMENT_NOTE).toContain(
      "teardown removes a comment line only between the table's header and its last setting",
    );
  });

  it('a notifier in a form no installer wrote is left, said, and holds its account', () => {
    for (const argv of [
      ['tacendum', 'notify', '--hook', 'codex', '--account', 'fixture-one'],
      [NODE, '/opt/other/main.js', 'notify', '--hook', 'codex', '--account', 'fixture-one'],
      [NODE, ENTRY, 'notify', '--hook', 'codex', '--account', 'fixture-one', '--title', 'x'],
    ]) {
      const input = `notify = ${JSON.stringify(argv)}\nmodel = "x"\n`;
      const plan = codex(input);
      expect(plan.change, argv.join(' ')).toBe('none');
      expect(plan.notes).toEqual([NOTIFY_LOOKALIKE_NOTE]);
      expect(plan.heldAccounts).toEqual(['fixture-one']);
    }
  });

  it('a managed notifier run by another program is a notifier teardown cannot read', () => {
    const encoded = Buffer.from(JSON.stringify({ v: 1, account: 'fixture-one', previous: [] }), 'utf8').toString('base64url');
    const input = `notify = ${JSON.stringify([NODE, '/opt/other/main.js', 'codex-notify-dispatch', '--plan-v1', encoded])}\n`;
    const plan = codex(input);
    expect(plan.refusal).toContain('has a Tacendum notifier this teardown cannot read');
    expect(plan.entries).toEqual([{ kind: 'codex-notify', account: 'fixture-one' }]);
  });
});

describe('the pre-write check rejects a plan that does not hold', () => {
  it('a result with a byte changed outside the planned edits', () => {
    const input = load('claude-settings.installed.json');
    const plan = planClaudeSettings(input);
    expect(checkPlan(input, { ...plan, next: `${plan.next as string} ` })).not.toBeNull();
  });

  it('a result that still holds an owned entry', () => {
    const input = load('cursor-hooks.installed.json');
    const plan = planCursorHooks(input);
    expect(checkPlan(input, { ...plan, next: input, splices: [] })).toBe(
      'the result still holds an entry teardown removes',
    );
  });

  it('a restored notifier whose argv differs from the one intended', () => {
    const input = load('codex-config.foreign-notify.installed.toml');
    const plan = codex(input);
    expect(checkPlan(input, plan)).toBeNull();
    expect(
      checkPlan(input, { ...plan, intendedNotifyArgv: ['/usr/local/bin/notifier', '--from', 'elsewhere'] }),
    ).toBe('the restored notifier reads back differently');
  });

  it('a result with two top-level notify keys', () => {
    const input = 'notify = ["/usr/local/bin/notifier"]\n';
    const forged: HostPlan = {
      format: 'codex-config',
      change: 'rewrite',
      next: `notify = ["/usr/local/bin/other"]\n${input}`,
      splices: [{ start: 0, end: 0, insert: 'notify = ["/usr/local/bin/other"]\n' }],
      entries: [],
      notes: [],
      legacyDispatcherPath: LEGACY,
      intendedNotifyArgv: ['/usr/local/bin/other'],
    };
    expect(checkPlan(input, forged)).not.toBeNull();
  });

  it('a JSON result that drops a foreign entry', () => {
    const input = load('claude-desktop-config.installed.json');
    const plan = planMcpServersJson(input);
    const next = (plan.next as string).replace('"globalShortcut": ""', '"globalShortcut": "x"');
    expect(checkPlan(input, { ...plan, next })).not.toBeNull();
  });
});

describe('the hand-installed notifier script is recognized by its bytes', () => {
  const bytes = readFileSync(join(FIXTURES, 'codex-legacy-dispatcher.py'));
  it('matching bytes are recognized; one changed byte is not', () => {
    expect(isLegacyDispatcher(bytes, DISPATCHER_SHA256)).toBe(true);
    const changed = Buffer.from(bytes);
    changed[0] = (changed[0] as number) ^ 1;
    expect(isLegacyDispatcher(changed, DISPATCHER_SHA256)).toBe(false);
    // The recorded digest is a different script's.
    expect(isLegacyDispatcher(bytes)).toBe(false);
  });
});

describe('login-service names', () => {
  const variants = ['listen', 'attend', 'review-peer', 'calls'] as const;
  const long = `a${'b'.repeat(31)}`;
  for (const variant of variants) {
    it(`${variant} on macOS and Linux`, () => {
      expect(parseUnitName('darwin', `com.miranatechnologies.tacendum.${variant}.${long}.plist`)).toEqual({
        variant,
        account: long,
        label: `com.miranatechnologies.tacendum.${variant}.${long}`,
      });
      expect(parseUnitName('linux', `tacendum-${variant}-${long}.service`)).toEqual({
        variant,
        account: long,
        label: `tacendum-${variant}-${long}.service`,
      });
    });
  }

  it('review-peer is never split at its hyphen', () => {
    expect(parseUnitName('linux', 'tacendum-review-peer-fixture-one.service')).toMatchObject({
      variant: 'review-peer',
      account: 'fixture-one',
    });
  });

  it('foreign names are not ours', () => {
    expect(parseUnitName('darwin', 'com.other.listen.x.plist')).toBeNull();
    expect(parseUnitName('linux', 'tacendum-listen-bad name.service')).toBeNull();
    expect(parseUnitName('darwin', `com.miranatechnologies.tacendum.listen.${long}c.plist`)).toBeNull();
    expect(parseUnitName('linux', `tacendum-listen-${long}c.service`)).toBeNull();
    expect(parseUnitName('linux', 'tacendum-review-x.service')).toBeNull();
    expect(parseUnitName('win32', 'tacendum-listen-x.service')).toBeNull();
  });

  it('every unit fixture is named for a reserved fixture account and declares its own label', () => {
    const plists = readdirSync(join(FIXTURES, 'launchd'));
    const units = readdirSync(join(FIXTURES, 'systemd'));
    expect(plists.length).toBeGreaterThan(0);
    expect(units.length).toBeGreaterThan(0);
    for (const name of plists) {
      const parsed = parseUnitName('darwin', name);
      expect(parsed?.account.startsWith('fixture-')).toBe(true);
      expect(plistDeclaresLabel(load(`launchd/${name}`), parsed?.label as string)).toBe(true);
    }
    for (const name of units) {
      expect(parseUnitName('linux', name)?.account.startsWith('fixture-')).toBe(true);
    }
  });

  it('every unit fixture is the service its name names, running the program an install wrote', () => {
    const fixtures = [
      ...readdirSync(join(FIXTURES, 'launchd')).map((n) => ['darwin', `launchd/${n}`, n] as const),
      ...readdirSync(join(FIXTURES, 'systemd')).map((n) => ['linux', `systemd/${n}`, n] as const),
    ];
    expect(fixtures).toHaveLength(14);
    for (const [platform, file, name] of fixtures) {
      const unit = parseUnitName(platform, name);
      expect(unit, file).not.toBeNull();
      expect(unitOwnership(platform, load(file), unit as UnitName), file).toBe('owned');
    }
  });

  it('a file that only has a Tacendum service name does not declare itself', () => {
    const plist = parseUnitName('darwin', 'com.miranatechnologies.tacendum.listen.fixture-one.plist') as UnitName;
    expect(
      unitOwnership('darwin', '<plist><dict><key>Label</key><string>com.example.mine</string></dict></plist>\n', plist),
    ).toBe('foreign');
    const unit = parseUnitName('linux', 'tacendum-listen-fixture-one.service') as UnitName;
    expect(unitOwnership('linux', '[Unit]\nDescription=my own wrapper\n[Service]\nExecStart=/usr/bin/true\n', unit)).toBe(
      'foreign',
    );
    // Another account's or another variant's description is not this unit's.
    const other = load('systemd/tacendum-listen-fixture-two.service');
    expect(unitOwnership('linux', other, unit)).toBe('foreign');
    const attend = load('systemd/tacendum-attend-fixture-one.service');
    expect(unitOwnership('linux', attend, unit)).toBe('foreign');
  });

  it('a unit that declares itself but runs another program, or other arguments, was changed: it is not stopped', () => {
    const plistName = 'com.miranatechnologies.tacendum.listen.fixture-one.plist';
    const plist = parseUnitName('darwin', plistName) as UnitName;
    const installedPlist = load(`launchd/${plistName}`);
    for (const changed of [
      installedPlist.replace(`<string>${ENTRY}</string>`, '<string>/usr/local/bin/other-agent</string>'),
      installedPlist.replace(`<string>${HOME}/node/bin/node</string>`, '<string>/usr/local/bin/python3</string>'),
      installedPlist.replace('<string>--plain</string>', '<string>--plain</string>\n      <string>--verbose</string>'),
    ]) {
      expect(changed).not.toBe(installedPlist);
      expect(unitOwnership('darwin', changed, plist)).toBe('modified');
    }
    const unitName = 'tacendum-listen-fixture-one.service';
    const unit = parseUnitName('linux', unitName) as UnitName;
    const installedUnit = load(`systemd/${unitName}`);
    for (const changed of [
      installedUnit.replace(`${ENTRY} listen`, '/usr/local/bin/other-agent listen'),
      installedUnit.replace('--plain', '--plain --verbose'),
      `${installedUnit}ExecStart=/usr/bin/true\n`,
    ]) {
      expect(changed).not.toBe(installedUnit);
      expect(unitOwnership('linux', changed, unit)).toBe('modified');
    }
  });

  it('quoted systemd words and escaped plist strings read back as the installer wrote them', () => {
    const unit = parseUnitName('linux', 'tacendum-calls-fixture-one.service') as UnitName;
    // node at "/opt/Example Tools/100%/node": quoted for the space, % doubled.
    const text =
      '[Unit]\nDescription=Tacendum calls (fixture-one) — calls\n\n[Service]\n' +
      'ExecStart="/opt/Example Tools/100%%/node" "/opt/Example Tools/packages/cli/dist/main.js" listen fixture-one --calls --auto-decline --seconds 0 --plain\n';
    expect(unitOwnership('linux', text, unit)).toBe('owned');
    const plist = parseUnitName('darwin', 'com.miranatechnologies.tacendum.attend.fixture-one.plist') as UnitName;
    const xml =
      '<plist version="1.0">\n  <dict>\n    <key>Label</key><string>com.miranatechnologies.tacendum.attend.fixture-one</string>\n' +
      '    <key>ProgramArguments</key>\n    <array>\n      <string>/opt/R&amp;D/node</string>\n' +
      '      <string>/opt/R&amp;D/packages/cli/dist/main.js</string>\n      <string>attend</string>\n' +
      '      <string>run</string>\n      <string>fixture-one</string>\n      <string>--plain</string>\n    </array>\n  </dict>\n</plist>\n';
    expect(unitOwnership('darwin', xml, plist)).toBe('owned');
  });

  it('a unit’s TACENDUM_HOME is read back when it sets one', () => {
    expect(
      unitTacendumHome('darwin', load('launchd/com.miranatechnologies.tacendum.listen.fixture-one.plist')),
    ).toBe(`${HOME}/.tacendum`);
    expect(
      unitTacendumHome('darwin', load('launchd/com.miranatechnologies.tacendum.listen.fixture-human.plist')),
    ).toBeNull();
    expect(unitTacendumHome('linux', load('systemd/tacendum-listen-fixture-one.service'))).toBe(
      `${HOME}/.tacendum`,
    );
    expect(unitTacendumHome('linux', 'Environment="TACENDUM_HOME=/home/a b/100%%"\n')).toBe('/home/a b/100%');
    expect(unitTacendumHome('linux', load('systemd/tacendum-listen-fixture-human.service'))).toBeNull();
  });
});

describe('the read-only ~/.claude.json report', () => {
  it('reports top-level and project entries an install wrote and lists absolute project paths', () => {
    const ours = { command: NODE, args: [ENTRY, 'mcp', '--account', 'fixture-one'] };
    const report = reportClaudeJson(
      JSON.stringify({
        mcpServers: { tacendum: ours },
        projects: {
          '/home/fixture/work': { mcpServers: { tacendum: { type: 'stdio', ...ours, env: {} } } },
          '/home/fixture/other': { mcpServers: { tacendum: { command: 'x' } } },
          relative: {},
        },
      }),
    );
    expect(report).toEqual({
      readable: true,
      found: ['top-level', '/home/fixture/work'],
      projectDirs: ['/home/fixture/work', '/home/fixture/other'],
    });
  });

  it('an unparseable file is reported, never refused', () => {
    expect(reportClaudeJson('{')).toEqual({ readable: false, found: [], projectDirs: [] });
  });
});

/** A small seeded generator, so the property check is the same every run. */
function prng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe('the JSON span editor, over 200 seeded random documents', () => {
  it('keeps every foreign byte and comment and leaves nothing of ours', () => {
    const rand = prng(0x5eed1);
    const pick = <T,>(items: readonly T[]): T => items[Math.floor(rand() * items.length)] as T;
    let commentCount = 0;
    const gap = (): string => {
      const roll = rand();
      if (roll < 0.15) {
        commentCount += 1;
        return ` /* note ${commentCount} */ `;
      }
      if (roll < 0.25) {
        commentCount += 1;
        return ` // note ${commentCount}\n`;
      }
      return pick(['', ' ', '\n  ', '\t', '\r\n']);
    };
    const emit = (value: unknown): string => {
      if (Array.isArray(value)) {
        return `[${gap()}${value.map(v => `${emit(v)}${gap()}`).join(`,${gap()}`)}]`;
      }
      if (value !== null && typeof value === 'object') {
        const members = Object.entries(value).map(
          ([k, v]) => `${gap()}${JSON.stringify(k)}${gap()}:${gap()}${emit(v)}${gap()}`,
        );
        return `{${members.join(',')}}`;
      }
      return JSON.stringify(value);
    };
    // The forms an install wrote: the current one in AfterAgent, the first
    // one in Stop. In SubagentStop (no installer wrote there), or as a flat
    // element holding the command, it is a form no installer wrote: left,
    // with a note.
    const ourHook = (listName: string): Record<string, unknown> => {
      const hook = geminiHook(pick(['fixture-one', 'fixture-two']));
      return listName === 'Stop' ? { ...hook, async: true, timeout: 10 } : hook;
    };
    const foreignHook = (): Record<string, unknown> => ({
      type: 'command',
      command: pick(['/usr/local/bin/notifier', '/usr/local/bin/notifier --event "done"', 'echo café']),
    });
    let planted = 0;
    for (let doc = 0; doc < 200; doc += 1) {
      const hooks: Record<string, unknown> = {};
      for (const listName of ['AfterAgent', 'Stop', 'SubagentStop']) {
        if (rand() < 0.3) continue;
        const list: unknown[] = [];
        const size = 1 + Math.floor(rand() * 3);
        for (let k = 0; k < size; k += 1) {
          const shape = rand();
          if (shape < 0.3) list.push({ hooks: [ourHook(listName)] });
          else if (shape < 0.5) list.push({ hooks: [foreignHook(), ourHook(listName)] });
          else if (shape < 0.6) list.push({ command: ourHook(listName).command });
          else list.push({ matcher: 'x', hooks: [foreignHook()] });
        }
        hooks[listName] = list;
      }
      const root: Record<string, unknown> = {};
      if (rand() < 0.5) root.theme = pick(['Default', 'dark é', 'x"y']);
      if (rand() < 0.5) root.limits = [1e3, -0.5, true, null, { nested: [] }];
      root.hooks = hooks;
      if (rand() < 0.5) root.tail = { a: 1 };
      const input = `${gap()}${emit(root)}${gap()}\n`;
      const plan = planGeminiSettings(input);
      expect(plan.refusal).toBeUndefined();
      if (plan.entries.length === 0) {
        expect(plan.change).toBe('none');
        continue;
      }
      planted += 1;
      expect(checkPlan(input, plan), input).toBeNull();
      expect(applySplices(input, plan.splices)).toBe(plan.next);
      expect(planGeminiSettings(plan.next as string).entries).toEqual([]);
    }
    // The property is only worth something if most documents carried ours.
    expect(planted).toBeGreaterThan(100);
  });
});

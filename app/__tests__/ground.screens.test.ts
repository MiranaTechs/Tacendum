/**
 * EVERY GROUPED SCREEN SAYS SO.
 *
 * A screen that paints the grouped ground (`groupedList(t)`) stands its
 * content under a `GroundProvider` with `ground="grouped"`, so that a header,
 * a field or a card inside it knows which ground is behind it and draws to
 * stand off it. A screen that paints the ground and forgets the provider
 * draws its header's top inset and its fields as if it stood on the page.
 *
 * This file reads every source file under `app/src/screens` and fails,
 * naming the file, where `groupedList(` is called and no `<GroundProvider>`
 * stands anywhere in the same file. Why an AST walk and not a grep: a grep
 * reads comments as code, and a comment that mentions either name must not
 * count.
 *
 * The scanner is split from the file reader so planted source goes through
 * the same predicate: the fixtures below prove it reports a screen without a
 * provider and stays quiet on one with a provider or one that only mentions
 * the names in a comment.
 */

// This file imports nothing, so the export makes it a module: otherwise its
// top-level consts share the global script scope with the other require()-
// style repo readers in this directory.
export {};

// The app's tsconfig types only `jest`, so node's modules are absent from the
// type environment though present at runtime: the same idiom the other
// source scans in this directory use to read repo files.
const { readFileSync, readdirSync, statSync } = require('fs') as {
  readFileSync: (path: string, encoding: string) => string;
  readdirSync: (path: string) => string[];
  statSync: (path: string) => { isDirectory: () => boolean };
};
const { join, relative } = require('path') as {
  join: (...parts: string[]) => string;
  relative: (from: string, to: string) => string;
};
const ts = require('typescript') as any;
declare const __dirname: string;

const APP_ROOT = join(__dirname, '..');

/**
 * Files under `app/src/screens` that paint the grouped ground and stand
 * under no provider, each with the reason. An entry that no longer paints
 * the grouped ground, or that now has a provider, fails below, so the list
 * cannot go stale.
 */
const WITHOUT_PROVIDER: ReadonlyArray<{ file: string; reason: string }> = [
  {
    file: 'src/screens/ChatListScreen.tsx',
    reason:
      'the list stands on the page; the grouped ground is painted only under a row\u2019s action drawer and its two confirmations, and nothing in them reads the ground',
  },
  {
    file: 'src/screens/ChatThreadScreen.tsx',
    reason:
      'the conversation stands on its own ground; the grouped ground is painted only under the composer\u2019s attach drawer, and nothing in it reads the ground',
  },
];

/** Whether `source` calls `groupedList(` and whether it draws a `<GroundProvider>`. */
function scanGround(file: string, source: string): { paints: boolean; provider: boolean } {
  const sf = ts.createSourceFile(
    file,
    source,
    ts.ScriptTarget.Latest,
    true,
    file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  let paints = false;
  let provider = false;
  const visit = (node: any) => {
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === 'groupedList'
    ) {
      paints = true;
    }
    if (
      (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) &&
      ts.isIdentifier(node.tagName) &&
      node.tagName.text === 'GroundProvider'
    ) {
      provider = true;
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return { paints, provider };
}

/** Every source file under app/src/screens, relative to `app/`. */
function screenFiles(): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const full = join(dir, name);
      if (statSync(full).isDirectory()) walk(full);
      else if (/\.tsx?$/.test(name)) out.push(relative(APP_ROOT, full).split('\\').join('/'));
    }
  };
  walk(join(APP_ROOT, 'src', 'screens'));
  return out;
}

function scanScreens(): { file: string; paints: boolean; provider: boolean }[] {
  return screenFiles().map(file => ({
    file,
    ...scanGround(file, readFileSync(join(APP_ROOT, file), 'utf8')),
  }));
}

describe('a screen that paints the grouped ground stands under a GroundProvider', () => {
  test('every such screen has a provider, or a listed reason', () => {
    const screens = scanScreens();
    // The walk read the screens, and found the grouped ones.
    expect(screens.length).toBeGreaterThanOrEqual(30);
    expect(screens.filter(s => s.paints && s.provider).length).toBeGreaterThanOrEqual(5);
    const listed = new Set(WITHOUT_PROVIDER.map(e => e.file));
    const missing = screens
      .filter(s => s.paints && !s.provider && !listed.has(s.file))
      .map(s => s.file);
    expect(missing).toEqual([]);
  });

  test('every listed screen still paints the grouped ground without a provider, with its reason', () => {
    const screens = new Map(scanScreens().map(s => [s.file, s]));
    for (const entry of WITHOUT_PROVIDER) {
      expect(entry.reason.trim()).not.toBe('');
      const screen = screens.get(entry.file);
      expect([entry.file, screen?.paints, screen?.provider]).toEqual([
        entry.file,
        true,
        false,
      ]);
    }
  });

  test('the scanner reports a screen that paints the grouped ground with no provider', () => {
    const planted = [
      'export function Planted() {',
      '  const t = useTheme();',
      '  return <View style={groupedList(t)}><Text>Rows</Text></View>;',
      '}',
    ].join('\n');
    expect(scanGround('planted.tsx', planted)).toEqual({ paints: true, provider: false });
  });

  test('the scanner sees a provider, and does not read names in a comment', () => {
    const withProvider = [
      'export function Planted() {',
      '  const t = useTheme();',
      '  return (',
      '    <GroundProvider ground="grouped">',
      '      <View style={groupedList(t)} />',
      '    </GroundProvider>',
      '  );',
      '}',
    ].join('\n');
    expect(scanGround('planted.tsx', withProvider)).toEqual({ paints: true, provider: true });
    const commentOnly = [
      '// groupedList(t) is painted under <GroundProvider> elsewhere.',
      'export const x = 1;',
    ].join('\n');
    expect(scanGround('planted.tsx', commentOnly)).toEqual({ paints: false, provider: false });
  });
});

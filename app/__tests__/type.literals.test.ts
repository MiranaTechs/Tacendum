/**
 * TYPE COMES FROM THE TABLE.
 *
 * Every size, weight, line height, letter spacing and face the app draws
 * text with is a role in `app/src/theme.ts` (`t.type.*`). A literal written
 * beside a Text (`fontSize: 15`, `fontWeight: '600'`) does not follow the
 * table when it changes, so one screen keeps the old scale while the rest
 * moves. This file reads every production source file except the table
 * itself and fails, naming the file and line, on any of the five type
 * properties whose value is a number or string literal.
 *
 * What is not a finding: a value computed from something else, such as a
 * letter size derived from a circle's diameter (`size * 0.42`), a named
 * constant (`DIGIT_SIZE`), or a read of a role (`t.type.body.fontSize`).
 * Those either follow the table or follow the shape they are drawn in.
 *
 * Why an AST walk and not a grep: a grep cannot tell `fontSize: 15` from
 * `fontSize: 15 * scale`, and it reads comments as code. The walk reads the
 * value of each property and names exactly the ones that are literals.
 *
 * The scanner is split from the file reader so planted source goes through
 * the same predicate: the fixtures below prove it reports a literal of each
 * property and stays quiet on reads and computed sizes.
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

/** The five properties a type role sets. */
const TYPE_PROPS: readonly string[] = [
  'fontSize',
  'fontWeight',
  'lineHeight',
  'letterSpacing',
  'fontFamily',
];

/**
 * Places where a literal must stay. Each entry names the file (relative to
 * `app/`), the property, and one sentence saying why. An entry that no
 * longer matches a literal in its file fails below, so the list cannot go
 * stale. Empty: every type value in the app is read from the table or
 * computed from a shape.
 */
const ALLOWED: ReadonlyArray<{ file: string; prop: string; reason: string }> =
  [];

interface Finding {
  file: string;
  line: number;
  prop: string;
  text: string;
}

/** Strips what does not change a value: parentheses, `as`, `satisfies`, `!`. */
function unwrap(node: any): any {
  let n = node;
  for (;;) {
    if (ts.isParenthesizedExpression(n) || ts.isAsExpression(n) || ts.isNonNullExpression(n)) {
      n = n.expression;
    } else if (ts.isTypeAssertionExpression?.(n)) {
      n = n.expression;
    } else if (ts.isSatisfiesExpression?.(n)) {
      n = n.expression;
    } else {
      return n;
    }
  }
}

/** A number or string written out, including a signed number. A choice
 * between values (`a ? 15 : 17`) is a literal when either value is. */
function isLiteral(node: any): boolean {
  const n = unwrap(node);
  if (
    ts.isNumericLiteral(n) ||
    ts.isStringLiteral(n) ||
    ts.isNoSubstitutionTemplateLiteral(n)
  ) {
    return true;
  }
  if (
    ts.isPrefixUnaryExpression(n) &&
    (n.operator === ts.SyntaxKind.MinusToken || n.operator === ts.SyntaxKind.PlusToken)
  ) {
    return ts.isNumericLiteral(unwrap(n.operand));
  }
  if (ts.isConditionalExpression(n)) {
    return isLiteral(n.whenTrue) || isLiteral(n.whenFalse);
  }
  return false;
}

/** The property's name, for a plain or quoted key; null for a computed one. */
function propName(name: any): string | null {
  if (ts.isIdentifier(name) || ts.isStringLiteral(name)) return name.text as string;
  return null;
}

/**
 * Every type property in `source`, and the ones whose value is a literal.
 * `seen` counts the properties read, so a scan that silently parses nothing
 * cannot pass by finding nothing.
 */
function scanTypeLiterals(
  file: string,
  source: string,
): { findings: Finding[]; seen: number } {
  const sf = ts.createSourceFile(
    file,
    source,
    ts.ScriptTarget.Latest,
    true,
    file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const findings: Finding[] = [];
  let seen = 0;
  const visit = (node: any) => {
    if (ts.isPropertyAssignment(node)) {
      const name = propName(node.name);
      if (name !== null && TYPE_PROPS.includes(name)) {
        seen += 1;
        if (isLiteral(node.initializer)) {
          const { line } = sf.getLineAndCharacterOfPosition(node.getStart(sf));
          findings.push({
            file,
            line: line + 1,
            prop: name,
            text: node.getText(sf),
          });
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return { findings, seen };
}

/** Every production source file but the table: app/src recursively, plus
 * App.tsx, as paths relative to `app/`. */
function productionFiles(): string[] {
  const out: string[] = ['App.tsx'];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const full = join(dir, name);
      if (statSync(full).isDirectory()) walk(full);
      else if (/\.tsx?$/.test(name)) out.push(relative(APP_ROOT, full).split('\\').join('/'));
    }
  };
  walk(join(APP_ROOT, 'src'));
  return out.filter(f => f !== 'src/theme.ts');
}

function scanTree(): { findings: Finding[]; seen: number; files: number } {
  const files = productionFiles();
  const findings: Finding[] = [];
  let seen = 0;
  for (const file of files) {
    const result = scanTypeLiterals(file, readFileSync(join(APP_ROOT, file), 'utf8'));
    findings.push(...result.findings);
    seen += result.seen;
  }
  return { findings, seen, files: files.length };
}

const allowedFor = (f: Finding) =>
  ALLOWED.some(a => a.file === f.file && a.prop === f.prop);

describe('type in the app comes from the type table', () => {
  test('no source file outside the table writes a size, weight, line height, letter spacing or face as a literal', () => {
    const { findings, seen, files } = scanTree();
    // The walk read the tree: the app has well over a hundred source files,
    // and its computed letter sizes are type properties the walk must see.
    expect(files).toBeGreaterThanOrEqual(100);
    expect(seen).toBeGreaterThanOrEqual(10);
    const unexplained = findings
      .filter(f => !allowedFor(f))
      .map(f => `${f.file}:${f.line}: ${f.text}`);
    expect(unexplained).toEqual([]);
  });

  test('every allowed literal is still in its file, with its reason', () => {
    const { findings } = scanTree();
    for (const entry of ALLOWED) {
      expect(entry.reason.trim()).not.toBe('');
      expect(TYPE_PROPS).toContain(entry.prop);
      expect(
        findings.some(f => f.file === entry.file && f.prop === entry.prop),
      ).toBe(true);
    }
  });

  test('the scanner reports a literal of each of the five properties', () => {
    const planted = [
      'const styles = StyleSheet.create({',
      '  a: { fontSize: 15 },',
      "  b: { fontWeight: '600' as const },",
      '  c: { lineHeight: (20) },',
      '  d: { letterSpacing: -0.4 },',
      "  e: { fontFamily: big ? 'Menlo' : mono },",
      '});',
    ].join('\n');
    const { findings, seen } = scanTypeLiterals('planted.tsx', planted);
    expect(seen).toBe(5);
    expect(findings.map(f => [f.prop, f.line])).toEqual([
      ['fontSize', 2],
      ['fontWeight', 3],
      ['lineHeight', 4],
      ['letterSpacing', 5],
      ['fontFamily', 6],
    ]);
  });

  test('the scanner stays quiet on table reads and computed sizes', () => {
    const planted = [
      'const letters = {',
      '  fontSize: size * 0.42,',
      '  lineHeight: Math.round(size * 0.42 * 1.25),',
      '};',
      'const keys = { fontSize: DIGIT_SIZE, lineHeight: DIGIT_LINE };',
      'const code = { fontSize: code.fontSize, fontFamily: mono };',
      'const body = { ...t.type.body, fontWeight: t.type.bodyStrong.fontWeight };',
      'const shorthand = { fontSize, letterSpacing: t.type.body.letterSpacing };',
      '// fontSize: 15 in a comment is not code',
      "const words = 'fontWeight: 600';",
      '<Text style={{ fontSize: t.type.body.fontSize }} />;',
    ].join('\n');
    const { findings, seen } = scanTypeLiterals('planted.tsx', planted);
    expect(findings).toEqual([]);
    // Every property written with a value above was read.
    expect(seen).toBe(9);
  });
});

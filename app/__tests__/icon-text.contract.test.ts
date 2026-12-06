import ts from 'typescript';

const { readFileSync, readdirSync } = require('fs') as {
  readFileSync: (path: string, encoding: 'utf8') => string;
  readdirSync: (path: string, options: { withFileTypes: true }) =>
    Array<{ name: string; isDirectory(): boolean }>;
};
const { join } = require('path') as { join: (...parts: string[]) => string };

const STAND_INS = /^[‹›…ⓘ×✕↑↓☺✓↗↙⤫]$/;

function sourcePaths(directory: string): string[] {
  return readdirSync(join(__dirname, '..', directory), { withFileTypes: true })
    .flatMap(entry => {
      const file = `${directory}/${entry.name}`;
      if (entry.isDirectory()) return sourcePaths(file);
      return /\.tsx?$/.test(entry.name) ? [file] : [];
    });
}

function literalText(text: string): string {
  return text
    .replace(/&#(x[\da-f]+|\d+);/gi, (entity, code: string) => {
      const point = code.toLowerCase().startsWith('x')
        ? Number.parseInt(code.slice(1), 16)
        : Number(code);
      return point <= 0x10ffff ? String.fromCodePoint(point) : entity;
    })
    .replace(/&hellip;/g, '…')
    .replace(/&times;/g, '×')
    .trim();
}

function isOnlyControlChild(node: ts.JsxChild): boolean {
  for (let parent = node.parent; ts.isJsxElement(parent) || ts.isJsxFragment(parent); parent = parent.parent) {
    const siblings = parent.children.filter(child =>
      ts.isJsxText(child) ? child.text.trim() !== '' : !ts.isJsxExpression(child) || child.expression !== undefined,
    );
    if (siblings.length !== 1) return false;
    if (ts.isJsxElement(parent)) {
      const { attributes, tagName } = parent.openingElement;
      if (/^(?:Pressable|Touchable\w*|Button)$/.test(tagName.getText()) ||
        attributes.properties.some(prop =>
          ts.isJsxAttribute(prop) && prop.name.getText() === 'onPress',
        )
      ) {
        return true;
      }
    }
  }
  return false;
}

function standIns(path: string, content: string): string[] {
  const source = ts.createSourceFile(path, content, ts.ScriptTarget.Latest, true);
  const declarations = new Map<string, ts.Expression | ts.FunctionDeclaration>();
  // A JSX child can be a literal, a branch, or a value supplied by a local
  // helper. Only follow statically known text, never the person's data.
  const collect = (node: ts.Node) => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
      declarations.set(node.name.text, node.initializer);
    }
    if (ts.isFunctionDeclaration(node) && node.name && node.body) {
      declarations.set(node.name.text, node);
    }
    ts.forEachChild(node, collect);
  };
  collect(source);

  function texts(node: ts.Expression | ts.FunctionDeclaration, seen = new Set<ts.Node>()): string[] {
    if (seen.has(node)) return [];
    const next = new Set(seen).add(node);
    if (ts.isStringLiteralLike(node)) return [node.text];
    if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node)) return texts(node.expression, next);
    if (ts.isConditionalExpression(node)) return [
      ...texts(node.whenTrue, next),
      ...texts(node.whenFalse, next),
    ];
    if (ts.isBinaryExpression(node)) {
      switch (node.operatorToken.kind) {
        case ts.SyntaxKind.AmpersandAmpersandToken:
          return texts(node.right, next);
        case ts.SyntaxKind.QuestionQuestionToken:
        case ts.SyntaxKind.BarBarToken:
          return [...texts(node.left, next), ...texts(node.right, next)];
      }
    }
    if (ts.isIdentifier(node)) {
      const declaration = declarations.get(node.text);
      return declaration && !ts.isFunctionDeclaration(declaration)
        ? texts(declaration, next)
        : [];
    }
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
      const declaration = declarations.get(node.expression.text);
      if (!declaration) return [];
      if (ts.isFunctionDeclaration(declaration)) return texts(declaration, next);
      if (ts.isArrowFunction(declaration) && !ts.isBlock(declaration.body)) {
        return texts(declaration.body, next);
      }
    }
    if (ts.isFunctionDeclaration(node) && node.body) {
      const returns: string[] = [];
      const visit = (child: ts.Node) => {
        if (ts.isReturnStatement(child) && child.expression) {
          returns.push(...texts(child.expression, next));
        } else if (!ts.isFunctionLike(child)) {
          ts.forEachChild(child, visit);
        }
      };
      visit(node.body);
      return returns;
    }
    return [];
  }

  const failures: string[] = [];
  const visit = (node: ts.Node) => {
    const values = ts.isJsxText(node)
      ? [node.text]
      : ts.isJsxExpression(node) && node.expression &&
          (ts.isJsxElement(node.parent) || ts.isJsxFragment(node.parent))
        ? texts(node.expression)
        : [];
    for (const text of new Set(values.map(literalText))) {
      if (STAND_INS.test(text) || (text === '+' && isOnlyControlChild(node as ts.JsxChild))) {
        const { line } = source.getLineAndCharacterOfPosition(node.getStart(source));
        failures.push(`${path}:${line + 1} ${text}`);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return failures;
}

test('app text nodes use drawn icons instead of character stand-ins', () => {
  const failures = ['App.tsx', ...sourcePaths('src')]
    .flatMap(path => standIns(path, readFileSync(join(__dirname, '..', path), 'utf8')));
  expect(failures).toEqual([]);
});

test('the scan checks rendered literals, branches and local helpers without banning punctuation in prose', () => {
  const example = [
    "function marker() { return missed ? '⤫' : '↙'; }",
    "const next = '›';",
    "const screen = <><Text>ⓘ</Text><Text>{on ? '✓' : ''}</Text>",
    "  <Text>{marker()}</Text><Text>{next}</Text><Text>&#8593;</Text>",
    '  <Pressable><Text>+</Text></Pressable><Text>+</Text>',
    "  <Pressable><Text>+</Text><Text>Add 1 + 2…</Text></Pressable>",
    "  <Text>Loading…</Text><Text>2 × 3</Text><Text>{message}</Text></>;",
  ].join('\n');
  expect(standIns('example.tsx', example).map(hit => hit.at(-1))).toEqual(
    ['ⓘ', '✓', '⤫', '↙', '›', '↑', '+'],
  );
});

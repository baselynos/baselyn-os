// No child process the OS starts may inherit its environment (the service's environment holds the
// owner's sign-in and every API key). Every child_process / node-pty start in server/ and addons/ (.ts, .tsx, .mts, .cts,
// .js, .jsx, .mjs, .cjs; test files and an add-on's own test/ folder aren't the running OS and aren't scanned) must pass
// `env:` built by the repository's server/child-env.ts (childEnv() or terminalEnv()) on EVERY path: `c ? childEnv() :
// undefined` fails, and so does a helper-built variable that's later given anything else. Nothing there may hand
// process.env on whole (a spread, a copy, a default). A start with no `env` inherits everything, so that fails too, and
// so does an options object whose `env` a later spread could replace. This proves the patterns it reads, nothing more:
// a start written some way it doesn't know is a reviewer's to catch. A starter can't hide under another name: a renamed or destructured import, `const run =
// spawn`, `const { spawn } = cp`, a promisify, a namespace alias are all followed, and a starter handed on any other way
// (an argument, an export, a re-export) fails. A reviewed exception is listed below, with why: add one only after reading
// what the child is and what it needs.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { test } from "node:test";
import ts from "typescript";

const REPO = resolve(import.meta.dirname, "..");
/** What runs as the OS: the core, and the add-ons on a branch that has them (main has only their frame). */
const ROOTS = ["server", "addons"];
const HELPER_NAMES = new Set(["childEnv", "terminalEnv"]);
const CHILD_MODULES = new Set(["node:child_process", "child_process"]);
const STARTERS = new Set(["spawn", "spawnSync", "exec", "execSync", "execFile", "execFileSync", "fork"]);
const NO_ENV_PARAM = new Set(["promisify"]); // promisify(execFile) is a starter under another name

/** Reviewed: a file allowed to use process.env whole (a read of named values, never passed on). */
const WHOLE_ENV_OK: Record<string, string> = {
  "server/child-env.ts": "the one place that builds a child's environment from process.env, by allowlist",
  "server/config.ts": "`const env = process.env` only to read named settings at startup; never passed to anything",
};
/** Reviewed: a process start allowed without a child-env environment ("<file>:<what it starts>"; none today), or a file that
 *  may use threads ("<file>:<the module>": every `new Worker(…)` in it still needs an env from child-env.ts). */
const START_OK: Record<string, string> = {
  "server/hermes-mirror.ts:node:worker_threads": "the threads that read the agents' databases: started with only PATH, HOME and LANG",
  "server/hermes-worker.ts:node:worker_threads": "that thread's own side (parentPort); it starts nothing",
  "server/recap.ts:node:worker_threads": "the thread that counts the year recap: started with childEnv()'s environment",
  "server/recap-worker.ts:node:worker_threads": "that thread's own side (parentPort, workerData); it starts nothing",
};
/** Reviewed: the one import by a computed path a file may have, exactly as written, inside one named top-level function
 *  (any other computed import in that file, or this one anywhere else, is refused; node:child_process always is). */
const COMPUTED_IMPORT_OK: Record<string, { fn: string; text: string; why: string }> = {
  "server/catalog-cli.ts": {
    fn: "loadStaged",
    text: "import(pathToFileURL(file).href)",
    why: "the catalog's smoke run loads a staged add-on's parts by path; it only ever runs as a child started with "
      + "env: childEnv(…) and a throwaway config, data and home (server/catalog-addons.ts checkStage), so there's no "
      + "secret in its environment to hand on, and the add-on files it loads are scanned here in addons/",
  },
};
/** Reviewed: a function that takes an environment built by child-env.ts (its last argument) and returns it with a few
 *  fixed changes, never a value read from process.env ("<file>:<function>"). A call of one is approved when that
 *  argument is. */
const ENV_WRAPPERS: Record<string, string> = {
  "server/agy.ts:agyEnv": "adds AGY_CLI_DISABLE_AUTO_UPDATE=true",
  "server/browser.ts:chromeEnv": "Chrome on the virtual display (DISPLAY set, the Wayland names out) in the owner's time zone (TZ)",
  "server/xai-oauth.ts:xaiLoginEnv": "takes XAI_API_KEY and XAI_BASE_URL out",
};

const SOURCE = /\.(?:tsx?|mts|cts|jsx?|mjs|cjs)$/;
const TEST_FILE = /\.test\.(?:tsx?|mts|cts|jsx?|mjs|cjs)$/;
/** Every source file under `dir`, except node_modules, test files and an add-on's own test/ folder (addons/<name>/test):
 *  those start servers and stand-ins the way tests do; they aren't the running OS. A folder named fixtures is scanned. */
function files(dir: string, root: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    const parts = relative(root, dir).split(/[\\/]/);
    const addonTests = e.name === "test" && parts.length === 2 && parts[0] === "addons";
    if (e.isDirectory()) return e.name === "node_modules" || addonTests ? [] : files(p, root);
    return SOURCE.test(e.name) && !e.name.endsWith(".d.ts") && !TEST_FILE.test(e.name) ? [p] : [];
  });
}

type Problem = { file: string; line: number; what: string };
/** The expression under parentheses and type-only wrappers (`(x)`, `x as T`, `<T>x`, `x!`, `x satisfies T`). */
function unwrap(e: ts.Expression): ts.Expression {
  while (ts.isParenthesizedExpression(e) || ts.isAsExpression(e) || ts.isTypeAssertionExpression(e) || ts.isNonNullExpression(e) || ts.isSatisfiesExpression(e)) e = e.expression;
  return e;
}

function scan(file: string, root = REPO): Problem[] {
  const rel = relative(root, file);
  const text = readFileSync(file, "utf8");
  const kind = file.endsWith(".tsx") ? ts.ScriptKind.TSX : file.endsWith(".jsx") ? ts.ScriptKind.JSX : /\.[mc]?js$/.test(file) ? ts.ScriptKind.JS : ts.ScriptKind.TS;
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, kind);
  const out: Problem[] = [];
  const at = (n: ts.Node) => sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1;
  const starters = new Set<string>(); // local names of child_process / node-pty start functions, aliases included
  const namespaces = new Set<string>(); // import * as cp from "node:child_process", and `const cp2 = cp`
  const ptys = new Set<string>(); // import pty from "node-pty"
  const decls = new Map<string, ts.Node[]>(); // every declaration in the file by name (for an env given by name)
  const helpers = new Set<string>(); // childEnv / terminalEnv as imported from this checkout's server/child-env.ts (a look-alike doesn't count)
  /** The import is the repository's server/child-env module itself (resolved from this file), not any file of that name. */
  const wrappers = new Set<string>(); // ENV_WRAPPERS as imported here (or declared here, in their own file)
  const isHelperModule = (from: string) => /^\.\.?\//.test(from) && resolve(dirname(file), from).replace(/\.(?:[mc]?ts|[mc]?js)$/, "") === join(root, "server", "child-env");
  const consumed = new Set<ts.Node>(); // identifiers that are part of an alias this check follows (not a hand-off)

  const isChildModule = (from: string) => CHILD_MODULES.has(from) || from === "node-pty";
  const visitImports = (n: ts.Node) => {
    if (ts.isImportDeclaration(n) && ts.isStringLiteral(n.moduleSpecifier)) {
      const from = n.moduleSpecifier.text, clause = n.importClause;
      if (CHILD_MODULES.has(from) && clause && !clause.isTypeOnly) {
        const b = clause.namedBindings;
        if (b && ts.isNamespaceImport(b)) namespaces.add(b.name.text);
        if (b && ts.isNamedImports(b)) for (const el of b.elements) if (!el.isTypeOnly && STARTERS.has((el.propertyName ?? el.name).text)) starters.add(el.name.text);
        if (clause.name) namespaces.add(clause.name.text);
      }
      if (isHelperModule(from) && clause?.namedBindings && ts.isNamedImports(clause.namedBindings) && !clause.isTypeOnly)
        for (const el of clause.namedBindings.elements) if (HELPER_NAMES.has((el.propertyName ?? el.name).text)) helpers.add(el.name.text);
      if (/^\.\.?\//.test(from) && clause?.namedBindings && ts.isNamedImports(clause.namedBindings) && !clause.isTypeOnly) {
        const mod = relative(root, resolve(dirname(file), from)).replace(/\.(?:[mc]?ts|[mc]?js)$/, "").split(/[\\/]/).join("/") + ".ts";
        for (const el of clause.namedBindings.elements) if (ENV_WRAPPERS[`${mod}:${(el.propertyName ?? el.name).text}`]) wrappers.add(el.name.text);
      }
      if (from === "node-pty" && clause) {
        if (clause.name) ptys.add(clause.name.text);
        const b = clause.namedBindings;
        if (b && ts.isNamespaceImport(b)) ptys.add(b.name.text);
        if (b && ts.isNamedImports(b)) for (const el of b.elements) if ((el.propertyName ?? el.name).text === "spawn") starters.add(el.name.text);
      }
      if (from === "node:worker_threads" && clause?.namedBindings && ts.isNamedImports(clause.namedBindings))
        for (const el of clause.namedBindings.elements) if ((el.propertyName ?? el.name).text === "Worker") starters.add(el.name.text);
      if ((from === "node:worker_threads" || from === "worker_threads" || from === "node:cluster" || from === "cluster") && !START_OK[`${rel}:${from}`])
        out.push({ file: rel, line: at(n), what: `imports ${from}: a worker shares this process's environment; give it one from child-env.ts and list it in START_OK` });
    }
    // export { spawn } from "node:child_process" / export * from "node-pty": a start the importing file's check can't see
    if (ts.isExportDeclaration(n) && n.moduleSpecifier && ts.isStringLiteral(n.moduleSpecifier) && isChildModule(n.moduleSpecifier.text) && !n.isTypeOnly)
      out.push({ file: rel, line: at(n), what: `re-exports ${n.moduleSpecifier.text}: its starts would be invisible where they're used; import and call it here` });
  };
  /** A module object of child_process / node-pty: `cp`, `pty`, or a name given one of them. */
  const isNs = (e: ts.Expression): "cp" | "pty" | null => {
    const x = ts.isParenthesizedExpression(e) ? e.expression : e;
    if (!ts.isIdentifier(x)) return null;
    return namespaces.has(x.text) ? "cp" : ptys.has(x.text) ? "pty" : null;
  };
  /** `spawn`, `cp.spawn`, `cp["spawn"]`, `pty.spawn`, or an alias of one. */
  const isStarterRef = (e: ts.Expression): boolean => {
    const x = ts.isParenthesizedExpression(e) ? e.expression : e;
    if (ts.isIdentifier(x)) return starters.has(x.text);
    if (ts.isPropertyAccessExpression(x)) { const ns = isNs(x.expression); return (ns === "cp" && STARTERS.has(x.name.text)) || (ns === "pty" && x.name.text === "spawn"); }
    if (ts.isElementAccessExpression(x) && ts.isStringLiteral(x.argumentExpression)) { const ns = isNs(x.expression), k = x.argumentExpression.text; return (ns === "cp" && STARTERS.has(k)) || (ns === "pty" && k === "spawn"); }
    return false;
  };
  const markConsumed = (e: ts.Node) => { consumed.add(e); ts.forEachChild(e, markConsumed); };
  // Follow aliases until nothing new turns up: const run = spawn; const run = cp.execFile; const { spawn: s } = cp;
  // const cp2 = cp; const exec = promisify(execFile); let r; r = spawn
  const visitAliases = (n: ts.Node): boolean => {
    let grew = false;
    const add = (set: Set<string>, name: string) => { if (!set.has(name)) { set.add(name); grew = true; } };
    if (ts.isVariableDeclaration(n) && n.initializer) {
      const init = ts.isParenthesizedExpression(n.initializer) ? n.initializer.expression : n.initializer;
      if (ts.isIdentifier(n.name)) {
        if (isStarterRef(init)) { add(starters, n.name.text); markConsumed(init); }
        const ns = isNs(init);
        if (ns) { add(ns === "cp" ? namespaces : ptys, n.name.text); markConsumed(init); }
        if (ts.isCallExpression(init) && ts.isIdentifier(init.expression) && NO_ENV_PARAM.has(init.expression.text) && init.arguments.some((a) => isStarterRef(a))) {
          add(starters, n.name.text); for (const a of init.arguments) markConsumed(a);
        }
      } else if (ts.isObjectBindingPattern(n.name) && isNs(init)) {
        const ns = isNs(init);
        for (const el of n.name.elements) {
          // { spawn: s }, { "spawn": s }, { ["spawn"]: s } all name the key; { [k]: s } can't be followed
          const pn = el.propertyName, computed = pn && ts.isComputedPropertyName(pn) ? pn.expression : null;
          const key = computed ? (ts.isStringLiteral(computed) || ts.isNoSubstitutionTemplateLiteral(computed) ? computed.text : null)
            : pn ? (ts.isIdentifier(pn) || ts.isStringLiteral(pn) || ts.isNumericLiteral(pn) ? pn.text : null) : ts.isIdentifier(el.name) ? el.name.text : null;
          if (!key) { out.push({ file: rel, line: at(el), what: `takes a start function out of ${init.getText(sf)} under a name this check can't follow` }); continue; }
          if (ts.isIdentifier(el.name) && ((ns === "cp" && STARTERS.has(key)) || (ns === "pty" && key === "spawn"))) add(starters, el.name.text);
          if (el.dotDotDotToken && ts.isIdentifier(el.name)) add(ns === "cp" ? namespaces : ptys, el.name.text);
        }
        markConsumed(init);
      }
    }
    if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isIdentifier(n.left) && isStarterRef(n.right)) {
      add(starters, n.left.text); markConsumed(n.right);
    }
    ts.forEachChild(n, (c) => { if (visitAliases(c)) grew = true; });
    return grew;
  };
  const visitDecls = (n: ts.Node) => {
    if ((ts.isVariableDeclaration(n) || ts.isFunctionDeclaration(n)) && n.name && ts.isIdentifier(n.name)) {
      decls.set(n.name.text, [...(decls.get(n.name.text) ?? []), n]);
    }
    ts.forEachChild(n, visitDecls);
  };
  ts.forEachChild(sf, visitImports);
  visitDecls(sf);
  for (const k of Object.keys(ENV_WRAPPERS)) { const [f, fn] = k.split(":"); if (f === rel.split(/[\\/]/).join("/") && decls.has(fn)) wrappers.add(fn); }
  for (let i = 0; i < 10 && visitAliases(sf); i++);

  // Every write to a name after its declaration: `x = …` (kept, to check), and the ones that can't be checked
  // (`x += …`, `x ??= …`, `x++`, `[x] = …`, `for (x of …)`), kept as null
  const writes = new Map<string, (ts.Expression | null)[]>();
  const wrote = (name: string, rhs: ts.Expression | null) => writes.set(name, [...(writes.get(name) ?? []), rhs]);
  const targets = (e: ts.Node, rhs: ts.Expression | null) => {
    const x = unwrap(e as ts.Expression);
    if (ts.isIdentifier(x)) return wrote(x.text, rhs);
    if (ts.isArrayLiteralExpression(x) || ts.isObjectLiteralExpression(x)) ts.forEachChild(x, (c) => targets(ts.isPropertyAssignment(c) ? c.initializer : ts.isShorthandPropertyAssignment(c) ? c.name : ts.isSpreadAssignment(c) || ts.isSpreadElement(c) ? c.expression : c, null));
  };
  const visitWrites = (n: ts.Node) => {
    if (ts.isBinaryExpression(n) && n.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && n.operatorToken.kind <= ts.SyntaxKind.LastAssignment)
      targets(n.left, n.operatorToken.kind === ts.SyntaxKind.EqualsToken ? n.right : null);
    if ((ts.isPrefixUnaryExpression(n) || ts.isPostfixUnaryExpression(n)) && (n.operator === ts.SyntaxKind.PlusPlusToken || n.operator === ts.SyntaxKind.MinusMinusToken)) targets(n.operand, null);
    if ((ts.isForOfStatement(n) || ts.isForInStatement(n)) && !ts.isVariableDeclarationList(n.initializer)) targets(n.initializer, null);
    ts.forEachChild(n, visitWrites);
  };
  visitWrites(sf);

  /** A call of childEnv() / terminalEnv() as imported from server/child-env.ts. */
  const isHelperCall = (e: ts.Expression) => ts.isCallExpression(e) && ts.isIdentifier(e.expression) && helpers.has(e.expression.text);
  /** A function body whose every return gives an approved environment, and that can't end without returning one. */
  const ends = (s: ts.Statement): boolean => ts.isReturnStatement(s) || ts.isThrowStatement(s) || (ts.isBlock(s) ? !!s.statements.length && ends(s.statements[s.statements.length - 1]) : ts.isIfStatement(s) ? !!s.elseStatement && ends(s.thenStatement) && ends(s.elseStatement) : false);
  const returnsApproved = (body: ts.ConciseBody, seen: Set<string>): boolean => {
    if (!ts.isBlock(body)) return approved(body, seen);
    const rets: ts.ReturnStatement[] = [];
    const walk = (n: ts.Node) => { if (ts.isReturnStatement(n)) rets.push(n); if (!ts.isFunctionLike(n)) ts.forEachChild(n, walk); };
    ts.forEachChild(body, walk);
    return ends(body) && rets.length > 0 && rets.every((r) => !!r.expression && approved(r.expression, seen));
  };
  /** A name every declaration and every later write of which gives an approved environment (a cycle back to itself adds nothing). */
  const approvedName = (name: string, seen: Set<string>, call: boolean): boolean => {
    if (seen.has(name)) return true;
    const next = new Set(seen).add(name);
    const found = decls.get(name) ?? [];
    return found.length > 0 && (writes.get(name) ?? []).every((rhs) => !!rhs && (call ? isFn(rhs, next) : approved(rhs, next))) && found.every((d) => {
      if (ts.isFunctionDeclaration(d)) return call && !!d.body && returnsApproved(d.body, next);
      if (!ts.isVariableDeclaration(d) || !d.initializer) return false; // `let env;` is undefined until something sets it
      return call ? isFn(d.initializer, next) : approved(d.initializer, next);
    });
  };
  const isFn = (e: ts.Expression, seen: Set<string>): boolean => {
    const x = unwrap(e);
    return (ts.isArrowFunction(x) || ts.isFunctionExpression(x)) && returnsApproved(x.body, seen);
  };
  /** The environment expression is built by child-env.ts on every path: a helper call, both sides of `c ? a : b`, a
   *  name declared (and only ever set) in this file to one, or a call of a function here that only returns one. */
  const approved = (e: ts.Expression, seen = new Set<string>()): boolean => {
    const x = unwrap(e);
    if (isHelperCall(x)) return true;
    if (ts.isCallExpression(x) && ts.isIdentifier(x.expression) && wrappers.has(x.expression.text)) return x.arguments.length > 0 && approved(x.arguments[x.arguments.length - 1], seen);
    if (ts.isConditionalExpression(x)) return approved(x.whenTrue, seen) && approved(x.whenFalse, seen);
    if (ts.isAwaitExpression(x)) return approved(x.expression, seen);
    if (ts.isIdentifier(x)) return approvedName(x.text, seen, false);
    if (ts.isCallExpression(x) && ts.isIdentifier(unwrap(x.expression))) return approvedName((unwrap(x.expression) as ts.Identifier).text, seen, true);
    return false;
  };
  const propName = (p: ts.ObjectLiteralElementLike): string | null | undefined => {
    if (ts.isSpreadAssignment(p)) return undefined;
    const nm = p.name;
    if (!nm) return null;
    if (ts.isIdentifier(nm) || ts.isStringLiteral(nm) || ts.isNoSubstitutionTemplateLiteral(nm) || ts.isNumericLiteral(nm)) return nm.text;
    if (ts.isComputedPropertyName(nm) && (ts.isStringLiteral(nm.expression) || ts.isNoSubstitutionTemplateLiteral(nm.expression))) return nm.expression.text;
    return null; // a computed name: could be "env"
  };
  /** A spread provably sets no `env`: an object literal written right there (or `c ? {…} : {…}`) with no env key and no
   *  spread that could carry one. */
  const envFree = (e: ts.Expression, depth = 0): boolean => {
    if (depth > 4) return false;
    if (ts.isParenthesizedExpression(e)) return envFree(e.expression, depth + 1);
    if (ts.isConditionalExpression(e)) return envFree(e.whenTrue, depth + 1) && envFree(e.whenFalse, depth + 1);
    if (ts.isObjectLiteralExpression(e)) return e.properties.every((p) => ts.isSpreadAssignment(p) ? envFree(p.expression, depth + 1) : (() => { const k = propName(p); return k !== null && k !== "env"; })());
    return false; // a name: even a const object can be given an env later (o.env = …), so only a literal written here counts
  };

  const isTypePosition = (n: ts.Node) => { for (let p: ts.Node | undefined = n.parent; p; p = p.parent) { if (ts.isTypeNode(p)) return true; if (ts.isStatement(p)) return false; } return false; };

  const visit = (n: ts.Node) => {
    // process.env used whole: spread, copied, passed, or a default value
    if (ts.isPropertyAccessExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === "process" && n.name.text === "env" && !WHOLE_ENV_OK[rel]) {
      const p = n.parent;
      const read = (ts.isPropertyAccessExpression(p) || ts.isElementAccessExpression(p)) && p.expression === n;
      const inTest = ts.isBinaryExpression(p) && p.operatorToken.kind === ts.SyntaxKind.InKeyword && p.right === n; // "X" in process.env
      if (!read && !inTest) out.push({ file: rel, line: at(n), what: "uses process.env whole (a spread, a copy or a default): build a child's environment with childEnv()" });
    }
    if ((ts.isCallExpression(n) || ts.isNewExpression(n)) && isStarterRef(n.expression)) {
      markConsumed(n.expression);
      const callee = n.expression.getText(sf), what = `${rel}:${callee}`;
      const opts = n.arguments?.find((a) => ts.isObjectLiteralExpression(a)) as ts.ObjectLiteralExpression | undefined;
      // the EFFECTIVE env: the last `env` key, unless a later spread (or a computed key) could replace it
      let env: ts.ObjectLiteralElementLike | undefined, after: ts.Expression[] = [], unsure = false;
      for (const p of opts?.properties ?? []) {
        const k = propName(p);
        if (k === "env") { env = p; after = []; unsure = false; }
        else if (k === undefined) after.push((p as ts.SpreadAssignment).expression);
        else if (k === null) unsure = true;
      }
      const value = env && (ts.isPropertyAssignment(env) ? env.initializer : ts.isShorthandPropertyAssignment(env) ? env.name : undefined);
      const overriding = after.find((e) => !envFree(e));
      if (!START_OK[what]) {
        if (!opts) out.push({ file: rel, line: at(n), what: `${callee}(…) has no options, so the child inherits the whole environment: pass env: childEnv(…)` });
        else if (!env && !after.length && !unsure) out.push({ file: rel, line: at(n), what: `${callee}(…) has no env, so the child inherits the whole environment: pass env: childEnv(…)` });
        else if (overriding || unsure || (!env && after.length)) out.push({ file: rel, line: at(n), what: `${callee}(…)'s env can be replaced by ${overriding ? `the spread ${overriding.getText(sf).slice(0, 60)}` : "a computed key"} after it: put env: childEnv(…) last, or spread only plain objects without env` });
        else if (!value || !approved(value)) out.push({ file: rel, line: at(n), what: `${callee}(…)'s env isn't built by childEnv()/terminalEnv(): ${(value ?? env!).getText(sf).slice(0, 80)}` });
      }
    }
    if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === "require" && n.arguments[0] && ts.isStringLiteral(n.arguments[0])
      && isChildModule(n.arguments[0].text))
      out.push({ file: rel, line: at(n), what: `require("${n.arguments[0].text}") hides its starts from this check: import it` });
    if (ts.isCallExpression(n) && n.expression.kind === ts.SyntaxKind.ImportKeyword && n.arguments[0]
      && (ts.isStringLiteral(n.arguments[0]) ? isChildModule(n.arguments[0].text) : !reviewedImport(n)))
      out.push({ file: rel, line: at(n), what: `a dynamic import${ts.isStringLiteral(n.arguments[0]) ? ` of ${n.arguments[0].text}` : " of a computed module"} hides its starts from this check: import it statically` });
    ts.forEachChild(n, visit);
  };
  // the reviewed computed import: its exact text, directly inside the named top-level function, once per file
  let reviewedUsed = 0;
  function reviewedImport(n: ts.CallExpression): boolean {
    const ok = COMPUTED_IMPORT_OK[rel];
    if (!ok || n.getText(sf).replace(/\s+/g, "") !== ok.text) return false;
    let fn: ts.Node | undefined = n.parent;
    while (fn && !ts.isFunctionLike(fn)) fn = fn.parent;
    if (!fn || !ts.isFunctionDeclaration(fn) || fn.name?.text !== ok.fn || fn.parent !== sf) return false;
    return ++reviewedUsed === 1;
  }
  visit(sf);
  // a starter (or its module) used any other way: handed to a function, put in an object, exported, returned…
  const visitRefs = (n: ts.Node) => {
    if (ts.isIdentifier(n) && !consumed.has(n) && (starters.has(n.text) || namespaces.has(n.text) || ptys.has(n.text)) && !isTypePosition(n)) {
      const p = n.parent;
      const exported = ts.isVariableDeclaration(p) && ts.isVariableStatement(p.parent.parent) && !!p.parent.parent.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword);
      const declaring = (ts.isImportSpecifier(p) || ts.isImportClause(p) || ts.isNamespaceImport(p) || ts.isBindingElement(p) || ts.isVariableDeclaration(p)) && (p as any).name === n && !exported;
      const asProperty = ts.isPropertyAccessExpression(p) && p.name === n; // x.spawn on something else
      const keyOnly = (ts.isPropertyAssignment(p) || ts.isPropertyDeclaration(p) || ts.isMethodDeclaration(p)) && p.name === n;
      const nsMember = ts.isPropertyAccessExpression(p) && p.expression === n && (namespaces.has(n.text) || ptys.has(n.text)) && !(namespaces.has(n.text) ? STARTERS.has(p.name.text) : p.name.text === "spawn");
      const reassigned = ts.isBinaryExpression(p) && p.left === n;
      if (!declaring && !asProperty && !keyOnly && !nsMember && !reassigned && !(ts.isImportSpecifier(p) && p.propertyName === n))
        out.push({ file: rel, line: at(n), what: `${n.text} is handed on (${p.getText(sf).slice(0, 60)}): a start must be called right here, with env: childEnv(…)` });
    }
    ts.forEachChild(n, visitRefs);
  };
  visitRefs(sf);
  return out;
}

/** Every problem under a checkout's server/ and addons/. */
function scanTree(root: string): Problem[] {
  return ROOTS.flatMap((d) => files(join(root, d), root)).flatMap((f) => scan(f, root));
}

test("every process the OS starts (server/ and addons/) gets its environment from child-env.ts, and nothing hands process.env on", () => {
  const all = scanTree(REPO);
  assert.deepEqual(all.map((p) => `${p.file}:${p.line} ${p.what}`), []);
});

test("the guard itself catches each way around it", () => {
  // probes sit in a checkout of their own, so "./child-env.ts" is that checkout's server/child-env.ts
  const root = mkdtempSync(join(tmpdir(), "bwos-guard-")), dir = join(root, "server");
  mkdirSync(join(root, "lib"), { recursive: true });
  mkdirSync(dir, { recursive: true });
  let n = 0;
  const probe = (src: string, ext = "ts") => {
    const f = join(dir, `probe-${n++}.${ext}`);
    writeFileSync(f, src);
    return scan(f, root).map((p) => p.what).join("\n");
  };
  const CP = `import { spawn, execFile } from "node:child_process";\nimport { childEnv } from "./child-env.ts";\n`;
  // the plain ways
  assert.match(probe(`import { spawn } from "node:child_process";\nspawn("x", ["a"]);\n`), /no options/);
  assert.match(probe(`import { spawn } from "node:child_process";\nspawn("x", [], { stdio: "ignore" });\n`), /no env/);
  assert.match(probe(`import { spawn } from "node:child_process";\nspawn("x", [], { env: process.env });\n`), /isn.t built[\s\S]*uses process.env whole/);
  assert.match(probe(`import { spawn } from "node:child_process";\nspawn("x", [], { env: { ...process.env, A: "1" } });\n`), /uses process.env whole/);
  assert.match(probe(`import * as cp from "node:child_process";\ncp.execFile("x", [], { env: { PATH: "/bin" } }, () => {});\n`), /isn't built/);
  assert.match(probe(`import pty from "node-pty";\npty.spawn("sh", [], { cwd: "/" });\n`), /no env/);
  assert.match(probe(`const f = (base = process.env) => base;\n`), /uses process.env whole/);
  assert.match(probe(`import { Worker } from "node:worker_threads";\n`), /worker shares/);
  assert.match(probe(`import { Worker } from "node:worker_threads";\nnew Worker("x.ts");\n`), /Worker\(…\) has no options/);
  assert.match(probe(`import { Worker as W } from "node:worker_threads";\nnew W("x.ts", { env: { ...process.env } });\n`), /W\(…\)'s env isn't built/);
  assert.match(probe(`import { spawn } from "node:child_process";\nconst childEnv = () => ({ ...{} });\nspawn("x", [], { env: childEnv() });\n`), /isn't built/, "a local look-alike isn't child-env.ts");
  // (a) aliases
  assert.match(probe(`import { execFile as run } from "node:child_process";\nrun("x", [], () => {});\n`), /no options/, "a renamed import");
  assert.match(probe(`import { execFile } from "node:child_process";\nimport { promisify } from "node:util";\nconst exec = promisify(execFile);\nexec("x", []);\n`), /no options/, "promisify");
  assert.match(probe(`${CP}const run = spawn;\nrun("x", []);\n`), /run\(…\) has no options/, "const run = spawn");
  assert.match(probe(`${CP}const run = (spawn);\nconst again = run;\nagain("x", [], {});\n`), /again\(…\) has no env/, "an alias of an alias");
  assert.match(probe(`import * as cp from "node:child_process";\nconst { spawn: go } = cp;\ngo("x", []);\n`), /go\(…\) has no options/, "destructured from the module");
  assert.match(probe(`import * as cp from "node:child_process";\nconst c2 = cp;\nc2.spawnSync("x", []);\n`), /c2\.spawnSync\(…\) has no options/, "a namespace alias");
  assert.match(probe(`import * as cp from "node:child_process";\ncp["execFile"]("x", []);\n`), /no options/, "element access");
  assert.match(probe(`import cp from "node:child_process";\nconst run = cp.spawn;\nrun("x", [], { stdio: "ignore" });\n`), /run\(…\) has no env/, "a default import's member");
  assert.match(probe(`${CP}let r: any;\nr = execFile;\nr("x", []);\n`), /r\(…\) has no options/, "assigned later");
  assert.match(probe(`export { spawn } from "node:child_process";\n`), /re-exports node:child_process/, "a re-export");
  assert.match(probe(`export * from "node-pty";\n`), /re-exports node-pty/);
  assert.match(probe(`${CP}export const run = spawn;\n`), /run is handed on/, "exporting an alias");
  assert.match(probe(`${CP}export { spawn };\n`), /spawn is handed on/, "exported as is");
  assert.match(probe(`${CP}const tools = { spawn };\n`), /spawn is handed on/, "put in an object");
  assert.match(probe(`${CP}someLib(execFile);\n`), /execFile is handed on/, "passed to a function");
  assert.match(probe(`${CP}function get() { return spawn; }\n`), /spawn is handed on/, "returned");
  assert.match(probe(`const cp = await import("node:child_process");\ncp.spawn("x");\n`), /dynamic import of node:child_process/);
  assert.match(probe(`const m = "node:" + "child_process";\nawait import(m);\n`), /dynamic import of a computed module/);
  // the one reviewed computed import (the catalog's smoke run): only its exact line, only in its one function, once
  const HELPER = `import { pathToFileURL } from "node:url";\nasync function loadStaged(file: string) {\n  return await import(pathToFileURL(file).href);\n}\n`;
  const cli = (src: string) => { writeFileSync(join(dir, "catalog-cli.ts"), src); return scan(join(dir, "catalog-cli.ts"), root).map((p) => p.what); };
  const COMPUTED = "a dynamic import of a computed module hides its starts from this check: import it statically";
  assert.deepEqual(cli(`${HELPER}await loadStaged(process.argv[2]);\n`), [], "the reviewed helper passes");
  assert.deepEqual(cli(`${HELPER}const p = process.argv[2];\nawait import(p);\n`), [COMPUTED], "a second computed import in the same file");
  assert.deepEqual(cli(`${HELPER}async function other(file: string) { return await import(pathToFileURL(file).href); }\n`), [COMPUTED], "the same line in another function");
  assert.deepEqual(cli(`${HELPER.replace("return await import(pathToFileURL(file).href);", "await import(pathToFileURL(file).href);\n  return await import(pathToFileURL(file).href);")}`), [COMPUTED], "twice in the helper");
  assert.deepEqual(cli(`${HELPER.replace("pathToFileURL(file).href", "pathToFileURL(file).href + '?x'")}`), [COMPUTED], "a changed line in the helper");
  assert.deepEqual(cli(`const loadStaged = async (file: string) => import(pathToFileURL(file).href);\n`), [COMPUTED], "an arrow function of the same name");
  assert.deepEqual(cli(`${HELPER}const cp = await import("node:child_process");\ncp.spawn("x");\n`), ["a dynamic import of node:child_process hides its starts from this check: import it statically"]);
  assert.deepEqual(probe(HELPER), [COMPUTED].join("\n"), "the helper in any other file");
  // (b) the effective env
  assert.match(probe(`${CP}const defaults: any = {};\nspawn("x", [], { env: childEnv(), ...defaults });\n`), /env can be replaced by the spread defaults/, "a spread after env");
  assert.match(probe(`${CP}spawn("x", [], { env: childEnv(), ...(o as any).opts });\n`), /env can be replaced/);
  assert.match(probe(`${CP}const k = "env";\nspawn("x", [], { env: childEnv(), [k]: process.argv });\n`), /computed key/);
  assert.match(probe(`${CP}spawn("x", [], { env: childEnv(), "env": { A: "1" } });\n`), /isn't built/, "the last env key is the one that counts");
  assert.match(probe(`${CP}spawn("x", [], { ...{ env: { A: "1" } } });\n`), /isn't built|replaced/, "env only inside a spread");
  assert.equal(probe(`${CP}const base = { stdio: "ignore" as const };\nspawn("x", [], { ...base, env: childEnv() });\nspawn("x", [], { env: childEnv(), ...{ cwd: "/" }, ...(1 > 0 ? { detached: true } : {}) });\n`), "", "a spread before env, or an object written there with no env after it, is fine");
  // (c) plain JavaScript
  assert.match(probe(`import { spawn } from "node:child_process";\nspawn("x", [], { stdio: "ignore" });\n`, "mjs"), /no env/, ".mjs");
  assert.match(probe(`const { spawn } = require("node:child_process");\nspawn("x");\n`, "cjs"), /require\("node:child_process"\)/, ".cjs");
  assert.match(probe(`import { execFile } from "child_process";\nconst run = execFile;\nrun("x");\n`, "js"), /no options/, ".js");
  // (e) an approved environment on every path, the helper as this checkout's server/child-env.ts, quoted names, .tsx/.jsx
  assert.match(probe(`${CP}const c = process.argv.length > 2;\nspawn("x", [], { env: c ? childEnv() : undefined });\n`), /isn't built/, "c ? childEnv() : undefined");
  assert.match(probe(`${CP}spawn("x", [], { env: childEnv() ?? { PATH: "/bin" } });\n`), /isn't built/, "a ?? fallback");
  assert.match(probe(`${CP}let env = childEnv();\nenv = { PATH: "/bin" };\nspawn("x", [], { env });\n`), /isn't built/, "a helper-built variable given something else later");
  assert.match(probe(`${CP}let env = childEnv();\n[env] = [{ PATH: "/bin" }];\nspawn("x", [], { env });\n`), /isn't built/, "or through a destructuring assignment");
  assert.match(probe(`${CP}let env: any;\nif (process.argv[2]) env = childEnv();\nspawn("x", [], { env });\n`), /isn't built/, "declared without a value: undefined on a path");
  assert.match(probe(`${CP}function e() { if (process.argv[2]) return childEnv(); }\nspawn("x", [], { env: e() });\n`), /isn't built/, "a function that can end without returning one");
  assert.match(probe(`${CP}spawn("x", [], { env: { ...childEnv(), EXTRA: process.env.HOME! } });\n`), /isn't built/, "names added after the last pass");
  assert.match(probe(`import { spawn } from "node:child_process";\nimport { childEnv } from "../lib/child-env.ts";\nspawn("x", [], { env: childEnv() });\n`), /isn't built/, "a child-env.ts that isn't server/child-env.ts");
  assert.match(probe(`import * as cp from "node:child_process";\nconst { "spawn": run } = cp;\nrun("x", []);\n`), /run\(…\) has no options/, "a quoted binding name");
  assert.match(probe(`import * as cp from "node:child_process";\nconst k = "spawn";\nconst { [k]: run } = cp;\n`), /can't follow/, "a computed one");
  assert.match(probe(`import { spawn } from "node:child_process";\nexport const C = () => { spawn("x", [], {}); return <div />; };\n`, "tsx"), /no env/, ".tsx");
  assert.match(probe(`import { spawn } from "node:child_process";\nexport const C = () => { spawn("x"); return <div />; };\n`, "jsx"), /no options/, ".jsx");
  assert.match(probe(`${CP}import { agyEnv } from "./agy.ts";\nspawn("x", [], { env: agyEnv({ PATH: "/bin" }) });\n`), /isn't built/, "a reviewed wrapper of something not built by the helper");
  assert.equal(probe(`${CP}import { agyEnv } from "./agy.ts";\nlet env = childEnv();\nenv = childEnv({ groups: ["ssh"] });\nfunction f(): Record<string, string> { if (process.argv[2]) { return childEnv(); } else return terminalEnv(); }\nconst g = () => (process.argv[3] ? childEnv() : f());\nspawn("x", [], { env });\nspawn("x", [], { env: agyEnv(childEnv() as any) });\nspawn("x", [], { env: g() });\n`.replace("{ childEnv }", "{ childEnv, terminalEnv }")), "", "re-set to another helper-built one, a function that returns one on every path, a reviewed wrapper of one");
  // what passes
  assert.equal(probe(`import { spawn } from "node:child_process";\nimport { childEnv } from "./child-env.ts";\nconst env = childEnv({ extra: { A: process.env.HOME } });\nspawn("x", [], { env });\n`), "");
  assert.equal(probe(`import { spawn, type ChildProcess } from "node:child_process";\nimport { childEnv } from "./child-env.ts";\nconst e = () => childEnv();\nlet c: ChildProcess | null = null;\nconst t: typeof spawn | null = null;\nc = spawn("x", [], { env: e() });\n`), "");
  rmSync(root, { recursive: true, force: true });
});

test("(d) the guard reads addons/ too: a bypass in an add-on fails, the add-on's own tests don't count", () => {
  const root = mkdtempSync(join(tmpdir(), "bwos-guard-tree-"));
  mkdirSync(join(root, "server"), { recursive: true });
  mkdirSync(join(root, "addons", "knowledge", "test"), { recursive: true });
  writeFileSync(join(root, "server", "ok.ts"), `import { spawn } from "node:child_process";\nimport { childEnv } from "./child-env.ts";\nspawn("x", [], { env: childEnv() });\n`);
  writeFileSync(join(root, "addons", "knowledge", "knowledge.ts"), `import { execFile } from "node:child_process";\nexecFile("kb", ["search"], { timeout: 1 }, () => {});\n`);
  writeFileSync(join(root, "addons", "knowledge", "test", "knowledge.test.ts"), `import { spawn } from "node:child_process";\nspawn("node", [], { env: { ...process.env } });\n`);
  // only test files and an add-on's own test/ folder are skipped: a folder named fixtures, or a deeper test/, is the OS
  const bad = `import { execFile } from "node:child_process";\nexecFile("kb", ["search"], { timeout: 1 }, () => {});\n`;
  mkdirSync(join(root, "server", "fixtures"), { recursive: true });
  mkdirSync(join(root, "addons", "knowledge", "fixtures"), { recursive: true });
  mkdirSync(join(root, "addons", "knowledge", "lib", "test"), { recursive: true });
  writeFileSync(join(root, "server", "fixtures", "start.ts"), bad);
  writeFileSync(join(root, "addons", "knowledge", "fixtures", "start.ts"), bad);
  writeFileSync(join(root, "addons", "knowledge", "lib", "test", "start.ts"), bad);
  writeFileSync(join(root, "addons", "knowledge", "knowledge.test.ts"), bad);
  writeFileSync(join(root, "server", "view.tsx"), bad);
  assert.deepEqual(scanTree(root).map((p) => `${p.file}:${p.line}`).sort(), [
    join("addons", "knowledge", "fixtures", "start.ts") + ":2", join("addons", "knowledge", "knowledge.ts") + ":2",
    join("addons", "knowledge", "lib", "test", "start.ts") + ":2", join("server", "fixtures", "start.ts") + ":2", join("server", "view.tsx") + ":2",
  ].sort());
  rmSync(root, { recursive: true, force: true });
});

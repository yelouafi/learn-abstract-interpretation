// Parser for Lam (see ast.ts). Grammar, from loosest to tightest:
//
//   program ::= item*                     item ::= 'let' ['rec'] x x* '=' expr ['in' expr] | expr
//   expr    ::= 'let' ['rec'] x x* '=' expr 'in' expr
//             | 'fun' x+ '->' expr
//             | 'if' expr 'then' expr 'else' expr
//             | cmp
//   cmp     ::= add [('=' | '<>' | '<' | '<=' | '>' | '>=') add]
//   add     ::= mul (('+' | '-') mul)*
//   mul     ::= unary (('*' | '/') unary)*
//   unary   ::= '-' unary | app
//   app     ::= atom atom*                (application, left associative)
//   atom    ::= n | x | 'true' | 'false' | '(' expr [',' expr] ')'
//
// Comments are written (* like this *).

import { BUILTINS, nodes, type BinOp, type Expr, type LamProgram, type TopDecl } from './ast';

export class LamSyntaxError extends Error {
  constructor(message: string, public line: number, public col: number) {
    super(`Line ${line}:${col}: ${message}`);
  }
}

const KEYWORDS = new Set(['let', 'rec', 'in', 'fun', 'if', 'then', 'else', 'true', 'false']);

type TokKind = 'num' | 'ident' | 'kw' | 'op' | 'eof';
interface Token { kind: TokKind; text: string; from: number; to: number; line: number; col: number }

function tokenize(src: string): Token[] {
  const toks: Token[] = [];
  let i = 0, line = 1, lineStart = 0;
  const ops = ['->', '<>', '<=', '>=', '+', '-', '*', '/', '=', '<', '>', '(', ')', ','];
  while (i < src.length) {
    const c = src[i];
    if (c === '\n') { i++; line++; lineStart = i; continue; }
    if (/\s/.test(c)) { i++; continue; }
    if (src.startsWith('(*', i)) {
      const end = src.indexOf('*)', i + 2);
      if (end < 0) throw new LamSyntaxError('unterminated comment', line, i - lineStart + 1);
      for (let j = i; j < end; j++) if (src[j] === '\n') { line++; lineStart = j + 1; }
      i = end + 2;
      continue;
    }
    const col = i - lineStart + 1;
    const m = /^[0-9]+/.exec(src.slice(i)) ?? /^[A-Za-z_][A-Za-z0-9_']*/.exec(src.slice(i));
    if (m) {
      const text = m[0];
      const kind: TokKind = /^[0-9]/.test(text) ? 'num' : KEYWORDS.has(text) ? 'kw' : 'ident';
      toks.push({ kind, text, from: i, to: i + text.length, line, col });
      i += text.length;
      continue;
    }
    const op = ops.find((o) => src.startsWith(o, i));
    if (!op) throw new LamSyntaxError(`unexpected character '${c}'`, line, col);
    toks.push({ kind: 'op', text: op, from: i, to: i + op.length, line, col });
    i += op.length;
  }
  toks.push({ kind: 'eof', text: 'end of program', from: src.length, to: src.length, line, col: i - lineStart + 1 });
  return toks;
}

type Node = Expr;
type Shape = { k: Expr['k']; label?: string; [field: string]: unknown };

export function parseLam(src: string): LamProgram {
  const toks = tokenize(src);
  let pos = 0;
  const peek = () => toks[pos];
  const next = () => toks[pos++];
  const at = (text: string) => { const t = peek(); return (t.kind === 'op' || t.kind === 'kw') && t.text === text; };
  const fail = (msg: string, t = peek()): never => { throw new LamSyntaxError(msg, t.line, t.col); };
  const expect = (text: string) => (at(text) ? next() : fail(`expected '${text}' but found '${peek().text}'`));
  const ident = () => (peek().kind === 'ident' ? next() : fail(`expected a name but found '${peek().text}'`));
  const mk = (shape: Shape, from: number, to: number, line: number): Node => ({ id: 0, from, to, line, ...shape } as Node);

  /** `x y z -> body` or `x y z = body`: nested one-parameter functions. */
  const curried = (params: Token[], body: Node, start: Token, label?: (i: number) => string): Node => {
    let e = body;
    for (let i = params.length - 1; i >= 0; i--) {
      const from = i === 0 ? start.from : params[i].from;
      e = mk({ k: 'fun', param: params[i].text, body: e, label: label?.(i) }, from, body.to, i === 0 ? start.line : params[i].line);
    }
    return e;
  };
  const funLabel = (params: Token[], body: Node) => (i: number) =>
    `fun ${params.slice(i).map((p) => p.text).join(' ')} -> ${src.slice(body.from, body.to)}`;

  /** `let [rec] f x y = def`, returning its parts; the caller decides about `in`. */
  const binding = () => {
    const start = expect('let');
    const rec = at('rec') ? (next(), true) : false;
    const name = ident();
    const params: Token[] = [];
    while (peek().kind === 'ident') params.push(next());
    if (rec && params.length === 0 && !at('=')) fail(`expected parameters or '='`);
    expect('=');
    const body = expr();
    if (rec && params.length === 0 && body.k !== 'fun') fail('`let rec` must define a function', start);
    const def = params.length ? curried(params, body, params[0], funLabel(params, body)) : body;
    return { start, rec, name, def };
  };

  const expr = (): Node => {
    const t = peek();
    if (at('let')) {
      const b = binding();
      expect('in');
      const body = expr();
      return mk({ k: 'let', name: b.name.text, rec: b.rec, def: b.def, body, top: false }, t.from, body.to, t.line);
    }
    if (at('fun')) {
      next();
      const params: Token[] = [ident()];
      while (peek().kind === 'ident') params.push(next());
      expect('->');
      const body = expr();
      return curried(params, body, t, (i) => (i === 0 ? src.slice(t.from, body.to) : `fun ${params.slice(i).map((p) => p.text).join(' ')} -> ${src.slice(body.from, body.to)}`));
    }
    if (at('if')) {
      next();
      const cond = expr(); expect('then');
      const th = expr(); expect('else');
      const el = expr();
      return mk({ k: 'if', cond, then: th, else: el }, t.from, el.to, t.line);
    }
    return cmp();
  };

  const cmp = (): Node => {
    const left = add();
    for (const op of ['=', '<>', '<=', '>=', '<', '>'] as BinOp[]) {
      if (at(op)) {
        next();
        const right = add();
        if (['=', '<>', '<=', '>=', '<', '>'].some((o) => at(o))) fail('comparisons cannot be chained; use parentheses');
        return mk({ k: 'bin', op, left, right }, left.from, right.to, left.line);
      }
    }
    return left;
  };
  const add = (): Node => {
    let e = mul();
    while (at('+') || at('-')) {
      const op = next().text as BinOp;
      const r = mul();
      e = mk({ k: 'bin', op, left: e, right: r }, e.from, r.to, e.line);
    }
    return e;
  };
  const mul = (): Node => {
    let e = unary();
    while (at('*') || at('/')) {
      const op = next().text as BinOp;
      const r = unary();
      e = mk({ k: 'bin', op, left: e, right: r }, e.from, r.to, e.line);
    }
    return e;
  };
  const unary = (): Node => {
    if (at('-')) {
      const t = next();
      const e = unary();
      if (e.k === 'int' && e.from === t.to) return mk({ k: 'int', n: -e.n }, t.from, e.to, t.line);
      const zero = mk({ k: 'int', n: 0, label: '0' }, t.from, t.from, t.line);
      return mk({ k: 'bin', op: '-', left: zero, right: e }, t.from, e.to, t.line);
    }
    return app();
  };
  const startsAtom = () => { const t = peek(); return t.kind === 'num' || t.kind === 'ident' || at('true') || at('false') || at('('); };
  const app = (): Node => {
    let e = atom();
    while (startsAtom()) {
      const a = atom();
      e = mk({ k: 'app', fn: e, arg: a }, e.from, a.to, e.line);
    }
    return e;
  };
  const atom = (): Node => {
    const t = peek();
    if (t.kind === 'num') { next(); return mk({ k: 'int', n: Number(t.text) }, t.from, t.to, t.line); }
    if (t.kind === 'ident') { next(); return mk({ k: 'var', name: t.text }, t.from, t.to, t.line); }
    if (at('true') || at('false')) { next(); return mk({ k: 'bool', b: t.text === 'true' }, t.from, t.to, t.line); }
    if (at('(')) {
      next();
      const a = expr();
      if (at(',')) {
        next();
        const b = expr();
        const close = expect(')');
        return mk({ k: 'pair', fst: a, snd: b }, t.from, close.to, t.line);
      }
      const close = expect(')');
      // Keep the parentheses in the span, so the node shows as it was written.
      return { ...a, from: t.from, to: close.to };
    }
    if (at('fun') || at('let') || at('if')) return fail(`put '${t.text} ...' in parentheses when it is an argument`);
    return fail(t.kind === 'eof' ? 'unexpected end of program' : `unexpected '${t.text}'`);
  };

  // Top level: definitions, then optionally one expression.
  const items: ({ decl: ReturnType<typeof binding> } | { main: Node })[] = [];
  while (peek().kind !== 'eof') {
    if (items.length && 'main' in items[items.length - 1]) fail('the final expression must be the last thing in the program');
    if (at('let')) {
      const save = pos;
      const b = binding();
      if (at('in')) { pos = save; items.push({ main: expr() }); } else items.push({ decl: b });
    } else items.push({ main: expr() });
  }
  if (!items.length) fail('the program is empty');

  // Desugar: let d1 in let d2 in ... main.
  const last = items[items.length - 1];
  let body: Node;
  if ('main' in last) body = last.main;
  else {
    const t = last.decl.name;
    body = mk({ k: 'var', name: t.text, label: t.text }, src.length, src.length, t.line);
  }
  const declItems = items.filter((x): x is { decl: ReturnType<typeof binding> } => 'decl' in x);
  const decls: TopDecl[] = [];
  for (let i = declItems.length - 1; i >= 0; i--) {
    const b = declItems[i].decl;
    body = mk({ k: 'let', name: b.name.text, rec: b.rec, def: b.def, body, top: true }, b.start.from, b.def.to, b.start.line);
    decls.unshift({ name: b.name.text, rec: b.rec, line: b.start.line, node: body as TopDecl['node'] });
  }

  nodes(body).forEach((n, i) => { n.id = i; });
  checkScopes(body);
  return { src, expr: body, decls, main: 'main' in last ? last.main : undefined };
}

/** Every variable must be bound: by `fun`, by `let`, or as a builtin. */
function checkScopes(e: Expr, scope: Set<string> = new Set(BUILTINS)) {
  const go = (x: Expr, s: Set<string>): void => {
    switch (x.k) {
      case 'var':
        if (!s.has(x.name)) throw new LamSyntaxError(`'${x.name}' is not defined`, x.line, 1);
        return;
      case 'fun': return go(x.body, new Set([...s, x.param]));
      case 'let': {
        const inner = new Set([...s, x.name]);
        go(x.def, x.rec ? inner : s);
        return go(x.body, inner);
      }
      case 'app': go(x.fn, s); return go(x.arg, s);
      case 'if': go(x.cond, s); go(x.then, s); return go(x.else, s);
      case 'bin': go(x.left, s); return go(x.right, s);
      case 'pair': go(x.fst, s); return go(x.snd, s);
    }
  };
  go(e, scope);
}

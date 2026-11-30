// The concrete semantics of Lam: an eager (call-by-value) interpreter.
//
// Running a program has four possible outcomes, as in Cousot's
// "Types as abstract interpretations" (with one more for division):
//   - a value;
//   - wrong (ω): an operation got a value of the wrong kind, like 1 + true or 3 4;
//   - a crash that is not a type error: division by zero;
//   - no answer: the program runs forever (we stop after a fixed number of steps).

import type { Expr, LamProgram } from './ast';

export type Value =
  | { k: 'int'; n: number }
  | { k: 'bool'; b: boolean }
  | { k: 'pair'; fst: Value; snd: Value }
  | { k: 'closure'; param: string; body: Expr; env: Env | null; name?: string }
  | { k: 'builtin'; name: 'fst' | 'snd' };

/** Environments are linked frames, so that `let rec` can close over itself. */
export interface Env { name: string; value: Value | null; parent: Env | null }

export type Outcome =
  | { k: 'value'; value: Value }
  | { k: 'wrong'; message: string; line: number }
  | { k: 'crash'; message: string; line: number }
  | { k: 'timeout' };

class Stop extends Error { constructor(public outcome: Outcome) { super(outcome.k); } }

const lookup = (env: Env | null, name: string): Value => {
  for (let e = env; e; e = e.parent) if (e.name === name) return e.value!;
  if (name === 'fst' || name === 'snd') return { k: 'builtin', name };
  throw new Error(`unbound ${name}`); // ruled out by the parser
};

export function showValue(v: Value, depth = 0): string {
  switch (v.k) {
    case 'int': return String(v.n);
    case 'bool': return String(v.b);
    case 'pair': return depth > 6 ? '(…)' : `(${showValue(v.fst, depth + 1)}, ${showValue(v.snd, depth + 1)})`;
    case 'closure': return v.name ? `<fun ${v.name}>` : '<fun>';
    case 'builtin': return `<fun ${v.name}>`;
  }
}

const kindOf = (v: Value) => (v.k === 'closure' || v.k === 'builtin' ? 'a function' : v.k === 'int' ? 'an integer' : v.k === 'bool' ? 'a boolean' : 'a pair');

export interface RunResult {
  /** The outcome of the whole program. */
  outcome: Outcome;
  /** The value of each top-level definition that was reached, by line. */
  defs: { name: string; line: number; value: Value }[];
}

/** Runs a program. `fuel` bounds the number of evaluation steps. */
export function runLam(p: LamProgram, fuel = 200_000): RunResult {
  let steps = 0;
  const defs: RunResult['defs'] = [];
  const wrong = (message: string, e: Expr): never => { throw new Stop({ k: 'wrong', message, line: e.line }); };

  const apply = (f: Value, a: Value, at: Expr): Value => {
    if (f.k === 'closure') return ev(f.body, { name: f.param, value: a, parent: f.env });
    if (f.k === 'builtin') {
      if (a.k !== 'pair') return wrong(`${f.name} expects a pair, got ${kindOf(a)}`, at);
      return f.name === 'fst' ? a.fst : a.snd;
    }
    return wrong(`${showValue(f)} is ${kindOf(f)}, not a function: it can't be applied`, at);
  };

  const ev = (e: Expr, env: Env | null): Value => {
    if (++steps > fuel) throw new Stop({ k: 'timeout' });
    switch (e.k) {
      case 'int': return { k: 'int', n: e.n };
      case 'bool': return { k: 'bool', b: e.b };
      case 'var': return lookup(env, e.name);
      case 'fun': return { k: 'closure', param: e.param, body: e.body, env };
      case 'app': {
        const f = ev(e.fn, env);
        const a = ev(e.arg, env);
        return apply(f, a, e);
      }
      case 'pair': return { k: 'pair', fst: ev(e.fst, env), snd: ev(e.snd, env) };
      case 'if': {
        const c = ev(e.cond, env);
        if (c.k !== 'bool') return wrong(`the test of if is ${kindOf(c)}, not a boolean`, e);
        return ev(c.b ? e.then : e.else, env);
      }
      case 'bin': {
        const l = ev(e.left, env);
        const r = ev(e.right, env);
        if (l.k !== 'int' || r.k !== 'int') {
          const bad = l.k !== 'int' ? l : r;
          return wrong(`${e.op} expects integers, got ${kindOf(bad)} (${showValue(bad)})`, e);
        }
        switch (e.op) {
          case '+': return { k: 'int', n: l.n + r.n };
          case '-': return { k: 'int', n: l.n - r.n };
          case '*': return { k: 'int', n: l.n * r.n };
          case '/':
            if (r.n === 0) throw new Stop({ k: 'crash', message: 'division by zero', line: e.line });
            return { k: 'int', n: Math.trunc(l.n / r.n) };
          case '=': return { k: 'bool', b: l.n === r.n };
          case '<>': return { k: 'bool', b: l.n !== r.n };
          case '<': return { k: 'bool', b: l.n < r.n };
          case '<=': return { k: 'bool', b: l.n <= r.n };
          case '>': return { k: 'bool', b: l.n > r.n };
          case '>=': return { k: 'bool', b: l.n >= r.n };
        }
      }
      // falls through: unreachable, every operator returns
      case 'let': {
        if (e.rec) {
          const frame: Env = { name: e.name, value: null, parent: env };
          const v = ev(e.def, frame);
          if (v.k === 'closure') v.name = e.name;
          frame.value = v;
          if (e.top) defs.push({ name: e.name, line: e.line, value: v });
          return ev(e.body, frame);
        }
        const v = ev(e.def, env);
        if (v.k === 'closure' && !v.name) v.name = e.name;
        if (e.top) defs.push({ name: e.name, line: e.line, value: v });
        return ev(e.body, { name: e.name, value: v, parent: env });
      }
    }
  };

  try {
    return { outcome: { k: 'value', value: ev(p.expr, null) }, defs };
  } catch (x) {
    if (x instanceof Stop) return { outcome: x.outcome, defs };
    if (x instanceof RangeError) return { outcome: { k: 'timeout' }, defs }; // recursion too deep for JavaScript
    throw x;
  }
}

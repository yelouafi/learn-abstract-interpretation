// The concrete semantics of Tiny: an ordinary interpreter.
//
// Every variable starts at 0. `input()` returns the next value from an input source.
// Integer division truncates toward zero; dividing by zero is a runtime error.
//
// The interpreter records the state at every *program point* so that pages can
// display traces and so that the collecting semantics (sets of states) can be built
// by running the program on many inputs.

import { funByName, type Cond, type Expr, type FunDecl, type Program, type Stmt } from './ast';

export type Env = Record<string, number>;

/** A program point is where we observe the state. Displayed on `line`. */
export type PointKind = 'after' | 'head' | 'exit' | 'fentry';
export interface Point {
  key: string; kind: PointKind; stmtId: number; line: number;
  /** The function the point belongs to (undefined: the main program). */
  fn?: string;
}

export function pointKey(kind: PointKind, stmtId: number) { return `${kind}:${stmtId}`; }

/**
 * Enumerate the program points of a program:
 *  - `after:id`  after an assignment or assert, shown on its line
 *  - `head:id`   at a loop head (each time the condition is tested), shown on the `while` line
 *  - `exit:id`   after an `if` or `while` finishes, shown on its closing-brace line
 *  - `fentry:id` at the start of a function, shown on its `fun` line
 *
 * A call `y = f(…)` has an `after` point like an assignment, and the `return` of a function
 * has one too, with the state just before the function returns. Function points come first.
 */
export function programPoints(p: Program): Point[] {
  const out: Point[] = [];
  let fn: string | undefined;
  const walk = (ss: Stmt[]) => {
    for (const s of ss) {
      switch (s.kind) {
        case 'assign': case 'assert': case 'call':
          out.push({ key: pointKey('after', s.id), kind: 'after', stmtId: s.id, line: s.line, fn }); break;
        case 'if':
          walk(s.then); walk(s.else);
          out.push({ key: pointKey('exit', s.id), kind: 'exit', stmtId: s.id, line: s.endLine, fn }); break;
        case 'while':
          out.push({ key: pointKey('head', s.id), kind: 'head', stmtId: s.id, line: s.line, fn });
          walk(s.body);
          out.push({ key: pointKey('exit', s.id), kind: 'exit', stmtId: s.id, line: s.endLine, fn }); break;
      }
    }
  };
  for (const f of p.funs) {
    fn = f.name;
    out.push({ key: pointKey('fentry', f.id), kind: 'fentry', stmtId: f.id, line: f.line, fn });
    walk(f.body);
    out.push({ key: pointKey('after', f.retId), kind: 'after', stmtId: f.retId, line: f.retLine, fn });
  }
  fn = undefined;
  walk(p.body);
  return out;
}

/** The variables in scope at a point: the main program's, or its function's. */
export function pointVars(p: Program, pt: Point): string[] {
  return pt.fn ? funByName(p, pt.fn).vars : p.vars;
}

export type RunStatus =
  | { kind: 'ok' }
  | { kind: 'assert-failed'; line: number }
  | { kind: 'error'; line: number; message: string }
  | { kind: 'out-of-fuel' };

export interface TraceStep { point: string; line: number; env: Env }
export interface RunResult { status: RunStatus; trace: TraceStep[]; inputsUsed: number[] }

class Halt { constructor(public status: RunStatus) {} }

export interface RunOptions {
  /** Called for each `input()`; receives how many inputs were read before. */
  input: (index: number) => number;
  /** Maximum number of loop iterations and calls (all combined) before giving up. */
  fuel?: number;
}

/** Calls nested deeper than this stop the run (as a stack overflow would). */
const MAX_DEPTH = 200;

export function run(p: Program, opts: RunOptions): RunResult {
  const trace: TraceStep[] = [];
  const inputsUsed: number[] = [];
  let fuel = opts.fuel ?? 10_000;

  const record = (env: Env, point: string, line: number) => trace.push({ point, line, env: { ...env } });

  const evalE = (e: Expr, env: Env): number => {
    switch (e.kind) {
      case 'num': return e.value;
      case 'var': return env[e.name];
      case 'input': { const v = opts.input(inputsUsed.length); inputsUsed.push(v); return v; }
      case 'neg': return -evalE(e.arg, env);
      case 'bin': {
        const a = evalE(e.left, env), b = evalE(e.right, env);
        switch (e.op) {
          case '+': return a + b;
          case '-': return a - b;
          case '*': return a * b;
          case '/':
            if (b === 0) throw new Halt({ kind: 'error', line: e.line, message: 'division by zero' });
            return Math.trunc(a / b);
        }
      }
    }
  };

  const evalC = (c: Cond, env: Env): boolean => {
    switch (c.kind) {
      case 'bool': return c.value;
      case 'not': return !evalC(c.arg, env);
      case 'and': return evalC(c.left, env) && evalC(c.right, env);
      case 'or': return evalC(c.left, env) || evalC(c.right, env);
      case 'cmp': {
        const a = evalE(c.left, env), b = evalE(c.right, env);
        switch (c.op) {
          case '<': return a < b;
          case '<=': return a <= b;
          case '>': return a > b;
          case '>=': return a >= b;
          case '==': return a === b;
          case '!=': return a !== b;
        }
      }
    }
  };

  let depth = 0;
  /** Call f with these argument values: a fresh environment, then the body, then the return. */
  const call = (f: FunDecl, args: number[]): number => {
    if (--fuel < 0 || ++depth > MAX_DEPTH) throw new Halt({ kind: 'out-of-fuel' });
    const env: Env = Object.fromEntries(f.vars.map((v) => [v, 0]));
    f.params.forEach((x, i) => (env[x] = args[i]));
    record(env, pointKey('fentry', f.id), f.line);
    exec(f.body, env);
    const v = evalE(f.ret, env);
    record(env, pointKey('after', f.retId), f.retLine);
    depth--;
    return v;
  };

  const exec = (ss: Stmt[], env: Env) => {
    for (const s of ss) {
      switch (s.kind) {
        case 'assign':
          env[s.name] = evalE(s.expr, env);
          record(env, pointKey('after', s.id), s.line);
          break;
        case 'call': {
          const args = s.args.map((a) => evalE(a, env));
          env[s.name] = call(funByName(p, s.fn), args);
          record(env, pointKey('after', s.id), s.line);
          break;
        }
        case 'assert':
          if (!evalC(s.cond, env)) throw new Halt({ kind: 'assert-failed', line: s.line });
          record(env, pointKey('after', s.id), s.line);
          break;
        case 'if':
          exec(evalC(s.cond, env) ? s.then : s.else, env);
          record(env, pointKey('exit', s.id), s.endLine);
          break;
        case 'while':
          for (;;) {
            record(env, pointKey('head', s.id), s.line);
            if (!evalC(s.cond, env)) break;
            if (--fuel < 0) throw new Halt({ kind: 'out-of-fuel' });
            exec(s.body, env);
          }
          record(env, pointKey('exit', s.id), s.endLine);
          break;
      }
    }
  };

  try {
    exec(p.body, Object.fromEntries(p.vars.map((v) => [v, 0])));
    return { status: { kind: 'ok' }, trace, inputsUsed };
  } catch (e) {
    if (e instanceof Halt) return { status: e.status, trace, inputsUsed };
    throw e;
  }
}

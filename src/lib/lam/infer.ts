// Type inference for Lam, directly on the syntax (Milner's algorithm W), with a
// choice for `let` and for `let rec`:
//
//   let: 'mono'  one type for all uses of a let-bound name (Hindley)
//        'poly'  generalize, then a fresh instance at each use (Damas–Milner)
//   rec: 'mono'  recursive calls inside the definition share one type (Milner)
//        'poly'  recursive calls may use different instances (Milner–Mycroft): the
//                type of f is the least fixpoint of
//                  σ ↦ generalize(type of the definition, assuming f : σ)
//                computed by Kleene iteration from ⊥ = ∀'a 'b. 'a -> 'b
//                (Cousot 1997, section 17). The lattice of types has infinite
//                ascending chains, so after `maxIter` iterations we widen: we take
//                the monomorphic-recursion type instead, which is a post-fixpoint,
//                hence sound (or fail if there is none).
//
// The equations of equations.ts give the same answers for rec: 'mono'; the tests
// check it. This file is what the widget uses for polymorphic recursion, where
// iteration is needed.

import type { Expr, LamProgram } from './ast';
import {
  BOOL, INT, fn, pair, tv, freeVars, resolve, unify, prettyType, sameUpToRenaming, showType, letter,
  type Scheme, type Subst, type Type, type UnifyError,
} from './types';

export interface InferOptions {
  let: 'mono' | 'poly';
  rec: 'mono' | 'poly';
  /** rec: 'poly' only: iterations before widening (default 8). */
  maxIter?: number;
}

export interface RecIteration { assumed: string; got: string; stable: boolean }
export interface RecLog {
  name: string;
  line: number;
  iterations: RecIteration[];
  outcome: 'stable' | 'widened' | 'error';
  /** The type of f after the fixpoint (or after widening). */
  result?: string;
  error?: string;
}

export interface InferResult {
  ok: boolean;
  /** The type of the whole program. */
  type?: string;
  error?: { message: string; line: number };
  /** The type of each top-level definition that was typed. */
  decls: { name: string; line: number; type: string }[];
  recs: RecLog[];
}

/** Iterates bigger than this are widened at once. */
const MAX_SIZE = 200;
const typeSize = (t: Type): number => (t.t === 'fn' || t.t === 'pair' ? 1 + typeSize(t.a) + typeSize(t.b) : 1);

export class TypeError extends Error { constructor(message: string, public line: number) { super(message); } }

export function inferLam(p: LamProgram, opts: InferOptions): InferResult {
  const maxIter = opts.maxIter ?? 8;
  let s: Subst = new Map();
  let counter = 0;
  const fresh = () => tv(++counter);
  const recs: RecLog[] = [];
  const declTypes: { name: string; line: number; sc: Scheme }[] = [];

  type Env = Map<string, Scheme>;
  const mono = (t: Type): Scheme => ({ vars: [], type: t });
  const envVars = (env: Env) => {
    const out = new Set<number>();
    for (const sc of env.values()) for (const v of freeVars(sc.type, s)) if (!sc.vars.includes(v)) out.add(v);
    return out;
  };
  const generalize = (env: Env, t: Type): Scheme => {
    const ev = envVars(env);
    return { vars: [...freeVars(t, s)].filter((v) => !ev.has(v)), type: resolve(t, s) };
  };
  const instantiate = (sc: Scheme): Type => {
    const ren = new Map(sc.vars.map((v) => [v, fresh()]));
    const go = (t: Type): Type => {
      if (t.t === 'var') return ren.get(t.v) ?? t;
      if (t.t === 'fn' || t.t === 'pair') return { t: t.t, a: go(t.a), b: go(t.b) };
      return t;
    };
    return go(resolve(sc.type, s));
  };
  const describe = (e: UnifyError) => {
    const names = new Map<number, string>();
    const show = (t: Type) => prettyType(t, s, names);
    if (e.k === 'occurs') {
      const v = show(tv(e.v));
      return `${v} would have to equal ${show(e.t)}, which contains ${v}: no finite type does`;
    }
    return `expected ${show(e.b)} but found ${show(e.a)}`;
  };
  const expect = (found: Type, expected: Type, at: Expr, what: string) => {
    const r = unify(found, expected, s);
    if (!r.ok) throw new TypeError(`${what}: ${describe(r.error)}`, at.line);
  };
  const showScheme = (sc: Scheme) => {
    // Quantified variables first, as 'a 'b ...; others (free in the environment) as '_a ...
    const names = new Map<number, string>();
    const t = resolve(sc.type, s);
    let q = 0, f = 0;
    return showType(t, s, (v) => {
      if (!names.has(v)) names.set(v, sc.vars.includes(v) ? letter(q++) : `'_${letter(f++).slice(1)}`);
      return names.get(v)!;
    });
  };

  const infer = (e: Expr, env: Env): Type => {
    switch (e.k) {
      case 'int': return INT;
      case 'bool': return BOOL;
      case 'var': {
        const sc = env.get(e.name);
        if (sc) return instantiate(sc);
        const a = fresh(), b = fresh();
        return fn(pair(a, b), e.name === 'fst' ? a : b);
      }
      case 'fun': {
        const x = fresh();
        const t = infer(e.body, new Map(env).set(e.param, mono(x)));
        return fn(x, t);
      }
      case 'app': {
        const tf = infer(e.fn, env);
        const ta = infer(e.arg, env);
        const a = fresh(), r = fresh();
        const isFn = unify(tf, fn(a, r), s);
        if (!isFn.ok) throw new TypeError(`in ${short(e)}: ${short(e.fn)} has type ${prettyType(tf, s)}, it is not a function`, e.line);
        const ok = unify(a, ta, s);
        if (!ok.ok) {
          const names = new Map<number, string>();
          throw new TypeError(`in ${short(e)}: the function expects ${prettyType(a, s, names)}, the argument has type ${prettyType(ta, s, names)}`, e.line);
        }
        return r;
      }
      case 'bin': {
        const l = infer(e.left, env);
        expect(l, INT, e.left, `left of ${e.op}`);
        const r = infer(e.right, env);
        expect(r, INT, e.right, `right of ${e.op}`);
        return ['+', '-', '*', '/'].includes(e.op) ? INT : BOOL;
      }
      case 'if': {
        expect(infer(e.cond, env), BOOL, e.cond, 'test of if');
        const a = infer(e.then, env);
        const b = infer(e.else, env);
        expect(b, a, e.else, 'the two branches of if');
        return a;
      }
      case 'pair': return pair(infer(e.fst, env), infer(e.snd, env));
      case 'let': {
        const sc = e.rec ? inferRec(e, env) : bindLet(env, infer(e.def, env));
        if (e.top) declTypes.push({ name: e.name, line: e.line, sc });
        return infer(e.body, new Map(env).set(e.name, sc));
      }
    }
  };
  const short = (e: Expr) => {
    const t = (e.label ?? p.src.slice(e.from, e.to)).replace(/\s+/g, ' ');
    return t.length > 30 ? t.slice(0, 29) + '…' : t;
  };
  const bindLet = (env: Env, t: Type): Scheme => (opts.let === 'poly' ? generalize(env, t) : mono(t));

  /** let rec f = def: monomorphic recursion. */
  const monoRec = (e: Expr & { k: 'let' }, env: Env): Type => {
    const f = fresh();
    const t = infer(e.def, new Map(env).set(e.name, mono(f)));
    expect(t, f, e, `${e.name} is used at a different type in its own definition`);
    return t;
  };

  const inferRec = (e: Expr & { k: 'let' }, env: Env): Scheme => {
    if (opts.rec === 'mono') return bindLet(env, monoRec(e, env));
    const log: RecLog = { name: e.name, line: e.line, iterations: [], outcome: 'stable' };
    recs.push(log);
    const a = fresh(), b = fresh();
    let sigma: Scheme = { vars: [a.t === 'var' ? a.v : 0, b.t === 'var' ? b.v : 0], type: fn(a, b) };
    for (let i = 0; i < maxIter; i++) {
      const before = new Map(s);
      const nested = recs.length;
      let next: Scheme;
      try {
        next = generalize(env, infer(e.def, new Map(env).set(e.name, sigma)));
      } catch (x) {
        if (!(x instanceof TypeError)) throw x;
        log.outcome = 'error';
        log.error = x.message;
        log.iterations.push({ assumed: showScheme(sigma), got: '⊤ (type error)', stable: false });
        throw new TypeError(`${x.message} (iteration ${i + 1} for ${e.name})`, x.line);
      }
      if (typeSize(next.type) > MAX_SIZE) {
        // The iterates are growing fast: widen now rather than after maxIter steps.
        log.iterations.push({ assumed: showScheme(sigma), got: `(a type with more than ${MAX_SIZE} parts)`, stable: false });
        s = before;
        recs.length = nested;
        break;
      }
      const keep = envVars(env);
      const stable = sameUpToRenaming(next.type, sigma.type, s, keep);
      log.iterations.push({ assumed: showScheme(sigma), got: showScheme(next), stable });
      if (stable) {
        log.result = showScheme(next);
        // The let-bound name is then used with this scheme (or a monotype, with let: 'mono').
        return opts.let === 'poly' ? next : mono(resolve(next.type, s));
      }
      s = before;
      recs.length = nested; // forget the logs of nested let recs from this attempt
      sigma = next;
    }
    // Widening: jump to Milner's monomorphic-recursion type, a sound post-fixpoint.
    log.outcome = 'widened';
    try {
      const t = monoRec(e, env);
      const sc = bindLet(env, t);
      log.result = showScheme(generalize(env, t));
      return sc;
    } catch (x) {
      if (x instanceof TypeError) log.error = x.message;
      throw x;
    }
  };

  try {
    const t = infer(p.expr, new Map());
    return {
      ok: true,
      type: prettyType(t, s),
      decls: declTypes.map((d) => ({ name: d.name, line: d.line, type: showScheme(opts.let === 'poly' ? d.sc : { vars: [...freeVars(d.sc.type, s)], type: d.sc.type }) })),
      recs,
    };
  } catch (x) {
    if (!(x instanceof TypeError)) throw x;
    return {
      ok: false,
      error: { message: x.message, line: x.line },
      decls: declTypes.map((d) => ({ name: d.name, line: d.line, type: showScheme(opts.let === 'poly' ? d.sc : { vars: [...freeVars(d.sc.type, s)], type: d.sc.type }) })),
      recs,
    };
  }
}

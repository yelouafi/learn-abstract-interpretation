// Type inference as equations (chapters 11 and 12).
//
// Like the equations of chapter 5, but with one unknown per *subterm* instead of
// one per program point: Tn is the type of the n-th piece of the program.
// Each construct gives equations between unknowns:
//
//   n            Tn = int
//   x            Tn = Tx                    (the unknown of the binder of x)
//   fun x -> e   Tn = Tx -> Te
//   e1 e2        T1 = T2 -> Tn
//   e1 + e2      T1 = int, T2 = int, Tn = int
//   if c ...     Tc = bool, Tn = Tthen, Tn = Telse
//   (e1, e2)     Tn = T1 * T2
//
// Solving them is unification, one equation at a time (see types.ts). What
// changes between the type systems is how a `let`-bound name is treated:
//
//   mono    one type for all its uses: each use is Tuse = Tdef (Hindley's monotypes)
//   copies  one copy of the definition's equations per use, like inlining in chapter 8
//           (Cousot's Church/Curry polytypes: a set of monotypes, one per use)
//   poly    solve the definition, generalize its type to a scheme ∀'a. ..., and give
//           each use a fresh instance (Damas–Milner let-polymorphism)
//
// In all three, `let rec f` is monomorphic inside its own definition (Milner).
// Polymorphic recursion is in infer.ts, because it needs iteration.

import { nodeText, type Expr, type LamProgram } from './ast';
import {
  BOOL, INT, fn, pair, tv, freeVars, resolve, unify, showType, prettyScheme, describeUnifyError,
  type Scheme, type Subst, type Type,
} from './types';

export type TypeMode = 'mono' | 'copies' | 'poly';

export class TypeEqError extends Error {}

export interface TUnknown {
  v: number;
  /** What the unknown is the type of, as shown to the reader. */
  term: string;
  line: number;
  group: number;
  role: 'term' | 'binder' | 'fresh';
}

type EnvEntry = { k: 'mono'; type: Type } | { k: 'scheme'; key: number };

export type TConstraint = { line: number; group: number; term: string } & (
  | { k: 'eq'; lhs: Type; rhs: Type }
  /** poly: generalize the type of a let-bound definition into a scheme. */
  | { k: 'gen'; key: number; name: string; def: Type; env: EnvEntry[] }
  /** poly: the type of a use is a fresh instance of a scheme. */
  | { k: 'inst'; key: number; name: string; lhs: Type }
);

export interface TopTypes {
  name: string;
  line: number;
  /** The type of each copy of the definition (one, except in mode 'copies'). */
  roots: Type[];
  /** mode 'poly': the key of its scheme. */
  key?: number;
}

export interface TypeEquations {
  mode: TypeMode;
  unknowns: TUnknown[];
  constraints: TConstraint[];
  groups: string[];
  /** The type of the whole program. */
  root: Type;
  decls: TopTypes[];
}

const MAX_UNKNOWNS = 4000;

/** fst : 'a * 'b -> 'a and snd : 'a * 'b -> 'b, as fresh instances. */
function builtinType(name: string, fresh: (term: string) => Type): Type {
  const a = fresh(`'a of ${name}`), b = fresh(`'b of ${name}`);
  return fn(pair(a, b), name === 'fst' ? a : b);
}

export function buildTypeEquations(p: LamProgram, mode: TypeMode): TypeEquations {
  const unknowns: TUnknown[] = [];
  const constraints: TConstraint[] = [];
  const groups: string[] = [];
  let group = -1;
  let nextKey = 0;
  /** A sort key per group, so that copies can be listed in source order. */
  const groupKeys: number[][] = [];
  const newGroup = (label: string, key: number[]) => { groups.push(label); groupKeys.push(key); return groups.length - 1; };
  const fresh = (term: string, line: number, role: TUnknown['role'] = 'term'): Type => {
    if (unknowns.length >= MAX_UNKNOWNS) throw new TypeEqError(`More than ${MAX_UNKNOWNS} unknowns: too many copies. Try another way of typing let.`);
    const v = unknowns.length + 1;
    unknowns.push({ v, term, line, group, role });
    return tv(v);
  };
  const eq = (lhs: Type, rhs: Type, e: Expr, term = nodeText(p, e)) =>
    constraints.push({ k: 'eq', lhs, rhs, line: e.line, group, term });

  type Binding =
    | { k: 'mono'; type: Type }
    | { k: 'copy'; make: (use: Expr) => Type }
    | { k: 'scheme'; key: number; name: string; def: Type };
  type Scope = Map<string, Binding>;

  const decls: TopTypes[] = [];
  const declOf = new Map<Expr, TopTypes>();
  for (const d of p.decls) { const t: TopTypes = { name: d.name, line: d.line, roots: [] }; decls.push(t); declOf.set(d.node, t); }
  const isSynthetic = (e: Expr) => e.k === 'var' && e.from === p.src.length && e.label !== undefined;

  const envOf = (scope: Scope): EnvEntry[] => {
    const out: EnvEntry[] = [];
    for (const b of scope.values()) {
      if (b.k === 'mono') out.push({ k: 'mono', type: b.type });
      else if (b.k === 'scheme') out.push({ k: 'scheme', key: b.key });
    }
    return out;
  };

  /** Generates the equations of e, and returns its unknown. */
  const gen = (e: Expr, scope: Scope): Type => {
    if (e.k === 'let' && e.top) return genLet(e, scope, null, true);
    if (isSynthetic(e)) {
      // The program ends with a definition: its type is the program's type.
      const b = scope.get((e as { name: string }).name)!;
      return b.k === 'copy' ? b.make(e) : b.k === 'mono' ? b.type : b.def;
    }
    const T = fresh(nodeText(p, e), e.line);
    switch (e.k) {
      case 'int': eq(T, INT, e); break;
      case 'bool': eq(T, BOOL, e); break;
      case 'var': {
        const b = scope.get(e.name);
        if (!b) { eq(T, builtinType(e.name, (t) => fresh(t, e.line, 'fresh')), e); break; }
        if (b.k === 'mono') eq(T, b.type, e);
        else if (b.k === 'copy') eq(T, b.make(e), e);
        else constraints.push({ k: 'inst', key: b.key, name: b.name, lhs: T, line: e.line, group, term: nodeText(p, e) });
        break;
      }
      case 'fun': {
        const X = fresh(e.param, e.line, 'binder');
        const at = constraints.length;
        const B = gen(e.body, new Map(scope).set(e.param, { k: 'mono', type: X }));
        constraints.splice(at, 0, { k: 'eq', lhs: T, rhs: fn(X, B), line: e.line, group, term: nodeText(p, e) });
        break;
      }
      case 'app': {
        const at = constraints.length;
        const F = gen(e.fn, scope);
        const A = gen(e.arg, scope);
        // Show the application's equation before those of its parts.
        constraints.splice(at, 0, { k: 'eq', lhs: F, rhs: fn(A, T), line: e.line, group, term: nodeText(p, e) });
        break;
      }
      case 'bin': {
        const at = constraints.length;
        const L = gen(e.left, scope);
        const R = gen(e.right, scope);
        const cmp = !['+', '-', '*', '/'].includes(e.op);
        const term = nodeText(p, e);
        constraints.splice(at, 0,
          { k: 'eq', lhs: T, rhs: cmp ? BOOL : INT, line: e.line, group, term },
          { k: 'eq', lhs: L, rhs: INT, line: e.line, group, term: `left of ${e.op}` },
          { k: 'eq', lhs: R, rhs: INT, line: e.line, group, term: `right of ${e.op}` });
        break;
      }
      case 'if': {
        const at = constraints.length;
        const C = gen(e.cond, scope);
        const A = gen(e.then, scope);
        const B = gen(e.else, scope);
        constraints.splice(at, 0,
          { k: 'eq', lhs: C, rhs: BOOL, line: e.line, group, term: 'test of if' },
          { k: 'eq', lhs: T, rhs: A, line: e.line, group, term: 'then branch' },
          { k: 'eq', lhs: T, rhs: B, line: e.line, group, term: 'else branch' });
        break;
      }
      case 'pair': {
        const at = constraints.length;
        const A = gen(e.fst, scope);
        const B = gen(e.snd, scope);
        constraints.splice(at, 0, { k: 'eq', lhs: T, rhs: pair(A, B), line: e.line, group, term: nodeText(p, e) });
        break;
      }
      case 'let': return genLet(e, scope, T, false);
    }
    return T;
  };

  /** let [rec] x = def in body. T is the unknown of the whole let. */
  const genLet = (e: Expr & { k: 'let' }, scope: Scope, T: Type | null, top: boolean): Type => {
    const decl = declOf.get(e);
    const outer = group;
    if (top) group = newGroup(`let ${e.name}  (line ${e.line})`, [e.from]);
    const defIn = (sc: Scope): Type => {
      if (!e.rec) return gen(e.def, sc);
      const F = fresh(`${e.name} (in its own definition)`, e.line, 'binder');
      const D = gen(e.def, new Map(sc).set(e.name, { k: 'mono', type: F }));
      eq(F, D, e.def, `let rec ${e.name}`);
      return D;
    };
    let binding: Binding;
    let copies = 0;
    if (mode === 'mono') {
      const D = defIn(scope);
      decl?.roots.push(D);
      binding = { k: 'mono', type: D };
    } else if (mode === 'poly') {
      const D = defIn(scope);
      decl?.roots.push(D);
      const key = nextKey++;
      if (decl) decl.key = key;
      constraints.push({ k: 'gen', key, name: e.name, def: D, env: envOf(scope), line: e.line, group, term: `let ${e.name}` });
      binding = { k: 'scheme', key, name: e.name, def: D };
    } else {
      const makeCopy = (label: string, at: number) => {
        const save = group;
        group = newGroup(label, [e.from, at]);
        const D = defIn(scope);
        decl?.roots.push(D);
        group = save;
        copies++;
        return D;
      };
      binding = {
        k: 'copy',
        make: (use) => makeCopy(isSynthetic(use)
          ? `let ${e.name}  (line ${e.line})`
          : `copy of ${e.name} for its use on line ${use.line}`, use.from),
      };
      // Checked once even if never used: with eager evaluation, a definition that
      // goes wrong makes the whole let go wrong.
      const B = genBody(e, scope, binding, T, outer, top);
      if (copies === 0) makeCopy(top ? `let ${e.name}  (line ${e.line})` : `${e.name}, not used: checked once  (line ${e.line})`, -1);
      return B;
    }
    return genBody(e, scope, binding, T, outer, top);
  };

  const genBody = (e: Expr & { k: 'let' }, scope: Scope, binding: Binding, T: Type | null, outer: number, top: boolean): Type => {
    if (top || !T) {
      // A top-level let is plumbing, with no unknown of its own: its type is its body's.
      group = outer;
      return gen(e.body, new Map(scope).set(e.name, binding));
    }
    const B = gen(e.body, new Map(scope).set(e.name, binding));
    eq(T, B, e, `let ${e.name} … in …`);
    return T;
  };

  const save = group;
  group = newGroup('final expression', [Infinity]);
  const root = gen(p.expr, new Map());
  group = save;
  const sys: TypeEquations = { mode, unknowns, constraints, groups, root, decls };
  // Copies are made where names are used, from the innermost body out: list them
  // in source order instead, and number the unknowns in that order.
  if (mode === 'copies') {
    const cmp = (a: number[], b: number[]) => {
      for (let i = 0; i < Math.max(a.length, b.length); i++) {
        const x = a[i] ?? -Infinity, y = b[i] ?? -Infinity;
        if (x !== y) return x < y ? -1 : 1;
      }
      return 0;
    };
    constraints.sort((a, b) => cmp(groupKeys[a.group], groupKeys[b.group]));
    renumber(sys);
  }
  return sys;
}

/** Renames unknowns T1, T2, ... in order of first appearance in the equations. */
function renumber(sys: TypeEquations) {
  const map = new Map<number, number>();
  const see = (t: Type) => {
    if (t.t === 'var') { if (!map.has(t.v)) map.set(t.v, map.size + 1); }
    else if (t.t === 'fn' || t.t === 'pair') { see(t.a); see(t.b); }
  };
  for (const c of sys.constraints) {
    if (c.k === 'eq') { see(c.lhs); see(c.rhs); } else if (c.k === 'inst') see(c.lhs); else see(c.def);
  }
  for (const u of sys.unknowns) if (!map.has(u.v)) map.set(u.v, map.size + 1);
  const ren = (t: Type): Type => {
    if (t.t === 'var') return tv(map.get(t.v)!);
    if (t.t === 'fn' || t.t === 'pair') return { t: t.t, a: ren(t.a), b: ren(t.b) };
    return t;
  };
  for (const c of sys.constraints) {
    if (c.k === 'eq') { c.lhs = ren(c.lhs); c.rhs = ren(c.rhs); }
    else if (c.k === 'inst') c.lhs = ren(c.lhs);
    else c.def = ren(c.def);
  }
  for (const u of sys.unknowns) u.v = map.get(u.v)!;
  sys.unknowns.sort((a, b) => a.v - b.v);
  for (const d of sys.decls) d.roots = d.roots.map(ren).sort((a, b) => (a.t === 'var' && b.t === 'var' ? a.v - b.v : 0));
  sys.root = ren(sys.root);
}

export interface SolveStep {
  /** The constraint processed, by index. */
  c: number;
  /** Variables solved by this step, with their value. */
  binds: [number, Type][];
  /** For 'gen': the scheme. For 'inst': the fresh instance. */
  note?: string;
  error?: string;
  /** How many unknowns exist after this step (instantiation makes new ones). */
  unknowns: number;
}

export interface Solution {
  steps: SolveStep[];
  /** Unknowns, including the fresh ones made by instantiation. */
  unknowns: TUnknown[];
  ok: boolean;
  /** Index of the constraint that failed. */
  failed?: number;
  error?: string;
  schemes: Map<number, Scheme>;
  subst: Subst;
}

export const unknownName = (v: number) => `T${v}`;

/** Solves the constraints in order, one unification per step. Stops at the first failure. */
export function solveTypeEquations(sys: TypeEquations): Solution {
  const s: Subst = new Map();
  const unknowns = sys.unknowns.slice();
  const schemes = new Map<number, Scheme>();
  const steps: SolveStep[] = [];
  const name = unknownName;
  const envVars = (env: EnvEntry[]) => {
    const out = new Set<number>();
    for (const en of env) {
      if (en.k === 'mono') freeVars(en.type, s, out);
      else {
        const sc = schemes.get(en.key)!;
        for (const v of freeVars(sc.type, s)) if (!sc.vars.includes(v)) out.add(v);
      }
    }
    return out;
  };
  for (let i = 0; i < sys.constraints.length; i++) {
    const c = sys.constraints[i];
    if (c.k === 'gen') {
      const env = envVars(c.env);
      const vars = [...freeVars(c.def, s)].filter((v) => !env.has(v));
      const sc = { vars, type: resolve(c.def, s) };
      schemes.set(c.key, sc);
      steps.push({ c: i, binds: [], note: `${c.name} : ${prettyScheme(sc, s, name)}`, unknowns: unknowns.length });
      continue;
    }
    let lhs: Type, rhs: Type, note: string | undefined;
    if (c.k === 'inst') {
      const sc = schemes.get(c.key)!;
      const ren = new Map<number, Type>();
      for (const v of sc.vars) {
        const nv = unknowns.length + 1;
        unknowns.push({ v: nv, term: `instance of ${c.name}, line ${c.line}`, line: c.line, group: c.group, role: 'fresh' });
        ren.set(v, tv(nv));
      }
      const inst = (t: Type): Type => {
        if (t.t === 'var') return ren.get(t.v) ?? t;
        if (t.t === 'fn' || t.t === 'pair') return { t: t.t, a: inst(t.a), b: inst(t.b) };
        return t;
      };
      lhs = c.lhs; rhs = inst(sc.type);
      note = `${showType(lhs, new Map(), name)} = ${showType(rhs, new Map(), name)}, an instance of ${prettyScheme(sc, s, name)}`;
    } else { lhs = c.lhs; rhs = c.rhs; }
    const r = unify(lhs, rhs, s);
    if (!r.ok) {
      const error = describeUnifyError(r.error, s, name);
      steps.push({ c: i, binds: [], note, error, unknowns: unknowns.length });
      return { steps, unknowns, ok: false, failed: i, error, schemes, subst: s };
    }
    steps.push({ c: i, binds: r.solved.map((v) => [v, s.get(v)!]), note, unknowns: unknowns.length });
  }
  return { steps, unknowns, ok: true, schemes, subst: s };
}

/** The substitution after the first n steps. */
export function substAt(sol: Solution, n: number): Subst {
  const s: Subst = new Map();
  for (let i = 0; i < n && i < sol.steps.length; i++) for (const [v, t] of sol.steps[i].binds) s.set(v, t);
  return s;
}

export function showEquation(c: TConstraint): string {
  const n = new Map<number, Type>();
  switch (c.k) {
    case 'eq': return `${showType(c.lhs, n, unknownName)} = ${showType(c.rhs, n, unknownName)}`;
    case 'gen': return `generalize ${c.name} from ${showType(c.def, n, unknownName)}`;
    case 'inst': return `${showType(c.lhs, n, unknownName)} = an instance of ${c.name}`;
  }
}

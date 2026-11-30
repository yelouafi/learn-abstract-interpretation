// A program as a system of equations, and Kleene iteration to solve it.
//
// There is one unknown X_i per program point (plus X_0 for the program start). Each
// unknown is defined by an equation whose right-hand side reads other unknowns:
//
//   X_0 = init
//   X_1 = ⟦x = input()⟧ X_0
//   X_3 = X_2 ⊔ X_5                       (loop head: from before the loop, or from the body)
//   X_4 = ⟦x = x - 1⟧ [x > 0] X_3
//
// Together the equations form one function F on vectors of states, and the program's
// meaning is the least fixpoint of F. Kleene iteration computes it:
//
//   X⁰ = (⊥, ⊥, …),   Xᵏ⁺¹ = F(Xᵏ),   stop when Xᵏ⁺¹ = Xᵏ.
//
// With functions (chapter 8), a function's body gets equations like any code, written once per
// context: one copy for all calls (summaries), one per call site, or one per call path (inlining).
// Two kinds of equation cross a call:
//
//   X_entry = {x ← e} X_before ⊔ …        the callee's entry, joined over the calls that lead to this copy
//   X_after = ⟦y ← X_return.r⟧ X_before   the caller's state, with y set to the value returned

import { funByName, negate, showCond, showExpr, type FunDecl, type Program, type Stmt } from './ast';
import { pointKey, type PointKind } from './interp';
import type { StateLattice } from './states';
import type { CallBridge } from './analyzer';

export type Solution<S> = Map<string, S>;

export interface Unknown<S> {
  key: string;
  /** X_i */
  name: string;
  /** Source line where the point is displayed (0 for the program start). */
  line: number;
  kind: PointKind | 'entry' | 'return';
  /** Human-readable right-hand side, e.g. "X2 ⊔ X5". */
  rhs: string;
  /** Evaluate the right-hand side in the current solution. */
  eval: (X: Solution<S>) => S;
  /** The program point this unknown describes (several copies of a function share their points). */
  point: string;
  /** The lattice of this unknown's states, when it isn't the main program's (a function's own variables). */
  L?: StateLattice<S>;
  /** The variables of this unknown's states. */
  vars?: string[];
  /** Which copy of the equations this unknown belongs to: "main", or a function with its context. */
  group: string;
}

export const ENTRY = 'entry';

const KIND_LABEL: Record<Unknown<unknown>['kind'], string> = {
  entry: 'program start',
  after: 'after statement',
  head: 'loop head',
  fentry: 'function entry',
  return: 'function return',
  exit: 'after if/while',
};
export const kindLabel = (k: Unknown<unknown>['kind']) => KIND_LABEL[k];

/** Where widening and narrowing apply: points that every cycle of equations goes through. */
export const isWideningPoint = (u: { kind: Unknown<unknown>['kind'] }) => u.kind === 'head' || u.kind === 'fentry' || u.kind === 'return';

/**
 * How many copies of a function's equations to write (chapter 8). A copy is identified by
 * its context, the string of call sites that led to it, cut to its last k sites:
 *  - 0:      one copy per function, shared by all its calls (summaries)
 *  - k ≥ 1:  one copy per string of the last k call sites
 *  - 'path': one copy per complete call path (inlining); infinitely many with recursion
 */
export type Contexts = number | 'path';

export interface EquationOptions<S> {
  /** Needed for programs with functions: how states cross a call. */
  bridge?: CallBridge<S, any>;
  contexts?: Contexts;
  /** With 'path', stop with an error beyond this many copies. */
  maxCopies?: number;
}

/** Raised when a program's equations can't be written down with these options. */
export class EquationError extends Error {}

const MAIN = 'main';

export function buildEquations<S>(p: Program, L: StateLattice<S>, opts: EquationOptions<S> = {}): Unknown<S>[] {
  if (p.funs.length && !opts.bridge) throw new EquationError('the equations of chapter 5 do not cover functions (see chapter 8)');
  const B = opts.bridge!;
  const contexts = opts.contexts ?? 0;
  const maxCopies = opts.maxCopies ?? 200;

  // Right-hand sides mention other unknowns by key; their names X_i are only known at the end,
  // once every copy has been written. \u0001key\u0001 is a placeholder for the name of `key`.
  const nameOf = (k: string) => `\u0001${k}\u0001`;
  const eqs = new Map<string, Unknown<S>>();
  const order: string[] = [];

  /** Where equations are being written: one copy of the main program or of a function. */
  interface Scope {
    L: StateLattice<S>; vars: string[]; group: string;
    /** Suffix that makes the keys of this copy's points unique ('' for main). */
    suffix: string;
    /** The call sites that led here (statement ids), and the functions on the way. */
    ctx: number[]; stack: string[];
  }

  interface In { f: (X: Solution<S>) => S; text: string }
  const ref = (k: string): In => ({ f: (X) => X.get(k)!, text: nameOf(k) });

  const add = (sc: Scope, point: string, line: number, kind: Unknown<S>['kind'], rhs: string, f: (X: Solution<S>) => S) => {
    const key = point + sc.suffix;
    if (!eqs.has(key)) order.push(key);
    eqs.set(key, { key, name: '', line, kind, rhs, eval: f, point, L: sc.L === L ? undefined : sc.L, vars: sc.vars, group: sc.group });
    return key;
  };

  // ---- copies of functions ----
  interface Copy { f: FunDecl; sc: Scope; entry: string; ret: string; contribs: In[] }
  const copies = new Map<string, Copy>();
  const todo: Copy[] = [];
  const lineOf = new Map<number, number>();
  const ctxText = (ctx: number[]) => ctx.map((id) => lineOf.get(id)).join(' → ');
  const getCopy = (f: FunDecl, ctx: number[], stack: string[]): Copy => {
    const id = `${f.name}|${ctx.join(',')}`;
    let c = copies.get(id);
    if (c) return c;
    if (copies.size >= maxCopies) throw new EquationError(`more than ${maxCopies} copies of function bodies: the equation system is too big to write down`);
    const FL = B.lattice(f);
    const group = contexts === 0 ? `${f.name}: one copy for all calls` : `${f.name}: calls via line ${ctxText(ctx)}`;
    const sc: Scope = { L: FL, vars: f.vars, group, suffix: contexts === 0 ? '' : `#${id}`, ctx, stack: [...stack, f.name] };
    c = { f, sc, entry: pointKey('fentry', f.id) + sc.suffix, ret: pointKey('after', f.retId) + sc.suffix, contribs: [] };
    copies.set(id, c);
    todo.push(c);
    return c;
  };

  const block = (sc: Scope, ss: Stmt[], inp: In): In => {
    for (const s of ss) inp = stmt(sc, s, inp);
    return inp;
  };

  const stmt = (sc: Scope, s: Stmt, inp: In): In => {
    const SL = sc.L;
    lineOf.set(s.id, s.line);
    switch (s.kind) {
      case 'assign': {
        const k = add(sc, pointKey('after', s.id), s.line, 'after', `⟦${s.name} = ${showExpr(s.expr)}⟧ ${inp.text}`, (X) => SL.assign(inp.f(X), s.name, s.expr));
        return ref(k);
      }
      case 'call': {
        const f = funByName(p, s.fn);
        if (contexts === 'path' && sc.stack.includes(f.name)) {
          throw new EquationError(`${f.name} is recursive: one copy per call path means infinitely many copies of its equations.`);
        }
        const ctx = contexts === 'path' ? [...sc.ctx, s.id] : contexts === 0 ? [] : [...sc.ctx, s.id].slice(-contexts);
        const c = getCopy(f, ctx, sc.stack);
        // The call feeds the callee's entry: a fresh frame, parameters bound to the arguments.
        const binds = f.params.map((x, i) => `${x} ← ${showExpr(s.args[i])}`).join(', ');
        c.contribs.push({ f: (X) => B.enter(inp.f(X), s.args, f), text: `{${binds}} ${inp.text}` });
        // After the call: the caller's state, with the result read from the callee's return point.
        const FL = c.sc.L;
        const ret = showExpr(f.ret);
        const k = add(sc, pointKey('after', s.id), s.line, 'after',
          `⟦${s.name} ← ${nameOf(c.ret)}.${f.ret.kind === 'var' ? ret : `(${ret})`}⟧ ${inp.text}`,
          (X) => {
            const exit = X.get(c.ret)!;
            return FL.isBottom(exit) ? SL.bottom : B.bind(inp.f(X), s.name, B.result(f, exit));
          });
        return ref(k);
      }
      case 'assert': {
        const k = add(sc, pointKey('after', s.id), s.line, 'after', `[${showCond(s.cond)}] ${inp.text}`, (X) => SL.filter(inp.f(X), s.cond));
        return ref(k);
      }
      case 'if': {
        const neg = negate(s.cond);
        const t = block(sc, s.then, { f: (X) => SL.filter(inp.f(X), s.cond), text: `[${showCond(s.cond)}] ${inp.text}` });
        const e = block(sc, s.else, { f: (X) => SL.filter(inp.f(X), neg), text: `[${showCond(neg)}] ${inp.text}` });
        const k = add(sc, pointKey('exit', s.id), s.endLine, 'exit', `${t.text} ⊔ ${e.text}`, (X) => SL.join(t.f(X), e.f(X)));
        return ref(k);
      }
      case 'while': {
        const neg = negate(s.cond);
        // Reserve the head first so that equations print in program order.
        const head = add(sc, pointKey('head', s.id), s.line, 'head', '', () => SL.bottom);
        const body = block(sc, s.body, { f: (X) => SL.filter(X.get(head)!, s.cond), text: `[${showCond(s.cond)}] ${nameOf(head)}` });
        add(sc, pointKey('head', s.id), s.line, 'head', `${inp.text} ⊔ ${body.text}`, (X) => SL.join(inp.f(X), body.f(X)));
        const k = add(sc, pointKey('exit', s.id), s.endLine, 'exit', `[${showCond(neg)}] ${nameOf(head)}`, (X) => SL.filter(X.get(head)!, neg));
        return ref(k);
      }
    }
  };

  const main: Scope = { L, vars: p.vars, group: MAIN, suffix: '', ctx: [], stack: [] };
  order.push(ENTRY);
  eqs.set(ENTRY, { key: ENTRY, name: '', line: 0, kind: 'entry', rhs: 'initial state (all variables 0)', eval: () => L.init, point: ENTRY, vars: p.vars, group: MAIN });
  block(main, p.body, ref(ENTRY));

  // Write each copy of a function. Writing one may create more copies (the calls in its body).
  for (let i = 0; i < todo.length; i++) {
    const c = todo[i];
    const FL = c.sc.L;
    add(c.sc, pointKey('fentry', c.f.id), c.f.line, 'fentry', '', (X) => c.contribs.reduce((acc, x) => FL.join(acc, x.f(X)), FL.bottom));
    const out = block(c.sc, c.f.body, ref(c.entry));
    add(c.sc, pointKey('after', c.f.retId), c.f.retLine, 'return', out.text, out.f);
  }
  // Now that every call has been seen, the entries know their right-hand sides.
  for (const c of copies.values()) eqs.get(c.entry)!.rhs = c.contribs.map((x) => x.text).join(' ⊔ ');

  // Number the unknowns in the order they were written: main first, then each copy.
  const names = new Map(order.map((k, i) => [k, `X${i}`]));
  const named = (t: string) => t.replace(/\u0001([^\u0001]*)\u0001/g, (_, k) => names.get(k)!);
  return order.map((k) => {
    const u = eqs.get(k)!;
    return { ...u, name: names.get(k)!, rhs: named(u.rhs) };
  });
}

export type Strategy = 'jacobi' | 'in-order';

/** What a round of iteration was doing. */
export type Phase = 'up' | 'down';

export interface KleeneOptions {
  /**
   * Widen at loop heads once a head has changed this many times (null: never widen).
   * Only used if the lattice has `widen`.
   */
  widenDelay?: number | null;
  /** Number of decreasing (narrowing) rounds to run after the ascending phase stabilizes. */
  narrowSteps?: number;
}

export interface KleeneResult<S> {
  /** iterates[k] is the solution after k rounds; iterates[0] is all ⊥. */
  iterates: Solution<S>[];
  /** changed[k] lists the unknowns whose value changed in round k (k ≥ 1). */
  changed: Set<string>[];
  /** phase[k]: was round k going up (Kleene, maybe with widening) or down (narrowing)? */
  phase: Phase[];
  /** widened[k]: loop heads where widening changed the value in round k. */
  widened: Set<string>[];
  /** Did the ascending phase reach a post-fixpoint within maxRounds? */
  stable: boolean;
}

/**
 * Kleene iteration from ⊥.
 *  - 'jacobi':   every equation reads the previous round's values: X^{k+1} = F(X^k).
 *  - 'in-order': equations are evaluated top to bottom, each one already seeing the
 *                values updated earlier in the same round (Gauss–Seidel). Same limit, fewer rounds.
 *
 * With widening, loop heads take X ∇ F(X) instead of F(X) once they have changed
 * `widenDelay` times; the ascending phase then stops at a post-fixpoint. Narrowing rounds
 * (X Δ F(X) at loop heads, plain F elsewhere) then come back down towards the least fixpoint.
 */
export function kleene<S>(
  eqs: Unknown<S>[], L0: StateLattice<S>, strategy: Strategy = 'jacobi', maxRounds = 50, opts: KleeneOptions = {},
): KleeneResult<S> {
  const widenDelay = L0.widen ? (opts.widenDelay ?? null) : null;
  const narrowSteps = opts.narrowSteps ?? 0;
  let X: Solution<S> = new Map(eqs.map((u) => [u.key, (u.L ?? L0).bottom]));
  const iterates = [X];
  const changed: Set<string>[] = [new Set()];
  const phase: Phase[] = ['up'];
  const widened: Set<string>[] = [new Set()];
  const headChanges = new Map<string, number>();

  const round = (down: boolean) => {
    const next: Solution<S> = new Map(X);
    const read = strategy === 'jacobi' ? X : next;
    const ch = new Set<string>(), wd = new Set<string>();
    for (const u of eqs) {
      const old = next.get(u.key)!;
      let v = u.eval(read);
      const L = u.L ?? L0;
      const same = (a: S, b: S) => L.leq(a, b) && L.leq(b, a);
      if (isWideningPoint(u)) {
        if (!down && widenDelay !== null && (headChanges.get(u.key) ?? 0) >= widenDelay && !same(v, old)) {
          const w = L.widen!(old, L.join(old, v));
          if (!same(w, L.join(old, v))) wd.add(u.key);
          v = w;
        } else if (down) {
          v = L.narrow ? L.narrow(old, v) : v;
        }
      }
      if (!same(v, old)) {
        ch.add(u.key);
        if (isWideningPoint(u)) headChanges.set(u.key, (headChanges.get(u.key) ?? 0) + 1);
      }
      next.set(u.key, v);
    }
    return { next, ch, wd };
  };

  let stable = false;
  for (let k = 1; k <= maxRounds; k++) {
    const { next, ch, wd } = round(false);
    if (ch.size === 0) { stable = true; break; }
    X = next; iterates.push(X); changed.push(ch); phase.push('up'); widened.push(wd);
  }
  if (stable) {
    for (let k = 0; k < narrowSteps; k++) {
      const { next, ch } = round(true);
      if (ch.size === 0) break;
      X = next; iterates.push(X); changed.push(ch); phase.push('down'); widened.push(new Set());
    }
  }
  return { iterates, changed, phase, widened, stable };
}

// Chapters 11 and 12: Lam, its interpreter, and its type systems.
import { describe, expect, test } from 'vitest';
import { parseLam, LamSyntaxError } from './lam/parser';
import { runLam, showValue } from './lam/interp';
import { inferLam, type InferOptions } from './lam/infer';
import { buildTypeEquations, solveTypeEquations, TypeEqError, type TypeMode } from './lam/equations';
import { prettyType } from './lam/types';
import { LAM_EXAMPLES, lamExample } from './lam/examples';
import type { LamProgram } from './lam/ast';

const prog = (src: string) => parseLam(src);
const ex = (id: string) => parseLam(lamExample(id).code);
const run = (p: LamProgram) => runLam(p).outcome;
const MONO: InferOptions = { let: 'mono', rec: 'mono' };
const DM: InferOptions = { let: 'poly', rec: 'mono' };
const MM: InferOptions = { let: 'poly', rec: 'poly' };
const declType = (p: LamProgram, o: InferOptions, name: string) => inferLam(p, o).decls.find((d) => d.name === name)?.type;
const eqs = (p: LamProgram, m: TypeMode) => {
  const sys = buildTypeEquations(p, m);
  const sol = solveTypeEquations(sys);
  return { sys, sol, type: sol.ok ? prettyType(sys.root, sol.subst) : undefined };
};

describe('Lam syntax and evaluation', () => {
  test('top-level definitions, curried functions and operators', () => {
    const p = prog('let add x y = x + y * 2\nlet r = add 1 (0 - 3)\n');
    expect(p.decls.map((d) => d.name)).toEqual(['add', 'r']);
    const o = run(p);
    expect(o.k === 'value' && showValue(o.value)).toBe('-5');
  });
  test('application binds tighter than operators, and is left associative', () => {
    const o = run(prog('let f x y = x - y\nlet r = f 10 1 + 1'));
    expect(o.k === 'value' && showValue(o.value)).toBe('10');
  });
  test('let ... in, fun, if, pairs, fst and snd', () => {
    const o = run(prog('let p = let k = fun x y -> x in (k 1 true, if 2 < 3 then snd (1, false) else true)'));
    expect(o.k === 'value' && showValue(o.value)).toBe('(1, false)');
  });
  test('syntax and scope errors', () => {
    expect(() => prog('let x = 1 +')).toThrow(LamSyntaxError);
    expect(() => prog('let x = y')).toThrow(/'y' is not defined/);
    expect(() => prog('let x = f fun y -> y')).toThrow(LamSyntaxError);
    expect(() => prog('let rec f x = f x\nlet g = f')).not.toThrow();
  });
  test('the four outcomes: a value, wrong, a crash, no answer', () => {
    expect(run(ex('double')).k).toBe('value');
    expect(run(ex('wrong'))).toMatchObject({ k: 'wrong', line: 1 });
    expect(run(prog('let r = 3 4'))).toMatchObject({ k: 'wrong' });
    expect(run(prog('let r = if 1 then 2 else 3'))).toMatchObject({ k: 'wrong' });
    expect(run(ex('div'))).toMatchObject({ k: 'crash', message: 'division by zero' });
    expect(run(prog('let rec loop x = loop x\nlet r = loop 1'))).toEqual({ k: 'timeout' });
  });
  test('every example parses, and runs to a value except the ones meant to fail', () => {
    for (const e of LAM_EXAMPLES) {
      const o = run(parseLam(e.code));
      expect(o.k, e.id).toBe(e.id === 'wrong' ? 'wrong' : e.id === 'div' ? 'crash' : 'value');
    }
  });
});

describe('chapter 11: monotypes', () => {
  test('types of the first examples', () => {
    expect(declType(ex('double'), MONO, 'double')).toBe('int -> int');
    expect(declType(ex('apply'), MONO, 'apply')).toBe("('a -> 'b) -> 'a -> 'b");
    expect(declType(ex('fact'), MONO, 'fact')).toBe('int -> int');
    expect(declType(ex('pairs'), DM, 'swap')).toBe("'a * 'b -> 'b * 'a");
  });
  test('programs that go wrong are rejected', () => {
    expect(inferLam(ex('wrong'), MONO)).toMatchObject({ ok: false, error: { line: 2 } });
  });
  test('false alarms: programs that never go wrong but are rejected', () => {
    expect(run(ex('false-alarm')).k).toBe('value');
    expect(inferLam(ex('false-alarm'), MM).ok).toBe(false);
    expect(run(ex('id')).k).toBe('value');
    expect(inferLam(ex('id'), MONO).ok).toBe(false);
    expect(run(ex('lambda-bound')).k).toBe('value');
    expect(inferLam(ex('lambda-bound'), MM).ok).toBe(false);
  });
  test('types don’t see values: a well-typed division by zero', () => {
    expect(inferLam(ex('div'), MM).ok).toBe(true);
    expect(run(ex('div')).k).toBe('crash');
  });
  test('with one type per name, a later use fixes the type of an earlier definition', () => {
    expect(declType(ex('apply'), MONO, 'compose')).toBe('(int -> bool) -> (int -> int) -> int -> bool');
    expect(declType(ex('apply'), DM, 'compose')).toBe("('a -> 'b) -> ('c -> 'a) -> 'c -> 'b");
  });
  test('the equations of a small program', () => {
    const { sys, sol } = eqs(prog('let double x = x + x'), 'mono');
    expect(sys.constraints.map((c) => c.k === 'eq' && `${prettyEq(c.lhs)} = ${prettyEq(c.rhs)}`)).toEqual([
      'T1 = T2 -> T3', 'T3 = int', 'T4 = int', 'T5 = int', 'T4 = T2', 'T5 = T2',
    ]);
    expect(sol.ok).toBe(true);
    expect(prettyType(sys.root, sol.subst)).toBe('int -> int');
  });
  test('an equation with no finite solution (the occurs check)', () => {
    const { sol } = eqs(prog('let self x = x x'), 'mono');
    expect(sol.ok).toBe(false);
    expect(sol.error).toMatch(/no finite type/);
  });
});

const prettyEq = (t: Parameters<typeof prettyType>[0]): string => {
  if (t.t === 'var') return `T${t.v}`;
  if (t.t === 'fn') return `${prettyEq(t.a)} -> ${prettyEq(t.b)}`;
  if (t.t === 'pair') return `${prettyEq(t.a)} * ${prettyEq(t.b)}`;
  return t.t;
};

describe('chapter 12: polymorphism', () => {
  test('let-polymorphism accepts the identity used twice', () => {
    expect(inferLam(ex('id'), DM)).toMatchObject({ ok: true, type: 'bool' });
    expect(declType(ex('id'), DM, 'id')).toBe("'a -> 'a");
    expect(eqs(ex('id'), 'copies').type).toBe('bool');
    expect(eqs(ex('id'), 'poly').type).toBe('bool');
    expect(eqs(ex('id'), 'mono').sol.ok).toBe(false);
  });
  test('only variables not in the environment are generalized', () => {
    expect(inferLam(ex('env'), DM)).toMatchObject({ ok: true, type: 'int * int' });
    // const x = y must not get ∀'a 'b. 'a -> 'b: y's type belongs to the environment.
    expect(inferLam(prog('let k y = let c x = y in (c 1 + 1, c true)\nlet r = k 2'), DM).ok).toBe(true);
    expect(inferLam(prog('let k y = let c x = y in (c 1 + 1, if c true then 1 else 2)'), DM).ok).toBe(false);
  });
  test('copies cost more equations than schemes', () => {
    const copies = eqs(ex('blowup'), 'copies');
    const poly = eqs(ex('blowup'), 'poly');
    expect(copies.type).toBe('int');
    expect(poly.type).toBe('int');
    expect(copies.sys.groups.filter((g) => g.startsWith('copy of id')).length).toBe(8);
    expect(copies.sys.constraints.length).toBeGreaterThan(2 * poly.sys.constraints.length);
  });
  test('too many copies is an error, not a hang', () => {
    const src = 'let f0 x = x\n' + Array.from({ length: 14 }, (_, i) => `let f${i + 1} x = f${i} (f${i} x)`).join('\n');
    expect(() => buildTypeEquations(prog(src), 'copies')).toThrow(TypeEqError);
    expect(inferLam(prog(src), DM).ok).toBe(true);
  });
  test('polymorphic recursion: a fixpoint that monomorphic recursion misses', () => {
    expect(inferLam(ex('polyrec'), DM).ok).toBe(false);
    const r = inferLam(ex('polyrec'), MM);
    expect(r.ok).toBe(true);
    expect(declType(ex('polyrec'), MM, 'deep')).toBe("int -> 'a -> int");
    expect(r.recs[0].iterations.map((i) => i.got)).toEqual(["int -> 'a -> int", "int -> 'a -> int"]);
  });
  test('Cousot’s example 1: the iterates and the fixpoint', () => {
    expect(inferLam(ex('cousot'), DM).ok).toBe(false);
    const r = inferLam(ex('cousot'), MM);
    expect(r.recs[0].iterations.map((i) => i.assumed)).toEqual([
      "'a -> 'b",
      "'a -> ('b -> 'c) -> int -> 'b -> 'c",
      "('a -> 'a) -> ('a -> 'b) -> int -> 'a -> 'b",
    ]);
    // The type given in the paper: (m1 -> m1) -> (m1 -> m2) -> int -> m1 -> m2.
    expect(r.recs[0].result).toBe("('a -> 'a) -> ('a -> 'b) -> int -> 'a -> 'b");
    expect(r).toMatchObject({ ok: true, type: 'int' });
  });
  test('an iteration that never stabilizes is widened', () => {
    const r = inferLam(ex('grow'), { ...MM, maxIter: 5 });
    expect(r.recs[0].outcome).toBe('widened');
    expect(r.recs[0].iterations.length).toBe(5);
    expect(r.ok).toBe(false);
    // Widening to Milner's type when there is one: sound, maybe less precise.
    const w = inferLam(prog('let rec f n x = if n = 0 then x else f (n - 1) x\nlet r = f 3 true'), { ...MM, maxIter: 1 });
    expect(w.recs[0].outcome).toBe('widened');
    expect(w.ok).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Random programs: soundness, and agreement between the ways of computing types.

/** mulberry32: a small seeded generator, so the tests are reproducible. */
function rng(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function randomProgram(r: () => number): string {
  const pick = <T,>(xs: T[]) => xs[Math.floor(r() * xs.length)];
  let n = 0;
  const gen = (vars: string[], d: number): string => {
    const leaf = () => (vars.length && r() < 0.6 ? pick(vars) : pick(['0', '1', '2', 'true', 'false', 'fst', 'snd']));
    if (d <= 0) return leaf();
    switch (Math.floor(r() * 11)) {
      case 0: { const x = `x${n++}`; return `(fun ${x} -> ${gen([...vars, x], d - 1)})`; }
      case 1: case 2: return `(${gen(vars, d - 1)} ${gen(vars, d - 1)})`;
      case 3: { const x = `v${n++}`; return `(let ${x} = ${gen(vars, d - 1)} in ${gen([...vars, x], d - 1)})`; }
      case 4: return `(if ${gen(vars, d - 1)} then ${gen(vars, d - 1)} else ${gen(vars, d - 1)})`;
      case 5: return `(${gen(vars, d - 1)} ${pick(['+', '-', '*', '<', '='])} ${gen(vars, d - 1)})`;
      case 6: return `(${gen(vars, d - 1)}, ${gen(vars, d - 1)})`;
      case 7: { const f = `f${n++}`, x = `y${n++}`; return `(let rec ${f} ${x} = ${gen([...vars, f, x], d - 1)} in ${gen([...vars, f], d - 1)})`; }
      case 8: {
        // A let-bound function used twice: where let-polymorphism matters.
        const v = `g${n++}`, x = `z${n++}`;
        return `(let ${v} = fun ${x} -> ${gen([...vars, x], d - 1)} in (${v} ${gen(vars, d - 2)}, ${v} ${gen(vars, d - 2)}))`;
      }
      default: return leaf();
    }
  };
  const decls: string[] = [];
  const names: string[] = [];
  const k = 1 + Math.floor(r() * 3);
  for (let i = 0; i < k; i++) {
    const name = `d${i}`;
    decls.push(`let ${name} = ${gen(names, 4)}`);
    names.push(name);
  }
  return decls.join('\n');
}

const PROGRAMS = (() => {
  const r = rng(2026);
  const out: LamProgram[] = [];
  while (out.length < 1500) out.push(parseLam(randomProgram(r)));
  return out;
})();

describe('random programs', () => {
  test('typable programs cannot go wrong, in every type system', () => {
    let typed = 0;
    for (const p of PROGRAMS) {
      const o = runLam(p, 5000).outcome;
      for (const opts of [MONO, DM, MM]) {
        if (inferLam(p, opts).ok) {
          typed++;
          expect(o.k, p.src).not.toBe('wrong');
        }
      }
    }
    expect(typed).toBeGreaterThan(300);
  });
  test('each system accepts at least what the previous one accepts', () => {
    let gained = 0;
    for (const p of PROGRAMS) {
      const [a, b, c] = [MONO, DM, MM].map((o) => inferLam(p, o).ok);
      if (a) expect(b, p.src).toBe(true);
      if (b) expect(c, p.src).toBe(true);
      if (b && !a) gained++;
    }
    expect(gained).toBeGreaterThan(0);
  });
  test('the equations agree with algorithm W: mono with mono, poly with poly', () => {
    for (const p of PROGRAMS) {
      const w1 = inferLam(p, MONO), e1 = eqs(p, 'mono');
      expect(e1.sol.ok, p.src).toBe(w1.ok);
      if (w1.ok) expect(e1.type, p.src).toBe(w1.type);
      const w2 = inferLam(p, DM), e2 = eqs(p, 'poly');
      expect(e2.sol.ok, p.src).toBe(w2.ok);
      if (w2.ok) expect(e2.type, p.src).toBe(w2.type);
    }
  });
  test('copies accept exactly what let-polymorphism accepts, with the same type', () => {
    for (const p of PROGRAMS) {
      let c;
      try { c = eqs(p, 'copies'); } catch (x) { if (x instanceof TypeEqError) continue; throw x; }
      const w = inferLam(p, DM);
      expect(c.sol.ok, p.src).toBe(w.ok);
      if (w.ok) expect(c.type, p.src).toBe(w.type);
    }
  });
});

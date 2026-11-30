import { describe, expect, it } from 'vitest';
import { parse, ParseError } from './parser';
import { run } from './interp';
import { collect } from './collecting';
import { analyze, AnalysisError, valueBridge, type CallMode } from './analyzer';
import { buildEquations, kleene, EquationError, type Contexts } from './equations';
import { abstractStates } from './states';
import type { ValueDomain } from './domain';
import { checkSoundness } from './soundness';
import { IntervalDomain } from './domains/interval';
import { SignDomain } from './domains/sign';
import { Signs8Domain } from './domains/signs8';
import { EXAMPLES, example, hasFunctions } from './examples';

const FUNS = EXAMPLES.filter(hasFunctions);
const MODES: CallMode[] = ['inline', 'summary', 'site'];
const verdicts = (id: string, mode: CallMode) => [...analyze(parse(example(id).code), IntervalDomain, { calls: mode }).asserts.values()];

describe('functions in Tiny', () => {
  it('parses declarations, calls and local scopes', () => {
    const p = parse(example('twice').code);
    expect(p.funs.map((f) => [f.name, f.params, f.vars])).toEqual([['dec', ['x'], ['x', 'y']], ['twice', ['x'], ['x', 't', 'u']]]);
    expect(p.vars).toEqual(['a', 'b']);
  });

  it('rejects malformed functions', () => {
    const bad = [
      'x = f(1);',
      'fun f(a) { return a; } x = f(1, 2);',
      'fun f(a) { b = a; }',
      'fun f(a) { return a; b = 1; }',
      'x = 1; if (x > 0) { fun g(a) { return a; } }',
      'fun f(a) { return a; } x = f(1) + 1;',
      'return 1;',
    ];
    for (const src of bad) expect(() => parse(src), src).toThrow(ParseError);
  });

  it('runs calls with fresh local variables, including recursion', () => {
    const r = run(parse(example('fact').code), { input: () => 5 });
    expect(r.status.kind).toBe('ok');
    expect(r.trace.at(-1)!.env.f).toBe(120);
    expect(run(parse(example('blowup').code), { input: () => 0 }).trace.at(-1)!.env.z).toBe(8);
    const deep = run(parse('fun f(n) { m = f(n); return m; } x = f(1);'), { input: () => 0 });
    expect(deep.status.kind).toBe('out-of-fuel');
  });

  for (const ex of FUNS) {
    for (const mode of MODES) {
      for (const [name, D] of [['intervals', IntervalDomain], ['signs', SignDomain], ['signs8', Signs8Domain]] as const) {
        it(`is sound: ${ex.id}, ${mode}, ${name}`, () => {
          const p = parse(ex.code);
          let a;
          try { a = analyze(p, D as any, { calls: mode }); } catch (e) {
            expect(e).toBeInstanceOf(AnalysisError);
            expect(mode).toBe('inline');
            return;
          }
          const c = collect(p, { range: 3, maxRuns: 500, fuel: 300 });
          expect(checkSoundness(c, a, D as any)).toEqual([]);
        });
      }
    }
  }

  it('inlining is the most precise, summaries merge the calls', () => {
    expect(verdicts('dec-calls', 'inline')).toEqual(['proved']);
    expect(verdicts('dec-calls', 'site')).toEqual(['proved']);
    expect(verdicts('dec-calls', 'summary')).toEqual(['unknown']);
    // One call site of context is not enough when the calls go through another function.
    expect(verdicts('twice', 'inline')).toEqual(['proved']);
    expect(verdicts('twice', 'site')).toEqual(['unknown']);
    expect(verdicts('twice', 'summary')).toEqual(['unknown']);
    // A summary forgets that inc returns its argument plus one.
    expect(verdicts('call-in-loop', 'inline')).toEqual(['proved']);
    expect(verdicts('call-in-loop', 'summary')).toEqual(['unknown']);
  });

  it('shows the merged entry state of a summary', () => {
    const p = parse(example('dec-calls').code);
    const a = analyze(p, IntervalDomain, { calls: 'summary' });
    expect(IntervalDomain.show(a.states.get(`fentry:${p.funs[0].id}`)!.x)).toBe('[−5, 10]');
    const b = analyze(p, IntervalDomain, { calls: 'inline' });
    expect(IntervalDomain.show(b.states.get(`fentry:${p.funs[0].id}`)!.x)).toBe('[−5, 10]');
    expect(IntervalDomain.show(b.states.get(`after:${p.body[0].id}`)!.a)).toBe('9');
  });

  it('merges the results of one function called from two places (chapter 8, exercise 2)', () => {
    const src = 'fun id(x) {\n  return x;\n}\na = id(1);\nb = id(2);\nassert(a == 1);\n';
    const v = (mode: CallMode) => [...analyze(parse(src), IntervalDomain, { calls: mode }).asserts.values()];
    expect(v('summary')).toEqual(['unknown']);
    expect(v('site')).toEqual(['proved']);
    expect(v('inline')).toEqual(['proved']);
  });

  it('inlining refuses recursion, summaries prove the factorial positive', () => {
    expect(() => analyze(parse(example('fact').code), IntervalDomain, { calls: 'inline' })).toThrow(AnalysisError);
    expect(verdicts('fact', 'summary')).toEqual(['proved']);
    expect([...analyze(parse(example('fact').code), SignDomain).asserts.values()]).toEqual(['proved']);
  });

  it('inlining analyzes a body once per call path', () => {
    const p = parse(example('blowup').code);
    const a = analyze(p, IntervalDomain, { calls: 'inline' });
    expect(Object.fromEntries(a.bodyRuns)).toEqual({ f1: 1, f2: 2, f3: 4, f4: 8 });
    expect(verdicts('blowup', 'inline')).toEqual(['proved']);
    // With summaries, a body is analyzed again only when its summary changes, whatever the number of calls.
    const s = analyze(p, IntervalDomain, { calls: 'summary' });
    expect(Object.fromEntries(s.bodyRuns)).toEqual({ f1: 3, f2: 3, f3: 3, f4: 2 });
    expect(verdicts('blowup', 'summary')).toEqual(['proved']);
  });
});

describe('the equations of a program with functions', () => {
  const MODE_K: [CallMode, Contexts][] = [['summary', 0], ['site', 1], ['inline', 'path']];
  const solve = (id: string, D: ValueDomain<any>, k: Contexts, opts = {}) => {
    const p = parse(example(id).code);
    const L = abstractStates(D, p.vars);
    const eqs = buildEquations(p, L, { bridge: valueBridge(D, p), contexts: k });
    const r = kleene(eqs, L, 'in-order', 300, opts);
    return { p, eqs, r, X: r.iterates.at(-1)! };
  };
  /** The value of a variable at a source line, joined over every copy of that line. */
  const at = (id: string, k: Contexts, line: number, x: string, opts = {}) => {
    const { eqs, X } = solve(id, IntervalDomain, k, opts);
    const vs = eqs.filter((u) => u.line === line && u.kind !== 'fentry').map((u) => X.get(u.key) as any);
    return IntervalDomain.show(vs.reduce((acc, s) => (s ? IntervalDomain.join(acc, s[x]) : acc), IntervalDomain.bottom));
  };

  it('writes one copy of a function for all calls, or one per call', () => {
    const p = parse(example('dec-calls').code);
    const L = abstractStates(IntervalDomain, p.vars);
    const show = (k: Contexts) => buildEquations(p, L, { bridge: valueBridge(IntervalDomain, p), contexts: k }).map((u) => `${u.name} = ${u.rhs}`);
    expect(show(0)).toEqual([
      'X0 = initial state (all variables 0)',
      'X1 = ⟦a ← X6.y⟧ X0',
      'X2 = ⟦b ← X6.y⟧ X1',
      'X3 = [a > 0] X2',
      'X4 = {x ← 10} X0 ⊔ {x ← -5} X1',
      'X5 = ⟦y = (x - 1)⟧ X4',
      'X6 = X5',
    ]);
    expect(show('path')).toEqual([
      'X0 = initial state (all variables 0)',
      'X1 = ⟦a ← X6.y⟧ X0',
      'X2 = ⟦b ← X9.y⟧ X1',
      'X3 = [a > 0] X2',
      'X4 = {x ← 10} X0',
      'X5 = ⟦y = (x - 1)⟧ X4',
      'X6 = X5',
      'X7 = {x ← -5} X1',
      'X8 = ⟦y = (x - 1)⟧ X7',
      'X9 = X8',
    ]);
  });

  for (const D of [SignDomain, Signs8Domain] as ValueDomain<any>[]) {
    for (const [mode, k] of MODE_K) {
      it(`have the analyzer's results as least solution (${D.name}, ${mode})`, () => {
        for (const ex of FUNS) {
          if (mode === 'inline' && ex.id === 'fact') continue;
          const { p, eqs, r, X } = solve(ex.id, D, k);
          expect(r.stable, ex.id).toBe(true);
          const a = analyze(p, D, { calls: mode });
          const L = abstractStates(D, []);
          for (const [point, v] of a.states) {
            // Copies of the same point are joined, as the analyzer's display does.
            const copies = eqs.filter((u) => u.point === point);
            const joined = copies.reduce((acc, u) => (u.L ?? L).join(acc, X.get(u.key)!), null as any);
            expect(joined, `${ex.id} ${point}`).toEqual(v);
          }
        }
      });
    }
  }

  it('refuses to write infinitely many copies for recursion', () => {
    expect(() => solve('fact', IntervalDomain, 'path')).toThrow(EquationError);
    expect(solve('fact', IntervalDomain, 0, { widenDelay: 3 }).r.stable).toBe(true);
  });

  it('copies per call path grow exponentially, one copy per function does not', () => {
    const groups = (k: Contexts) => new Set(solve('blowup', IntervalDomain, k).eqs.map((u) => u.group)).size - 1;
    expect(groups('path')).toBe(1 + 2 + 4 + 8);
    expect(groups(0)).toBe(4);
    expect(groups(1)).toBe(1 + 2 + 2 + 2);
  });

  it('gives the precision claims of chapter 8', () => {
    expect(at('dec-calls', 0, 5, 'a')).toBe('[−6, 9]');
    expect(at('dec-calls', 1, 5, 'a')).toBe('9');
    expect(at('dec-calls', 'path', 5, 'a')).toBe('9');
    expect(at('twice', 1, 10, 'a')).toBe('[−12, 8]');
    expect(at('twice', 2, 10, 'a')).toBe('8');
    expect(at('fact', 0, 11, 'f', { widenDelay: 3 })).toBe('[1, +∞]');
    // Narrowing over the whole system brings the summary of inc back down (exercise 4).
    expect(at('call-in-loop', 0, 8, 'i', { widenDelay: 3 })).toBe('[10, +∞]');
    expect(at('call-in-loop', 0, 8, 'i', { widenDelay: 3, narrowSteps: 5 })).toBe('10');
  });
});

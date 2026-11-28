import { describe, expect, it } from 'vitest';
import { parse, ParseError } from './parser';
import { run } from './interp';
import { collect } from './collecting';
import { analyze, AnalysisError, type CallMode } from './analyzer';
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

// A generic abstract interpreter for Tiny, parameterized by a value domain.
//
// It mirrors the concrete interpreter in interp.ts, statement by statement, but
// runs on *abstract environments* (one abstract value per variable) instead of
// concrete ones. Three differences matter:
//
//  1. `if`: we cannot know which branch is taken, so we analyze BOTH and join.
//  2. `while`: we cannot run the loop "until it stops", so we iterate until the
//     loop-head state stops changing — a fixpoint.
//  3. tests: instead of evaluating to true/false, a condition *filters* the state,
//     keeping only the values that can make it true.
//
// The state operations themselves (assign, filter, join, ...) live in states.ts.

import { funByName, negate, showCond, showExpr, type Expr, type FunDecl, type Program, type Stmt } from './ast';
import type { ValueDomain } from './domain';
import { pointKey } from './interp';
import { abstractStates, type AbstractStates, type AEnv, type Alarm, type StateLattice } from './states';

export type { AEnv, Alarm } from './states';

export type AssertVerdict = 'proved' | 'fails' | 'unknown' | 'unreachable';

/** How a loop-head state was obtained: plain iteration, widening, or narrowing. */
export type IterationKind = 'up' | 'widen' | 'narrow';

export interface StateAnalysis<S> {
  /** point key -> abstract state at that point (final, after fixpoints) */
  states: Map<string, S>;
  asserts: Map<number, AssertVerdict>;
  alarms: Alarm[];
  /** while id -> successive loop-head states computed while looking for the fixpoint */
  iterations: Map<number, S[]>;
  /** while id -> how each of those states was obtained */
  iterationKinds: Map<number, IterationKind[]>;
  /** function name -> how many times its body was analyzed (chapter 8) */
  bodyRuns: Map<string, number>;
  /** With summaries: how many analyses of a body (or of the main program) it took for every summary to stabilize. */
  summarySteps: number;
}

/** The result of a non-relational analysis: one abstract value per variable. */
export type AnalysisResult<V> = StateAnalysis<AEnv<V>>;

export interface AnalyzeOptions {
  /** Start widening after this many loop iterations (only if the domain has `widen`). */
  widenDelay?: number;
  /** Turn widening off (the analysis may then not terminate on infinite lattices). */
  widening?: boolean;
  /** Narrowing passes after the loop head is stable (only if the domain has `narrow`). */
  narrowSteps?: number;
  /** Safety net for domains without widening. */
  maxIterations?: number;
  /** If given, every step of the analysis is appended to it (for the playground's stepper). */
  trace?: TraceStep<any>[];
  /** How to analyze function calls (chapter 8). Default: one summary per function. */
  calls?: CallMode;
}

/**
 * inline:  analyze the callee's body again at every call, with that call's arguments.
 * summary: one summary per function, for all its calls.
 * site:    one summary per call site (the last call site is the context).
 */
export type CallMode = 'inline' | 'summary' | 'site';

/** Raised when a program can't be analyzed with the chosen options. */
export class AnalysisError extends Error {}

/**
 * What a solver needs to cross a call, besides the usual state operations. Functions only
 * see their own variables, so each function has its own state lattice, and values move
 * between the two frames in both directions. R describes the returned value.
 */
export interface CallBridge<S, R = unknown> {
  /** The state lattice over a function's variables. */
  lattice(f: FunDecl): StateLattice<S>;
  /** The callee's state on entry: each parameter gets its argument's value in the caller's state, other locals 0. */
  enter(caller: S, args: Expr[], f: FunDecl, report?: Alarm[], stmtId?: number): S;
  /** What f returns, given its state at the return (⊥ if it never returns). */
  result(f: FunDecl, exit: S, report?: Alarm[]): R;
  /** The caller's state after `x = f(…)`. */
  bind(caller: S, x: string, r: R): S;
}

/** The bridge for non-relational states: arguments and results are single abstract values. */
export function valueBridge<V>(D: ValueDomain<V>, p: Program): CallBridge<AEnv<V>, V> {
  const lattices = new Map<string, AbstractStates<V>>();
  const lat = (f: FunDecl) => {
    let L = lattices.get(f.name);
    if (!L) lattices.set(f.name, (L = abstractStates(D, f.vars)));
    return L;
  };
  const any = abstractStates(D, []);
  const smash = (env: Record<string, V>): AEnv<V> => (Object.values(env).some((v) => D.leq(v, D.bottom)) ? null : env);
  void p;
  return {
    lattice: lat,
    enter(caller, args, f, report, stmtId) {
      if (!caller) return null;
      const env: Record<string, V> = Object.fromEntries(f.vars.map((x) => [x, D.fromConst(0)]));
      f.params.forEach((x, i) => (env[x] = any.evaluate(caller, args[i], report, stmtId)));
      return smash(env);
    },
    result: (f, exit, report) => (exit ? lat(f).evaluate(exit, f.ret, report, f.retId) : D.bottom),
    bind: (caller, x, r) => (caller ? smash({ ...caller, [x]: r }) : null),
  };
}

/** What kind of step: used by the stepper to jump between loop rounds. */
export type TraceKind = 'assign' | 'assert' | 'test' | 'join' | 'head' | 'widen' | 'narrow' | 'stable' | 'exit' | 'call' | 'return' | 'round';

/** One step of the analysis, in the order the analyzer performed it. */
export interface TraceStep<S> {
  kind: TraceKind;
  /** The source line the step is about. */
  line: number;
  /** The program point whose state this step sets, if any (shown as that line's annotation). */
  point?: string;
  /** The state computed by this step (none for steps that are only about summaries). */
  state?: S;
  /** A sentence explaining the step. */
  note: string;
}

export function analyze<V>(p: Program, D: ValueDomain<V>, opts: AnalyzeOptions = {}): AnalysisResult<V> {
  return analyzeStates(p, abstractStates(D, p.vars), opts, valueBridge(D, p));
}

/** Where we are: the lattice of the current function, whether results are final, the calls being inlined. */
interface Ctx<S> { L: StateLattice<S>; final: boolean; stack: string[] }

/** One summary: what a function may be called with, and the state at its return. */
interface Summary<S> { key: string; f: FunDecl; site?: number; entry: S; exit: S; entryChanges: number; exitChanges: number }

/**
 * The same analyzer for any state lattice, including relational ones (chapter 9).
 * Programs with functions also need a bridge (chapter 8).
 */
export function analyzeStates<S>(p: Program, L: StateLattice<S>, opts: AnalyzeOptions = {}, bridge?: CallBridge<S, any>): StateAnalysis<S> {
  const widenDelay = opts.widenDelay ?? 3;
  const widening = opts.widening ?? true;
  const narrowSteps = opts.narrowSteps ?? 2;
  const maxIter = opts.maxIterations ?? 1000;
  const mode: CallMode = opts.calls ?? 'summary';
  const states = new Map<string, S>();
  const asserts = new Map<number, AssertVerdict>();
  const alarms = new Map<number, Alarm[]>();
  const iterations = new Map<number, S[]>();
  const iterationKinds = new Map<number, IterationKind[]>();
  const bodyRuns = new Map<string, number>();
  const ev = (step: TraceStep<S>) => opts.trace?.push(step);
  if (p.funs.length && !bridge) throw new AnalysisError('This domain does not support functions yet.');
  const B = bridge!;

  // Results are recorded only on the final pass over each statement. A function's statements
  // are analyzed once per call (or per summary), so they record the join over all of them.
  const rec = (cx: Ctx<S>, point: string, st: S) => {
    if (!cx.final) return;
    const old = states.get(point);
    states.set(point, old === undefined ? st : cx.L.join(old, st));
  };
  const recAlarms = (cx: Ctx<S>, id: number, report: Alarm[]) => {
    if (!cx.final) return;
    const all = [...(alarms.get(id) ?? []), ...report];
    alarms.set(id, all.filter((a, i) => all.findIndex((b) => b.line === a.line && b.message === a.message) === i));
  };
  const recVerdict = (cx: Ctx<S>, id: number, v: AssertVerdict) => {
    if (!cx.final) return;
    const old = asserts.get(id);
    asserts.set(id, !old || old === v || old === 'unreachable' ? v : v === 'unreachable' ? old : 'unknown');
  };

  const exec = (ss: Stmt[], env: S, cx: Ctx<S>): S => {
    for (const s of ss) env = execStmt(s, env, cx);
    return env;
  };

  // ---- calls ----
  const summaries = new Map<string, Summary<S>>();
  // The summary worklist: the main program (key MAIN) and summaries whose body must be analyzed (again).
  const MAIN = '';
  const worklist: string[] = [];
  const push = (k: string) => { if (!worklist.includes(k)) worklist.push(k); };
  /** Who read each summary: they must be analyzed again when it changes. */
  const readers = new Map<string, Set<string>>();
  let current = MAIN;
  /** Join `more` into a summary's entry or exit; widen once it has grown `widenDelay` times. */
  const grow = (FL: StateLattice<S>, old: S, more: S, changes: number): S | null => {
    if (FL.leq(more, old)) return null;
    const next = FL.join(old, more);
    return widening && FL.widen && changes >= widenDelay ? FL.widen(old, next) : next;
  };
  /** Analyze f's body from `entry`; returns its state at the return. */
  const runBody = (f: FunDecl, entry: S, cx: Ctx<S>, why: string): S => {
    const FL = B.lattice(f);
    if (FL.isBottom(entry)) return FL.bottom;
    bodyRuns.set(f.name, (bodyRuns.get(f.name) ?? 0) + 1);
    const inner: Ctx<S> = { ...cx, L: FL };
    rec(inner, pointKey('fentry', f.id), entry);
    ev({ kind: 'call', line: f.line, point: pointKey('fentry', f.id), state: entry, note: why });
    const out = exec(f.body, entry, inner);
    const report: Alarm[] = [];
    B.result(f, out, report);
    recAlarms(inner, f.retId, report);
    rec(inner, pointKey('after', f.retId), out);
    ev({ kind: 'return', line: f.retLine, point: pointKey('after', f.retId), state: out, note: `Return from ${f.name}: it returns ${showExpr(f.ret)} evaluated in this state.` });
    return out;
  };

  const execCall = (s: Extract<Stmt, { kind: 'call' }>, env: S, cx: Ctx<S>): S => {
    const f = funByName(p, s.fn);
    const FL = B.lattice(f);
    const report: Alarm[] = [];
    const entry = cx.L.isBottom(env) ? FL.bottom : B.enter(env, s.args, f, report, s.id);
    let exit: S;
    let note: string;
    if (mode === 'inline') {
      if (cx.stack.includes(f.name)) {
        throw new AnalysisError(`${f.name} is recursive: inlining it would go on forever. Use summaries instead.`);
      }
      exit = runBody(f, entry, { ...cx, stack: [...cx.stack, f.name] }, `Call ${f.name}: analyze its body from this call's arguments.`);
      note = `Back from ${f.name}: ${s.name} gets the value it returns for this call.`;
    } else {
      const key = mode === 'site' ? `${f.name}@${s.id}` : f.name;
      let sm = summaries.get(key);
      if (!sm) summaries.set(key, (sm = { key, f, site: mode === 'site' ? s.id : undefined, entry: FL.bottom, exit: FL.bottom, entryChanges: 0, exitChanges: 0 }));
      if (!readers.has(key)) readers.set(key, new Set());
      readers.get(key)!.add(current);
      const next = cx.final ? null : grow(FL, sm.entry, entry, sm.entryChanges);
      if (next !== null) { sm.entry = next; sm.entryChanges++; push(key); }
      exit = sm.exit;
      note = FL.isBottom(exit)
        ? `Call ${f.name}: record the arguments in its summary${mode === 'site' ? ' for this call site' : ''}. The summary doesn't say yet what ${f.name} returns (⊥), so for now nothing gets past this line.`
        : `Call ${f.name}: record the arguments in its summary${mode === 'site' ? ' for this call site' : ''}, and take the result from the summary: what ${f.name} returns for all the arguments recorded so far.`;
    }
    const out = FL.isBottom(exit) ? cx.L.bottom : B.bind(env, s.name, B.result(f, exit));
    recAlarms(cx, s.id, report);
    rec(cx, pointKey('after', s.id), out);
    ev({ kind: 'assign', line: s.line, point: pointKey('after', s.id), state: out, note });
    return out;
  };

  const execStmt = (s: Stmt, env: S, cx: Ctx<S>): S => {
    const L = cx.L;
    switch (s.kind) {
      case 'assign': {
        const report: Alarm[] = [];
        const out = L.assign(env, s.name, s.expr, report, s.id);
        recAlarms(cx, s.id, report);
        rec(cx, pointKey('after', s.id), out);
        ev({ kind: 'assign', line: s.line, point: pointKey('after', s.id), state: out, note: `Assignment: compute ${s.name} from the state before this line.` });
        return out;
      }
      case 'call': return execCall(s, env, cx);
      case 'assert': {
        const t = L.filter(env, s.cond);
        const f = L.filter(env, negate(s.cond));
        const verdict: AssertVerdict = L.isBottom(env) ? 'unreachable' : L.isBottom(f) ? 'proved' : L.isBottom(t) ? 'fails' : 'unknown';
        recVerdict(cx, s.id, verdict);
        recAlarms(cx, s.id,
          verdict === 'fails' ? [{ line: s.line, stmtId: s.id, severity: 'error', message: 'assertion always fails' }]
          : verdict === 'unknown' ? [{ line: s.line, stmtId: s.id, severity: 'warning', message: 'assertion may fail' }]
          : []);
        // Execution continues only when the assertion holds.
        rec(cx, pointKey('after', s.id), t);
        ev({ kind: 'assert', line: s.line, point: pointKey('after', s.id), state: t, note:
          verdict === 'proved' ? `Assertion: no state here can make (${showCond(s.cond)}) false, so it is proved.`
          : verdict === 'fails' ? `Assertion: no state here can make (${showCond(s.cond)}) true: it always fails.`
          : verdict === 'unreachable' ? 'Assertion: this point is unreachable, so it holds trivially.'
          : `Assertion: some states here may make (${showCond(s.cond)}) false: alarm. Only the states where it holds continue.` });
        return t;
      }
      case 'if': {
        const cond = showCond(s.cond);
        const tIn = L.filter(env, s.cond);
        ev({ kind: 'test', line: s.line, state: tIn, note: `if: the then-branch gets the states where (${cond}) can hold.` });
        const tOut = exec(s.then, tIn, cx);
        const eIn = L.filter(env, negate(s.cond));
        ev({ kind: 'test', line: s.line, state: eIn, note: `if: the else-branch gets the states where (${cond}) can be false.` });
        const eOut = exec(s.else, eIn, cx);
        const out = L.join(tOut, eOut);
        rec(cx, pointKey('exit', s.id), out);
        ev({ kind: 'join', line: s.endLine, point: pointKey('exit', s.id), state: out, note: 'End of the if: join the states coming out of the two branches.' });
        return out;
      }
      case 'while': {
        // Find the loop invariant I = least solution of  I = env ⊔ body(filter(I, cond)).
        // The passes looking for it are not final; only the last pass records results.
        const work: Ctx<S> = { ...cx, final: false };
        let head = env;
        const hist: S[] = [head];
        const kinds: IterationKind[] = ['up'];
        iterations.set(s.id, hist);
        iterationKinds.set(s.id, kinds);
        const cond = showCond(s.cond);
        const headKey = pointKey('head', s.id);
        const enter = (round: string) => {
          const st = L.filter(head, s.cond);
          ev({ kind: 'test', line: s.line, state: st, note: `${round}: enter the body with the states where (${cond}) can hold.` });
          return st;
        };
        ev({ kind: 'head', line: s.line, point: headKey, state: head, note: 'Loop head, round 1: start from the state that reaches the loop.' });
        // 1. Go up until stable, widening after a few rounds if the domain needs it.
        for (let i = 1; ; i++) {
          const bodyOut = exec(s.body, enter(`Round ${i}`), work);
          let next = L.join(env, bodyOut);
          if (L.leq(next, head)) { // stable: head is a post-fixpoint
            ev({ kind: 'stable', line: s.line, point: headKey, state: head, note:
              `Back at the loop head: joining the end of the body adds nothing new. The state is stable: it is a loop invariant.` });
            break;
          }
          let kind: IterationKind = 'up';
          if (widening && L.widen && i >= widenDelay) { next = L.widen(head, next); kind = 'widen'; }
          head = next;
          hist.push(head);
          kinds.push(kind);
          ev(kind === 'widen'
            ? { kind: 'widen', line: s.line, point: headKey, state: head, note: `Loop head, round ${i + 1}, widened: join the entry state with the end of the body, then send every bound that is still moving to infinity. Bounds that held still are kept.` }
            : { kind: 'head', line: s.line, point: headKey, state: head, note: `Loop head, round ${i + 1}: join the state on entry to the loop with the state at the end of the body.` });
          if (i >= maxIter) throw new AnalysisError(`no fixpoint after ${maxIter} iterations (the domain needs widening)`);
        }
        // 2. Come back down: applying the loop once more to a post-fixpoint stays sound,
        //    and narrowing makes sure this stops.
        if (L.narrow && kinds.includes('widen')) {
          for (let i = 0; i < narrowSteps; i++) {
            const next = L.narrow(head, L.join(env, exec(s.body, enter(`Narrowing pass ${i + 1}`), work)));
            if (L.leq(head, next)) {
              ev({ kind: 'stable', line: s.line, point: headKey, state: head, note: 'Narrowing: nothing left to tighten at the loop head.' });
              break;
            }
            head = next;
            hist.push(head);
            kinds.push('narrow');
            ev({ kind: 'narrow', line: s.line, point: headKey, state: head, note: 'Loop head, narrowed: go once more around the loop from the widened state, and use the result to replace infinite bounds.' });
          }
        }
        // 3. One last pass so that the states recorded inside the body match the final head.
        exec(s.body, enter('Last pass, so that the body shows the final loop-head state'), cx);
        rec(cx, headKey, head);
        const out = L.filter(head, negate(s.cond));
        rec(cx, pointKey('exit', s.id), out);
        ev({ kind: 'exit', line: s.endLine, point: pointKey('exit', s.id), state: out, note: `Leave the loop: keep the loop-head states where (${cond}) can be false.` });
        return out;
      }
    }
  };

  const main = (final: boolean): Ctx<S> => ({ L, final, stack: [] });
  let summarySteps = 0;
  if (mode === 'inline' || p.funs.length === 0) {
    exec(p.body, L.init, main(true));
  } else {
    // Summaries: a fixpoint over the table of summaries, solved with a worklist. A body is analyzed
    // again only when its entry grew, or when a function it calls may return something new.
    const firstLine = p.body[0]?.line ?? 1;
    const label = (sm: Summary<S>) => (sm.site === undefined ? sm.f.name : `${sm.f.name} (called on line ${findLine(p, sm.site)})`);
    const seen = new Set<string>();
    push(MAIN);
    while (worklist.length) {
      if (++summarySteps > maxIter) throw new AnalysisError('the summaries did not stabilize');
      const k = worklist.shift()!;
      current = k;
      const again = seen.has(k);
      seen.add(k);
      if (k === MAIN) {
        ev({ kind: 'round', line: firstLine, note: again
          ? 'Analyze the main program again: a function it calls may now return something new.'
          : 'Analyze the main program, with the summaries known so far (none yet: every call returns ⊥ for now).' });
        exec(p.body, L.init, main(false));
        continue;
      }
      const sm = summaries.get(k)!;
      const out = runBody(sm.f, sm.entry, main(false), `${again ? 'Analyze again' : 'Analyze'} the body of ${label(sm)}, from its summary's entry state: the join of the arguments of all its calls${sm.site === undefined ? '' : ' from this call site'} so far.`);
      const next = grow(B.lattice(sm.f), sm.exit, out, sm.exitChanges);
      if (next !== null) {
        sm.exit = next; sm.exitChanges++;
        const who = [...(readers.get(k) ?? [])];
        who.forEach(push);
        ev({ kind: 'round', line: sm.f.retLine, state: next, note: `The summary of ${label(sm)} changed: it may now return ${showExpr(sm.f.ret)} from this state. Whatever calls it must be analyzed again: ${who.map((w) => (w === MAIN ? 'the main program' : label(summaries.get(w)!))).join(', ')}.` });
      }
    }
    ev({ kind: 'round', line: firstLine, note: `The summaries are stable after ${summarySteps} steps. One final pass records the state of every line.` });
    exec(p.body, L.init, main(true));
    for (const sm of summaries.values()) runBody(sm.f, sm.entry, main(true), `Final pass over ${label(sm)}, from its stable entry state.`);
  }

  return {
    states,
    asserts,
    alarms: [...alarms.values()].flat().sort((a, b) => a.line - b.line),
    iterations,
    iterationKinds,
    bodyRuns,
    summarySteps,
  };
}

function findLine(p: Program, id: number): number {
  let line = 0;
  const walk = (ss: Stmt[]) => ss.forEach((s) => {
    if (s.id === id) line = s.line;
    if (s.kind === 'if') { walk(s.then); walk(s.else); }
    if (s.kind === 'while') walk(s.body);
  });
  walk(p.body);
  p.funs.forEach((f) => walk(f.body));
  return line;
}

// <ai-types>: runs Lam programs, and shows type inference as equations solved one
// unification at a time (chapters 11 and 12).
//
//   data-example   initial example id
//   data-examples  comma list of example ids for the picker (default: all)
//   data-modes     comma list of tabs: run, mono, copies, poly, polyrec (default: all)
//   data-mode      initial tab (default: the first one)
//   data-widen     polyrec: iterations before widening (default 8)

import { parseLam, LamSyntaxError } from '../lib/lam/parser';
import type { LamProgram } from '../lib/lam/ast';
import { runLam, showValue } from '../lib/lam/interp';
import { inferLam, type InferResult } from '../lib/lam/infer';
import {
  buildTypeEquations, solveTypeEquations, substAt, showEquation, unknownName, TypeEqError,
  type Solution, type TypeEquations, type TypeMode,
} from '../lib/lam/equations';
import { prettyScheme, prettyType, resolve, showType, tv, type Subst, type Type } from '../lib/lam/types';
import { LAM_EXAMPLES, lamExample } from '../lib/lam/examples';
import { createEditor, type Annotation } from './editor';
import { h } from './dom';

type Tab = 'run' | TypeMode | 'polyrec';
const TABS: Record<Tab, string> = {
  run: '▶ Run',
  mono: 'Monotypes',
  copies: 'One copy per use',
  poly: 'Let-polymorphism',
  polyrec: 'Polymorphic recursion',
};
const MAX_ROWS = 300;

class TypesWidget extends HTMLElement {
  private editor!: ReturnType<typeof createEditor>;
  private tab: Tab = 'run';
  private widen = 8;
  private step = 0;
  private timer = 0;
  private playing = 0;
  private body!: HTMLElement;
  private stepper!: HTMLElement;
  private widenControls!: HTMLElement;
  private tabButtons = new Map<Tab, HTMLButtonElement>();
  private eq: { p: LamProgram; sys: TypeEquations; sol: Solution } | null = null;

  connectedCallback() {
    if (this.editor) return;
    const tabs = (this.dataset.modes ?? 'run,mono,copies,poly,polyrec').split(',').map((s) => s.trim()) as Tab[];
    this.tab = (this.dataset.mode as Tab) ?? tabs[0];
    this.widen = Number(this.dataset.widen ?? 8);
    const ids = this.dataset.examples ? this.dataset.examples.split(',').map((s) => s.trim()) : LAM_EXAMPLES.map((e) => e.id);
    const initial = lamExample(this.dataset.example ?? ids[0]);

    const exSel = h('select', { 'aria-label': 'Example program' },
      ...ids.map((id) => { const o = h('option', { value: id }, lamExample(id).title); o.selected = id === initial.id; return o; })) as HTMLSelectElement;
    exSel.addEventListener('change', () => this.editor.setDoc(lamExample(exSel.value).code));
    const tabBar = h('div', { class: 'tabs', role: 'tablist' });
    for (const t of tabs) {
      const b = h('button', { role: 'tab', 'aria-selected': String(t === this.tab) }, TABS[t]) as HTMLButtonElement;
      b.addEventListener('click', () => { this.tab = t; this.recompute(); });
      this.tabButtons.set(t, b);
      tabBar.append(b);
    }
    const wSel = h('select', { 'aria-label': 'Widening' },
      ...[1, 2, 3, 8].map((n) => { const o = h('option', { value: String(n) }, `Widen after ${n} iteration${n > 1 ? 's' : ''}`); o.selected = n === this.widen; return o; })) as HTMLSelectElement;
    wSel.addEventListener('change', () => { this.widen = Number(wSel.value); this.recompute(); });
    this.widenControls = h('div', { class: 'toolbar sub' }, wSel);

    this.stepper = h('div', { class: 'stepper' });
    const editorHost = h('div', { class: 'editor' });
    this.body = h('div', { class: 'panel' });
    this.append(h('div', { class: 'toolbar' }, exSel, tabBar), this.widenControls, this.stepper, editorHost, this.body);
    this.editor = createEditor(editorHost, initial.code, () => {
      clearTimeout(this.timer);
      this.timer = window.setTimeout(() => this.recompute(), 300);
    }, 'lam');
    this.recompute();
  }

  private recompute() {
    this.stop();
    for (const [t, b] of this.tabButtons) b.setAttribute('aria-selected', String(t === this.tab));
    this.widenControls.hidden = this.tab !== 'polyrec';
    this.stepper.replaceChildren();
    this.eq = null;
    let p: LamProgram;
    try {
      p = parseLam(this.editor.getDoc());
    } catch (e) {
      if (!(e instanceof LamSyntaxError)) throw e;
      this.editor.decorate(new Map([[e.line, { text: e.message, cls: 'bad' }]]), new Map([[e.line, 'cm-line-error']]));
      this.body.replaceChildren(h('p', { class: 'status bad' }, `Syntax error — ${e.message}`));
      return;
    }
    if (this.tab === 'run') return this.renderRun(p);
    if (this.tab === 'polyrec') return this.renderPolyrec(p);
    try {
      const sys = buildTypeEquations(p, this.tab);
      this.eq = { p, sys, sol: solveTypeEquations(sys) };
    } catch (e) {
      if (!(e instanceof TypeEqError)) throw e;
      this.editor.decorate(new Map(), new Map());
      this.body.replaceChildren(h('p', { class: 'status bad' }, e.message));
      return;
    }
    this.step = this.eq.sol.steps.length;
    this.renderStepper();
    this.renderEquations();
  }

  // ---- Run ------------------------------------------------------------------

  private renderRun(p: LamProgram) {
    const r = runLam(p);
    const ann = new Map<number, Annotation>();
    const cls = new Map<number, string>();
    for (const d of r.defs) ann.set(d.line, { text: `${d.name} = ${showValue(d.value)}`, cls: 'concrete' });
    let status: HTMLElement;
    const o = r.outcome;
    if (o.k === 'value') status = h('p', { class: 'status good' }, `Result: ${showValue(o.value)}`);
    else if (o.k === 'timeout') status = h('p', { class: 'status bad' }, 'No answer: stopped after 200,000 steps (the program may run forever).');
    else {
      cls.set(o.line, 'cm-line-error');
      ann.set(o.line, { text: o.k === 'wrong' ? `wrong: ${o.message}` : o.message, cls: 'bad' });
      status = h('p', { class: 'status bad' }, o.k === 'wrong' ? `Went wrong on line ${o.line}: ${o.message}` : `Crashed on line ${o.line}: ${o.message} (not a type error)`);
    }
    this.editor.decorate(ann, cls);
    this.body.replaceChildren(status);
  }

  // ---- Equations, solved step by step -----------------------------------------

  private renderStepper() {
    const n = this.eq!.sol.steps.length;
    const btn = (label: string, title: string, f: () => void) => {
      const b = h('button', { title, 'aria-label': title }, label);
      b.addEventListener('click', f);
      return b;
    };
    const range = h('input', { type: 'range', min: '0', max: String(n), value: String(this.step), 'aria-label': 'Step' }) as HTMLInputElement;
    range.addEventListener('input', () => { this.stop(); this.goto(Number(range.value)); });
    const counter = h('span', { class: 'counter' });
    const play = h('button', { class: 'play' }, '▶ Play') as HTMLButtonElement;
    play.addEventListener('click', () => {
      if (this.playing) return this.stop();
      if (this.step >= n) this.goto(0);
      play.textContent = '❚❚ Pause';
      this.playing = window.setInterval(() => {
        if (this.step >= n) return this.stop();
        this.goto(this.step + 1);
      }, 450);
    });
    this.stepper.replaceChildren(
      btn('⏮', 'Before solving', () => { this.stop(); this.goto(0); }),
      btn('◀', 'Previous equation', () => { this.stop(); this.goto(this.step - 1); }),
      play,
      btn('▶', 'Next equation', () => { this.stop(); this.goto(this.step + 1); }),
      btn('⏭', 'Solved', () => { this.stop(); this.goto(n); }),
      range, counter);
  }

  private stop() {
    if (this.playing) clearInterval(this.playing);
    this.playing = 0;
    const play = this.stepper?.querySelector('button.play');
    if (play) play.textContent = '▶ Play';
  }

  private goto(k: number) {
    if (!this.eq) return;
    this.step = Math.max(0, Math.min(this.eq.sol.steps.length, k));
    this.renderEquations();
  }

  private renderEquations() {
    const { sys, sol } = this.eq!;
    const n = sol.steps.length;
    const k = this.step;
    const done = k === n;
    const s = substAt(sol, k);
    const prev = substAt(sol, k - 1);
    const range = this.stepper.querySelector('input[type=range]') as HTMLInputElement | null;
    if (range) range.value = String(k);
    const counter = this.stepper.querySelector('.counter');
    if (counter) counter.textContent = `step ${k} / ${n}`;
    const current = k > 0 ? sol.steps[k - 1] : null;
    const failedNow = done && !sol.ok;

    // Status.
    let status: HTMLElement;
    if (k === 0) status = h('p', { class: 'status' }, `${sys.constraints.length} equations, ${sys.unknowns.length} unknowns. Every unknown starts at ⊥: nothing is required of it yet.`);
    else if (failedNow) status = h('p', { class: 'status bad' }, `No solution: ${sol.error}. The program is rejected (⊤).`);
    else if (done) status = h('p', { class: 'status good' }, `Solved: the program has type ${prettyType(sys.root, s)}.`);
    else status = h('p', { class: 'status' }, describeStep(sys, current!));

    // Equations, grouped.
    const list = h('ol', { class: 'eqs' });
    let lastGroup = -1;
    const processed = new Map<number, number>(); // constraint index -> step index
    sol.steps.forEach((st, i) => processed.set(st.c, i));
    sys.constraints.slice(0, MAX_ROWS).forEach((c, i) => {
      if (c.group !== lastGroup) {
        lastGroup = c.group;
        list.append(h('li', { class: 'group' }, sys.groups[c.group]));
      }
      const si = processed.get(i);
      const isDone = si !== undefined && si < k;
      const isCurrent = current?.c === i;
      const failed = sol.failed === i && isDone;
      const st = si !== undefined ? sol.steps[si] : undefined;
      const text = isDone && st?.note && c.k === 'inst' ? st.note : isDone && st?.note && c.k === 'gen' ? `generalize: ${st.note}` : showEquation(c);
      list.append(h('li', { class: [isCurrent ? 'changed' : '', failed ? 'failed' : '', !isDone ? 'pending' : ''].join(' ') },
        h('span', { class: 'eq' }, text), h('span', { class: 'where' }, c.term)));
    });
    if (sys.constraints.length > MAX_ROWS) list.append(h('li', { class: 'group' }, `… and ${sys.constraints.length - MAX_ROWS} more equations`));

    // Unknowns and their current value.
    const show = (t: Type, sub: Subst) => showType(resolve(t, sub), sub, unknownName);
    const value = (v: number, sub: Subst) => {
      const r = resolve(tv(v), sub);
      return r.t === 'var' && r.v === v ? '⊥' : show(r, sub);
    };
    const rows = sol.unknowns.slice(0, k > 0 ? sol.steps[k - 1].unknowns : sys.unknowns.length).slice(0, MAX_ROWS);
    const table = h('table', { class: 'unknowns' },
      h('thead', {}, h('tr', {}, h('th', {}, 'unknown'), h('th', {}, 'the type of'), h('th', {}, 'value now'))),
      h('tbody', {}, ...rows.map((u) => {
        const now = value(u.v, s);
        const changed = k > 0 && now !== value(u.v, prev);
        return h('tr', { class: changed ? 'changed' : '' }, h('td', { class: 'lhs' }, unknownName(u.v)), h('td', { class: 'where' }, u.term), h('td', {}, now));
      })));

    // Line annotations: the type of each top-level definition, as known now.
    const ann = new Map<number, Annotation>();
    const cls = new Map<number, string>();
    for (const d of sys.decls) {
      let text: string;
      if (sys.mode === 'poly' && d.key !== undefined && sol.schemes.has(d.key) && (sol.steps.findIndex((st) => sys.constraints[st.c].k === 'gen' && (sys.constraints[st.c] as { key: number }).key === d.key) < k)) {
        text = done ? prettyScheme(sol.schemes.get(d.key)!, s).replace(/^∀[^.]*\. /, '') : prettyScheme(sol.schemes.get(d.key)!, s, unknownName);
      } else if (!d.roots.length) continue;
      else {
        const types = d.roots.map((r) => (done && sol.ok ? prettyType(r, s) : show(r, s)));
        const uniq = [...new Set(types)];
        text = d.roots.length > 1 ? `${d.roots.length} copies: ${uniq.slice(0, 3).join(' | ')}${uniq.length > 3 ? ' | …' : ''}` : types[0];
      }
      if (failedNow && d.line > sys.constraints[sol.failed!].line) continue; // not reached
      ann.set(d.line, { text: `${d.name} : ${text}`, cls: done && sol.ok ? 'good' : '' });
    }
    if (current && (failedNow || !done)) {
      const c = sys.constraints[current.c];
      cls.set(c.line, failedNow ? 'cm-line-error' : 'cm-line-current');
      if (failedNow) ann.set(c.line, { text: sol.error!, cls: 'bad' });
    }
    this.editor.decorate(ann, cls);

    this.body.replaceChildren(status, h('div', { class: 'cols' },
      h('div', {}, h('p', { class: 'head' }, 'Equations'), list),
      h('div', {}, h('p', { class: 'head' }, 'Unknowns'), table,
        sol.unknowns.length > rows.length && k === n ? h('p', { class: 'hint' }, `${sol.unknowns.length - rows.length} more not shown`) : '')));
  }

  // ---- Polymorphic recursion: Kleene iteration on type schemes ---------------------

  private renderPolyrec(p: LamProgram) {
    const r: InferResult = inferLam(p, { let: 'poly', rec: 'poly', maxIter: this.widen });
    const ann = new Map<number, Annotation>();
    const cls = new Map<number, string>();
    for (const d of r.decls) ann.set(d.line, { text: `${d.name} : ${d.type}`, cls: r.ok ? 'good' : '' });
    const status = r.ok
      ? h('p', { class: 'status good' }, `Typed: the program has type ${r.type}.`)
      : h('p', { class: 'status bad' }, `Rejected, line ${r.error!.line}: ${r.error!.message}`);
    if (!r.ok) { cls.set(r.error!.line, 'cm-line-error'); ann.set(r.error!.line, { text: r.error!.message, cls: 'bad' }); }
    this.editor.decorate(ann, cls);
    const parts: (HTMLElement | string)[] = [status];
    if (!r.recs.length) parts.push(h('p', { class: 'hint' }, 'No `let rec` in this program: nothing to iterate.'));
    for (const rec of r.recs) {
      const outcome = rec.outcome === 'stable'
        ? `stable after ${rec.iterations.length} iteration${rec.iterations.length > 1 ? 's' : ''}: ${rec.name} : ${rec.result}`
        : rec.outcome === 'widened'
          ? rec.error
            ? `not stable after ${rec.iterations.length}: widened to the monomorphic-recursion type, and there is none (⊤)`
            : `not stable after ${rec.iterations.length}: widened to the monomorphic-recursion type ${rec.name} : ${rec.result}`
          : `⊤: the definition has no type under this assumption`;
      parts.push(h('p', { class: 'head' }, `let rec ${rec.name} (line ${rec.line})`),
        h('table', { class: 'iters' },
          h('thead', {}, h('tr', {}, h('th', {}, '#'), h('th', {}, `assume ${rec.name} :`), h('th', {}, 'then the definition has type'))),
          h('tbody', {}, ...rec.iterations.map((it, i) => h('tr', { class: it.stable ? 'stable' : '' },
            h('td', {}, String(i + 1)), h('td', {}, it.assumed), h('td', {}, it.got + (it.stable ? '   = assumed: stable' : '')))))),
        h('p', { class: rec.outcome === 'stable' ? 'hint good' : 'hint bad' }, outcome));
    }
    this.body.replaceChildren(...parts);
  }
}

function describeStep(sys: TypeEquations, st: Solution['steps'][number]): string {
  const c = sys.constraints[st.c];
  if (c.k === 'gen') return `Generalize: ${st.note}. Its variables not in the environment become ∀.`;
  const what = c.k === 'inst' ? st.note! : showEquation(c);
  if (st.error) return `${what}: ${st.error}`;
  if (!st.binds.length) return `${what}: already true, nothing changes.`;
  const s = new Map<number, Type>();
  return `${what}: ${st.binds.map(([v, t]) => `${unknownName(v)} := ${showType(t, s, unknownName)}`).join(', ')}.`;
}

customElements.define('ai-types', TypesWidget);

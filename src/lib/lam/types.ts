// Types of Lam, with type variables, and unification.
//
//   τ ::= int | bool | τ -> τ | τ * τ | T1, T2, ...   (unknowns, i.e. type variables)
//
// Ordered by "is an instance of", types with variables form a lattice
// (Cousot 1997, section 11, the Herbrand abstraction). In this course's
// convention, lower means more precise:
//   - a lone variable T is ⊥: nothing is required of it yet, it has every type;
//   - τ1 ⊑ τ2 when τ2 is an instance of τ1 (τ2 = σ(τ1) for some substitution σ);
//   - the join τ1 ⊔ τ2 is their most general common instance, computed by unification;
//   - ⊤ is the type error: no type satisfies both.

export type Type =
  | { t: 'int' }
  | { t: 'bool' }
  | { t: 'var'; v: number }
  | { t: 'fn'; a: Type; b: Type }
  | { t: 'pair'; a: Type; b: Type };

export const INT: Type = { t: 'int' };
export const BOOL: Type = { t: 'bool' };
export const tv = (v: number): Type => ({ t: 'var', v });
export const fn = (a: Type, b: Type): Type => ({ t: 'fn', a, b });
export const pair = (a: Type, b: Type): Type => ({ t: 'pair', a, b });

/** A substitution: the type each solved variable stands for. Unsolved variables are absent. */
export type Subst = Map<number, Type>;

/** Follows the substitution until the head of the type is not a solved variable. */
export function head(t: Type, s: Subst): Type {
  while (t.t === 'var' && s.has(t.v)) t = s.get(t.v)!;
  return t;
}

/** Applies the substitution everywhere in the type. */
export function resolve(t: Type, s: Subst): Type {
  t = head(t, s);
  if (t.t === 'fn' || t.t === 'pair') return { t: t.t, a: resolve(t.a, s), b: resolve(t.b, s) };
  return t;
}

export function freeVars(t: Type, s: Subst, out = new Set<number>()): Set<number> {
  t = head(t, s);
  if (t.t === 'var') out.add(t.v);
  else if (t.t === 'fn' || t.t === 'pair') { freeVars(t.a, s, out); freeVars(t.b, s, out); }
  return out;
}

export type UnifyError =
  | { k: 'clash'; a: Type; b: Type }
  | { k: 'occurs'; v: number; t: Type };

/**
 * Unifies a and b, extending s in place. Returns the variables solved, in order,
 * or the reason no common instance exists.
 */
export function unify(a: Type, b: Type, s: Subst): { ok: true; solved: number[] } | { ok: false; error: UnifyError } {
  const solved: number[] = [];
  const go = (x: Type, y: Type): UnifyError | null => {
    x = head(x, s);
    y = head(y, s);
    if (x.t === 'var' && y.t === 'var' && x.v === y.v) return null;
    if (x.t === 'var' || y.t === 'var') {
      const [v, t] = x.t === 'var' ? [x.v, y] : [(y as { v: number }).v, x];
      if (freeVars(t, s).has(v)) return { k: 'occurs', v, t };
      s.set(v, t);
      solved.push(v);
      return null;
    }
    if (x.t !== y.t) return { k: 'clash', a: x, b: y };
    if (x.t === 'fn' || x.t === 'pair') {
      const y2 = y as typeof x;
      return go(x.a, y2.a) ?? go(x.b, y2.b);
    }
    return null;
  };
  const error = go(a, b);
  return error ? { ok: false, error } : { ok: true, solved };
}

/** How to print a variable. */
export type VarNamer = (v: number) => string;

export function showType(t: Type, s: Subst, name: VarNamer): string {
  const go = (x: Type, ctx: 'top' | 'arrow-left' | 'pair'): string => {
    x = head(x, s);
    switch (x.t) {
      case 'int': return 'int';
      case 'bool': return 'bool';
      case 'var': return name(x.v);
      case 'fn': {
        const r = `${go(x.a, 'arrow-left')} -> ${go(x.b, 'top')}`;
        return ctx === 'top' ? r : `(${r})`;
      }
      case 'pair': {
        const r = `${go(x.a, 'pair')} * ${go(x.b, 'pair')}`;
        return ctx === 'pair' ? `(${r})` : r;
      }
    }
  };
  return go(t, 'top');
}

const LETTERS = 'abcdefghijklmnopqrstuvwxyz';
export const letter = (i: number) => `'${LETTERS[i % 26]}${i >= 26 ? Math.floor(i / 26) : ''}`;

/** Prints a type the way ML does: its variables become 'a, 'b, ... in order of appearance. */
export function prettyType(t: Type, s: Subst, names = new Map<number, string>()): string {
  return showType(t, s, (v) => {
    if (!names.has(v)) names.set(v, letter(names.size));
    return names.get(v)!;
  });
}

/** A type scheme ∀vars. type: the variables in `vars` may be renamed at each use. */
export interface Scheme { vars: number[]; type: Type }

/** Prints a scheme, as ∀'a 'b. type when it has quantified variables. */
export function prettyScheme(sc: Scheme, s: Subst, free: VarNamer = (v) => `T${v}`): string {
  const names = new Map<number, string>();
  const t = resolve(sc.type, s);
  const quantified = new Set(sc.vars);
  // Name the quantified variables in order of appearance; leave the others free.
  const order: number[] = [];
  freeVarsOrdered(t, order);
  for (const v of order) if (quantified.has(v)) names.set(v, letter(names.size));
  const body = showType(t, s, (v) => names.get(v) ?? free(v));
  const q = order.filter((v) => quantified.has(v)).map((v) => names.get(v)!);
  return q.length ? `∀${q.join(' ')}. ${body}` : body;
}

function freeVarsOrdered(t: Type, out: number[]) {
  if (t.t === 'var') { if (!out.includes(t.v)) out.push(t.v); }
  else if (t.t === 'fn' || t.t === 'pair') { freeVarsOrdered(t.a, out); freeVarsOrdered(t.b, out); }
}

/** Are two types equal up to renaming their variables? (For fixpoint tests.) */
export function sameUpToRenaming(a: Type, b: Type, s: Subst, keep: Set<number> = new Set()): boolean {
  const ab = new Map<number, number>(), ba = new Map<number, number>();
  const go = (x: Type, y: Type): boolean => {
    x = head(x, s); y = head(y, s);
    if (x.t === 'var' && y.t === 'var') {
      if (keep.has(x.v) || keep.has(y.v)) return x.v === y.v;
      if ((ab.has(x.v) && ab.get(x.v) !== y.v) || (ba.has(y.v) && ba.get(y.v) !== x.v)) return false;
      ab.set(x.v, y.v); ba.set(y.v, x.v);
      return true;
    }
    if (x.t !== y.t) return false;
    if (x.t === 'fn' || x.t === 'pair') { const y2 = y as typeof x; return go(x.a, y2.a) && go(x.b, y2.b); }
    return true;
  };
  return go(a, b);
}

export function describeUnifyError(e: UnifyError, s: Subst, name: VarNamer): string {
  if (e.k === 'occurs') {
    return `${name(e.v)} would have to equal ${showType(e.t, s, name)}, which contains ${name(e.v)}: no finite type does`;
  }
  return `${showType(e.a, s, name)} and ${showType(e.b, s, name)} have no common instance`;
}

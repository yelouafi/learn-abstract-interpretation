// Lam: a small ML-style functional language for chapters 11 and 12.
//
//   let double x = x + x
//   let id = fun x -> x
//   let p = (id 1, id true)
//
// A program is a list of top-level definitions, optionally ending with an
// expression. It is desugared into one expression: nested `let ... in`, whose
// final body is the last expression (or the last name defined).

export type BinOp = '+' | '-' | '*' | '/' | '=' | '<>' | '<' | '<=' | '>' | '>=';

interface Base {
  /** A unique number per node, in source order. */
  id: number;
  /** Source span [from, to) and the line where the node starts. */
  from: number;
  to: number;
  line: number;
  /** How to show the node, when it doesn't come from one slice of the source. */
  label?: string;
}

export type Expr = Base & (
  | { k: 'int'; n: number }
  | { k: 'bool'; b: boolean }
  | { k: 'var'; name: string }
  | { k: 'fun'; param: string; body: Expr }
  | { k: 'app'; fn: Expr; arg: Expr }
  | { k: 'let'; name: string; rec: boolean; def: Expr; body: Expr; top: boolean }
  | { k: 'if'; cond: Expr; then: Expr; else: Expr }
  | { k: 'bin'; op: BinOp; left: Expr; right: Expr }
  | { k: 'pair'; fst: Expr; snd: Expr }
);

/** A top-level definition `let [rec] name ... = def`. */
export interface TopDecl { name: string; rec: boolean; line: number; node: Expr & { k: 'let' } }

export interface LamProgram {
  src: string;
  expr: Expr;
  decls: TopDecl[];
  /** The final top-level expression, if the program ends with one. */
  main?: Expr;
}

/** Names that are predefined: they behave like variables bound before the program. */
export const BUILTINS = ['fst', 'snd'] as const;

/** A short one-line description of a node, from the source. */
export function nodeText(p: LamProgram, e: Expr, max = 32): string {
  const s = (e.label ?? p.src.slice(e.from, e.to)).replace(/\(\*[\s\S]*?\*\)/g, ' ').replace(/\s+/g, ' ').trim();
  return s.length > max ? s.slice(0, max - 1) + '…' : s;
}

/** All nodes of an expression, in source order. */
export function nodes(e: Expr): Expr[] {
  const out: Expr[] = [];
  const go = (x: Expr) => {
    out.push(x);
    switch (x.k) {
      case 'fun': go(x.body); break;
      case 'app': go(x.fn); go(x.arg); break;
      case 'let': go(x.def); go(x.body); break;
      case 'if': go(x.cond); go(x.then); go(x.else); break;
      case 'bin': go(x.left); go(x.right); break;
      case 'pair': go(x.fst); go(x.snd); break;
    }
  };
  go(e);
  return out;
}

export interface Chapter {
  n: number;
  slug: string;
  title: string;
  blurb: string;
  ready: boolean;
}

export const CHAPTERS: Chapter[] = [
  { n: 1, slug: '01-why', title: 'Why approximate?', blurb: 'Programs have infinitely many behaviours. Testing samples them; abstract interpretation covers them all, at the price of false alarms.', ready: true },
  { n: 2, slug: '02-collecting', title: 'A tiny language and its collecting semantics', blurb: 'An interpreter, program points, and the set of all states a program can reach: the thing every analysis approximates.', ready: true },
  { n: 3, slug: '03-signs', title: 'Signs: your first abstract domain', blurb: 'A five-element lattice, abstract arithmetic, filtering on conditions, and a working analyzer.', ready: true },
  { n: 4, slug: '04-galois', title: 'Galois connections', blurb: 'A better sign domain, α and γ as a contract, and what makes an abstraction correct.', ready: true },
  { n: 5, slug: '05-fixpoints', title: 'Loops are fixpoints', blurb: 'Programs as equations, Kleene iteration, and why finite height guarantees termination.', ready: true },
  { n: 6, slug: '06-intervals', title: 'Intervals, widening and narrowing', blurb: 'An infinite lattice, an analysis that never stops, and the trick that forces it to.', ready: true },
  { n: 7, slug: '07-engine', title: 'Building a real analyzer', blurb: 'Control-flow graphs, worklists, and an engine parameterized by its domain.', ready: true },
  { n: 8, slug: '08-procedures', title: 'Procedures', blurb: 'Functions in Tiny, as more equations: one copy of a function per call (inlining), one for all calls (summaries), or one per context. Recursion is one more cycle.', ready: true },
  { n: 9, slug: '09-relational', title: 'Relational domains', blurb: 'Why intervals cannot prove x ≤ y: zones, octagons and polyhedra.', ready: true },
  { n: 10, slug: '10-types', title: 'Types as abstract interpretations', blurb: 'A small functional language, types as abstract values, and type inference as equations solved by unification. Well-typed programs can’t go wrong: that’s soundness.', ready: true },
  { n: 11, slug: '11-polymorphism', title: 'Polymorphism', blurb: 'One copy of a definition per use, or one type scheme for all: let-polymorphism is a summary that loses nothing. Polymorphic recursion is a fixpoint, with widening.', ready: true },
  { n: 12, slug: '12-beyond', title: 'Beyond numbers', blurb: 'Nullness, taint, pointers, and a tour of industrial analyzers.', ready: true },
];

/** The project's source code: the analyzer, the site and the tests. */
export const REPO = 'https://github.com/yelouafi/learn-abstract-interpretation';

export function url(path = '') {
  const base = import.meta.env.BASE_URL.replace(/\/$/, '');
  return `${base}/${path.replace(/^\//, '')}`;
}

export function chapterUrl(c: Chapter) {
  return url(`chapters/${c.slug}/`);
}

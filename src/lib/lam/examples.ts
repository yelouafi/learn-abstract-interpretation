// Example Lam programs for chapters 11 and 12, the widget and the tests.

export interface LamExample { id: string; title: string; code: string }

export const LAM_EXAMPLES: LamExample[] = [
  {
    id: 'double',
    title: 'A first function',
    code: `let double x = x + x
let four = double 2
let eight = double (double 2)
`,
  },
  {
    id: 'wrong',
    title: 'Going wrong',
    code: `let inc x = x + 1
let oops = inc true
`,
  },
  {
    id: 'apply',
    title: 'Functions as values',
    code: `let apply f x = f x
let compose f g x = f (g x)
let inc x = x + 1
let positive n = n > 0
let r = compose positive inc 4
`,
  },
  {
    id: 'false-alarm',
    title: 'A false alarm',
    code: `let pick b = if b then 1 else false
let x = pick true + 1
`,
  },
  {
    id: 'div',
    title: 'What types don’t see',
    code: `let half n = n / 2
let crash n = 10 / (n - n)
let r = crash 3
`,
  },
  {
    id: 'fact',
    title: 'Recursion: factorial',
    code: `let rec fact n =
  if n = 0 then 1 else n * fact (n - 1)
let r = fact 5
`,
  },
  {
    id: 'id',
    title: 'One identity, two uses',
    code: `let id x = x
let a = id 1
let b = id true
`,
  },
  {
    id: 'pairs',
    title: 'Pairs and swap',
    code: `let swap p = (snd p, fst p)
let twice f x = f (f x)
let a = swap (1, true)
let b = twice swap (1, 2)
let c = twice (fun n -> n * 2) 5
`,
  },
  {
    id: 'lambda-bound',
    title: 'A parameter used twice',
    code: `let both f = (f 1, f true)
let r = both (fun x -> x)
`,
  },
  {
    id: 'env',
    title: 'Generalize, but not everything',
    code: `let k y =
  let const x = y in
  (const 1, const true)
let r = k 5
`,
  },
  {
    id: 'blowup',
    title: 'Copies grow fast',
    code: `let id x = x
let a y = id (id y)
let b y = a (a y)
let c y = b (b y)
let r = c 1
`,
  },
  {
    id: 'polyrec',
    title: 'Recursion at another type',
    code: `let rec deep n x =
  if n = 0 then 0 else deep (n - 1) (x, x)
let r = deep 3 true
`,
  },
  {
    id: 'cousot',
    title: 'Cousot’s example 1',
    code: `(* F f g n x computes g (f (f ... (f x))), f applied n times *)
let rec F f g n x =
  if n = 0 then g x
  else F f (fun x -> fun h -> g (h x)) (n - 1) x f
let r = F (fun x -> x + 1) (fun x -> x * 10) 3 0
`,
  },
  {
    id: 'grow',
    title: 'A fixpoint that never comes',
    code: `let rec f x = (f, x)
let r = snd (f 1)
`,
  },
];

export function lamExample(id: string): LamExample {
  const e = LAM_EXAMPLES.find((x) => x.id === id);
  if (!e) throw new Error(`unknown Lam example ${id}`);
  return e;
}

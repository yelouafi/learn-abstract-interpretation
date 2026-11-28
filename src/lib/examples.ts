// Example programs shared by the pages, the playground and the tests.

export interface Example { id: string; title: string; code: string }

export const EXAMPLES: Example[] = [
  {
    id: 'countdown',
    title: 'Countdown',
    code: `x = input();
y = 0;
while (x > 0) {
  x = x - 1;
  y = y + 2;
}
assert(y >= 0);
`,
  },
  {
    id: 'abs',
    title: 'Absolute value',
    code: `x = input();
if (x < 0) {
  y = -x;
} else {
  y = x;
}
assert(y >= 0);
`,
  },
  {
    id: 'product',
    title: 'Product of positives',
    code: `n = input();
if (n > 0) {
  r = 1;
  i = 1;
  while (i < n) {
    i = i + 1;
    r = r * i;
  }
  assert(r > 0);
}
`,
  },
  {
    id: 'division',
    title: 'Division alarms',
    code: `a = input();
b = input();
if (b > 0) {
  q = a / b;      // safe: b is positive here
}
r = a / b;        // b may be zero!
`,
  },
  {
    id: 'dead-code',
    title: 'Dead code',
    code: `x = input();
if (x > 0) {
  y = x * x;
  if (y < 0) {
    z = 1;        // never runs
  }
}
`,
  },
  {
    id: 'copy',
    title: 'Copy then subtract',
    code: `x = input();
y = x;
d = x - y;
assert(d == 0);
`,
  },
  {
    id: 'square',
    title: 'Squares are non-negative',
    code: `x = input();
y = x * x;
assert(y >= 0);
if (x > 0) {
  z = x * x;
  assert(z > 0);
}
`,
  },
  {
    id: 'count',
    title: 'Counting to 100',
    code: `x = 0;
while (x < 100) {
  x = x + 1;
}
assert(x == 100);
`,
  },
  {
    id: 'sum',
    title: 'Sum of the first n numbers',
    code: `n = input();
i = 0;
s = 0;
if (n > 0 && n <= 1000) {
  while (i < n) {
    i = i + 1;
    s = s + i;
  }
  assert(i == n);
  assert(s >= 0);
}
`,
  },
  {
    id: 'two-counters',
    title: 'Two counters in lockstep',
    code: `x = 0;
y = 0;
while (x < 10) {
  x = x + 1;
  y = y + 1;
}
assert(y == 10);
`,
  },
  {
    id: 'bounds',
    title: 'Index below length',
    code: `n = input();
i = 0;
while (i < n) {
  k = i;          // think: read a[k]
  assert(0 <= k && k < n);
  i = i + 1;
}
`,
  },
  {
    id: 'taint',
    title: 'Where does a value come from?',
    code: `n = input();       // chosen by the user
k = 10;
m = k * 2 + 1;     // built from constants only
q = 1000 / m;
if (n > 0) {
  r = 1000 / n;    // never zero here, but the user picks it
}
z = n - n;         // always 0, still made from n
`,
  },
  {
    id: 'implicit-flow',
    title: 'An implicit flow',
    code: `secret = input();
x = 0;
if (secret > 0) {
  x = 1;           // x now reveals whether secret > 0
}
y = x + 5;
`,
  },
  {
    id: 'sign-split',
    title: 'Dividing by a sign',
    code: `x = input();
if (x < 0) {
  s = -1;
} else {
  s = 1;
}
y = 100 / s;       // s is -1 or 1, never 0
assert(s != 0);
`,
  },
  {
    id: 'not-equal',
    title: 'Loop with !=',
    code: `x = 0;
while (x != 10) {
  x = x + 1;
}
assert(x == 10);
`,
  },
  {
    id: 'nested',
    title: 'Nested loops',
    code: `i = 0;
s = 0;
while (i < 10) {
  j = 0;
  while (j < i) {
    s = s + 1;
    j = j + 1;
  }
  i = i + 1;
}
assert(s >= 0);
`,
  },
  {
    id: 'forever',
    title: 'Counting forever',
    code: `x = 0;
while (true) {
  x = x + 1;
}
y = 1;            // never reached
`,
  },
  {
    id: 'two-inputs',
    title: 'Two inputs',
    code: `x = input();
y = input();
if (x > 0 && y > 0) {
  z = x * y;
} else {
  z = 0;
}
`,
  },
  // ---- functions (chapter 8) ----
  {
    id: 'abs-fun',
    title: 'A function: absolute value',
    code: `fun abs(x) {
  if (x < 0) {
    y = -x;
  } else {
    y = x;
  }
  return y;
}
n = input();
m = abs(n);
k = m + 1;
q = 100 / k;      // safe: k is positive
`,
  },
  {
    id: 'dec-calls',
    title: 'One function, two calls',
    code: `fun dec(x) {
  y = x - 1;
  return y;
}
a = dec(10);
b = dec(-5);
assert(a > 0);
`,
  },
  {
    id: 'twice',
    title: 'A call inside a function',
    code: `fun dec(x) {
  y = x - 1;
  return y;
}
fun twice(x) {
  t = dec(x);
  u = dec(t);
  return u;
}
a = twice(10);
b = twice(-10);
assert(a > 0);
`,
  },
  {
    id: 'fact',
    title: 'Recursion: factorial',
    code: `fun fact(n) {
  if (n <= 1) {
    r = 1;
  } else {
    m = fact(n - 1);
    r = n * m;
  }
  return r;
}
k = input();
f = fact(k);
assert(f > 0);
`,
  },
  {
    id: 'call-in-loop',
    title: 'A call inside a loop',
    code: `fun inc(x) {
  y = x + 1;
  return y;
}
i = 0;
while (i < 10) {
  i = inc(i);
}
assert(i == 10);
`,
  },
  {
    id: 'blowup',
    title: 'Calls that double',
    code: `fun f4(x) {
  y = x + 1;
  return y;
}
fun f3(x) {
  a = f4(x);
  b = f4(x);
  c = a + b;
  return c;
}
fun f2(x) {
  a = f3(x);
  b = f3(x);
  c = a + b;
  return c;
}
fun f1(x) {
  a = f2(x);
  b = f2(x);
  c = a + b;
  return c;
}
z = f1(0);
assert(z == 8);
`,
  },
];

/** The examples without functions, for the widgets of chapters 2 to 7 that don't handle calls. */
export const hasFunctions = (e: Example) => /^fun /m.test(e.code);
export const BASIC_EXAMPLES = EXAMPLES.filter((e) => !hasFunctions(e));

export function example(id: string): Example {
  const e = EXAMPLES.find((x) => x.id === id);
  if (!e) throw new Error(`unknown example ${id}`);
  return e;
}

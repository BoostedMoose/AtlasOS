// Output of real programs (node 24, tsc 7), captured in an invented project; lines of Node's own stack are left out. For the tests.

export const SPEC = `✔ adds (0.5233ms)
✖ it's wrong # by one (0.6209ms)
▶ gripper
  ✖ opens (0.1059ms)
  ﹣ later (0.0784ms) # SKIP
✖ gripper (1.0877ms)
ℹ tests 4
ℹ suites 1
ℹ pass 1
ℹ fail 2
ℹ cancelled 0
ℹ skipped 1
ℹ todo 0
ℹ duration_ms 85.7529

✖ failing tests:

test at t\\arm.test.mjs:5:1
✖ it's wrong # by one (0.6209ms)
  AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:
\x20\x20
  2 !== 1
\x20\x20
      at TestContext.<anonymous> (file:///C:/work/robot/t/arm.test.mjs:7:10)
    generatedMessage: true,
    code: 'ERR_ASSERTION',
    actual: 2,
    expected: 1,
    operator: 'strictEqual',
    diff: 'simple'
  }

test at t\\arm.test.mjs:10:3
✖ opens (0.1059ms)
  Error: boom: no file
      at TestContext.<anonymous> (file:///C:/work/robot/t/arm.test.mjs:10:31)
`;

export const COLOUR = `\x1b[32m✔ adds \x1b[90m(0.5328ms)\x1b[39m\x1b[39m
\x1b[31m✖ it's wrong # by one \x1b[90m(0.6282ms)\x1b[39m\x1b[39m
▶ gripper
  \x1b[31m✖ opens \x1b[90m(0.8794ms)\x1b[39m\x1b[39m
  \x1b[90m﹣ later \x1b[90m(0.2637ms)\x1b[39m # SKIP\x1b[39m
\x1b[31m✖ gripper \x1b[90m(1.4211ms)\x1b[39m\x1b[39m
\x1b[34mℹ tests 4\x1b[39m
\x1b[34mℹ suites 1\x1b[39m
\x1b[34mℹ pass 1\x1b[39m
\x1b[34mℹ fail 2\x1b[39m
\x1b[34mℹ cancelled 0\x1b[39m
\x1b[34mℹ skipped 1\x1b[39m
\x1b[34mℹ todo 0\x1b[39m
\x1b[34mℹ duration_ms 76.1982\x1b[39m

\x1b[31m✖ failing tests:\x1b[39m

test at t\\arm.test.mjs:5:1
\x1b[31m✖ it's wrong # by one \x1b[90m(0.6282ms)\x1b[39m\x1b[39m
  AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:
\x20\x20
  2 !== 1
\x20\x20
      at TestContext.<anonymous> \x1b[90m(file:///C:/work/robot/\x1b[39mt/arm.test.mjs:7:10\x1b[90m)\x1b[39m
    generatedMessage: \x1b[33mtrue\x1b[39m,
    code: \x1b[32m'ERR_ASSERTION'\x1b[39m,
    actual: \x1b[33m2\x1b[39m,
    expected: \x1b[33m1\x1b[39m,
    operator: \x1b[32m'strictEqual'\x1b[39m,
    diff: \x1b[32m'simple'\x1b[39m
  }

test at t\\arm.test.mjs:10:3
\x1b[31m✖ opens \x1b[90m(0.8794ms)\x1b[39m\x1b[39m
  Error: boom: no file
      at TestContext.<anonymous> \x1b[90m(file:///C:/work/robot/\x1b[39mt/arm.test.mjs:10:31\x1b[90m)\x1b[39m
`;

export const TAP = `TAP version 13
# Subtest: adds
ok 1 - adds
  ---
  duration_ms: 0.5401
  type: 'test'
  ...
# Subtest: it's wrong \\# by one
not ok 2 - it's wrong \\# by one
  ---
  duration_ms: 0.639
  type: 'test'
  location: 'C:\\\\work\\\\robot\\\\t\\\\arm.test.mjs:5:1'
  failureType: 'testCodeFailure'
  error: |-
    Expected values to be strictly equal:
\x20\x20\x20\x20
    2 !== 1
\x20\x20\x20\x20
  code: 'ERR_ASSERTION'
  name: 'AssertionError'
  expected: 1
  actual: 2
  operator: 'strictEqual'
  stack: |-
    TestContext.<anonymous> (file:///C:/work/robot/t/arm.test.mjs:7:10)
  ...
# Subtest: gripper
    # Subtest: opens
    not ok 1 - opens
      ---
      duration_ms: 0.104
      type: 'test'
      location: 'C:\\\\work\\\\robot\\\\t\\\\arm.test.mjs:10:3'
      failureType: 'testCodeFailure'
      error: 'boom: no file'
      code: 'ERR_TEST_FAILURE'
      stack: |-
        TestContext.<anonymous> (file:///C:/work/robot/t/arm.test.mjs:10:31)
      ...
    # Subtest: later
    ok 2 - later # SKIP
      ---
      duration_ms: 0.1511
      type: 'test'
      ...
    1..2
not ok 3 - gripper
  ---
  duration_ms: 1.2024
  type: 'suite'
  location: 'C:\\\\work\\\\robot\\\\t\\\\arm.test.mjs:9:1'
  failureType: 'subtestsFailed'
  error: '1 subtest failed'
  code: 'ERR_TEST_FAILURE'
  ...
1..3
# tests 4
# suites 1
# pass 1
# fail 2
# cancelled 0
# skipped 1
# todo 0
# duration_ms 81.6432
`;

export const TSC = `src/arm.ts(1,57): error TS2322: Type 'number' is not assignable to type 'string'.
src/arm.ts(2,1): error TS2304: Cannot find name 'foo'.
src/arm.ts(3,41): error TS2322: Type 'string' is not assignable to type 'number'.
src/arm.ts(4,5): error TS2322: Type '(a: { n: string; }) => void' is not assignable to type '(a: { n: number; }) => void'.
  Types of parameters 'a' and 'a' are incompatible.
    Type '{ n: number; }' is not assignable to type '{ n: string; }'.
      Types of property 'n' are incompatible.
        Type 'number' is not assignable to type 'string'.
`;

export const TSC_LONG = `\x1b[96msrc/arm.ts\x1b[0m:\x1b[93m1\x1b[0m:\x1b[93m57\x1b[0m - \x1b[91merror\x1b[0m\x1b[90m TS2322: \x1b[0mType 'number' is not assignable to type 'string'.

\x1b[7m1\x1b[0m const a: { x: number; y: { z: string } } = { x: 1, y: { z: 2 } };
\x1b[7m \x1b[0m \x1b[91m                                                        ~\x1b[0m

  \x1b[96msrc/arm.ts\x1b[0m:\x1b[93m1\x1b[0m:\x1b[93m28\x1b[0m - The expected type comes from property 'z' which is declared here on type '{ z: string; }'
    \x1b[7m1\x1b[0m const a: { x: number; y: { z: string } } = { x: 1, y: { z: 2 } };
    \x1b[7m \x1b[0m \x1b[96m                           ~\x1b[0m

\x1b[96msrc/arm.ts\x1b[0m:\x1b[93m2\x1b[0m:\x1b[93m1\x1b[0m - \x1b[91merror\x1b[0m\x1b[90m TS2304: \x1b[0mCannot find name 'foo'.

\x1b[7m2\x1b[0m foo();
\x1b[7m \x1b[0m \x1b[91m~~~\x1b[0m

\x1b[96msrc/arm.ts\x1b[0m:\x1b[93m3\x1b[0m:\x1b[93m41\x1b[0m - \x1b[91merror\x1b[0m\x1b[90m TS2322: \x1b[0mType 'string' is not assignable to type 'number'.

\x1b[7m3\x1b[0m const b: () => { q: number } = () => ({ q: "1" });
\x1b[7m \x1b[0m \x1b[91m                                        ~\x1b[0m

  \x1b[96msrc/arm.ts\x1b[0m:\x1b[93m3\x1b[0m:\x1b[93m18\x1b[0m - The expected type comes from property 'q' which is declared here on type '{ q: number; }'
    \x1b[7m3\x1b[0m const b: () => { q: number } = () => ({ q: "1" });
    \x1b[7m \x1b[0m \x1b[96m                 ~\x1b[0m

\x1b[96msrc/arm.ts\x1b[0m:\x1b[93m4\x1b[0m:\x1b[93m5\x1b[0m - \x1b[91merror\x1b[0m\x1b[90m TS2322: \x1b[0mType '(a: { n: string; }) => void' is not assignable to type '(a: { n: number; }) => void'.
  Types of parameters 'a' and 'a' are incompatible.
    Type '{ n: number; }' is not assignable to type '{ n: string; }'.
      Types of property 'n' are incompatible.
        Type 'number' is not assignable to type 'string'.

\x1b[7m4\x1b[0m let f: (a: { n: number }) => void = (a: { n: string }) => {};
\x1b[7m \x1b[0m \x1b[91m    ~\x1b[0m


Found 4 errors in the same file, starting at: src/arm.ts\x1b[90m:1\x1b[0m

`;

/** in the documented form of ESLint's formatter "stylish" */
export const ESLINT = `
/work/robot/src/arm.js
   1:10  error    'steps' is defined but never used  no-unused-vars
  12:5   warning  Unexpected console statement       no-console

/work/robot/src/grip.js
  3:1  error  Parsing error: Unexpected token }

✖ 3 problems (2 errors, 1 warning)
`;

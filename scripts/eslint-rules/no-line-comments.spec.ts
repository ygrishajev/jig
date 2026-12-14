import { RuleTester } from '@typescript-eslint/rule-tester';
import * as vitest from 'vitest';

import { noLineComments } from './no-line-comments.js';

RuleTester.afterAll = vitest.afterAll;
RuleTester.describe = vitest.describe;
RuleTester.it = vitest.it;
RuleTester.itOnly = vitest.it.only;

const ruleTester = new RuleTester({ linterOptions: { reportUnusedDisableDirectives: 'off' } });

ruleTester.run('no-line-comments', noLineComments, {
  valid: [
    { code: '/** Why the cap is three. */\nconst cap = 3;' },
    { code: '/**\n * Why the cap is three.\n */\nconst cap = 3;' },
    { code: '#!/usr/bin/env node\nconst cap = 3;' },
    { code: '// @ts-expect-error the cap is a string\nconst cap: number = "3";' },
    { code: '// @ts-ignore\nconst cap: number = "3";' },
    { code: '/* @ts-expect-error */\nconst cap: number = "3";' },
    { code: '// @ts-nocheck\nconst cap = 3;' },
    { code: '// Stryker disable StringLiteral: prompt wording is not under test\nconst cap = 3;' },
    { code: '// Stryker restore all\nconst cap = 3;' },
    { code: 'const cap = 3; // TODO(review-12): name the cap; extract it.' },
    { code: 'const url = "https://example.com"; const pattern = /a\\/\\/b/;' },
  ],
  invalid: [
    { code: '// the cap\nconst cap = 3;', errors: [{ messageId: 'comment' }] },
    { code: 'const cap = 3; // the cap', errors: [{ messageId: 'comment' }] },
    { code: '/* the cap */\nconst cap = 3;', errors: [{ messageId: 'comment' }] },
    { code: '/**/\nconst cap = 3;', errors: [{ messageId: 'comment' }] },
    { code: '/***/\nconst cap = 3;', errors: [{ messageId: 'comment' }] },
    { code: '/// the cap\nconst cap = 3;', errors: [{ messageId: 'comment' }] },
    {
      code: '/// <reference types="node" />\nconst cap = 3;',
      errors: [{ messageId: 'comment' }],
    },
    { code: '/* TODO(review-12): name the cap. */', errors: [{ messageId: 'comment' }] },
    { code: '// Stryker made this cap', errors: [{ messageId: 'comment' }] },
    { code: '// TODO: name the cap\nconst cap = 3;', errors: [{ messageId: 'comment' }] },
    { code: '#!/usr/bin/env node\n// the cap\nconst cap = 3;', errors: [{ messageId: 'comment' }] },
    {
      code: 'function f() {\n  // the cap\n  return 3;\n}',
      errors: [{ messageId: 'comment', line: 2, column: 3, endColumn: 13 }],
    },
    {
      code: 'const cap = 3; // eslint-disable-line no-magic-numbers',
      errors: [{ messageId: 'directive' }],
    },
    {
      code: '// eslint-disable-next-line no-magic-numbers\nconst cap = 3;',
      errors: [{ messageId: 'directive' }],
    },
    {
      code: '/* eslint-disable no-magic-numbers */\nconst cap = 3;',
      errors: [{ messageId: 'directive' }],
    },
    { code: '/* eslint no-magic-numbers: off */', errors: [{ messageId: 'directive' }] },
    { code: '/* global window */', errors: [{ messageId: 'directive' }] },
    { code: '/* exported cap */\nvar cap = 3;', errors: [{ messageId: 'directive' }] },
  ],
});

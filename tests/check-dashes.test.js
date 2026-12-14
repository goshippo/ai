'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { findDashes } = require('../scripts/check-dashes.js');

test('finds an em dash and an en dash with line and column', () => {
  assert.deepEqual(findDashes('ok\na \u2014 b\n1\u20132'), [
    { line: 2, col: 3, name: 'em dash (U+2014)' },
    { line: 3, col: 2, name: 'en dash (U+2013)' },
  ]);
});

test('hyphens, double hyphens and minus-like ASCII are fine', () => {
  assert.deepEqual(findDashes('a-b, a -- b, --flag, x - y'), []);
});

import assert from 'node:assert/strict';
import { escapeCell } from './map-cell.mjs';
assert.equal(escapeCell('a\\|b'), 'a\\\\\\|b');
assert.equal(escapeCell('a|b|c'), 'a\\|b\\|c');
assert.equal(escapeCell('a\\\\|b'), 'a\\\\\\\\\\|b');
assert.equal(escapeCell('plain'), 'plain');

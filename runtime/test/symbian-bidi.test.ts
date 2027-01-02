import assert from 'node:assert/strict';
import test from 'node:test';
import {bdCategory} from '../src/core/symbian/bidi';

test('TChar returns Symbian direction classes for text, digits, separators and controls',()=>{
  const samples='汉\u202a\u202dאع\u202b\u202e\u202c2-$٢,\u0300\u200b\n\t 。';
  assert.deepEqual([...samples].map(ch=>bdCategory(ch.codePointAt(0)!)),Array.from({length:19},(_,i)=>i));
});

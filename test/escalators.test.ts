import { describe, expect, it } from 'vitest';
import { escalatorDirection } from '../scripts/entrances.ts';

describe('escalator direction relative to the entrance', () => {
  it('forward from the entrance end goes down into the station', () => {
    expect(escalatorDirection('forward', true)).toBe('down');
    expect(escalatorDirection('forward', false)).toBe('up');
    expect(escalatorDirection('backward', true)).toBe('up');
    expect(escalatorDirection('backward', false)).toBe('down');
  });
  it('reversible and untagged directions', () => {
    expect(escalatorDirection('reversible', true)).toBe('both');
    expect(escalatorDirection('yes', true)).toBe('yes');
  });
});

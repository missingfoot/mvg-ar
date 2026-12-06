import { describe, expect, it } from 'vitest';
import { applyLog, combine, observation } from '../src/core/depthlog.ts';

describe('depth log', () => {
  it('converts steps to metres', () => {
    expect(observation('a', 'A', 'steps', 70).platformDepth).toBeCloseTo(11.2);
  });

  it('adds the platform-to-rail height and takes the median', () => {
    const log = [observation('a', 'A', 'steps', 60), observation('a', 'A', 'steps', 70), observation('a', 'A', 'steps', 200)];
    const d = combine(log).get('a')!;
    expect(d.depth_m).toBeCloseTo(11.2 + 1.1);
    expect(d.count).toBe(3);
    expect(d.confidence).toBe('sourced');
  });

  it('prefers altimeter readings over step counts', () => {
    const log = [observation('a', 'A', 'steps', 70), observation('a', 'A', 'altimeter', 12.4)];
    expect(combine(log).get('a')!.depth_m).toBeCloseTo(13.5);
  });

  it('ignores impossible values and overrides the estimate', () => {
    const log = [observation('a', 'A', 'altimeter', -3), observation('b', 'B', 'altimeter', 9)];
    const out = applyLog({ a: { name: 'A', depth_m: 12, source: 'AUTO', confidence: 'estimate' } }, log);
    expect(out.a.depth_m).toBe(12);
    expect(out.b.depth_m).toBeCloseTo(10.1);
  });
});

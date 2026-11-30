import { describe, expect, it } from 'vitest';
import { FEATURE_IDS, type Finding } from '@slophouse/core';
import { score } from '../src/index';

function finding(featureId: string, method: 'A' | 'B'): Finding {
  return {
    featureId,
    detectorId: `${featureId}-det`,
    title: featureId,
    category: 'visual',
    method,
    present: 1,
    specificity: 'ai-specific',
    evidence: { text: featureId },
    suppressible: true,
  };
}

describe('score', () => {
  it('counts present findings', () => {
    const r = score([finding('a', 'A'), finding('b', 'A'), finding('c', 'B')]);
    expect(r.total).toBe(3);
  });

  it('sorts findings in catalog order (unknown ids last)', () => {
    const [first, second] = FEATURE_IDS;
    const r = score([finding('zzz_unknown', 'A'), finding(second!, 'A'), finding(first!, 'A')]);
    expect(r.findings.map((f) => f.featureId)).toEqual([first, second, 'zzz_unknown']);
  });

  it('lets method-A win over method-B for the same feature (no double count)', () => {
    const r = score([finding('x', 'B'), finding('x', 'A')]);
    expect(r.total).toBe(1);
    expect(r.findings[0]!.method).toBe('A');
  });

  it('ignores absent findings', () => {
    const absent: Finding = { ...finding('a', 'A'), present: 0 };
    expect(score([absent]).total).toBe(0);
  });
});

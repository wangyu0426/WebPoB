import { beforeAll, describe, expect, it } from 'vitest';
import { sha256Buffer } from '../pins.js';
import { loadLocalDatasets } from '../smoke.js';
import { buildCorpus, heldOutCases, progression } from './cases.js';
import { evaluateCase, inventory, PROOF_METRIC, strictErrors, type CaseResult, type Evidence } from './compare.js';
import { DEFAULT_SEED, GAMES, legalityErrors, type CorpusCase, type State } from './model.js';
import { shrinkFailure } from './shrink.js';

beforeAll(loadLocalDatasets);

describe('diagnostic corpus', () => {
  it('is repeatable, bounded, and keeps held-out skills and XML separate', () => {
    const first = buildCorpus(DEFAULT_SEED, 'ci');
    expect(buildCorpus(DEFAULT_SEED, 'ci')).toEqual(first);
    expect(buildCorpus(DEFAULT_SEED + 1, 'ci')).not.toEqual(first);
    expect(first.length).toBeLessThanOrEqual(100);
    expect(new Set(first.map(({ id }) => id)).size).toBe(first.length);
    expect(first.filter(({ suite }) => suite === 'held-out')).toEqual(heldOutCases());
    expect(buildCorpus(0, 'extended').filter(({ suite }) => suite === 'held-out')).toEqual(heldOutCases());
    const generated = first.filter(({ suite }) => suite !== 'held-out');
    for (const heldOut of heldOutCases()) {
      expect(generated.some(({ state, xml }) => state.skill === heldOut.state.skill || xml === heldOut.xml)).toBe(false);
    }
  });

  it.each(GAMES)('generates six-factor pairwise coverage and explicit single-variable perturbations for %s', (game) => {
    const cases = buildCorpus(DEFAULT_SEED, 'ci').filter((sample) => sample.game === game);
    const pairs = cases.filter(({ id }) => id.includes('-pair-'));
    const axes = Object.keys(pairs[0]!.factors!);
    expect(axes).toHaveLength(6);
    for (const [index, axis] of axes.entries()) {
      for (const other of axes.slice(index + 1)) {
        expect(new Set(pairs.map(({ factors }) => `${factors![axis]}/${factors![other]}`)).size).toBe(4);
      }
    }
    const deltas = cases.filter(({ parentId }) => parentId);
    expect(deltas).toHaveLength(7);
    for (const { state, parentId } of deltas) {
      const control = cases.find(({ id }) => id === parentId)!.state;
      expect(Object.keys(state).filter((key) => state[key as keyof State] !== control[key as keyof State])).toHaveLength(1);
    }
    for (const { factors, focus } of cases.filter(({ id }) => id.includes('-triple-'))) {
      expect(Object.keys(factors!).filter((key) => factors![key])).toEqual(focus);
    }
  });

  it.each(GAMES)('generates every level and preserves valid progression transitions for %s', (game) => {
    const trace = progression(game, DEFAULT_SEED);
    expect(trace).toHaveLength(100);
    for (const [index, { state, previousId }] of trace.entries()) {
      expect(state.level).toBe(index + 1);
      expect(legalityErrors(state)).toEqual([]);
      if (!index) continue;
      const previous = trace[index - 1]!;
      expect(previousId).toBe(previous.id);
      expect(state.gemLevel).toBeGreaterThanOrEqual(previous.state.gemLevel);
      expect(state.supportLevel).toBeGreaterThanOrEqual(previous.state.supportLevel);
      expect(state.passiveCount).toBeGreaterThanOrEqual(previous.state.passiveCount);
    }
    const extended = buildCorpus(DEFAULT_SEED, 'extended').filter((sample) =>
      sample.game === game && sample.suite === 'progression');
    expect(extended).toEqual(trace);
    expect(legalityErrors({ ...trace[0]!.state, level: 1, ring: true, supportLevel: 1, passiveCount: 2 })).toEqual(
      expect.arrayContaining([expect.stringMatching(/Passive/), expect.stringMatching(/Ring/), expect.stringMatching(/Support/)]));
    expect(trace.some(({ state }) => state.ring && state.supportLevel > 0 && state.gemLevel > 1 && state.passiveCount > 0)).toBe(true);
  });
});

// Independent values transcribed from the pinned PoE 1 native run of the
// hand-authored Freezing Pulse fixture. The workflow tests freshly run PoB.
function heldOutEvidence(sample: CorpusCase): Evidence {
  return {
    id: sample.id, game: 'poe1', schemaVersion: 2,
    pobCommit: '5606cc64fa9f15694e69001a52b90aa968d01a86',
    inputDigest: sha256Buffer(sample.xml),
    provenance: { pobCommit: '5606cc64fa9f15694e69001a52b90aa968d01a86' },
    nativeErrors: [],
    context: { activeSkillName: 'Freezing Pulse', mainSocketGroup: 1, outputSource: 'player' },
    inputs: {
      level: 24, classId: 'Witch', treeVersion: '3_30', nodes: [54447, 57264], enemyLevel: 23, boss: 'None',
      active: { id: 'FreezingPulse', level: 3, quality: 10 },
      supports: [{ id: 'SupportAddedLightningDamage', level: 1, quality: 10 }],
      gear: { 'Body Armour': { base: 'Simple Robe', mods: [] } }, requirementErrors: [],
    },
    oracle: {
      Str: 14, Dex: 14, Int: 32, Life: 333, EnergyShield: 21, Mana: 210, ColdResist: -60,
      Speed: 1.538462, AverageDamage: 25.9375, TotalDPS: 39.903846,
    },
  };
}

describe('differential evidence and policy', () => {
  it('blocks scoring on a missing result, wrong resolved skill, missing applied support, or unmapped input', () => {
    const sample = heldOutCases()[0]!;
    const native = heldOutEvidence(sample);
    expect(evaluateCase(sample, native).status).toBe('evaluated');
    expect(evaluateCase(sample).status).toBe('native_error');
    for (const fields of [{ active: null }, { supports: [] }, { enemyLevel: 24 }, { gear: {} }]) {
      const inputs = { ...(native.inputs as object), ...fields };
      expect(evaluateCase(sample, { ...native, inputs })).toMatchObject({ status: 'invalid_inputs', checks: [] });
    }
    const tampered = { ...sample, xml: sample.xml.replace('level="3" quality', 'level="2" quality') };
    const badWeb = evaluateCase(tampered, { ...native, inputDigest: sha256Buffer(tampered.xml) });
    expect(badWeb.errors).toContain('WebPoB sourceGems differs from the required input');
    expect(badWeb.checks).toEqual([]);
    expect(evaluateCase(sample, { ...native, inputDigest: 'other' }).status).toBe('invalid_inputs');
  });

  it('rejects missing, invalid and mismatching values, and every incomplete or unexpected required case', () => {
    const sample = heldOutCases()[0]!;
    const native = heldOutEvidence(sample);
    const genuine = evaluateCase(sample, native);
    const passing: CaseResult = { ...genuine, checks: genuine.checks.map((check) => ({ ...check, status: 'pass' })) };
    expect(strictErrors([sample], [passing])).toEqual([]);
    for (const status of ['mismatch', 'missing', 'invalid'] as const) {
      const result = evaluateCase(sample, native, status);
      const fault = result.checks.find(({ metric }) => metric === PROOF_METRIC)!;
      expect(fault.status).toBe(status);
      expect(result.native?.oracle.Speed).toBe(1.538462);
      expect(inventory([result])['held-out/poe1/linked-support/Speed']?.[status]).toBe(1);
      const onlyFault = { ...passing, checks: passing.checks.map((check) => check.metric === PROOF_METRIC ? fault : check) };
      expect(strictErrors([sample], [onlyFault])).toEqual([sample.id + ' failed its required checks']);
    }
    expect(strictErrors([sample], [])).toContain(sample.id + ' has no result');
    expect(strictErrors([sample], [passing, passing])).toContain(sample.id + ' was evaluated more than once');
    expect(strictErrors([sample], [{ ...passing, checks: [] }])).not.toEqual([]);
    expect(strictErrors([sample], [{ ...passing, sample: { ...sample, xml: sample.xml + '\n' } }])).toContain(
      sample.id + ' is outside the required corpus');
  });

  it('shrinks deterministically with legal inputs and a preserved mechanic and failure direction', async () => {
    const sample = buildCorpus(DEFAULT_SEED, 'ci').find(({ id }) => id === 'poe1-generated-0-triple-support-passive-boss')!;
    const evaluate = async (candidate: CorpusCase): Promise<CaseResult> => {
      expect(legalityErrors(candidate.state)).toEqual([]);
      expect(candidate.state.supportLevel).toBeGreaterThan(0);
      expect(candidate.state.passiveCount).toBeGreaterThan(0);
      expect(candidate.state.boss).toBe('Pinnacle');
      const absDiff = candidate.state.supportLevel === 1 ? -10 : 10;
      return {
        sample: candidate, status: 'evaluated', errors: [],
        checks: [{
          metric: 'HitDPS', oracleKey: 'TotalDPS', tier: 'core', unit: 'dps', status: 'mismatch',
          oracle: 20, actual: 20 + absDiff, absDiff, relDiffPct: 50,
        }],
      };
    };
    const original = await evaluate(sample);
    const target = { mechanic: 'linked-support', metric: 'HitDPS' } as const;
    const first = await shrinkFailure(original, target, evaluate);
    expect(await shrinkFailure(original, target, evaluate)).toEqual(first);
    expect(first.minimal).toBe(true);
    expect(first.result.sample.state).toMatchObject({ level: 84, passiveCount: 1, supportLevel: 2, boss: 'Pinnacle' });
    expect((await shrinkFailure(original, target, evaluate, 0)).minimal).toBe(false);
    const unavailable = await shrinkFailure(original, target, async (candidate) => ({
      sample: candidate, status: 'native_error', errors: ['Native result unavailable'], checks: [],
    }));
    expect(unavailable).toMatchObject({ minimal: false, result: original });
  });
});

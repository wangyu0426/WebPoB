import { parseActualNumeric, parseOracleNumeric, type OracleMetricResult } from '@webpob/calc';
import type { CaseResult } from './compare.js';
import {
  GEMS, RECIPES, legalityErrors, mechanics, withState,
  type CorpusCase, type Mechanic, type State,
} from './model.js';

export interface ShrinkTarget {
  mechanic: Mechanic;
  metric: string;
}

function signature(check: OracleMetricResult | undefined) {
  if (!check) return null;
  if (check.status === 'mismatch') return 'mismatch:' + Math.sign(check.absDiff ?? 0);
  if (check.status === 'missing' || check.status === 'invalid') {
    return [check.status, parseOracleNumeric(check.rawOracle).kind, parseActualNumeric(check.rawActual).kind].join(':');
  }
  return null;
}

function candidates(state: State): State[] {
  const recipe = RECIPES[state.game];
  const minimumLevel = Math.max(
    GEMS[state.skill].milestones[state.gemLevel - 1]!,
    state.supportLevel ? recipe.support.milestones[state.supportLevel - 1]! : 1,
    state.quality ? 30 : 1,
    state.passiveCount + 1,
    state.ring ? recipe.ringLevel : 1,
    state.boss === 'Pinnacle' ? 84 : 1,
  );

  const lower = (value: number, ...options: number[]) => [...new Set(options)].filter((n) => n < value);
  return [
    ...(state.ring ? [{ ...state, ring: false }] : []),
    ...(state.robe && state.game === 'poe2' ? [{ ...state, robe: false }] : []),
    ...lower(state.supportLevel, 0, 1, state.supportLevel - 1).map((supportLevel) => ({ ...state, supportLevel })),
    ...lower(state.passiveCount, 0, 1, state.passiveCount - 1).map((passiveCount) => ({ ...state, passiveCount })),
    ...lower(state.quality, 0, 1, state.quality - 1).map((quality) => ({ ...state, quality })),
    ...lower(state.gemLevel, 1, 2, state.gemLevel - 1).map((gemLevel) => ({ ...state, gemLevel })),
    ...(state.boss !== 'None' ? [{ ...state, boss: 'None' as const }] : []),
    ...(state.boss === 'None' ? lower(state.enemyLevel, 1, 2).map((enemyLevel) => ({ ...state, enemyLevel })) : []),
    ...lower(state.level, minimumLevel, minimumLevel + 1, state.level - 1).map((level) => ({
      ...state, level, enemyLevel: Math.min(level, state.enemyLevel),
    })),
  ];
}

function retainsMechanics(original: State, candidate: State, required: Mechanic[], metric: string): boolean {
  const active = mechanics(candidate);
  return required.every((mechanic) => {
    if (!active.includes(mechanic)) return false;
    switch (mechanic) {
      case 'enemy-config':
        return original.boss === candidate.boss;
      case 'equipment':
        // A mandatory PoE 1 socket carrier does not stand in for a removed ring.
        return metric === 'EnergyShield' && original.robe ? candidate.robe :
          !original.ring || candidate.ring;
      case 'passive-allocation':
        // The only attribute passive in these recipes is the third Witch node.
        return metric !== 'Int' || original.game !== 'poe1' ||
          original.passiveCount < 3 || candidate.passiveCount >= 3;
      default:
        return true;
    }
  });
}

export async function shrinkFailure(
  original: CaseResult,
  target: ShrinkTarget,
  evaluate: (sample: CorpusCase) => Promise<CaseResult>,
  maxTrials = 24,
) {
  const check = (result: CaseResult) => result.checks.find(({ metric }) => metric === target.metric);
  const failure = signature(check(original));
  const required = [...new Set([target.mechanic, ...(original.sample.focus ?? [])])];
  if (!failure || !retainsMechanics(original.sample.state, original.sample.state, required, target.metric)) {
    throw new Error('Shrink requires a failed metric and a witnessed mechanic in the original case');
  }

  let current = original;
  let trials = 0;
  const seen = new Map<string, CaseResult>();
  while (true) {
    let smaller: CaseResult | undefined;
    let unscored = false;
    for (const state of candidates(current.sample.state)) {
      if (legalityErrors(state).length || !retainsMechanics(original.sample.state, state, required, target.metric)) continue;
      const sample = withState(original.sample, state);
      let result = seen.get(sample.xml);
      if (!result) {
        if (trials >= maxTrials) return { target, required, failure, trials, minimal: false, result: current };
        trials++;
        result = await evaluate(sample);
        seen.set(sample.xml, result);
      }
      if (result.status === 'evaluated' && signature(check(result)) === failure) {
        smaller = result;
        break;
      }
      if (result.status !== 'evaluated' || !check(result)) unscored = true;
    }
    if (!smaller) return { target, required, failure, trials, minimal: !unscored, result: current };
    current = smaller;
  }
}

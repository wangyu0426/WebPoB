import { isDeepStrictEqual } from 'node:util';
import {
  calculateBuild, evaluateMetric, ORACLE_METRIC_SPECS,
  type CalcSkillResolution, type OracleMetricResult, type OracleMetricStatus,
} from '@webpob/calc';
import { xmlToBuild } from '@webpob/codec';
import type { OracleGoldenSnapshot } from '../generate.js';
import { sha256Buffer } from '../pins.js';
import {
  allocation, equipment, GEMS, legalityErrors, mechanics, RECIPES,
  type CorpusCase, type Mechanic,
} from './model.js';

const METRICS = {
  'character-level': ['Life', 'Mana', 'Str', 'Dex', 'Int'],
  'active-spell': ['Speed', 'AverageDamage', 'HitDPS'],
  'gem-rank': ['AverageDamage', 'HitDPS'],
  'gem-quality': ['Speed', 'AverageDamage', 'HitDPS'],
  'linked-support': ['Speed', 'AverageDamage', 'HitDPS'],
  'passive-allocation': ['Int', 'EnergyShield', 'Mana', 'AverageDamage', 'HitDPS'],
  equipment: ['EnergyShield', 'ColdResist'],
  'enemy-config': ['AverageDamage', 'HitDPS'],
} satisfies Record<Mechanic, string[]>;

type Fault = 'mismatch' | 'missing' | 'invalid';
export const PROOF_METRIC = 'Speed';
export type Evidence = Omit<OracleGoldenSnapshot, 'generatedAt' | 'xml' | 'title'>;

export interface CaseResult {
  sample: CorpusCase;
  status: 'evaluated' | 'invalid_inputs' | 'native_error';
  errors: string[];
  native?: Evidence;
  webInputs?: Record<string, unknown>;
  checks: OracleMetricResult[];
}

export function targets(sample: CorpusCase): Mechanic[] {
  return [...new Set([...mechanics(sample.state), ...(sample.focus ?? [])])];
}

export function metricsFor(mechanic: Mechanic): readonly string[] {
  return METRICS[mechanic];
}

export function evaluateCase(sample: CorpusCase, native?: Evidence, fault?: Fault): CaseResult {
  const result: CaseResult = { sample, native, status: 'invalid_inputs', errors: legalityErrors(sample.state), checks: [] };
  if (result.errors.length) return result;
  if (!native || native.nativeErrors.length) {
    result.status = 'native_error';
    result.errors = native?.nativeErrors ?? ['Missing native result'];
    return result;
  }

  const state = sample.state;
  const recipe = RECIPES[state.game];
  const active = GEMS[state.skill];
  const socketQuality = state.game === 'poe1' ? 10 : 0;
  const sharedInputs = {
    level: state.level, classId: recipe.className, treeVersion: recipe.tree,
    nodes: allocation(state).sort((a, b) => a - b),
    enemyLevel: state.enemyLevel, boss: state.boss, gear: equipment(state),
  };
  const skills = (nativeIds: boolean) => ({
    active: { id: nativeIds ? active.effect : active.id, level: state.gemLevel, quality: state.quality + socketQuality },
    supports: state.supportLevel ? [{
      id: nativeIds ? recipe.support.effect : recipe.support.id,
      level: state.supportLevel, quality: socketQuality,
    }] : [],
  });

  function verify(label: string, expected: Record<string, unknown>, observed: unknown) {
    if (!observed || typeof observed !== 'object') {
      result.errors.push(label + ' evidence is missing');
      return;
    }
    for (const [key, value] of Object.entries(expected)) {
      if (!isDeepStrictEqual((observed as Record<string, unknown>)[key], value)) {
        result.errors.push(label + ' ' + key + ' differs from the required input');
      }
    }
  }

  verify('Native', { ...sharedInputs, ...skills(true), requirementErrors: [] }, native.inputs);
  verify('Native context', { activeSkillName: active.name, mainSocketGroup: 1, outputSource: 'player' }, native.context);
  verify('Native identity', { id: sample.id, game: state.game, inputDigest: sha256Buffer(sample.xml) }, native);

  const build = xmlToBuild(sample.xml);
  let resolved: CalcSkillResolution | undefined;
  const out = calculateBuild(build, (resolution) => { resolved = resolution; });
  const group = build.skills.find((candidate) => candidate.id === resolved?.groupId);
  const gear = Object.fromEntries(Object.entries(build.equipped).map(([slot, id]) => {
    const item = build.items[id!];
    return [slot, item && { base: item.baseName, mods: [...item.implicits, ...item.explicits].sort() }];
  }));

  const webInputs = {
    game: build.game, level: build.level, classId: build.classId, treeVersion: build.tree.treeVersion,
    nodes: [...build.tree.allocatedNodeIds].sort((a, b) => a - b),
    enemyLevel: build.config.enemyLevel, boss: build.config.enemyIsBoss, gear,
    groupIndex: group ? build.skills.indexOf(group) + 1 : null,
    sourceGems: group?.gems.map((gem) => [gem.gemId, gem.level, gem.quality, gem.enabled]),
    active: resolved?.active, supports: resolved?.supports,
  };
  result.webInputs = webInputs;
  verify('WebPoB', {
    ...sharedInputs, ...skills(false), game: state.game, groupIndex: 1,
    sourceGems: [
      [active.id, state.gemLevel, state.quality, true],
      ...(state.supportLevel ? [[recipe.support.id, state.supportLevel, 0, true]] : []),
    ],
  }, webInputs);
  if (result.errors.length) return result;

  result.status = 'evaluated';
  const required = new Set(targets(sample).flatMap(metricsFor));
  // Proof modifies a copy of one comparator input after validating the original
  // mapping. The saved native evidence always comes from the real execution.
  const oracle = fault === 'missing' || fault === 'invalid'
    ? { ...native.oracle, Speed: fault === 'missing' ? null : 'NaN' }
    : native.oracle;
  const snapshot = { ...native, oracle, title: sample.title, xml: sample.xml };
  const actual = fault === 'mismatch' && resolved?.supports.length
    ? { ...out, offence: { ...out.offence, speed: out.offence.speed + 100 } }
    : out;
  result.checks = ORACLE_METRIC_SPECS.filter(({ metric }) => required.has(metric))
    .map((spec) => evaluateMetric(spec, snapshot, build, actual));
  return result;
}

export function strictErrors(required: readonly CorpusCase[], results: readonly CaseResult[]): string[] {
  const errors: string[] = [];
  const byId = new Map(required.map((sample) => [sample.id, sample]));
  const seen = new Set<string>();
  if (!required.length || byId.size !== required.length) errors.push('Required corpus is empty or contains duplicate IDs');
  for (const result of results) {
    const { sample } = result;
    if (!isDeepStrictEqual(byId.get(sample.id), sample)) errors.push(sample.id + ' is outside the required corpus');
    if (seen.has(sample.id)) errors.push(sample.id + ' was evaluated more than once');
    seen.add(sample.id);
    const expectedMetrics = [...new Set(targets(sample).flatMap(metricsFor))].sort();
    const observedMetrics = result.checks.map(({ metric }) => metric).sort();
    if (result.status !== 'evaluated' || result.errors.length || !isDeepStrictEqual(expectedMetrics, observedMetrics) ||
      result.checks.some(({ status }) => status !== 'pass')) {
      errors.push(sample.id + ' failed its required checks');
    }
  }
  for (const id of byId.keys()) if (!seen.has(id)) errors.push(id + ' has no result');
  return errors;
}

export function inventory(results: readonly CaseResult[]) {
  const counts: Record<string, Partial<Record<OracleMetricStatus | 'invalid_inputs' | 'native_error', number>>> = {};
  for (const result of results) {
    for (const mechanic of targets(result.sample)) {
      const prefix = [result.sample.suite, result.sample.game, mechanic].join('/');
      const add = (metric: string, status: keyof typeof counts[string]) => {
        const row = counts[prefix + '/' + metric] ??= {};
        row[status] = (row[status] ?? 0) + 1;
      };
      if (result.status !== 'evaluated') add('inputs', result.status);
      for (const check of result.checks) {
        if (metricsFor(mechanic).includes(check.metric)) add(check.metric, check.status);
      }
    }
  }
  return counts;
}

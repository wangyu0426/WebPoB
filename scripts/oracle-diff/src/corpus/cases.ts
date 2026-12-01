import { readFileSync } from 'node:fs';
import type { GameId } from '@webpob/core';
import {
  allowedRank, GAMES, GEMS, generatedCase, RECIPES,
  type CorpusCase, type Mechanic, type State,
} from './model.js';

export type Profile = 'ci' | 'extended';

function heldOut(file: string, state: State): CorpusCase {
  const id = 'held-out-' + file;
  const xml = readFileSync(new URL('../../fixtures/held-out/' + file + '.xml', import.meta.url), 'utf8');
  return { id, title: id, game: state.game, suite: 'held-out', state, xml };
}

export function heldOutCases(): CorpusCase[] {
  return [
    heldOut('poe1-freezing-pulse', {
      game: 'poe1', skill: 'freezingPulse', level: 24, gemLevel: 3, quality: 0, supportLevel: 1,
      passiveCount: 1, robe: true, ring: false, enemyLevel: 23, boss: 'None',
    }),
    heldOut('poe2-fireball', {
      game: 'poe2', skill: 'fireball2', level: 31, gemLevel: 2, quality: 0, supportLevel: 1,
      passiveCount: 2, robe: false, ring: true, enemyLevel: 30, boss: 'None',
    }),
  ];
}

function seededValues(seed: number) {
  let value = seed >>> 0;
  return (size: number) => {
    value = (Math.imul(value, 1664525) + 1013904223) >>> 0;
    return Math.floor(value / 0x1_0000_0000 * size);
  };
}

export function progression(game: GameId, seed: number): CorpusCase[] {
  const recipe = RECIPES[game];
  const draw = seededValues(seed + (game === 'poe1' ? 1 : 2));
  const robeLevel = game === 'poe1' ? 1 : 3 + draw(2);
  const ringLevel = recipe.ringLevel + draw(2);
  const passiveLevels = [2, 5, 10, 18 + draw(4)];
  const idAt = (level: number) => `${game}-progression-${level}`;
  return Array.from({ length: 100 }, (_, index) => {
    const level = index + 1;
    return generatedCase(idAt(level), 'progression', {
      game, skill: recipe.skill, level, gemLevel: allowedRank(GEMS[recipe.skill], level),
      quality: level >= 45 ? 20 : 0,
      supportLevel: allowedRank(recipe.support, level),
      passiveCount: passiveLevels.filter((minimum) => minimum <= level).length,
      robe: level >= robeLevel, ring: level >= ringLevel,
      enemyLevel: Math.min(level, 84), boss: level >= 90 ? 'Pinnacle' : 'None',
    }, index > 0 ? { previousId: idAt(index) } : {});
  });
}

const AXES = ['gem-rank', 'gem-quality', 'linked-support', 'passive-allocation', 'equipment', 'enemy-config'] as const;

function generated(game: GameId, seed: number, batch: number): CorpusCase[] {
  const draw = seededValues(seed + 0x9e3779b9 * (1 + batch) + (game === 'poe1' ? 1 : 2));
  const recipe = RECIPES[game];
  const baseline: State = {
    game, skill: recipe.skill, level: 84 + draw(17), gemLevel: 1, quality: 0,
    supportLevel: 0, passiveCount: 0, robe: game === 'poe1', ring: false, enemyLevel: 84, boss: 'None',
  };
  const high: Partial<State>[] = [
    { gemLevel: GEMS[recipe.skill].milestones.length },
    { quality: 20 },
    { supportLevel: recipe.support.milestones.length },
    { passiveCount: 2 + draw(3) },
    { ring: true },
    { boss: 'Pinnacle' },
  ];
  const prefix = `${game}-generated-${batch}`;
  const build = (suffix: string, columns: boolean[], focus?: Mechanic[]) => {
    const state = { ...baseline };
    columns.forEach((enabled, index) => { if (enabled) Object.assign(state, high[index]); });
    return generatedCase(`${prefix}-${suffix}`, 'generated', state, {
      focus,
      factors: Object.fromEntries(AXES.map((axis, index) => [axis, columns[index] ?? false])),
      ...(suffix.startsWith('only-') ? { parentId: `${prefix}-control` } : {}),
    });
  };

  // Six distinct nonzero bit masks over three independent bits. Every pair of
  // columns takes all four values twice; the seed shifts the selected rows.
  const shift = draw(8);
  const pairwise = Array.from({ length: 8 }, (_, index) => {
    const bits = index ^ shift;
    const a = bits & 1;
    const b = bits >> 1 & 1;
    const c = bits >> 2 & 1;
    return build(`pair-${index}`, [a, b, c, a ^ b, a ^ c, b ^ c].map(Boolean));
  });
  return [
    build('control', []),
    ...AXES.map((axis, index) => build('only-' + axis, AXES.map((_, i) => i === index), [axis])),
    generatedCase(`${prefix}-only-character-level`, 'generated', {
      ...baseline, level: baseline.level === 100 ? 84 : 100,
    }, { focus: ['character-level'], parentId: `${prefix}-control` }),
    ...pairwise,
    build('triple-support-passive-boss', [false, false, true, true, false, true],
      ['linked-support', 'passive-allocation', 'enemy-config']),
    build('triple-rank-quality-gear', [true, true, false, false, true, false],
      ['gem-rank', 'gem-quality', 'equipment']),
  ];
}

function checkpoints(trace: CorpusCase[]): CorpusCase[] {
  const levels = new Set([1, 2, 29, 30, 45, 83, 84, 89, 90, 99, 100]);
  for (let i = 1; i < trace.length; i++) {
    const { level: _level, enemyLevel: _enemy, ...previous } = trace[i - 1]!.state;
    const { level, enemyLevel: _nextEnemy, ...current } = trace[i]!.state;
    if (Object.keys(current).some((key) => current[key as keyof typeof current] !== previous[key as keyof typeof previous])) {
      levels.add(level - 1);
      levels.add(level);
    }
  }
  return trace.filter((sample) => levels.has(sample.state.level));
}

export function buildCorpus(seed: number, profile: Profile): CorpusCase[] {
  return [
    ...GAMES.flatMap((game) => {
      const trace = progression(game, seed);
      const batches = profile === 'extended' ? 4 : 1;
      return [
        ...Array.from({ length: batches }, (_, index) => generated(game, seed, index)).flat(),
        ...(profile === 'extended' ? trace : checkpoints(trace)),
      ];
    }),
    ...heldOutCases(),
  ];
}

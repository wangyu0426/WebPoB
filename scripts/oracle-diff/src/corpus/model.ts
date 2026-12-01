import type { GameId, PassiveTreeData } from '@webpob/core';
import { getTreeForGame } from '@webpob/data';
import type { OracleBenchmarkCase } from '../benchmarks.js';

export const CORPUS_VERSION = 1;
export const DEFAULT_SEED = 505;
export const GAMES = ['poe1', 'poe2'] as const;

interface Gem {
  name: string;
  id: string;
  effect: string;
  metadata: string;
  variant?: string;
  // Conservative character-level milestones for the supported gem ranks.
  // Delaying upgrades leaves time for acquisition and experience requirements.
  milestones: readonly number[];
}

export const GEMS = {
  fireball: { name: 'Fireball', id: 'poe1_fireball', effect: 'Fireball', metadata: 'SkillGemFireball', milestones: [1, 3, 6, 10] },
  freezingPulse: { name: 'Freezing Pulse', id: 'poe1_freezingpulse', effect: 'FreezingPulse', metadata: 'SkillGemFreezingPulse', milestones: [1, 3, 6, 10] },
  spark: { name: 'Spark', id: 'poe2_spark', effect: 'SparkPlayer', metadata: 'SkillGemSpark', variant: 'Spark', milestones: [1, 4, 8] },
  fireball2: { name: 'Fireball', id: 'poe2_fireball', effect: 'FireballPlayer', metadata: 'SkillGemFireball', variant: 'Fireball', milestones: [16, 18, 20] },
} satisfies Record<string, Gem>;

export const RECIPES = {
  poe1: {
    className: 'Witch', classNumber: 3, tree: '3_30', target: '3_0', root: 'PathOfBuilding',
    skill: 'fireball', nodes: [57264, 57226, 21678, 59650], body: 'Simple Robe', ringLevel: 8,
    support: {
      name: 'Added Lightning Damage', id: 'poe1_supportaddedlightningdamage', effect: 'SupportAddedLightningDamage',
      metadata: 'SkillGemSupportAddedLightningDamage', milestones: [8, 13, 16],
    },
  },
  poe2: {
    className: 'Sorceress', classNumber: 7, tree: '0_5', target: '0_1', root: 'PathOfBuilding2',
    skill: 'spark', nodes: [4739, 44871, 30346, 29695], body: 'Tattered Robe', ringLevel: 12,
    support: {
      name: 'Rapid Casting I', id: 'poe2_rapidcastingsupport', effect: 'SupportRapidCastingPlayer',
      metadata: 'SkillGemRapidCastingSupport', milestones: [4],
    },
  },
} satisfies Record<GameId, {
  className: string; classNumber: number; tree: string; target: string; root: string;
  skill: keyof typeof GEMS; nodes: number[]; body: string; ringLevel: number; support: Gem;
}>;

export interface State {
  game: GameId;
  skill: keyof typeof GEMS;
  level: number;
  gemLevel: number;
  quality: number;
  supportLevel: number;
  passiveCount: number;
  robe: boolean;
  ring: boolean;
  enemyLevel: number;
  boss: 'None' | 'Pinnacle';
}

export type Mechanic = 'character-level' | 'active-spell' | 'gem-rank' | 'gem-quality' |
  'linked-support' | 'passive-allocation' | 'equipment' | 'enemy-config';

export interface CorpusCase extends OracleBenchmarkCase {
  suite: 'generated' | 'progression' | 'held-out';
  state: State;
  focus?: Mechanic[];
  previousId?: string;
  parentId?: string;
  factors?: Record<string, boolean>;
}

export function mechanics(state: State): Mechanic[] {
  return [
    'character-level',
    'active-spell',
    ...(state.gemLevel > 1 ? ['gem-rank' as const] : []),
    ...(state.quality > 0 ? ['gem-quality' as const] : []),
    ...(state.supportLevel > 0 ? ['linked-support' as const] : []),
    ...(state.passiveCount > 0 ? ['passive-allocation' as const] : []),
    ...(state.robe || state.ring ? ['equipment' as const] : []),
    ...(state.boss !== 'None' || state.enemyLevel > 1 ? ['enemy-config' as const] : []),
  ];
}

export function allocation(state: State): number[] {
  return [54447, ...RECIPES[state.game].nodes.slice(0, state.passiveCount)];
}

export function equipment(state: State): Record<string, { base: string; mods: string[] }> {
  const gear: Record<string, { base: string; mods: string[] }> = {};
  if (state.robe) gear['Body Armour'] = { base: RECIPES[state.game].body, mods: [] };
  if (state.ring) gear['Ring 1'] = { base: 'Sapphire Ring', mods: ['+24% to Cold Resistance'] };
  return gear;
}

export function allowedRank(gem: Gem, level: number): number {
  return gem.milestones.filter((minimum) => minimum <= level).length;
}

export function legalityErrors(state: State, tree: PassiveTreeData = getTreeForGame(state.game, RECIPES[state.game].tree)): string[] {
  const errors: string[] = [];
  const recipe = RECIPES[state.game];
  const active = GEMS[state.skill];
  const inRange = (value: number, min: number, max: number) => Number.isInteger(value) && value >= min && value <= max;
  if (!inRange(state.level, 1, 100)) errors.push('Character level is outside 1–100');
  if (!active ||
    !(state.game === 'poe1' ? ['fireball', 'freezingPulse'] : ['spark', 'fireball2']).includes(state.skill) ||
    !inRange(state.gemLevel, 1, allowedRank(active, state.level))) errors.push('Active gem is unavailable at this rank and level');
  if (!inRange(state.quality, 0, state.level >= 30 ? 20 : 0)) errors.push('Quality exceeds the recipe milestone');
  if (!inRange(state.supportLevel, 0, allowedRank(recipe.support, state.level))) errors.push('Support is unavailable at this rank and level');
  if (typeof state.ring !== 'boolean' || state.ring && state.level < recipe.ringLevel) errors.push('Ring is unavailable at this level');
  if (typeof state.robe !== 'boolean' || state.game === 'poe1' && !state.robe) errors.push('PoE 1 needs a robe to socket the skill');
  if (!inRange(state.passiveCount, 0, Math.min(state.level - 1, recipe.nodes.length))) errors.push('Passive points exceed budget');
  if (!inRange(state.enemyLevel, 1, Math.min(state.level, 84)) ||
    state.boss !== 'None' && (state.boss !== 'Pinnacle' || state.level < 84 || state.enemyLevel !== 84)) {
    errors.push('Enemy configuration is outside the recipe boundary');
  }

  const [start, ...nodes] = allocation(state);
  if (tree.version !== recipe.tree || tree.classStartNodeIds[recipe.className] !== start) {
    errors.push('Unexpected tree revision or class start');
  }
  const visited = new Set([start]);
  for (const id of nodes) {
    const node = tree.nodes[id];
    if (!node || !['small', 'notable'].includes(node.kind) || !node.adjacent.some((adj) => visited.has(adj))) {
      errors.push(`Passive ${id} is outside the connected recipe route`);
    }
    visited.add(id);
  }
  return errors;
}

function gemXml(gem: Gem, level: number, quality: number): string {
  const variant = gem.variant ? ` variantId="${gem.variant}"` : '';
  return `<Gem gemId="Metadata/Items/Gems/${gem.metadata}" skillId="${gem.effect}" nameSpec="${gem.name}"${variant} level="${level}" quality="${quality}" enabled="true"/>`;
}

export function renderXml(state: State): string {
  const recipe = RECIPES[state.game];
  const secondGame = state.game === 'poe2';
  const skill = GEMS[state.skill];
  const gear = Object.entries(equipment(state));
  const items = gear.map(([slot, item], index) => {
    const sockets = !secondGame && slot === 'Body Armour' ? '\nSockets: B-B' : '';
    return `<Item id="${index + 1}">\nRarity: NORMAL\n${item.base}${sockets}\nImplicits: ${item.mods.length}\n${item.mods.join('\n')}\n</Item>`;
  });
  const slots = gear.map(([slot], index) => `<Slot name="${slot}" itemId="${index + 1}"/>`);
  const gems = [gemXml(skill, state.gemLevel, state.quality)];
  if (state.supportLevel) gems.push(gemXml(recipe.support, state.supportLevel, 0));

  return `<${recipe.root}>
  <Build level="${state.level}" targetVersion="${recipe.target}" className="${recipe.className}" ascendClassName="None" mainSocketGroup="1"${secondGame ? '' : ' bandit="None"'}/>
  <Tree activeSpec="1"><Spec treeVersion="${recipe.tree}" classId="${recipe.classNumber}"${secondGame ? ' classInternalId="7"' : ''} ascendClassId="0" nodes="${allocation(state).join(',')}"/></Tree>
  <Skills activeSkillSet="1" defaultGemQuality="0"><SkillSet id="1">
    <Skill enabled="true" mainActiveSkill="1" mainActiveSkillCalcs="1" ${secondGame ? 'set1="true" set2="true"' : 'slot="Body Armour"'}>${gems.join('\n      ')}</Skill>
  </SkillSet></Skills>
  <Items activeItemSet="1">${items.join('\n    ')}<ItemSet id="1">${slots.join('')}</ItemSet></Items>
  <Config activeConfigSet="1"><ConfigSet id="1">
    <Input name="enemyLevel" number="${state.enemyLevel}"/>
    <Input name="enemyIsBoss" string="${state.boss}"/>
  </ConfigSet></Config>
</${recipe.root}>\n`;
}

export function withState(sample: CorpusCase, state: State): CorpusCase {
  const { factors: _matrix, parentId: _control, previousId: _previous, ...identity } = sample;
  return { ...identity, state, xml: renderXml(state) };
}

export function generatedCase(id: string, suite: 'generated' | 'progression', state: State,
  metadata: Pick<CorpusCase, 'focus' | 'factors' | 'previousId' | 'parentId'> = {}): CorpusCase {
  return { id, title: id, game: state.game, suite, state, xml: renderXml(state), ...metadata };
}

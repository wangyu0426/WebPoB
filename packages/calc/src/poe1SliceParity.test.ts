import fs from 'node:fs';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  hydrateCompactTree,
  registerBaseItems,
  registerClusterNotables,
  registerGemsData,
  registerTreeData,
  type CompactBaseItemsPayload,
  type CompactClusterNotablesPayload,
  type CompactGemsPayload,
  type CompactTreePayload,
} from '@webpob/data';
import { buildToPobXml, xmlToBuild } from '@webpob/codec';
import { calculateBuild } from './index.js';

/**
 * Regression tests for the first qualified PoE 1 runtime slice (Witch, Fireball / Freezing Pulse
 * with Added Lightning Damage, Simple Robe, recipe passives, enemy level and boss tier).
 * Expected values were measured once with the pinned native PoE 1 calculator
 * (see docs/ORACLE_CORPUS.md) on the minimal XML built below; they are not derived from WebPoB.
 */
const GEM = {
  fireball: ['SkillGemFireball', 'Fireball', 'Fireball'],
  freezingPulse: ['SkillGemFreezingPulse', 'FreezingPulse', 'Freezing Pulse'],
  support: ['SkillGemSupportAddedLightningDamage', 'SupportAddedLightningDamage', 'Added Lightning Damage'],
} as const;

function xml(opts: {
  level: number;
  skill: keyof typeof GEM;
  gemLevel: number;
  supportLevel?: number;
  nodes?: number[];
  boss: 'None' | 'Pinnacle';
}): string {
  const gem = (key: keyof typeof GEM, level: number) =>
    `<Gem gemId="Metadata/Items/Gems/${GEM[key][0]}" skillId="${GEM[key][1]}" nameSpec="${GEM[key][2]}" level="${level}" quality="0" enabled="true"/>`;
  return `<PathOfBuilding>
  <Build level="${opts.level}" targetVersion="3_0" className="Witch" ascendClassName="None" mainSocketGroup="1" bandit="None"/>
  <Tree activeSpec="1"><Spec treeVersion="3_30" classId="3" ascendClassId="0" nodes="${[54447, ...(opts.nodes ?? [])].join(',')}"/></Tree>
  <Skills activeSkillSet="1" defaultGemQuality="0"><SkillSet id="1">
    <Skill enabled="true" mainActiveSkill="1" mainActiveSkillCalcs="1" slot="Body Armour">${gem(opts.skill, opts.gemLevel)}${
      opts.supportLevel ? gem('support', opts.supportLevel) : ''
    }</Skill>
  </SkillSet></Skills>
  <Items activeItemSet="1"><Item id="1">
Rarity: NORMAL
Simple Robe
Sockets: B-B
Implicits: 0

</Item><ItemSet id="1"><Slot name="Body Armour" itemId="1"/></ItemSet></Items>
  <Config activeConfigSet="1"><ConfigSet id="1">
    <Input name="enemyLevel" number="84"/>
    <Input name="enemyIsBoss" string="${opts.boss}"/>
  </ConfigSet></Config>
</PathOfBuilding>`;
}

function offence(options: Parameters<typeof xml>[0]) {
  const { offence: o } = calculateBuild(xmlToBuild(xml(options)));
  return { averageDamage: (o.averageHit * o.hitChance) / 100, hitDps: o.hitDps, speed: o.speed };
}

// [label, options, native AverageDamage, native TotalDPS]
const NATIVE_CASES: Array<[string, Parameters<typeof xml>[0], number, number]> = [
  ['Fireball rank 1, no boss', { level: 91, skill: 'fireball', gemLevel: 1, boss: 'None' }, 11.7875, 15.716667],
  ['Fireball rank 2 (non-sampled level) with one passive', { level: 3, skill: 'fireball', gemLevel: 2, nodes: [57264], boss: 'None' }, 15.8875, 21.183333],
  ['Fireball rank 3 (non-sampled level) with two passives', { level: 6, skill: 'fireball', gemLevel: 3, nodes: [57264, 57226], boss: 'None' }, 19.475, 25.966667],
  ['Fireball rank 4 (non-sampled level)', { level: 91, skill: 'fireball', gemLevel: 4, boss: 'None' }, 24.0875, 32.116667],
  ['Fireball rank 1 vs Pinnacle (50% resist)', { level: 91, skill: 'fireball', gemLevel: 1, boss: 'Pinnacle' }, 5.89375, 7.858333],
  [
    'Fireball rank 1 with Added Lightning Damage rank 3',
    { level: 91, skill: 'fireball', gemLevel: 1, supportLevel: 3, boss: 'None' },
    34.3375,
    45.783333,
  ],
  [
    'Fireball rank 1 with four passives vs Pinnacle',
    { level: 91, skill: 'fireball', gemLevel: 1, nodes: [57264, 57226, 21678, 59650], boss: 'Pinnacle' },
    6.6625,
    8.883333,
  ],
  ['Freezing Pulse rank 1 (distance ramp)', { level: 24, skill: 'freezingPulse', gemLevel: 1, boss: 'None' }, 8.3, 12.769231],
  ['Freezing Pulse rank 2', { level: 24, skill: 'freezingPulse', gemLevel: 2, boss: 'None' }, 10.375, 15.961538],
  ['Freezing Pulse rank 3', { level: 24, skill: 'freezingPulse', gemLevel: 3, boss: 'None' }, 12.96875, 19.951923],
  ['Freezing Pulse rank 4', { level: 24, skill: 'freezingPulse', gemLevel: 4, boss: 'None' }, 19.19375, 29.528846],
  [
    'Freezing Pulse rank 3 with support and passive',
    { level: 24, skill: 'freezingPulse', gemLevel: 3, supportLevel: 1, nodes: [57264], boss: 'None' },
    25.9375,
    39.903846,
  ],
];

describe('PoE 1 qualified slice: native-measured regressions', () => {
  beforeAll(() => {
    const dataDir = path.join(process.cwd(), 'apps/web/public/data');
    const read = <T,>(file: string) => JSON.parse(fs.readFileSync(path.join(dataDir, file), 'utf-8')) as T;
    registerTreeData(hydrateCompactTree(read<CompactTreePayload>('poe1-tree-3_30.json')));
    registerGemsData('poe1', read<CompactGemsPayload>('poe1-gems.json'));
    registerBaseItems(read<CompactBaseItemsPayload>('poe1-bases.json'));
    registerClusterNotables(read<CompactClusterNotablesPayload>('poe1-clusters.json'));
  });

  it.each(NATIVE_CASES)('%s matches native within the AverageDamage / HitDPS tolerance', (_label, options, avg, dps) => {
    const out = offence(options);
    const within = (actual: number, expected: number) => Math.abs(actual - expected) / expected <= 0.005;
    expect(within(out.averageDamage, avg), `AverageDamage ${out.averageDamage} vs ${avg}`).toBe(true);
    expect(within(out.hitDps, dps), `HitDPS ${out.hitDps} vs ${dps}`).toBe(true);
  });

  it('keeps zero-state controls neutral and monotone across ranks and supports', () => {
    const base = offence({ level: 91, skill: 'fireball', gemLevel: 1, boss: 'None' });
    const noSupport = offence({ level: 91, skill: 'fireball', gemLevel: 1, supportLevel: 0, boss: 'None' });
    expect(noSupport).toEqual(base);
    const ranks = [1, 2, 3, 4].map((gemLevel) => offence({ level: 91, skill: 'fireball', gemLevel, boss: 'None' }).averageDamage);
    expect([...ranks].sort((a, b) => a - b)).toEqual(ranks);
    const supports = [1, 2, 3].map(
      (supportLevel) => offence({ level: 91, skill: 'fireball', gemLevel: 1, supportLevel, boss: 'None' }).averageDamage,
    );
    expect(supports[0]).toBeGreaterThan(base.averageDamage);
    expect([...supports].sort((a, b) => a - b)).toEqual(supports);
  });

  it('applies the boss tier resistances once and never to a normal enemy (negative control)', () => {
    const normal = offence({ level: 91, skill: 'fireball', gemLevel: 1, boss: 'None' }).averageDamage;
    const pinnacle = offence({ level: 91, skill: 'fireball', gemLevel: 1, boss: 'Pinnacle' }).averageDamage;
    expect(pinnacle / normal).toBeCloseTo(0.5, 2);
  });

  it('keeps calculated damage unchanged across a share-code round trip with explicit resistances', () => {
    const base = xml({ level: 91, skill: 'fireball', gemLevel: 1, supportLevel: 2, boss: 'Pinnacle' }).replace(
      '</ConfigSet>',
      '<Input name="enemyFireResist" number="-20"/></ConfigSet>',
    );
    const first = xmlToBuild(base);
    const second = xmlToBuild(buildToPobXml(first));
    expect(second.config.enemyFireResist).toBe(-20);
    expect(calculateBuild(second).offence.hitDps).toBeCloseTo(calculateBuild(first).offence.hitDps, 6);
    // -20% fire resistance must actually raise damage versus the Pinnacle default of 50%.
    const defaulted = xmlToBuild(base.replace('<Input name="enemyFireResist" number="-20"/>', ''));
    expect(calculateBuild(first).offence.hitDps).toBeGreaterThan(calculateBuild(defaulted).offence.hitDps);
  });
});

import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  evaluateCoverageAdmission,
  isCoverageClaimQualified,
  validateMechanicCoverageManifest,
  type MechanicCoverageEntry,
  type MechanicCoverageManifest,
  type CoverageAdmissionContext,
} from './mechanicCoverage.js';

const rootDir = process.cwd();
const manifestPath = path.join(rootDir, 'fixtures/mechanics/coverage.v1.json');
const schemaPath = path.join(rootDir, 'schemas/mechanic-coverage-v1.schema.json');
const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as MechanicCoverageManifest;
const pins = JSON.parse(fs.readFileSync(path.join(rootDir, 'scripts/oracle-diff/oracle-pins.json'), 'utf8'));
interface JsonSchemaNode {
  type?: string;
  minimum?: number;
  maximum?: number;
  minItems?: number;
  maxItems?: number;
  prefixItems?: JsonSchemaNode[];
  items?: JsonSchemaNode | false;
  properties?: Record<string, JsonSchemaNode>;
}
const schema = JSON.parse(fs.readFileSync(schemaPath, 'utf8')) as {
  $schema?: string;
  $defs?: Record<string, JsonSchemaNode>;
};
const benchmarkSource = fs.readFileSync(
  path.join(rootDir, 'scripts/oracle-diff/src/benchmarks.ts'),
  'utf8',
);
const benchmarkIds = new Set(
  [...benchmarkSource.matchAll(/id:\s*'([^']+)'/g)].map((match) => match[1]!),
);
// Native differential corpus cases (seed 505, ci profile) are fixtures too; their IDs are deterministic.
const corpusGeneratedIds = [
  'control',
  ...['gem-rank', 'gem-quality', 'linked-support', 'passive-allocation', 'equipment', 'enemy-config', 'character-level'].map(
    (axis) => 'only-' + axis,
  ),
  ...Array.from({ length: 8 }, (_, index) => 'pair-' + index),
  'triple-support-passive-boss',
  'triple-rank-quality-gear',
];
const corpusProgressionLevels = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 12, 13, 15, 16, 17, 18, 29, 30, 44, 45, 83, 84, 89, 90, 99, 100];
const corpusPoe1Ids = [
  ...corpusGeneratedIds.map((id) => 'poe1-generated-0-' + id),
  ...corpusProgressionLevels.map((level) => 'poe1-progression-' + level),
  'held-out-poe1-freezing-pulse',
];
const fixtureIdInventory = [...benchmarkIds, ...corpusPoe1Ids];

function schemaAcceptsLevelTuple(tupleSchema: JsonSchemaNode | undefined, tuple: unknown): boolean {
  if (!tupleSchema || !Array.isArray(tuple) || !Array.isArray(tupleSchema.prefixItems)) return false;
  if (tuple.length < (tupleSchema.minItems ?? 0)) return false;
  if (tupleSchema.maxItems !== undefined && tuple.length > tupleSchema.maxItems) return false;
  if (tupleSchema.items === false && tuple.length > tupleSchema.prefixItems.length) return false;

  return tuple.every((value, index) => {
    const itemSchema = tupleSchema.prefixItems?.[index];
    if (!itemSchema || !Number.isInteger(value)) return false;
    return (
      (itemSchema.minimum === undefined || (value as number) >= itemSchema.minimum) &&
      (itemSchema.maximum === undefined || (value as number) <= itemSchema.maximum)
    );
  });
}

function findMechanic(mechanicId: string): MechanicCoverageEntry {
  const entry = manifest.mechanics.find((candidate) => candidate.mechanicId === mechanicId);
  if (!entry) throw new Error('Missing coverage mechanic: ' + mechanicId);
  return entry;
}

function contextFor(entry: MechanicCoverageEntry): CoverageAdmissionContext {
  return {
    game: entry.game,
    dataRevisionId: entry.dataRevisionId,
    oracleRevisionId: entry.oracleRevisionId,
    characterLevel: entry.inputBoundary.demonstratedLevelRanges[0]?.[0] ?? 90,
    skillGemIds: entry.inputBoundary.skillGemIds,
    supportGemIds: entry.inputBoundary.supportGemIds,
    conditionsVerified: true,
  };
}

describe('versioned mechanic coverage contract', () => {
  it('only demonstrates levels that have a checked-in PoE 1 slice fixture', () => {
    const row = findMechanic('poe1.active-skill.fireball-freezing-pulse-added-lightning-progression');
    const evidenced = new Set([...corpusProgressionLevels, 24, 91, 100]);
    for (const [low, high] of row.inputBoundary.demonstratedLevelRanges) {
      for (let level = low; level <= high; level++) expect(evidenced.has(level), 'level ' + level).toBe(true);
    }
    expect(row.inputBoundary.demonstratedLevelRanges.some(([low, high]) => low <= 50 && 50 <= high)).toBe(false);
  });

  it('defines a versioned schema and validates the checked-in manifest', () => {
    expect(schema.$schema).toBe('https://json-schema.org/draft/2020-12/schema');
    expect(schema.$defs).toHaveProperty('mechanic');
    expect(schema.$defs).toHaveProperty('metric');
    const gameDataRevisionSchema = schema.$defs?.gameDataRevision as { required?: string[] };
    expect(gameDataRevisionSchema.required).toEqual(
      expect.arrayContaining(['treeFileSha256', 'gemsFileSha256', 'basesFileSha256']),
    );
    expect(validateMechanicCoverageManifest(manifest, fixtureIdInventory)).toEqual([]);
  });

  it('bounds both endpoints in legal and demonstrated level-range schema tuples', () => {
    const mechanicSchema = schema.$defs?.mechanic;
    const inputBoundary = mechanicSchema?.properties?.inputBoundary;
    const properties = inputBoundary?.properties;
    const legalRangeSchema = properties?.legalLevelRange;
    const demonstratedRangesSchema = properties?.demonstratedLevelRanges;
    const demonstratedRangeSchema =
      demonstratedRangesSchema && typeof demonstratedRangesSchema.items === 'object'
        ? demonstratedRangesSchema.items
        : undefined;

    for (const tupleSchema of [legalRangeSchema, demonstratedRangeSchema]) {
      expect(tupleSchema?.prefixItems).toHaveLength(2);
      expect(tupleSchema?.prefixItems?.[0]).toMatchObject({ type: 'integer', minimum: 1, maximum: 100 });
      expect(tupleSchema?.prefixItems?.[1]).toMatchObject({ type: 'integer', minimum: 1, maximum: 100 });
      expect(schemaAcceptsLevelTuple(tupleSchema, [1, 100])).toBe(true);
      expect(schemaAcceptsLevelTuple(tupleSchema, [1, 0])).toBe(false);
      expect(schemaAcceptsLevelTuple(tupleSchema, [101, 100])).toBe(false);
    }

    const reversedRangeManifest = structuredClone(manifest) as MechanicCoverageManifest;
    reversedRangeManifest.mechanics[0]!.inputBoundary.legalLevelRange = [100, 1];
    reversedRangeManifest.mechanics[0]!.inputBoundary.demonstratedLevelRanges = [[100, 1]];
    const runtimeErrors = validateMechanicCoverageManifest(reversedRangeManifest, fixtureIdInventory);
    expect(runtimeErrors.some((error) => error.includes('legalLevelRange must be an ordered pair'))).toBe(true);
    expect(runtimeErrors.some((error) => error.includes('demonstratedLevelRanges[0] must be a valid level pair'))).toBe(
      true,
    );
  });

  it('binds game, data, Oracle, runtime, and fixture references to checked-in pins', () => {
    expect(manifest.revisions.dataManifestSha256).toBe(
      pins.dataFiles['apps/web/public/data/manifest.json'],
    );
    expect(manifest.revisions.oracle.poe1.commit).toBe(pins.upstream.poe1.commit);
    expect(manifest.revisions.oracle.poe2.commit).toBe(pins.upstream.poe2.commit);
    expect(manifest.revisions.runtime.luajitRevision).toBe(pins.runtime.luajit.revision);
    expect(manifest.revisions.runtime.luajitVersion).toBe(pins.runtime.luajit.version);
    expect(manifest.revisions.runtime.utf8Version).toBe(pins.runtime.luajit.utf8Module.version);

    expect(manifest.revisions.games.poe1.treeFileSha256).toBe(
      pins.dataFiles['apps/web/public/data/poe1-tree-3_30.json'],
    );
    expect(manifest.revisions.games.poe1.gemsFileSha256).toBe(
      pins.dataFiles['apps/web/public/data/poe1-gems.json'],
    );
    expect(manifest.revisions.games.poe1.basesFileSha256).toBe(
      pins.dataFiles['apps/web/public/data/poe1-bases.json'],
    );
    expect(manifest.revisions.games.poe1.clustersFileSha256).toBe(
      pins.dataFiles['apps/web/public/data/poe1-clusters.json'],
    );
    expect(manifest.revisions.games.poe2.treeFileSha256).toBe(
      pins.dataFiles['apps/web/public/data/poe2-tree-0_5.json'],
    );
    expect(manifest.revisions.games.poe2.gemsFileSha256).toBe(
      pins.dataFiles['apps/web/public/data/poe2-gems.json'],
    );
    expect(manifest.revisions.games.poe2.basesFileSha256).toBe(
      pins.dataFiles['apps/web/public/data/poe2-bases.json'],
    );

    for (const [relativePath, expectedSha256] of Object.entries(pins.dataFiles) as Array<[string, string]>) {
      const actualSha256 = createHash('sha256').update(fs.readFileSync(path.join(rootDir, relativePath))).digest('hex');
      expect(actualSha256, relativePath).toBe(expectedSha256);
    }

    const allEvidenceIds = manifest.mechanics.flatMap((entry) => entry.evidenceFixtureIds);
    expect(allEvidenceIds.length).toBeGreaterThan(0);
    for (const fixtureId of allEvidenceIds) {
      expect(fixtureIdInventory.includes(fixtureId), fixtureId).toBe(true);
    }
    expect(manifest.mechanics.map((entry) => entry.mechanicId).length).toBe(
      new Set(manifest.mechanics.map((entry) => entry.mechanicId)).size,
    );
  });

  it('rejects missing or malformed per-game artifact hashes', () => {
    const missingTreeHash = structuredClone(manifest) as unknown as {
      revisions: { games: Record<string, Record<string, unknown>> };
      mechanics: unknown[];
    };
    delete missingTreeHash.revisions.games.poe1!.treeFileSha256;
    expect(
      validateMechanicCoverageManifest(missingTreeHash, fixtureIdInventory).some((error) =>
        error.includes('treeFileSha256'),
      ),
    ).toBe(true);

    const malformedGemHash = structuredClone(manifest) as unknown as {
      revisions: { games: Record<string, Record<string, unknown>> };
      mechanics: unknown[];
    };
    malformedGemHash.revisions.games.poe2!.gemsFileSha256 = 'not-a-sha256';
    expect(
      validateMechanicCoverageManifest(malformedGemHash, fixtureIdInventory).some((error) =>
        error.includes('gemsFileSha256'),
      ),
    ).toBe(true);

    const malformedOptionalClusterHash = structuredClone(manifest) as unknown as {
      revisions: { games: Record<string, Record<string, unknown>> };
      mechanics: unknown[];
    };
    malformedOptionalClusterHash.revisions.games.poe1!.clustersFileSha256 = 'invalid';
    expect(
      validateMechanicCoverageManifest(malformedOptionalClusterHash, fixtureIdInventory).some((error) =>
        error.includes('clustersFileSha256'),
      ),
    ).toBe(true);
  });

  it('rejects evidence fixture references outside the supplied inventory', () => {
    const original = findMechanic('poe1.active-skill.cyclone-impale-brutality-core');
    const inventedFixtureId = 'poe1_cyclone_fixture_not_in_inventory';
    const entryWithInventedEvidence: MechanicCoverageEntry = {
      ...original,
      evidenceFixtureIds: [inventedFixtureId],
      qualifyingEvidenceFixtureIds: [inventedFixtureId],
    };
    const invalidManifest: MechanicCoverageManifest = {
      ...manifest,
      mechanics: manifest.mechanics.map((entry) =>
        entry.mechanicId === original.mechanicId ? entryWithInventedEvidence : entry,
      ),
    };

    const validationErrors = validateMechanicCoverageManifest(invalidManifest, fixtureIdInventory);
    expect(validationErrors.some((error) => error.includes('evidenceFixtureIds references unknown fixture ID'))).toBe(true);
    expect(
      validationErrors.some((error) => error.includes('qualifyingEvidenceFixtureIds references unknown fixture ID')),
    ).toBe(true);
    expect(isCoverageClaimQualified(entryWithInventedEvidence, fixtureIdInventory)).toBe(false);

    const admission = evaluateCoverageAdmission(
      [entryWithInventedEvidence],
      contextFor(entryWithInventedEvidence),
      fixtureIdInventory,
    );
    expect(admission.certifiable).toBe(false);
    expect(admission.diagnostics.some((diagnostic) => diagnostic.code === 'UNKNOWN_EVIDENCE_FIXTURE')).toBe(true);
  });

  it('fails closed when no valid fixture ID inventory is supplied', () => {
    expect(
      validateMechanicCoverageManifest(manifest, undefined as unknown as readonly string[]).some((error) =>
        error.includes('fixtureIdInventory'),
      ),
    ).toBe(true);

    const entry = findMechanic('poe1.active-skill.cyclone-impale-brutality-core');
    expect(isCoverageClaimQualified(entry, undefined as unknown as readonly string[])).toBe(false);
    const admission = evaluateCoverageAdmission(
      [entry],
      contextFor(entry),
      undefined as unknown as readonly string[],
    );
    expect(admission.certifiable).toBe(false);
    expect(admission.diagnostics.some((diagnostic) => diagnostic.code === 'FIXTURE_ID_INVENTORY_INVALID')).toBe(true);
  });

  it('admits only the exact qualified core claims and fails closed for other statuses', () => {
    const positivePoe1 = findMechanic('poe1.active-skill.cyclone-impale-brutality-core');
    const positivePoe2 = findMechanic('poe2.active-skill.spark-core-smoke');
    expect(isCoverageClaimQualified(positivePoe1, fixtureIdInventory)).toBe(true);
    expect(evaluateCoverageAdmission([positivePoe1], contextFor(positivePoe1), fixtureIdInventory).decision).toBe(
      'certifiable',
    );
    expect(isCoverageClaimQualified(positivePoe2, fixtureIdInventory)).toBe(true);
    expect(evaluateCoverageAdmission([positivePoe2], contextFor(positivePoe2), fixtureIdInventory).decision).toBe(
      'certifiable',
    );

    for (const status of ['mismatch', 'unsupported', 'untested'] as const) {
      const entry = manifest.mechanics.find((candidate) => candidate.status === status);
      expect(entry, 'example status ' + status).toBeDefined();
      expect(isCoverageClaimQualified(entry!, fixtureIdInventory)).toBe(false);
      expect(evaluateCoverageAdmission([entry!], contextFor(entry!), fixtureIdInventory).certifiable).toBe(false);
    }
  });

  it('does not qualify a row with an untested metric or without a qualifying fixture', () => {
    const base = findMechanic('poe1.active-skill.cyclone-impale-brutality-core');
    const untestedMetric: MechanicCoverageEntry = {
      ...base,
      metrics: base.metrics.map((metric, index) =>
        index === 0 ? { ...metric, status: 'untested' } : metric,
      ),
    };
    const missingEvidence: MechanicCoverageEntry = { ...base, qualifyingEvidenceFixtureIds: [] };

    expect(isCoverageClaimQualified(untestedMetric, fixtureIdInventory)).toBe(false);
    expect(
      evaluateCoverageAdmission([untestedMetric], contextFor(untestedMetric), fixtureIdInventory).decision,
    ).toBe('diagnostic_only');
    expect(isCoverageClaimQualified(missingEvidence, fixtureIdInventory)).toBe(false);
    expect(
      evaluateCoverageAdmission([missingEvidence], contextFor(missingEvidence), fixtureIdInventory).decision,
    ).toBe('diagnostic_only');
  });

  it('returns actionable diagnostics for unknown modifiers, unresolved identity, config, and interactions', () => {
    const unsupportedModifier = findMechanic('poe1.unknown-modifier-admission');
    const result = evaluateCoverageAdmission(
      [unsupportedModifier],
      contextFor(unsupportedModifier),
      fixtureIdInventory,
      [
        {
          code: 'UNKNOWN_MODIFIER',
          source: 'item.explicits[2]',
          action: 'Add a parser rule for this stat line or leave this build diagnostic-only.',
        },
        {
          code: 'UNRESOLVED_SKILL_IDENTITY',
          source: 'skills[0].gems[0]',
          action: 'Resolve the canonical game gem and skill identity before certifying support compatibility.',
        },
        {
          code: 'UNSUPPORTED_CONFIGURATION',
          source: 'config.enemyIsMoving',
          action: 'Map this option to a qualified configuration state or keep the result diagnostic-only.',
        },
        {
          code: 'UNQUALIFIED_INTERACTION',
          source: 'conversion+ailment',
          action: 'Add a pinned fixture for this interaction before certifying the combined result.',
        },
      ],
    );

    expect(result.decision).toBe('diagnostic_only');
    expect(result.certifiable).toBe(false);
    expect(result.diagnostics.map((diagnostic) => diagnostic.code)).toEqual([
      'COVERAGE_UNSUPPORTED',
      'UNKNOWN_MODIFIER',
      'UNRESOLVED_SKILL_IDENTITY',
      'UNSUPPORTED_CONFIGURATION',
      'UNQUALIFIED_INTERACTION',
    ]);
    expect(result.diagnostics.every((diagnostic) => diagnostic.action.length > 0)).toBe(true);
  });

  it('requires exact game, revision, level, gem identity, support identity, and condition boundaries', () => {
    const entry = findMechanic('poe1.active-skill.cyclone-impale-brutality-core');
    const validContext = contextFor(entry);
    const invalidContexts: CoverageAdmissionContext[] = [
      { ...validContext, game: 'poe2' },
      { ...validContext, dataRevisionId: 'other-data' },
      { ...validContext, oracleRevisionId: 'other-oracle' },
      { ...validContext, characterLevel: 91 },
      { ...validContext, skillGemIds: ['Metadata/Items/Gems/SkillGemFireball'] },
      { ...validContext, supportGemIds: [] },
      { ...validContext, conditionsVerified: false },
    ];

    for (const context of invalidContexts) {
      const result = evaluateCoverageAdmission([entry], context, fixtureIdInventory);
      expect(result.certifiable).toBe(false);
      expect(result.diagnostics.some((diagnostic) => diagnostic.code === 'INPUT_BOUNDARY_MISMATCH')).toBe(true);
    }
  });

  it('rejects duplicate IDs, absent qualifying evidence, and revision mismatches', () => {
    const duplicate = structuredClone(manifest) as MechanicCoverageManifest;
    duplicate.mechanics[1] = { ...duplicate.mechanics[1]!, mechanicId: duplicate.mechanics[0]!.mechanicId };
    duplicate.mechanics[0] = { ...duplicate.mechanics[0]!, qualifyingEvidenceFixtureIds: [] };
    duplicate.mechanics[2] = { ...duplicate.mechanics[2]!, dataRevisionId: 'unlocked-data' };
    const errors = validateMechanicCoverageManifest(duplicate, fixtureIdInventory);

    expect(errors.some((error) => error.includes('duplicated'))).toBe(true);
    expect(errors.some((error) => error.includes('without qualifying evidence'))).toBe(true);
    expect(errors.some((error) => error.includes('does not match'))).toBe(true);
  });
});

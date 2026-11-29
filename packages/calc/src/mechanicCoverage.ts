import type { GameId } from '@webpob/core';

export type MechanicCoverageStatus = 'qualified' | 'mismatch' | 'unsupported' | 'untested';
export type MechanicMetricApplicability = 'applicable' | 'conditional' | 'not_applicable' | 'unknown';
export type MechanicMetricSemantics =
  | 'per_landed_hit'
  | 'expected_per_attack'
  | 'damage_per_second'
  | 'static_state'
  | 'conditional_state';

export interface MechanicCoverageMetric {
  metricId: string;
  oracleKey: string | null;
  applicability: MechanicMetricApplicability;
  semantics: MechanicMetricSemantics;
  status: MechanicCoverageStatus;
  condition?: string;
  boundary: string;
}

export interface MechanicCoverageEntry {
  mechanicId: string;
  game: GameId;
  dataRevisionId: string;
  oracleRevisionId: string;
  status: MechanicCoverageStatus;
  summary: string;
  inputBoundary: {
    legalLevelRange: [number, number];
    demonstratedLevelRanges: Array<[number, number]>;
    skillGemIds: string[];
    supportGemIds: string[];
    conditions: string[];
  };
  metrics: MechanicCoverageMetric[];
  evidenceFixtureIds: string[];
  qualifyingEvidenceFixtureIds: string[];
  evidenceLinks: string[];
  knownInteractions: string[];
  exclusions: string[];
}

export interface MechanicCoverageManifest {
  schemaVersion: 1;
  coverageVersion: string;
  revisions: {
    dataManifestSha256: string;
    games: Record<
      GameId,
      {
        revisionId: string;
        treeVersion: string;
        treeFileSha256: string;
        gemsFileSha256: string;
        basesFileSha256: string;
        clustersFileSha256?: string;
      }
    >;
    oracle: Record<GameId, { revisionId: string; repository: string; commit: string }>;
    runtime: {
      luajitRevision: string;
      luajitVersion: string;
      utf8Module: string;
      utf8Version: string;
    };
  };
  mechanics: MechanicCoverageEntry[];
}

/** Complete caller-supplied list of fixture IDs known to the pinned evidence registry. */
export type MechanicCoverageFixtureIdInventory = readonly string[];

export type AdmissionSignalCode =
  | 'UNKNOWN_MODIFIER'
  | 'UNRESOLVED_SKILL_IDENTITY'
  | 'UNSUPPORTED_CONFIGURATION'
  | 'UNQUALIFIED_INTERACTION';

export interface AdmissionSignal {
  code: AdmissionSignalCode;
  source: string;
  action: string;
}

export interface CoverageAdmissionDiagnostic {
  code: string;
  source: string;
  message: string;
  action: string;
}

export interface CoverageAdmissionResult {
  decision: 'certifiable' | 'diagnostic_only';
  certifiable: boolean;
  diagnostics: CoverageAdmissionDiagnostic[];
}

export interface CoverageAdmissionContext {
  game: GameId;
  dataRevisionId: string;
  oracleRevisionId: string;
  characterLevel: number;
  skillGemIds: readonly string[];
  supportGemIds: readonly string[];
  conditionsVerified: boolean;
}

const COVERAGE_STATUSES = new Set<MechanicCoverageStatus>([
  'qualified',
  'mismatch',
  'unsupported',
  'untested',
]);
const METRIC_APPLICABILITY = new Set<MechanicMetricApplicability>([
  'applicable',
  'conditional',
  'not_applicable',
  'unknown',
]);
const METRIC_SEMANTICS = new Set<MechanicMetricSemantics>([
  'per_landed_hit',
  'expected_per_attack',
  'damage_per_second',
  'static_state',
  'conditional_state',
]);
const FULL_GIT_SHA = /^[0-9a-f]{40}$/;
const SHA256 = /^[0-9a-f]{64}$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(isString);
}

function isLevelRange(value: unknown): value is [number, number] {
  return (
    Array.isArray(value) &&
    value.length === 2 &&
    Number.isInteger(value[0]) &&
    Number.isInteger(value[1]) &&
    value[0] >= 1 &&
    value[1] <= 100 &&
    value[0] <= value[1]
  );
}

function hasUniqueValues(values: readonly string[]): boolean {
  return new Set(values).size === values.length;
}

function isFixtureIdInventory(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.every(isString) && hasUniqueValues(value);
}

function hasKnownFixtureReferences(
  entry: MechanicCoverageEntry,
  fixtureIdInventory: readonly string[],
): boolean {
  if (
    !isFixtureIdInventory(fixtureIdInventory) ||
    !isStringArray(entry.evidenceFixtureIds) ||
    !hasUniqueValues(entry.evidenceFixtureIds) ||
    !isStringArray(entry.qualifyingEvidenceFixtureIds) ||
    !hasUniqueValues(entry.qualifyingEvidenceFixtureIds)
  ) {
    return false;
  }
  const knownFixtureIds = new Set(fixtureIdInventory);
  return (
    entry.evidenceFixtureIds.every((fixtureId) => knownFixtureIds.has(fixtureId)) &&
    entry.qualifyingEvidenceFixtureIds.every((fixtureId) => knownFixtureIds.has(fixtureId))
  );
}

/**
 * Performs the runtime checks that accompany the version 1 JSON Schema.
 * It checks references between a mechanic and the pinned game revisions and
 * requires the complete fixture ID inventory used by the caller.
 */
export function validateMechanicCoverageManifest(
  value: unknown,
  fixtureIdInventory: MechanicCoverageFixtureIdInventory,
): string[] {
  const errors: string[] = [];
  if (!isRecord(value)) return ['manifest must be an object'];
  if (!isFixtureIdInventory(fixtureIdInventory)) {
    errors.push('fixtureIdInventory must be a unique string array of known fixture IDs');
  }
  const knownFixtureIds = isFixtureIdInventory(fixtureIdInventory)
    ? new Set(fixtureIdInventory)
    : undefined;

  if (value.schemaVersion !== 1) errors.push('schemaVersion must be 1');
  if (!isString(value.coverageVersion) || !/^[0-9]+\.[0-9]+\.[0-9]+$/.test(value.coverageVersion)) {
    errors.push('coverageVersion must use major.minor.patch format');
  }

  const revisions = value.revisions;
  if (!isRecord(revisions)) {
    errors.push('revisions must be an object');
  } else {
    if (!isString(revisions.dataManifestSha256) || !SHA256.test(revisions.dataManifestSha256)) {
      errors.push('revisions.dataManifestSha256 must be a SHA-256 digest');
    }
    const games = revisions.games;
    const oracle = revisions.oracle;
    for (const game of ['poe1', 'poe2'] as const) {
      const dataRevision = isRecord(games) ? games[game] : undefined;
      if (!isRecord(dataRevision) || !isString(dataRevision.revisionId) || !isString(dataRevision.treeVersion)) {
        errors.push('revisions.games.' + game + ' must declare a revisionId and treeVersion');
      }
      if (isRecord(dataRevision)) {
        for (const field of ['treeFileSha256', 'gemsFileSha256', 'basesFileSha256'] as const) {
          if (!isString(dataRevision[field]) || !SHA256.test(dataRevision[field])) {
            errors.push('revisions.games.' + game + '.' + field + ' must be a SHA-256 digest');
          }
        }
        if (
          Object.prototype.hasOwnProperty.call(dataRevision, 'clustersFileSha256') &&
          (!isString(dataRevision.clustersFileSha256) || !SHA256.test(dataRevision.clustersFileSha256))
        ) {
          errors.push('revisions.games.' + game + '.clustersFileSha256 must be a SHA-256 digest when present');
        }
      }
      const oracleRevision = isRecord(oracle) ? oracle[game] : undefined;
      if (
        !isRecord(oracleRevision) ||
        !isString(oracleRevision.revisionId) ||
        !isString(oracleRevision.repository) ||
        !/^https:\/\//.test(oracleRevision.repository) ||
        !isString(oracleRevision.commit) ||
        !FULL_GIT_SHA.test(oracleRevision.commit)
      ) {
        errors.push('revisions.oracle.' + game + ' must declare an HTTPS repository and full commit SHA');
      }
    }
    const runtime = revisions.runtime;
    if (
      !isRecord(runtime) ||
      !isString(runtime.luajitRevision) ||
      !FULL_GIT_SHA.test(runtime.luajitRevision) ||
      !isString(runtime.luajitVersion) ||
      !isString(runtime.utf8Module) ||
      !isString(runtime.utf8Version)
    ) {
      errors.push('revisions.runtime must declare pinned LuaJIT and UTF-8 module versions');
    }
  }

  if (!Array.isArray(value.mechanics) || value.mechanics.length === 0) {
    errors.push('mechanics must be a non-empty array');
    return errors;
  }

  const mechanics = value.mechanics;
  const ids = new Set<string>();
  for (const [index, candidate] of mechanics.entries()) {
    const prefix = 'mechanics[' + index + ']';
    if (!isRecord(candidate)) {
      errors.push(prefix + ' must be an object');
      continue;
    }

    if (!isString(candidate.mechanicId)) {
      errors.push(prefix + '.mechanicId must be a non-empty string');
    } else if (ids.has(candidate.mechanicId)) {
      errors.push(prefix + '.mechanicId is duplicated: ' + candidate.mechanicId);
    } else {
      ids.add(candidate.mechanicId);
    }

    if (candidate.game !== 'poe1' && candidate.game !== 'poe2') {
      errors.push(prefix + '.game must be poe1 or poe2');
    } else {
      const game = candidate.game;
      const gameData = isRecord(revisions) && isRecord(revisions.games) ? revisions.games[game] : undefined;
      const gameOracle = isRecord(revisions) && isRecord(revisions.oracle) ? revisions.oracle[game] : undefined;
      if (isRecord(gameData) && candidate.dataRevisionId !== gameData.revisionId) {
        errors.push(prefix + '.dataRevisionId does not match the pinned ' + game + ' data revision');
      }
      if (isRecord(gameOracle) && candidate.oracleRevisionId !== gameOracle.revisionId) {
        errors.push(prefix + '.oracleRevisionId does not match the pinned ' + game + ' Oracle revision');
      }
    }

    if (!COVERAGE_STATUSES.has(candidate.status as MechanicCoverageStatus)) {
      errors.push(prefix + '.status must be qualified, mismatch, unsupported, or untested');
    }
    if (!isString(candidate.summary)) errors.push(prefix + '.summary must be a non-empty string');

    const boundary = candidate.inputBoundary;
    if (!isRecord(boundary)) {
      errors.push(prefix + '.inputBoundary must be an object');
    } else {
      if (!isLevelRange(boundary.legalLevelRange)) {
        errors.push(prefix + '.inputBoundary.legalLevelRange must be an ordered pair within levels 1 through 100');
      }
      if (!Array.isArray(boundary.demonstratedLevelRanges)) {
        errors.push(prefix + '.inputBoundary.demonstratedLevelRanges must be an array');
      } else {
        for (const [rangeIndex, range] of boundary.demonstratedLevelRanges.entries()) {
          if (!isLevelRange(range)) {
            errors.push(prefix + '.inputBoundary.demonstratedLevelRanges[' + rangeIndex + '] must be a valid level pair');
          } else if (
            isLevelRange(boundary.legalLevelRange) &&
            (range[0] < boundary.legalLevelRange[0] || range[1] > boundary.legalLevelRange[1])
          ) {
            errors.push(prefix + '.inputBoundary.demonstratedLevelRanges[' + rangeIndex + '] exceeds the legal level range');
          }
        }
      }
      for (const field of ['skillGemIds', 'supportGemIds', 'conditions'] as const) {
        if (!isStringArray(boundary[field])) errors.push(prefix + '.inputBoundary.' + field + ' must be a string array');
      }
    }

    if (!Array.isArray(candidate.metrics) || candidate.metrics.length === 0) {
      errors.push(prefix + '.metrics must be a non-empty array');
    } else {
      const metricIds = new Set<string>();
      for (const [metricIndex, metric] of candidate.metrics.entries()) {
        const metricPrefix = prefix + '.metrics[' + metricIndex + ']';
        if (!isRecord(metric)) {
          errors.push(metricPrefix + ' must be an object');
          continue;
        }
        if (!isString(metric.metricId)) {
          errors.push(metricPrefix + '.metricId must be a non-empty string');
        } else if (metricIds.has(metric.metricId)) {
          errors.push(metricPrefix + '.metricId is duplicated: ' + metric.metricId);
        } else {
          metricIds.add(metric.metricId);
        }
        if (metric.oracleKey !== null && !isString(metric.oracleKey)) {
          errors.push(metricPrefix + '.oracleKey must be a string or null');
        }
        if (!METRIC_APPLICABILITY.has(metric.applicability as MechanicMetricApplicability)) {
          errors.push(metricPrefix + '.applicability is invalid');
        }
        if (!METRIC_SEMANTICS.has(metric.semantics as MechanicMetricSemantics)) {
          errors.push(metricPrefix + '.semantics is invalid');
        }
        if (!COVERAGE_STATUSES.has(metric.status as MechanicCoverageStatus)) {
          errors.push(metricPrefix + '.status is invalid');
        }
        if (metric.applicability === 'conditional' && !isString(metric.condition)) {
          errors.push(metricPrefix + '.condition is required for conditional applicability');
        }
        if (!isString(metric.boundary)) errors.push(metricPrefix + '.boundary must be a non-empty string');
      }
    }

    const evidenceFixtureIds = candidate.evidenceFixtureIds;
    const qualifyingEvidenceFixtureIds = candidate.qualifyingEvidenceFixtureIds;
    if (!isStringArray(evidenceFixtureIds) || !hasUniqueValues(evidenceFixtureIds)) {
      errors.push(prefix + '.evidenceFixtureIds must be a unique string array');
    } else if (knownFixtureIds) {
      for (const fixtureId of evidenceFixtureIds) {
        if (!knownFixtureIds.has(fixtureId)) {
          errors.push(prefix + '.evidenceFixtureIds references unknown fixture ID: ' + fixtureId);
        }
      }
    }
    if (!isStringArray(qualifyingEvidenceFixtureIds) || !hasUniqueValues(qualifyingEvidenceFixtureIds)) {
      errors.push(prefix + '.qualifyingEvidenceFixtureIds must be a unique string array');
    } else if (
      isStringArray(evidenceFixtureIds) &&
      qualifyingEvidenceFixtureIds.some((fixtureId) => !evidenceFixtureIds.includes(fixtureId))
    ) {
      errors.push(prefix + '.qualifyingEvidenceFixtureIds must be included in evidenceFixtureIds');
    }
    if (isStringArray(qualifyingEvidenceFixtureIds) && knownFixtureIds) {
      for (const fixtureId of qualifyingEvidenceFixtureIds) {
        if (!knownFixtureIds.has(fixtureId)) {
          errors.push(prefix + '.qualifyingEvidenceFixtureIds references unknown fixture ID: ' + fixtureId);
        }
      }
    }
    if (
      candidate.status === 'qualified' &&
      (!isStringArray(qualifyingEvidenceFixtureIds) || qualifyingEvidenceFixtureIds.length === 0)
    ) {
      errors.push(prefix + ' cannot be qualified without qualifying evidence fixtures');
    }
    if (
      candidate.status === 'qualified' &&
      Array.isArray(candidate.metrics) &&
      candidate.metrics.some(
        (metric) =>
          isRecord(metric) &&
          metric.applicability !== 'not_applicable' &&
          metric.status !== 'qualified',
      )
    ) {
      errors.push(prefix + ' cannot be qualified while an applicable metric is not qualified');
    }
    if (
      candidate.status === 'mismatch' &&
      (!isStringArray(evidenceFixtureIds) || evidenceFixtureIds.length === 0)
    ) {
      errors.push(prefix + ' cannot report mismatch without evidence fixtures');
    }
    if (
      candidate.status === 'mismatch' &&
      Array.isArray(candidate.metrics) &&
      !candidate.metrics.some((metric) => isRecord(metric) && metric.status === 'mismatch')
    ) {
      errors.push(prefix + ' cannot report mismatch without a mismatched metric');
    }
    if (
      !Array.isArray(candidate.evidenceLinks) ||
      !candidate.evidenceLinks.every((link) => isString(link) && /^https:\/\//.test(link))
    ) {
      errors.push(prefix + '.evidenceLinks must contain HTTPS links');
    }
    if (
      candidate.status === 'qualified' &&
      (!Array.isArray(candidate.evidenceLinks) || candidate.evidenceLinks.length === 0)
    ) {
      errors.push(prefix + ' cannot be qualified without an evidence link');
    }
    for (const field of ['knownInteractions', 'exclusions'] as const) {
      if (!isStringArray(candidate[field])) errors.push(prefix + '.' + field + ' must be a string array');
    }
  }

  return errors;
}

/**
 * True only for one declared mechanic claim with pinned, qualifying fixture evidence
 * and qualified status for each applicable metric. This does not certify a whole build.
 */
export function isCoverageClaimQualified(
  entry: MechanicCoverageEntry,
  fixtureIdInventory: MechanicCoverageFixtureIdInventory,
): boolean {
  return (
    entry.status === 'qualified' &&
    entry.metrics.length > 0 &&
    hasKnownFixtureReferences(entry, fixtureIdInventory) &&
    entry.qualifyingEvidenceFixtureIds.length > 0 &&
    entry.qualifyingEvidenceFixtureIds.every((id) => entry.evidenceFixtureIds.includes(id)) &&
    entry.metrics.every(
      (metric) =>
        metric.applicability === 'not_applicable' ||
        (metric.applicability !== 'unknown' && metric.status === 'qualified'),
    )
  );
}

function sameStringValues(left: readonly string[], right: readonly string[]): boolean {
  if (left.length !== right.length) return false;
  const sortedLeft = [...left].sort();
  const sortedRight = [...right].sort();
  return sortedLeft.every((value, index) => value === sortedRight[index]);
}

function matchesAdmissionContext(
  entry: MechanicCoverageEntry,
  context: CoverageAdmissionContext,
): boolean {
  const level = context.characterLevel;
  const legalRange = entry.inputBoundary.legalLevelRange;
  const demonstrated = entry.inputBoundary.demonstratedLevelRanges.some(
    ([minimum, maximum]) => level >= minimum && level <= maximum,
  );
  return (
    context.game === entry.game &&
    context.dataRevisionId === entry.dataRevisionId &&
    context.oracleRevisionId === entry.oracleRevisionId &&
    Number.isInteger(level) &&
    level >= legalRange[0] &&
    level <= legalRange[1] &&
    demonstrated &&
    sameStringValues(entry.inputBoundary.skillGemIds, context.skillGemIds) &&
    sameStringValues(entry.inputBoundary.supportGemIds, context.supportGemIds) &&
    context.conditionsVerified
  );
}

const SIGNAL_MESSAGES: Record<AdmissionSignalCode, string> = {
  UNKNOWN_MODIFIER: 'A modifier was not recognized, so its effect cannot be included in a certified claim.',
  UNRESOLVED_SKILL_IDENTITY: 'An active or support gem identity could not be resolved.',
  UNSUPPORTED_CONFIGURATION: 'A configuration value or state is outside the demonstrated input boundary.',
  UNQUALIFIED_INTERACTION: 'An interaction between selected mechanics has no qualifying evidence.',
};

/**
 * Admission helper for downstream callers. It does not change calculateBuild;
 * callers supply the mechanics they need, the known fixture ID inventory, and
 * any unresolved-input signals.
 */
export function evaluateCoverageAdmission(
  entries: readonly MechanicCoverageEntry[],
  context: CoverageAdmissionContext,
  fixtureIdInventory: MechanicCoverageFixtureIdInventory,
  signals: readonly AdmissionSignal[] = [],
): CoverageAdmissionResult {
  const diagnostics: CoverageAdmissionDiagnostic[] = [];

  if (!isFixtureIdInventory(fixtureIdInventory)) {
    diagnostics.push({
      code: 'FIXTURE_ID_INVENTORY_INVALID',
      source: 'coverage',
      message: 'The known fixture ID inventory is missing, malformed, or contains duplicate IDs.',
      action: 'Provide the complete, unique fixture ID inventory before evaluating certified coverage.',
    });
  }

  if (entries.length === 0) {
    diagnostics.push({
      code: 'NO_MECHANIC_COVERAGE',
      source: 'build',
      message: 'No mechanic coverage claims were resolved for this output.',
      action: 'Resolve the build mechanics and select the corresponding versioned coverage rows.',
    });
  }

  for (const entry of entries) {
    if (entry.status !== 'qualified') {
      diagnostics.push({
        code: 'COVERAGE_' + entry.status.toUpperCase(),
        source: entry.mechanicId,
        message: 'Mechanic coverage is ' + entry.status + '; it cannot support a certified claim.',
        action: 'Keep output diagnostic-only and review the linked evidence or add a qualifying fixture.',
      });
    }
    if (entry.status === 'qualified' && !hasKnownFixtureReferences(entry, fixtureIdInventory)) {
      diagnostics.push({
        code: 'UNKNOWN_EVIDENCE_FIXTURE',
        source: entry.mechanicId,
        message: 'One or more evidence fixture IDs do not resolve in the known fixture inventory.',
        action: 'Use fixture IDs from the pinned inventory or keep the output diagnostic-only.',
      });
    }
    if (
      entry.status === 'qualified' &&
      hasKnownFixtureReferences(entry, fixtureIdInventory) &&
      !isCoverageClaimQualified(entry, fixtureIdInventory)
    ) {
      diagnostics.push({
        code: 'METRIC_COVERAGE_INCOMPLETE',
        source: entry.mechanicId,
        message: 'One or more applicable metric claims lack qualified evidence.',
        action: 'Keep output diagnostic-only and qualify every applicable metric in this claim.',
      });
    }
    if (entry.status === 'qualified' && !matchesAdmissionContext(entry, context)) {
      diagnostics.push({
        code: 'INPUT_BOUNDARY_MISMATCH',
        source: entry.mechanicId,
        message: 'The game, pinned revisions, level, active/support identities, or conditions do not match this evidence boundary.',
        action: 'Select evidence for the actual input state or keep the output diagnostic-only.',
      });
    }
  }

  for (const signal of signals) {
    diagnostics.push({
      code: signal.code,
      source: signal.source,
      message: SIGNAL_MESSAGES[signal.code],
      action: signal.action,
    });
  }

  const certifiable = entries.length > 0 && diagnostics.length === 0;
  return {
    decision: certifiable ? 'certifiable' : 'diagnostic_only',
    certifiable,
    diagnostics,
  };
}

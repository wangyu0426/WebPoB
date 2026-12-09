import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import type { GameId } from '@webpob/core';
import { executePinnedBenchmark, LUA_RUNNER } from '../generate.js';
import {
  loadOraclePins, ROOT_DIR, sha256Buffer, verifyPinnedCheckout, verifyPinnedDataFiles,
} from '../pins.js';
import { resolveLuaJitBin } from '../setup.js';
import { loadLocalDatasets } from '../smoke.js';
import { buildCorpus, heldOutCases, progression, type Profile } from './cases.js';
import { evaluateCase, inventory, metricsFor, PROOF_METRIC, strictErrors, type CaseResult, type Evidence } from './compare.js';
import { CORPUS_VERSION, DEFAULT_SEED, GAMES, legalityErrors, renderXml, type CorpusCase, type Mechanic } from './model.js';
import { shrinkFailure, type ShrinkTarget } from './shrink.js';

const { values } = parseArgs({
  args: process.argv.slice(2).filter((arg) => arg !== '--'),
  options: {
    seed: { type: 'string' },
    profile: { type: 'string', default: 'ci' },
    id: { type: 'string', multiple: true },
    out: { type: 'string' },
    strict: { type: 'boolean' },
    'gate-game': { type: 'string' },
    'verify-inputs': { type: 'boolean' },
    prove: { type: 'boolean' },
    shrink: { type: 'string' },
    mechanic: { type: 'string' },
    metric: { type: 'string' },
    replay: { type: 'string' },
    'auto-repro': { type: 'boolean' },
  },
});

function cleanError(error: unknown): string {
  return String(error).replaceAll(ROOT_DIR, '<workspace>')
    .replace(/[^\s'"]*webpob-oracle-[A-Za-z0-9]+[\/]input\.xml/g, '<input.xml>');
}

function json(value: unknown): string {
  return JSON.stringify(value, (_key, item) =>
    typeof item === 'number' && !Number.isFinite(item) ? String(item) : item, 2) + '\n';
}

async function main() {
  const replay = values.replay
    ? JSON.parse(await fs.readFile(values.replay, 'utf8')) as { seed: number; sample: CorpusCase }
    : undefined;
  const seedArg = values.seed ?? String(replay?.seed ?? DEFAULT_SEED);
  const seed = Number(seedArg);
  if (!/^\d+$/.test(seedArg) || !Number.isInteger(seed) || seed > 0xffff_ffff) throw new Error('Seed must be an unsigned 32-bit integer');
  if (values.profile !== 'ci' && values.profile !== 'extended') throw new Error('Profile must be ci or extended');
  const profile: Profile = values.profile;
  const shrink = values.shrink;
  const explicitModes = [Boolean(shrink), Boolean(values.prove), Boolean(values.replay)];
  if (explicitModes.filter(Boolean).length > 1 || explicitModes.some(Boolean) && (values.id || values['auto-repro'])) {
    throw new Error('Select only one of replay, shrink, proof, or corpus execution');
  }
  if (Boolean(shrink) !== Boolean(values.mechanic && values.metric) || !shrink && (values.mechanic || values.metric)) {
    throw new Error('--shrink requires --mechanic and --metric');
  }
  if (values.strict && (seed !== DEFAULT_SEED || profile !== 'ci' || values.id || explicitModes.some(Boolean))) {
    throw new Error('Strict requires the full CI corpus and its default seed');
  }

  const gateGame = values['gate-game'];
  if (gateGame !== undefined && !GAMES.includes(gateGame as GameId)) throw new Error('--gate-game must be poe1 or poe2');
  if (gateGame && (values.strict || seed !== DEFAULT_SEED || values.id || explicitModes.some(Boolean))) {
    throw new Error('--gate-game requires the default seed, no --strict, and no case, replay, shrink, or proof selection');
  }

  const fullCorpus = buildCorpus(seed, profile);
  if (values.id?.some((id) => !fullCorpus.some((sample) => sample.id === id))) throw new Error('Unknown --id');
  // A game gate requires every case of that game, and only those, to pass every declared metric.
  const gateCorpus = gateGame ? fullCorpus.filter((sample) => sample.game === gateGame) : fullCorpus;
  let selected = gateGame ? gateCorpus : values.id ? fullCorpus.filter(({ id }) => values.id!.includes(id)) : fullCorpus;
  if (shrink) {
    selected = fullCorpus.filter(({ id }) => id === shrink);
    if (!selected.length) throw new Error('Unknown --shrink case ID');
  } else if (values.prove) {
    selected = fullCorpus.filter(({ id }) => id === 'poe2-progression-100');
  } else if (replay) {
    const { sample } = replay;
    const exactHeldOut = heldOutCases().some((fixture) => fixture.id === sample.id && fixture.xml === sample.xml);
    if (!/^[a-z0-9-]{1,100}$/.test(sample.id) || sample.game !== sample.state.game ||
      (!exactHeldOut && sample.xml !== renderXml(sample.state))) throw new Error('Replay requires a saved corpus reproduction');
    selected = [sample];
  }

  const pins = await loadOraclePins();
  const verifiedData = await verifyPinnedDataFiles(pins, ROOT_DIR);
  if (!verifiedData.valid) throw new Error(verifiedData.errors.join('\n'));
  const runtime = await resolveLuaJitBin(pins);
  const runnerScriptDigest = sha256Buffer(await fs.readFile(LUA_RUNNER));
  for (const game of new Set(selected.map((sample) => sample.game))) {
    const key = game === 'poe1' ? 'upstream-pob' : 'upstream-pob2';
    await verifyPinnedCheckout(path.join(ROOT_DIR, '.cache', key), pins.upstream[game].commit, key, pins.upstream[game].repo);
  }
  await loadLocalDatasets();

  const traces = GAMES.map((game) => progression(game, seed));
  for (const sample of [...selected, ...traces.flat()]) {
    const errors = legalityErrors(sample.state);
    if (errors.length) throw new Error(sample.id + ' has illegal inputs: ' + errors.join(', '));
  }

  const git = (...args: string[]) => execFileSync('git', args, { cwd: ROOT_DIR, encoding: 'utf8' }).trim();
  const revisions = {
    webpob: git('rev-parse', 'HEAD'),
    worktreeDirty: Boolean(git('status', '--porcelain')),
    data: pins.dataFiles, upstream: pins.upstream, runtime: pins.runtime, runnerScriptDigest,
  };

  const runNative = async (sample: CorpusCase): Promise<Evidence> => {
    const { generatedAt: _time, xml: _xml, title: _title, ...evidence } = await executePinnedBenchmark(sample, {
      pins, runtime, runnerScriptDigest, timeoutMs: 25_000, preserveNativeErrorEvidence: true, probeInputs: true,
    });
    return { ...evidence, nativeErrors: evidence.nativeErrors.map(cleanError) };
  };

  const run = async (sample: CorpusCase): Promise<CaseResult> => {
    let native: Evidence;
    try {
      native = await runNative(sample);
    } catch (error) {
      return { sample, status: 'native_error', errors: [cleanError(error)], checks: [] };
    }
    try {
      return evaluateCase(sample, native);
    } catch (error) {
      return { sample, native, status: 'invalid_inputs', errors: [cleanError(error)], checks: [] };
    }
  };

  const out = values.out ? path.resolve(values.out) : await fs.mkdtemp(path.join(os.tmpdir(), 'webpob-oracle-corpus-'));
  await fs.mkdir(out, { recursive: true });
  async function saveRepro(label: string, result: Awaited<ReturnType<typeof shrinkFailure>>) {
    const directory = path.join(out, label);
    await fs.mkdir(directory, { recursive: true });
    await fs.writeFile(path.join(directory, 'repro.xml'), result.result.sample.xml);
    await fs.writeFile(path.join(directory, 'repro.json'), json({
      schemaVersion: CORPUS_VERSION, seed, revisions, ...result, sample: result.result.sample,
    }));
  }

  const results: CaseResult[] = [];
  // Fixed width avoids spawning the entire corpus at once. Preserve order even
  // when PoE 1 and PoE 2 complete in a different order.
  for (let i = 0; i < selected.length; i += 2) {
    results.push(...await Promise.all(selected.slice(i, i + 2).map(run)));
    if (results.length % 20 === 0 || results.length === selected.length) {
      console.log(`Evaluated ${results.length}/${selected.length} native cases`);
    }
  }

  const repros: string[] = [];
  const reproErrors: string[] = [];
  const proofErrors: string[] = [];
  let proof: Record<string, unknown> | undefined;
  if (values.prove) {
    const original = results[0]!;
    const sample = original.sample;
    const evidence = original.native;
    const faults = ['mismatch', 'missing', 'invalid'] as const;
    const injected = faults.map((fault) => evaluateCase(sample, evidence, fault));
    for (const [index, fault] of faults.entries()) {
      const result = injected[index]!;
      if (result.checks.find(({ metric }) => metric === PROOF_METRIC)?.status !== fault || !strictErrors([sample], [result]).length) {
        proofErrors.push('Failed to detect or reject injected ' + fault);
      }
    }
    if (strictErrors([sample], [original]).length) {
      proofErrors.push('Unmodified pinned native control failed the strict gate');
    }
    const outOfScope = { ...original, sample: { ...sample, id: 'outside-corpus' } };
    if (!strictErrors([sample], []).length || !strictErrors([sample], [outOfScope]).length) {
      proofErrors.push('Strict gate accepted missing or out-of-scope results');
    }
    if (!proofErrors.length) {
      const target: ShrinkTarget = { mechanic: 'linked-support', metric: PROOF_METRIC };
      const evaluate = async (candidate: CorpusCase) => evaluateCase(candidate, await runNative(candidate), 'mismatch');
      try {
        const first = await shrinkFailure(injected[0]!, target, evaluate);
        const second = await shrinkFailure(injected[0]!, target, evaluate);
        if (!first.minimal || json(first) !== json(second) || first.result.sample.xml === sample.xml) {
          proofErrors.push('Injected failure did not shrink reproducibly');
        }
        await saveRepro('injected-mismatch', first);
        repros.push('injected-mismatch/repro.json');
      } catch (error) {
        proofErrors.push(cleanError(error));
      }
    }
    proof = { faults: injected, errors: proofErrors };
  } else if (shrink || values['auto-repro']) {
    const candidate = shrink ? { result: results[0]!, target: { mechanic: values.mechanic as Mechanic, metric: values.metric! } }
      : findRepro(results);
    if (candidate) {
      const { result, target } = candidate;
      try {
        if (!metricsFor(target.mechanic)?.includes(target.metric)) throw new Error('Metric is outside the selected mechanic');
        const shrunk = await shrinkFailure(result, target, run);
        await saveRepro(result.sample.id, shrunk);
        repros.push(result.sample.id + '/repro.json');
      } catch (error) {
        reproErrors.push(cleanError(error));
      }
    } else {
      console.log('No scored mismatch eligible for automatic shrinking');
    }
  }

  const gateErrors = values.strict || gateGame ? strictErrors(gateCorpus, results) : [];
  const coverage = {
    generated: results.filter(({ sample }) => sample.suite === 'generated').length,
    heldOut: results.filter(({ sample }) => sample.suite === 'held-out').length,
    progression: traces.map((trace) => ({
      game: trace[0]!.game, plannedLevels: trace.length,
      evaluatedLevels: results.filter(({ sample }) => sample.game === trace[0]!.game && sample.suite === 'progression')
        .map(({ sample }) => sample.state.level),
    })),
  };
  const inputFailures = results.filter(({ status }) => status !== 'evaluated');
  const report = {
    schemaVersion: CORPUS_VERSION, seed, profile, revisions, certified: false,
    mode: values.prove ? 'proof' : values.strict ? 'strict' : gateGame ? 'game-gate' : 'diagnostic',
    gateGame: gateGame ?? null,
    strictPassed: values.strict || gateGame ? gateErrors.length === 0 : null,
    gateErrors, coverage, inputFailures: inputFailures.length, inventory: inventory(results),
    repros, reproErrors, proof, results,
  };
  await fs.writeFile(path.join(out, 'report.json'), json(report));
  console.log(`Wrote ${results.length} cases with ${inputFailures.length} input failures to ${path.join(out, 'report.json')}`);
  for (const failure of inputFailures) console.error(failure.sample.id, ...failure.errors);
  for (const error of [...proofErrors, ...reproErrors]) console.error(error);
  if (gateErrors.length) console.error(`Strict gate rejected ${gateErrors.length} required results. See gateErrors in the report.`);
  if (proofErrors.length || reproErrors.length || gateErrors.length || (values['verify-inputs'] && inputFailures.length)) {
    process.exitCode = 1;
  }
}

function findRepro(results: CaseResult[]) {
  for (const result of results) {
    for (const mechanic of result.sample.focus ?? []) {
      const metric = result.checks.find((check) => check.status === 'mismatch' && metricsFor(mechanic).includes(check.metric));
      if (metric) return { result, target: { mechanic, metric: metric.metric } };
    }
  }
  return undefined;
}

main().catch((error: unknown) => {
  console.error(cleanError(error));
  process.exitCode = 1;
});

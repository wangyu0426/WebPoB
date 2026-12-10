# Versioned Mechanic Coverage and Runtime Qualification

The machine-readable contract is [coverage.v1.json](../fixtures/mechanics/coverage.v1.json), described by [mechanic-coverage-v1.schema.json](../schemas/mechanic-coverage-v1.schema.json). The current manifest is version 1.0.0 and is bound to the exact game data, Path of Building, LuaJIT, and UTF-8 module revisions recorded in [oracle-pins.json](../scripts/oracle-diff/oracle-pins.json).

The manifest describes narrow claims that have direct evidence. It does not claim complete PoE 1 or PoE 2 coverage, and a qualified mechanic row does not certify a whole build. The pinned native smoke currently proves core parity for one PoE 1 recipe and one PoE 2 recipe. Both smoke evaluations still report strictPassed=false and certified=false because extended metrics are not fully qualified.

## Status and admission rules

| Coverage status | Meaning | Can support a certified claim? |
| --- | --- | --- |
| qualified | Every listed applicable metric has direct evidence for the exact game, data/Oracle revisions, inputs, and conditions recorded in that row. | Yes, for that mechanic and listed metric envelope only. |
| mismatch | Direct evidence records a value outside the declared comparison tolerance. | No. |
| unsupported | The runtime has no demonstrated capability or fail-closed admission path for this input family. | No. |
| untested | There is no qualifying evidence for the stated boundary. Historical fixtures may be listed as context, but do not raise this status. | No. |

The status of the row and every applicable metric must be qualified, and at least one qualifying fixture must be linked. not_applicable metrics are neutral only when the build/game context explicitly justifies that state. An actual zero is a value; it is not missing. This follows the comparison contract in [oracleContract.ts](../packages/calc/src/oracleContract.ts).

validateMechanicCoverageManifest checks structure, pinned revision references, input boundaries, metric semantics, fixture presence, and the evidence rule. evaluateCoverageAdmission exposes the downstream gate and required diagnostics. It returns certifiable only after the caller verifies exact game/data/Oracle revisions, demonstrated level, active/support gem IDs, and every recorded input condition. It is a contract helper only: calculateBuild is not wired to it in this change.

## Current evidence envelope

The qualified PoE 1 claim is limited to poe1_impale_cyclone_marauder: level 90 Marauder, level 20 quality-zero Cyclone with level 20 quality-zero Impale and Brutality, player output, the recorded 3.30 allocation, one Vaal Axe with 150% increased Physical Damage, and no configuration inputs or other equipped items. Its AverageDamage, HitDPS, and ImpaleDPS comparisons passed core parity under the pinned native smoke.

The qualified PoE 2 claim is limited to poe2_naked_sorc_spark: level 90 Sorceress, level 20 quality-zero Spark, player output, the recorded 0.5 allocation, no equipment, and no configuration inputs. Its AverageDamage and HitDPS comparisons passed core parity under that same smoke run. The evidence run is [GitHub Actions run 3](https://github.com/wangyu0426/WebPoB/actions/runs/46134466015); the exact benchmark inputs live in [benchmarks.ts](../scripts/oracle-diff/src/benchmarks.ts).

The qualified PoE 1 progression claim (`poe1.active-skill.fireball-freezing-pulse-added-lightning-progression`, manifest 1.1.0) covers the Witch Fireball / Freezing Pulse recipe with optional Added Lightning Damage described in [ORACLE_CORPUS.md](ORACLE_CORPUS.md#poe-1-slice-repair-first-runtime-slice), at the evidenced levels listed in the manifest row (not a continuous 1-100 range), across gem ranks, support ranks, recipe passives, the ring and body armour, enemy level, and boss tier None or Pinnacle. It is backed by `pnpm oracle:corpus -- --gate-game poe1`; its exclusions and residual gaps are listed in the manifest row and that document. `calculateBuild` is still not wired to the admission helper.

These recipe claims do not establish all support rules, passive interactions, or equipment modifiers. The manifest records legacy fixtures separately from qualifying evidence so an old regression fixture cannot silently upgrade a row.

## Metric and state semantics

| Metric family | Contract meaning |
| --- | --- |
| AverageDamage | Expected damage per attempted attack after hit chance (averageHit × hitChance / 100 in WebPoB's Oracle mapping). It is not raw damage per successful landed hit. A standalone landed-hit metric is not currently qualified. |
| HitDPS | Direct hit damage per second, compared to Oracle TotalDPS and WebPoB offence.hitDps. |
| ImpaleDPS, IgniteDPS, BleedDPS, PoisonDPS | Damage per second for a mechanic under its applicability conditions. Do not add or label these as per-hit values. |
| CombinedDPS | An aggregate damage-per-second output. It can inherit a mismatch from any included hit or damage-over-time component. |
| FullDPS | Conditional state: depends on enabled skill groups marked for FullDPS and, in PoE 2, the active weapon set. A missing value is not a zero or an inapplicable state. |
| Life, resources, attributes, resistances, mitigation | Static state for the selected equipment, tree, weapon set, and configuration. A conditional buff or charge state is a separate input state and needs separate evidence. |

The named smoke metrics use the comparison tolerances already enforced in [ORACLE_DIFF_CONTRACT.md](ORACLE_DIFF_CONTRACT.md): AverageDamage, HitDPS, and ImpaleDPS allow at most 0.5% relative difference or 1 absolute point. Other metrics retain their declared rules there, including exact-integer checks and Speed's 0.02 absolute / 0.5% relative tolerance with a 0.01 near-zero floor. Missing, invalid, mismatch, or unsupported comparisons fail the corresponding gate.

## Required runtime state transitions

Downstream runtime admission must follow this order. A later state cannot certify output if an earlier state is unresolved.

1. **Decode and identify the game.** Preserve game, character level, active skill group, and the source input. Reject game/tree mismatches with a diagnostic.
2. **Pin data and Oracle revisions.** Resolve the loaded data manifest and game-specific data revision. Compare evidence only with its pinned full Oracle commit and runtime provenance.
3. **Resolve active and support identities.** Resolve canonical gem and active skill IDs before checking compatibility against the active skill's actual types and conditional rules. An unresolved or conflicting identity emits UNRESOLVED_SKILL_IDENTITY.
4. **Resolve selected modifiers.** Track which item, passive, gem, and config lines were applied. An unrecognized line emits UNKNOWN_MODIFIER with its source and a corrective action. Do not silently drop it and keep a certified flag.
5. **Establish the evaluation state.** Record active tree/spec, ascendancy, weapon set, skill inclusion, charges, flasks, reservation, and every supported configuration value used. An unknown or unsupported value emits UNSUPPORTED_CONFIGURATION; an interaction outside the manifest emits UNQUALIFIED_INTERACTION.
6. **Calculate metrics with explicit applicability.** Record true zero, missing, invalid, conditional, and not-applicable separately. Keep per-attack expectation, raw landed-hit damage, per-second output, and static/conditional state distinct.
7. **Evaluate the claim.** Certification is allowed only when every requested mechanic and applicable metric is qualified, evidence and revisions match, and there are no blocking diagnostics. Otherwise return diagnostic-only output with the blocking mechanic/metric, source, and next action.

The pure admission helper returns certifiable only for the requested set of fully qualified mechanic claims. A caller must include every mechanic that contributes to its output before using that decision. It is not a whole-build certification switch by itself.

## Positive, mismatch, and unknown examples

| Example | Evidence/status | Admission result |
| --- | --- | --- |
| Cyclone with Impale + Brutality, exact smoke boundary | poe1.active-skill.cyclone-impale-brutality-core is qualified; fixture poe1_impale_cyclone_marauder. | The listed direct-hit/Impale claim is certifiable. The rest of the build remains outside this claim. |
| CI chaos resistance | poe1.defence.chaos-inoculation-resistance is mismatch; poe1_ci_es_witch and poe1_ci_discipline_high_es_gear. The legacy audit records PoB at -60 and WebPoB at 100. | Diagnostic-only. |
| Unrecognized item stat line | poe1.unknown-modifier-admission is unsupported; the admission example uses UNKNOWN_MODIFIER and identifies the source line. | Diagnostic-only with an action to implement/recognize the modifier or keep the result uncertified. |
| Any level outside the demonstrated L90 recipes | poe1.character-level-scaling-1-100 is untested; legal range is 1–100 but qualifying evidence covers only 90. | Diagnostic-only until the requested level range has evidence. |
| Wrong skill name or unknown config | Existing adversarial coverage injects a wrong skill identity and invalid metric context in [oracleContract.test.ts](../packages/calc/src/oracleContract.test.ts); the new contract also tests unknown skill/config/interaction signals in [mechanicCoverage.test.ts](../packages/calc/src/mechanicCoverage.test.ts). | Diagnostic-only, with a source and repair action. |

The pre-existing 130-snapshot corpus is v1 and cannot be certified. Its exact baseline and known mismatches are recorded in [ORACLE_DIFF_CONTRACT.md](ORACLE_DIFF_CONTRACT.md). In particular, the current evidence identifies BleedDPS, PoisonDPS, CombinedDPS, ChaosResist under CI, TotalEHP, and ManaUnreserved as gaps; it does not infer correctness from the number of snapshots.

## Coverage inventory and repair order

The manifest inventories level bounds, active/support identity, support compatibility, passives/keystones/ascendancies, local/global/equipment modifiers, resource reservation/costs, conversion, hit/crit/ailments, defenses, triggers, minions/proxies, unknown modifiers, unresolved identities, configuration, and PoE 2 weapon-set state.

Suggested repair order for a separately agreed mechanics scope:

1. Add runtime parse/identity/config diagnostics and make all unknown inputs block certification while retaining ordinary diagnostic calculation.
2. Regenerate pinned v2 evidence for the known mismatch families; address Chaos Inoculation resistance, reservation, Bleed/Poison, CombinedDPS, and EHP in isolated slices.
3. Expand narrow fixtures across level thresholds, real active-skill types, compatible and incompatible supports, passive/keystone/ascendancy interactions, local/global modifiers, and conversion.
4. Add explicit state transitions and fixtures for charges/flasks, triggers, minions, totems/proxies, and PoE 2 weapon-set conditions.

These are candidate priorities, not a broad repair authorization. This contract change does not alter calculation formulas, data, codec behavior, or UI output.

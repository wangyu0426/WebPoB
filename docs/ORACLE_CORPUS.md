# Native PoB differential corpus

The corpus runs synthetic builds through the pinned native PoE 1 and PoE 2
calculators and WebPoB. Each calculator reads the same XML. Native PoB supplies
the expected values. The [runtime lock](../scripts/oracle-diff/oracle-pins.json)
pins both PoB revisions, LuaJIT, the UTF-8 module, and the WebPoB data digests.

## Coverage

- **Generated** uses Witch Fireball with Added Lightning Damage and Sorceress
  Spark with Rapid Casting I. Each game and batch has a control, seven
  single-variable perturbations, an eight-row pairwise matrix over six factors,
  and two focused three-way interactions. The factors are gem rank, gem quality,
  linked support, allocated passives, equipment, and enemy configuration.
  The three-way cases combine support, passives, and boss scaling, and combine
  gem rank, quality, and equipment. Each perturbation records its control ID.
- **Progression** generates all 100 levels per game. The preceding state ID,
  seed, and XML digest identify each step. The model uses conservative gem
  rank and support milestones, level-gated gear, and connected passive prefixes
  that spend at most one point per level above level 1. It includes pre-change
  checkpoints as well as the first changed state. Pinnacle configuration uses
  enemy level 84. PoE 1 uses a blue linked socket group in a Simple Robe.
- **Held-out** uses hand-authored
  [PoE 1 Freezing Pulse](../scripts/oracle-diff/fixtures/held-out/poe1-freezing-pulse.xml)
  and [PoE 2 Fireball](../scripts/oracle-diff/fixtures/held-out/poe2-fireball.xml)
  fixtures. Their active skills and XML are independent of the generated recipes.
  Both exercise support application with passive allocations. Their results are
  reported under their own suite.

The bounded `ci` profile uses one generated batch per game and selects progression
checkpoints around equipment, gem, support, and passive transitions. The
`extended` profile uses four generated batches per game and evaluates all 200
progression states. The recipes cover self-cast spells with gem ranks 1–4 in
PoE 1 and 1–3 in PoE 2, the listed supports, ordinary equipment, shared passives,
and enemy level and boss selection. The calculators provide their pinned default
campaign bonuses and resistance penalties. Campaign quest progression, other
classes, attacks, minions, triggered skills, ascendancies, and weapon-set
interactions are outside this corpus.

Before scoring, the pipeline checks the declared state against both
calculators’ character, tree, selected skill, effective gem ranks and quality,
applied support effects, equipment and modifiers, and enemy configuration.
PoB also checks gem level and attribute requirements. Missing native execution
or a failed input check blocks numeric scoring for that case. Scored values use
the [existing comparison contract](../packages/calc/src/oracleContract.ts),
including its tolerance rules and distinct missing and invalid states.

## Seed 505 baseline

Native PoE 1 used `5606cc64fa9f15694e69001a52b90aa968d01a86`, native PoE 2 used
`601768bd105869618c3d6581b883e5d7aeec91b2`, and LuaJIT used
`2460b3ff93a1c955de3d62cfc825de7d68dc272e`. The CI profile evaluated 87 cases
with zero input failures. All 847 required checks produced finite results.

| Game | Suite | Cases | Passed | Mismatched |
| --- | --- | ---: | ---: | ---: |
| PoE 1 | Generated | 18 | 148 | 32 |
| PoE 1 | Progression | 26 | 208 | 52 |
| PoE 1 | Held-out | 1 | 8 | 2 |
| PoE 2 | Generated | 18 | 136 | 24 |
| PoE 2 | Progression | 23 | 187 | 40 |
| PoE 2 | Held-out | 1 | 8 | 2 |

All mismatches were in `AverageDamage` and `HitDPS`. Each number below counts
cases contributing a mismatch for **each** of those two metrics. A case can
contribute to several rows. These rows describe which mechanics the mismatched
cases exercised. The case controls and saved evidence support causal diagnosis.

| Mechanic | PoE 1 | PoE 2 |
| --- | ---: | ---: |
| Active spell | 43 | 33 |
| Enemy configuration | 42 | 32 |
| Gem rank | 31 | 22 |
| Gem quality | 12 | 8 |
| Linked support | 26 | 21 |
| Passive allocation | 31 | 23 |

Character-level and equipment checks passed in this baseline. The minimized
PoE 1 gem-rank reproduction retained Fireball rank 2 at character level 3.
Native average damage was 13.325 and WebPoB reported 7.94.

## PoE 1 slice repair (first runtime slice)

The seed 505 baseline above selected the PoE 1 Witch recipe (Fireball and Freezing Pulse, Added
Lightning Damage, Simple Robe, recipe passives, enemy level and boss tier). Each mismatch was
reduced to a native measurement and fixed in generic code, with an independent regression in
[poe1SliceParity.test.ts](../packages/calc/src/poe1SliceParity.test.ts) holding values measured
once with the pinned native calculator.

| Root cause | Evidence | Fix |
| --- | --- | --- |
| Imported XML ignored the boss tier's resistances and always used 50% elemental / 30% chaos. Native `enemyIsBoss` selects None 0, Boss 40/25, Pinnacle 50/30, and explicit `enemyXResist` inputs override. | Fireball rank 1, no boss: native 11.7875, WebPoB 5.89 (exactly half). | `xmlToBuild` derives PoE 1 resistances from the tier (accepting native `Boss`) and honors explicit inputs. Absent inputs and PoE 2 are unchanged. |
| Gem data kept only sampled levels (1, 5, 10, 15, 18, 19, 21+) and interpolated the rest. | Fireball rank 4 native 24.09, WebPoB 13.58x2=27.16; Added Lightning rank 2-3 were also off. | The exporter writes every level 1-30 for Fireball, Freezing Pulse and Added Lightning Damage only. Other gems stay interpolated and unqualified. |
| Freezing Pulse had no distance ramp and its quality projectile speed was not exported. | Native bare rank 3 12.97 vs WebPoB 17.5x1.0375. Sweeping `projectileDistance` gave a linear -50% ramp over 60 x ProjectileSpeedMod (1.2 from quality 10). | Engine applies the native ramp at the default distance 40; `base_projectile_speed_+%` quality and a Projectile Speed parser rule were added. |
| Native rounds each damage type's minimum and maximum after modifiers. | Freezing Pulse values were multiples of 0.5 per hit. | PoE 1 non-minion skills round the same way. |

| Suite | Cases | Before: mismatched checks | After: mismatched checks |
| --- | ---: | ---: | ---: |
| PoE 1 generated | 18 | 32 | 0 |
| PoE 1 progression | 26 | 52 | 0 |
| PoE 1 held-out | 1 | 2 | 0 |
| PoE 2 (all suites, unchanged) | 42 | 66 | 66 |

`pnpm oracle:corpus -- --gate-game poe1 --verify-inputs` is a fail-closed gate for that game. It
requires every PoE 1 corpus case, and only those, to be evaluated with no input failure and every
declared metric passing; a missing, duplicated, out-of-corpus, or mismatching result fails it. The
corpus includes zero-state controls (no support, no passives, no quality, no boss, no ring) and
single-variable perturbations, and the progression cases cross every gem rank, support, passive,
equipment and boss transition. The manifest row
`poe1.active-skill.fireball-freezing-pulse-added-lightning-progression` is qualified only for
that envelope.

### Residual gaps and follow-ups

These are not qualified and each needs its own issue before broader runtime qualification:

- PoE 2 still mismatches in AverageDamage and HitDPS in all 66 checks (gem rank, support, passives, enemy configuration).
- PoE 1 mechanic families outside the recipe: other active skills, supports, classes, ascendancies, attacks, minions, triggers, flasks, charges, ailments and damage over time, CombinedDPS, FullDPS, EHP.
- Boss tiers Boss and Uber (Uber adds a -70% damage taken modifier; Boss imports and exports as native `Boss` but is not qualified), and `projectileDistance` other than 40.
- Gem data for gems outside the three exact-level gems is still interpolated.
- Levels without a checked-in fixture (for example 11, 14, 19-23, 46-82) are not admitted; the extended profile passes locally but only the ci-profile levels are recorded as manifest evidence.
- The PoE 1 minimum/maximum rounding is not applied to PoE 2 pending its own parity work.

## Reproduce

Run from the repository root after installing the workspace dependencies.
The [GitHub-hosted workflow](../.github/workflows/oracle-smoke.yml) also lists
the Ubuntu tools required by native setup.

```sh
pnpm oracle:setup
pnpm oracle:corpus -- --seed 505 --verify-inputs --auto-repro --out /tmp/webpob-corpus
pnpm oracle:corpus -- --profile extended --verify-inputs --out /tmp/webpob-corpus-extended
```

Run the saved mismatch or regenerate it directly from its case ID.

```sh
pnpm oracle:corpus -- --seed 505 --shrink poe1-generated-0-only-gem-rank \
  --mechanic gem-rank --metric AverageDamage --out /tmp/webpob-repro
pnpm oracle:corpus -- --replay /tmp/webpob-repro/poe1-generated-0-only-gem-rank/repro.json
```

Each report includes the WebPoB commit, dirty-worktree indicator, data and runtime
pins, runner and input digests, state and XML, mapping evidence, raw native
output, and the values used for each comparison. Reproductions include
`repro.xml` for PoB and `repro.json` with the state, config, and comparison
evidence. Shrinking reruns both calculators against deterministic reductions
of the original inputs. It preserves the selected mechanic, any named
interaction, and the metric’s failure direction or missing/invalid side.
The result is marked minimal within these reductions when every smaller legal
candidate was evaluated or ruled out. There is a 24-trial budget per reproduction.

## Fault proof and strict execution

```sh
pnpm oracle:corpus -- --prove --out /tmp/webpob-proof
pnpm oracle:corpus -- --strict --out /tmp/webpob-strict
```

The proof starts with a level-100 PoE 2 control that passes every required
comparison. It changes a copy of the WebPoB speed once and separately masks
the native speed as missing and as invalid. Each fault has to fail the strict
gate. The native evidence is retained in all three runs. The proof also checks
whole-result absence and an out-of-scope case, then shrinks the injected
mismatch twice and requires identical reproductions with Rapid Casting I
still applied.

Strict execution requires the complete default-seed CI corpus, every declared
metric, and passing results. The documented baseline fails strict execution.
The GitHub-hosted PR workflow checks native setup, repeatability, fault rejection,
and input integrity, then uploads diagnostic evidence and a real reproduction.
It allows known numeric mismatches to be inventoried. The workflow can run the
extended profile through manual dispatch. Neither execution mode certifies a build. The game gate above is separate from strict execution: strict still covers both games and still fails on the unrepaired PoE 2 mismatches.

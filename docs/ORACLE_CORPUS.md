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
extended profile through manual dispatch. Neither execution mode changes the
existing mechanic qualification manifest or certifies a build.

# Changelog

All notable changes to aldc-verify. Versions follow the `version` in `.claude-plugin/plugin.json`.

## 0.4.4 - 2026-12-18

Diagnostics come from the JSON error log `alc` writes, not from its console output.

- **`alc` runs with `/errorlog:<file>`** on every compile (Stop gate, SubagentStop and `/al-verify`, L1 and L2). Errors and warnings are read from that file: rule, file, line and column, severity and category. The console regex is now the fallback, used when the log is missing or does not parse, or when the log lists no error and the console does.
- **Paths keep their real characters.** The console reaches Node through the system code page. Checked on Windows with `alc` 18.1.43 under a user folder with `á`: a file named `Señal.Codeunit.al` came back as `Se\ufffdal.Codeunit.al` in 0.4.3, in the gate's message and in `last-report.json`. The error log gives `Señal.Codeunit.al`. The `á` in the user folder survived the console in that run.
- **Says which source it used.** `last-report.json` has `diagnostics` (`errorlog`, `console` or `mixed`) for the run and, per project, `diagnostics`, `errorLog` and `suppressed`. The gate's and `/al-verify`'s `state.json` history events add `diagnostics`. No field was renamed, so ALDC's `evidence.js` reads both files as before. The text summary only names the source when it was not the error log.
- **The log is kept.** Each project's error log is copied to `.claude/.aldc-verify/errorlogs/<project>.errorLog.json` (the run folder is deleted after the compile).
- **Suppressed in source.** Issues with `#pragma warning disable` appear in the log with `isSuppressedInSource`; they are counted (`suppressed`), not listed, as on the console.
- **Tests:** `tests/errorlog.test.js`, 9 tests: the parser (non-ASCII path, BOM, `file:` URI, an issue with no location, suppressed issues, missing or broken file) and `compileProject` with a fake `alc` run through Node, so it works on Windows too (log, no log, log without the console's error). Two end-to-end tests through `al-verify.js` and the gate need a script as compiler, so they skip on Windows, like the Copilot ones.
- **Checked by hand on Windows with `alc` 18.1.43** on a copy of an App/Test pair: L1+L2 gives the same result as 0.4.3 (one AA0136), read from the log; a planted AL0118 blocks with the real file name and goes green once removed.

## 0.4.3 - 2026-12-11

The hooks also work when GitHub Copilot CLI loads the plugin. Checked with Copilot CLI 1.0.124 run offline against a stub model and a fake compiler; not run against GitHub's models nor with a real `alc` there. On Claude Code the gate answers as before.

- **`hooks.json` uses one command string per hook.** Copilot CLI does not run a hook written as `command` + `args`, and says nothing: with 0.4.2 none of the five hooks ran there, so broken AL was never compiled. As one string (`node "${CLAUDE_PLUGIN_ROOT}/scripts/…"`) it runs them all, Stop and SubagentStop included.
- **Under Copilot CLI the gate blocks with JSON.** That CLI shows a hook's exit 2 as a warning and lets the session end. With `COPILOT_CLI` set, a red compile now answers `{"decision":"block","reason":…}` and exits 0: the errors reach the model, it fixes them and the next stop compiles green. Claude Code still gets exit 2 with the errors on stderr.
- **SessionStart** also gives its context line at the top level of its output under Copilot CLI, the only place that CLI reads it.
- The guard needed no change: its denials are honoured there (`git add -A`, `git commit -a`, forced pushes, `gh pr merge`).
- **Tests:** `tests/copilot.test.js`: the hook form, a red compile under each host (with a fake compiler; skipped on Windows) and the SessionStart context.
- Not covered: a delegated agent's stop fires both Stop and SubagentStop there, so its tree is compiled twice when it is red.

## 0.4.2 - 2026-12-01

One source of instructions: ALDC states its own flow, and aldc-verify stays a generic tool.

- **Removed: the SubagentStart overlay (`scripts/aldc-overlay.js`).** It added a few lines to every `aldc:*` subagent. ALDC 6.0 already tells its implementer to compile with `/aldc-verify:al-verify --l1` and its Conductor to launch `aldc-verify:al-build-validator`, so the overlay repeated those instructions. Part of it was also out of date: it still named phase-complete reports, al-planning and the 5.4 aliases that ALDC 6.0 removed.
- **Removed: the "With ALDC (al-conductor)" sentence** that SessionStart added when ALDC was installed, for the same reason.
- **`/al-go` reuses a certified review.** Step 4 reuses the newest `.claude/audits/bcquality-certified-*.verdict.json` instead of reviewing again when it says `certified`, is newer than every changed `.al` file and covers them all in `source_paths`. A certified review costs about 3.4 USD per run (19 BCQuality leaves); running it twice on the same code adds nothing.
- **Hooks:** five hook points now (SessionStart, UserPromptSubmit, PreToolUse, SubagentStop, Stop).
- **Tests:** the overlay tests are removed; SessionStart has a test that it does not repeat the ALDC flow when ALDC is installed.

## 0.4.1 - 2026-11-26

- **SubagentStop compiles the subagent's own git worktree.** A subagent launched with `isolation: worktree` stops in a linked worktree of the project. The gate used to compile `CLAUDE_PROJECT_DIR`, the main checkout, where nothing had changed, so the worktree's code was never compiled. When the subagent's `cwd` is in another worktree of the same repository, the gate now compiles that worktree.
- **Config fallback.** A worktree without its own `.claude/aldc-verify.json` uses the main checkout's.
- **Audit line.** The worktree's state is deleted with the worktree. Each gate result for a worktree, including the "already green" fast path, also writes a `worktree` line to the main checkout's history.
- **Paths.** Path comparisons use real paths, so a Windows 8.3 short path (temp folders) and the long path git prints count as the same folder.
- **Tests:** three new tests, with real git and no compiler.
- **Checked by hand on Windows with `alc`:** an error planted in the worktree blocks with `AL0118` and goes green once it is fixed. The main checkout is not compiled.

## 0.4.0 - 2026-10-21

Standalone release: any Business Central developer can use the plugin, with or without ALDC.

- **Licence:** MIT (`LICENSE`), the same licence as ALDC.
- **Language:** every runtime message (Stop gate, SessionStart, `/al-verify` summary, guard denials, ALDC overlay, `init`) is now in **English by default**. Spanish when `"language": "es"` is set in `.claude/aldc-verify.json`, or `ALDC_VERIFY_LANG=es`, or, when neither is set, the system locale starts with `es`. All strings live in `scripts/lib/messages.js`; their meaning is unchanged.
- **ALDC is optional:** SessionStart only mentions the ALDC conductor flow when an `aldc@…` plugin is installed (`~/.claude/plugins/installed_plugins.json`, or under `CLAUDE_CONFIG_DIR`) or the project has `aldc.yaml`. The SubagentStart overlay still only fires for `aldc:*` agents.
- **`init`:** writes `CLAUDE.md` from `templates/CLAUDE.md` (English) or `templates/CLAUDE.es.md` (Spanish) following the same language rule. The templates no longer say that only the user runs `/al-go`, and drop a project-specific accounting rule.
- **Skills and agent:** report in the user's language instead of always in Spanish; they recognise both the English and the Spanish summary lines (`Status: partial` / `Estado: partial`, `not pinned` / `sin fijar`).
- **Tests:** `tests/` with `node:test`, no dependencies, no AL compiler needed: guard classification, overlay per role, language selection, SessionStart with and without ALDC, and the Stop gate's fast paths. Run with `node --test tests/` or `npm test`.
- **CI:** `.github/workflows/test.yml` runs the tests on ubuntu-latest and windows-latest with Node 20 and 22.
- **Docs:** bilingual README (English, then Spanish) with installation, configuration, guard, CI template, ALDC integration and troubleshooting.

## 0.3.0 - 2026-10-15

Agents ship on their own behind mechanical guardrails.

- `guard.js` (PreToolUse, Bash and PowerShell, AL repos only): denies `gh pr merge`, force and delete pushes, pushes to default branches, mass `git add`, `commit -a` and protected paths; `"guard": false` turns it off.
- `/al-go` can be invoked by the model and no longer waits for a human; it opens a draft PR and never merges.
- `aldc-overlay.js` (SubagentStart `^aldc:`): tells ALDC writers, reviewers, planners and the conductor how to verify with aldc-verify.
- SessionStart context mentions the ALDC flow.

## 0.2.2 - 2026-10-15

Lessons from a second repo (BC 28, ignored symbols, worktree).

- BC major from the main app's `application`; without a pin each project filters symbols by its own major.
- Symbols fall back to `al.packageCachePath`, then to the main checkout (git worktrees).
- `init` reads the default branch from the remote and lists every plans folder.
- Gate releases at once when nothing changed after a block, and tells the model once when a blocked build turns green.

## 0.2.1 - 2026-10-15

- `init` uses the origin repo name and shows the effective pin.

## 0.2.0 - 2026-10-15

Phase 1 complete.

- SubagentStop gate for code-writing subagents, with per-agent attempt counters.
- Per-repo compile lock and private run folders, so concurrent compiles no longer collide.
- `al-build-validator` agent: read-only, errors grouped by root cause.
- Skills `/al-go`, `/al-learn` and `/init`; `init.js` with templates (`CLAUDE.md`, `settings.json`, GitHub Actions `al-compile.yml`) that never overwrite anything.
- `ALDC_VERIFY_DEBUG` traces in the gate.

## 0.1.2 - 2026-10-15

- The state folder writes its own `.gitignore`; green `/al-verify` runs are recorded in the history; per-project warning counts; SessionStart says whether the `al` version is pinned.

## 0.1.1 - 2026-10-15

- L2 on the dotnet tool: analyzers resolved from the tool store; `/al-verify` reports partial when analyzers are missing.
- Gate: no recompile once the release summary was shown for the same tree; bounded event history in `state.json`.

## 0.1.0 - 2026-10-15

First version: verifiable AL loop for Claude Code.

- Stop gate that compiles the AL projects changed in the turn and blocks with diagnostics, at most 3 attempts; not-run instead of blocking when it cannot compile.
- UserPromptSubmit baseline, so a tree that was already red never loops.
- `/al-verify`: L1 compile and L2 analyzers with a grouped summary.
- SessionStart detects `alc` on Windows and installs dotnet 8 and the pinned `al` tool on Linux and in the cloud.
- Per-repo pin in `.claude/aldc-verify.json`.

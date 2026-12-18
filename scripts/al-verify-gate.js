#!/usr/bin/env node
'use strict';
// Stop / SubagentStop gate: compile the repo's AL projects when they changed in this turn.
// Errors -> exit 2 with the diagnostics on stderr, so Claude keeps fixing (under Copilot CLI, a JSON block).
// After maxAttempts blocked stops in a row it lets Claude stop and tells the user why.

const path = require('path');
const { spawnSync } = require('child_process');
const env = require('./lib/al-env');
const msg = require('./lib/messages');
const { t } = msg;

const MAX_LISTED = 40;
const HISTORY = 20;

function readStdin() {
  try { return JSON.parse(require('fs').readFileSync(0, 'utf8') || '{}'); } catch { return {}; }
}

const debug = (m) => { if (process.env.ALDC_VERIFY_DEBUG) process.stderr.write(`[aldc-verify] ${m}
`); };

function say(message) {
  process.stdout.write(JSON.stringify({ systemMessage: message }));
}

function formatErrors(root, results) {
  const lines = [];
  for (const r of results) {
    if (r.skipped) { lines.push(`- ${r.project.rel}: not-run (${r.skipped})`); continue; }
    for (const e of r.errors || []) {
      // alc prints paths relative to its cwd (the repo root) or absolute.
      const file = (e.file ? path.relative(root, path.resolve(root, e.file)) : r.project.rel).split(path.sep).join('/');
      lines.push(`${file}(${e.line},${e.col}): error ${e.code}: ${e.message}`);
    }
    if (r.exitCode !== 0 && !(r.errors || []).length) lines.push(t('alcNoDiag', r.project.rel, r.exitCode, r.tail));
  }
  const total = lines.length;
  return total > MAX_LISTED ? [...lines.slice(0, MAX_LISTED), t('andMore', total - MAX_LISTED)].join('\n') : lines.join('\n');
}

function summary(result) {
  return result.results
    .filter((r) => !r.skipped)
    .map((r) => t('projectSummary', r.project.manifest.name, r.errors.length, r.warnings.length, r.seconds.toFixed(1)))
    .join('; ');
}

// A subagent launched with isolation: worktree stops in its own linked worktree of the project:
// compile that worktree, not the main checkout (where nothing changed). Anything else: the project.
// Real, comparable paths: git prints long names, a Windows temp dir can be an 8.3 short name.
const real = (p) => { try { return require('fs').realpathSync.native(path.resolve(p)); } catch { return path.resolve(p); } };
const samePath = (a, b) => (process.platform === 'win32' ? real(a).toLowerCase() === real(b).toLowerCase() : real(a) === real(b));

function gateRoot(input) {
  const project = process.env.CLAUDE_PROJECT_DIR || input.cwd || process.cwd();
  if (input.hook_event_name !== 'SubagentStop' || !input.cwd) return project;
  const top = spawnSync('git', ['rev-parse', '--show-toplevel'], { cwd: input.cwd, encoding: 'utf8', timeout: 5000 });
  if (top.status !== 0) return project;
  const worktree = path.resolve(top.stdout.trim());
  if (samePath(worktree, project)) return project;
  const main = env.mainCheckout(worktree);
  return main && samePath(main, project) ? worktree : project;
}

// A worktree's own state is removed with the worktree: leave an audit line in the project's history too.
function auditWorktree(projectRoot, root, event) {
  if (root === projectRoot) return;
  const main = env.readState(projectRoot);
  env.writeState(projectRoot, { ...main, history: env.appendHistory(main, { ...event, worktree: path.relative(real(projectRoot), real(root)).split(path.sep).join('/') }, HISTORY) });
}

function main() {
  const input = readStdin();
  const projectRoot = process.env.CLAUDE_PROJECT_DIR || input.cwd || process.cwd();
  const root = gateRoot(input);
  if (root !== projectRoot) debug(`subagent worktree: ${root}`);
  const projects = env.findProjects(root);
  if (!projects.length) { debug('no projects'); return 0; }
  msg.init(root);

  const cfg = env.loadConfig(root);
  const state = env.readState(root);
  // Main session and each code-writing subagent keep their own attempt counter.
  const sub = input.hook_event_name === 'SubagentStop' ? String(input.agent_id || input.agent_type || 'subagent') : null;
  const subagents = { ...(state.subagents || {}) };
  const slot = sub ? { ...(subagents[sub] || {}) } : { attempts: state.attempts, releasedFp: state.releasedFp, lastBlockFp: state.lastBlockFp, lastListed: state.lastListed };
  if (sub ? input.stop_hook_active === false : !input.stop_hook_active) slot.attempts = 0;
  const who0 = sub ? t('whoSubagent', input.agent_type || sub) : t('whoClaude');

  const fp = env.fingerprint(root, projects, { bcMajor: env.targetBcMajor(cfg, projects), compiler: cfg.compiler });
  if (state.lastGreen === fp) {
    debug('fingerprint already green');
    // In a worktree, say so in the project's history: the subagent already compiled this exact tree green.
    auditWorktree(projectRoot, root, { status: 'green', cached: true, ...(sub ? { agent: input.agent_type || sub } : {}) });
    return 0;
  }
  // Unchanged since the turn started: whatever state the tree is in, Claude didn't cause it.
  if (state.turnBaseline && state.turnBaseline === fp) { debug('no AL changes in this turn'); return 0; }
  const max = Number(cfg.maxAttempts) || 3;
  // Already released (summary shown) on this exact tree: don't pay another compile to say the same thing.
  if ((slot.attempts || 0) >= max && slot.releasedFp === fp) { debug('already released on this tree'); return 0; }

  // Blocked before and nothing changed since: Claude chose not to (or can't) fix it.
  // Recompiling would only repeat the same errors, so release now with the saved list.
  if ((slot.attempts || 0) > 0 && slot.lastBlockFp === fp) {
    const fresh = env.readState(root);
    const next = { ...fresh, lastRun: new Date().toISOString(), history: env.appendHistory(fresh, { status: 'released', reason: t('noChangeAfterBlock'), attempt: slot.attempts, ...(sub ? { agent: input.agent_type || sub } : {}) }, HISTORY) };
    const released = { ...slot, attempts: max, releasedFp: fp };
    if (sub) next.subagents = { ...(fresh.subagents || {}), [sub]: released }; else Object.assign(next, { attempts: max, releasedFp: fp });
    env.writeState(root, next);
    say(t('releasedNoChange', who0, slot.lastListed || t('seeReport')));
    return 0;
  }

  const result = env.verifyAll(root, { analyzers: false });
  debug(`verifyAll: ${result.status}`);
  const who = result.compiler && !result.compiler.error
    ? `alc ${result.compiler.version}${result.compiler.pinned ? '' : t('unpinned')}`
    : 'alc';
  const now = new Date().toISOString();
  // Which file the diagnostics came from (alc's error log or the console), recorded with the event.
  const diagnostics = env.diagSourceOf(result.results);
  const save = (slotPatch, patch, compiled) => {
    const event = diagnostics ? { ...compiled, diagnostics } : compiled;
    // Re-read right before writing: another gate may have saved while we compiled.
    const fresh = env.readState(root);
    const next = { ...fresh, ...patch, lastRun: now, history: env.appendHistory(fresh, { ...event, ...(sub ? { agent: input.agent_type || sub } : {}) }, HISTORY) };
    if (sub) {
      Object.assign(subagents, fresh.subagents || {});
      subagents[sub] = { ...slot, ...slotPatch };
      // Keep only the most recent subagent slots.
      next.subagents = Object.fromEntries(Object.entries(subagents).slice(-10));
    } else {
      Object.assign(next, slotPatch);
    }
    env.writeState(root, next);
    auditWorktree(projectRoot, root, { ...event, ...(sub ? { agent: input.agent_type || sub } : {}) });
  };

  if (result.status === 'not-run') {
    save({}, {}, { status: 'not-run', reason: result.reason });
    say(t('gateNotRun', result.reason));
    return 0;
  }
  if (result.status === 'green') {
    const afterBlocks = slot.attempts || 0;
    save({ attempts: 0, releasedFp: null, lastBlockFp: null, lastListed: null }, { lastGreen: fp, ...(sub ? {} : { attempts: 0, releasedFp: null }) }, { status: 'green', afterBlocks });
    if (afterBlocks > 0) {
      // Green after this gate blocked: tell the model once, so its final answer reflects the
      // real result. The next stop sees lastGreen === fp and exits immediately.
      process.stdout.write(JSON.stringify({
        decision: 'block',
        reason: t('greenAfterBlockReason', result.bcMajor, who, summary(result)),
        systemMessage: t('greenAfterBlockSystem', afterBlocks, summary(result)),
      }));
      return 0;
    }
    say(t('green', result.bcMajor, who, summary(result)));
    return 0;
  }
  if (result.status === 'partial' || result.status === 'tool-failure') {
    // Not Claude's code to fix (missing symbols, compiler crash): report, don't loop.
    save({ attempts: 0 }, {}, { status: result.status });
    say(t('incomplete', result.status, formatErrors(root, result.results)));
    return 0;
  }

  const attempts = (slot.attempts || 0) + 1;
  const listed = formatErrors(root, result.results);
  const errorCodes = [...new Set(result.results.flatMap((r) => (r.errors || []).map((e) => e.code)))];
  if (attempts > max) {
    save({ attempts: max, releasedFp: fp }, {}, { status: 'released', attempt: attempts, errorCodes });
    say(t('releasedMax', who0, max, listed));
    return 0;
  }
  save({ attempts, lastBlockFp: fp, lastListed: listed.slice(0, 4000) }, {}, { status: 'blocked', attempt: attempts, errorCodes });
  const reason = t('blocked', result.bcMajor, who, attempts, max, listed);
  // Copilot CLI (1.0.124) shows a hook's exit 2 as a warning and lets the session end; it honours a JSON block.
  if (process.env.COPILOT_CLI) { process.stdout.write(JSON.stringify({ decision: 'block', reason })); return 0; }
  process.stderr.write(reason);
  return 2;
}

try {
  process.exitCode = main();
} catch (err) {
  // A broken gate must never trap the session.
  say(t('gateInternal', err && err.message));
  process.exitCode = 0;
}

'use strict';
// Copilot CLI loads this plugin and runs its hooks (checked with 1.0.124, offline, with a fake compiler).
// It differs from Claude Code in three ways these tests pin down:
// - a hook written as `command` + `args` is not run at all, and nothing says so;
// - a hook's exit 2 is shown as a warning and the session ends; a JSON `decision: block` is honoured;
// - a hook's context is read from the top level of its output only.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const env = require('../scripts/lib/al-env');
const { PLUGIN_ROOT, makeAlRepo, hookEnv, runScript, tempDir } = require('./helpers');

test('hooks.json: every hook is one command string, the form both hosts run', () => {
  const hooks = Object.values(JSON.parse(fs.readFileSync(path.join(PLUGIN_ROOT, 'hooks', 'hooks.json'), 'utf8')).hooks).flat().flatMap((g) => g.hooks);
  assert.equal(hooks.length, 5);
  for (const h of hooks) {
    assert.equal(h.args, undefined, `${h.command}: Copilot CLI does not run a hook with args`);
    const script = (h.command.match(/^node "\$\{CLAUDE_PLUGIN_ROOT\}\/scripts\/([\w-]+\.js)"$/) || [])[1];
    assert.ok(script && fs.existsSync(path.join(PLUGIN_ROOT, 'scripts', script)), h.command);
  }
});

// A fake alc: one AL0118 for every .al file that contains BROKEN, else one .app in the out folder.
// A script with a shebang; Windows cannot run one as a compiler path, so these two tests skip there.
function fakeAlc() {
  const file = path.join(tempDir('aldc-verify-alc-'), 'alc');
  fs.writeFileSync(file, `#!/usr/bin/env node
const fs = require('fs'), path = require('path');
const arg = (n) => (process.argv.find((a) => a.startsWith('/' + n + ':')) || '').slice(n.length + 2);
let errors = 0;
(function walk(d) { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name);
  if (e.isDirectory()) { if (!e.name.startsWith('.')) walk(p); }
  else if (e.name.endsWith('.al') && fs.readFileSync(p, 'utf8').includes('BROKEN')) { errors++; console.log(p + "(3,9): error AL0118: The name 'BROKEN' does not exist in the current context"); } } })(arg('project'));
if (!errors) fs.writeFileSync(path.join(arg('outfolder'), 'Fixture_Fixture App_1.0.0.0.app'), 'app');
process.exit(errors ? 1 : 0);
`);
  fs.chmodSync(file, 0o755);
  return file;
}
function brokenRepo() {
  const repo = makeAlRepo();
  fs.mkdirSync(path.join(repo, 'App', '.alpackages'));
  fs.writeFileSync(path.join(repo, 'App', '.alpackages', 'Microsoft_System_27.0.0.0.app'), 'symbols');
  fs.writeFileSync(path.join(repo, 'App', 'src', 'Broken.Codeunit.al'), 'codeunit 50101 "Broken"\n{\n    BROKEN;\n}\n');
  return repo;
}
const stop = (active) => ({ hook_event_name: 'Stop', stop_hook_active: active });
const posix = { skip: process.platform === 'win32' ? 'needs a script as compiler' : false };

test('gate: a red compile exits 2 with the errors on stderr (Claude Code)', posix, () => {
  const repo = brokenRepo();
  const r = runScript('al-verify-gate.js', { input: stop(false), env: hookEnv({ CLAUDE_PROJECT_DIR: repo, ALDC_VERIFY_ALC: fakeAlc() }) });
  assert.equal(r.code, 2);
  assert.equal(r.stdout, '');
  assert.match(r.stderr, /the AL compilation fails \(BC 27, .*attempt 1\/3\)[\s\S]*App\/src\/Broken\.Codeunit\.al\(3,9\): error AL0118/);
  assert.equal(env.readState(repo).history.at(-1).status, 'blocked');
});

test('gate: under Copilot CLI a red compile blocks with JSON, then goes green once fixed', posix, () => {
  const repo = brokenRepo(), alc = fakeAlc();
  const copilot = hookEnv({ CLAUDE_PROJECT_DIR: repo, ALDC_VERIFY_ALC: alc, COPILOT_CLI: '1' });
  const red = runScript('al-verify-gate.js', { input: stop(false), env: copilot });
  assert.equal(red.code, 0, 'exit 2 would only be a warning there');
  assert.equal(red.stderr, '');
  const out = JSON.parse(red.stdout);
  assert.equal(out.decision, 'block');
  assert.match(out.reason, /the AL compilation fails[\s\S]*error AL0118[\s\S]*When you have fixed them, just finish/);
  assert.deepEqual(env.readState(repo).history.map((h) => `${h.status}#${h.attempt}`), ['blocked#1']);

  fs.writeFileSync(path.join(repo, 'App', 'src', 'Broken.Codeunit.al'), 'codeunit 50101 "Broken"\n{\n}\n');
  const green = runScript('al-verify-gate.js', { input: stop(true), env: copilot });
  assert.equal(green.code, 0);
  assert.equal(JSON.parse(green.stdout).decision, 'block', 'green after a block is told to the model once');
  assert.deepEqual(env.readState(repo).history.map((h) => h.status), ['blocked', 'green']);
  assert.equal(runScript('al-verify-gate.js', { input: stop(true), env: copilot }).stdout, '', 'the next stop is free');
});

test('SessionStart: under Copilot CLI the context is also at the top level, and only there', () => {
  const repo = makeAlRepo(), home = tempDir('aldc-verify-home-');
  const run = (extra) => JSON.parse(runScript('ensure-al-toolchain.js', { env: hookEnv({ CLAUDE_PROJECT_DIR: repo, HOME: home, USERPROFILE: home, ALDC_VERIFY_ALC: process.execPath, ...extra }) }).stdout);
  const copilot = run({ COPILOT_CLI: '1' });
  assert.match(copilot.additionalContext, /^aldc-verify: AL compiler ready/);
  assert.equal(copilot.additionalContext, copilot.hookSpecificOutput.additionalContext);
  assert.ok(!('additionalContext' in run({})), 'Claude Code gets the output it always got');
});

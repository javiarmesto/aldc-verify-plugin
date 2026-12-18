'use strict';
// 0.4.4: diagnostics come from the JSON file alc writes with /errorlog:<file>, not from its console.
// The console is decoded with the system code page, so a path under a non-ASCII user name
// (C:\Users\JavierArmestoGonzále\...) arrived garbled; the error log is UTF-8.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const env = require('../scripts/lib/al-env');
const { makeAlRepo, hookEnv, runScript, tempDir } = require('./helpers');

// The shape alc 18.1 writes (checked with alc 18.1.43 on Windows).
const issue = (file, ruleId, severity, extra = {}) => ({
  ruleId,
  locations: [{ analysisTarget: [{ uri: file, region: { startLine: 9, startColumn: 13, endLine: 9, endColumn: 38 } }] }],
  shortMessage: `${ruleId} short`,
  fullMessage: `${ruleId} full`,
  properties: { severity, warningLevel: '1', defaultSeverity: severity, category: ruleId.startsWith('AL') ? 'Compiler' : 'Design', isEnabledByDefault: 'True', isSuppressedInSource: 'False', ...extra },
});
const logOf = (issues) => ({ version: '0.2', toolInfo: { toolName: 'Microsoft (R) AL Compiler', productVersion: '18.1.43', fileVersion: '18.1.43' }, issues });

function nonAsciiDir() {
  const dir = tempDir('aldc-verify-Gonzále-ñ-');
  fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
  return dir;
}

test('parseErrorLog: reads issues with their real non-ASCII path, a BOM and a file: URI', () => {
  const dir = nonAsciiDir();
  const al = path.join(dir, 'src', 'Señal.Codeunit.al');
  const file = path.join(dir, 'errorlog.json');
  fs.writeFileSync(file, '\ufeff' + JSON.stringify(logOf([
    issue(al, 'AL0118', 'Error'),
    issue(require('url').pathToFileURL(al).href, 'AA0136', 'Warning'),
    { ruleId: 'AL1022', shortMessage: 'project-level', properties: { severity: 'Error' } },
  ])), 'utf8');
  const log = env.parseErrorLog(file);
  assert.equal(log.suppressed, 0);
  assert.equal(log.diagnostics.length, 3);
  assert.deepEqual(log.diagnostics[0], { file: al, line: 9, col: 13, severity: 'error', code: 'AL0118', message: 'AL0118 short', category: 'Compiler' });
  assert.equal(log.diagnostics[1].file, al, 'a file: URI becomes the same path');
  assert.equal(log.diagnostics[1].severity, 'warning');
  assert.deepEqual(log.diagnostics[2], { file: '', line: 0, col: 0, severity: 'error', code: 'AL1022', message: 'project-level' });
});

test('parseErrorLog: an issue suppressed in source is counted, not listed', () => {
  const file = path.join(tempDir(), 'errorlog.json');
  fs.writeFileSync(file, JSON.stringify(logOf([issue('a.al', 'AA0137', 'Warning', { isSuppressedInSource: 'True' }), issue('a.al', 'AA0136', 'Warning')])));
  const log = env.parseErrorLog(file);
  assert.equal(log.suppressed, 1);
  assert.deepEqual(log.diagnostics.map((d) => d.code), ['AA0136']);
});

test('parseErrorLog: null for a missing file, broken JSON or another shape', () => {
  const dir = tempDir();
  assert.equal(env.parseErrorLog(path.join(dir, 'none.json')), null);
  fs.writeFileSync(path.join(dir, 'broken.json'), '{"issues": [');
  assert.equal(env.parseErrorLog(path.join(dir, 'broken.json')), null);
  fs.writeFileSync(path.join(dir, 'other.json'), '{"runs": []}');
  assert.equal(env.parseErrorLog(path.join(dir, 'other.json')), null);
});

// A fake alc run as `node fake.js <alc args>`, so it works on every platform. It prints what a real
// alc prints on a Windows console with a non-ASCII user name (the path garbled) and, depending on
// MODE, writes the error log: 'log' a correct one, 'none' nothing, 'empty' a log with no issue.
function fakeAlc(mode) {
  const file = path.join(tempDir('aldc-verify-alc-'), 'fake-alc.js');
  fs.writeFileSync(file, `
const fs = require('fs'), path = require('path');
const arg = (n) => (process.argv.find((a) => a.startsWith('/' + n + ':')) || '').slice(n.length + 2);
const al = path.join(arg('project'), 'src', 'Hello.Codeunit.al');
console.log(al.replace(/[^\\x00-\\x7f]/g, '\\ufffd') + "(3,9): error AL0118: The name 'BROKEN' does not exist in the current context");
const log = arg('errorlog');
const issues = ${JSON.stringify(mode)} === 'log' ? [{ ruleId: 'AL0118', locations: [{ analysisTarget: [{ uri: al, region: { startLine: 3, startColumn: 9, endLine: 3, endColumn: 15 } }] }],
  shortMessage: "The name 'BROKEN' does not exist in the current context", properties: { severity: 'Error', category: 'Compiler', isSuppressedInSource: 'False' } }] : [];
if (${JSON.stringify(mode)} !== 'none' && log) fs.writeFileSync(log, JSON.stringify({ version: '0.2', issues }));
process.exit(1);
`);
  return { cmd: process.execPath, args: [file] };
}

function compileNonAscii(mode) {
  const dir = nonAsciiDir();
  fs.writeFileSync(path.join(dir, 'src', 'Hello.Codeunit.al'), 'codeunit 50100 "Hello"\n{\n    BROKEN;\n}\n');
  const out = path.join(tempDir(), 'out');
  const r = env.compileProject(fakeAlc(mode), { dir }, { outDir: out, cacheDir: tempDir(), cwd: dir });
  return { r, al: path.join(dir, 'src', 'Hello.Codeunit.al'), out };
}

test('compileProject: passes /errorlog and takes the error from it, with the real path', () => {
  const { r, al, out } = compileNonAscii('log');
  assert.equal(r.diagSource, 'errorlog');
  assert.equal(r.errorLog, path.join(out, 'errorlog.json'));
  assert.equal(r.errors.length, 1);
  assert.equal(r.errors[0].file, al, 'not the garbled console path');
  assert.equal(r.errors[0].code, 'AL0118');
  assert.deepEqual([r.errors[0].line, r.errors[0].col], [3, 9]);
});

test('compileProject: without an error log it falls back to the console and says so', () => {
  const { r, al } = compileNonAscii('none');
  assert.equal(r.diagSource, 'console');
  assert.equal(r.errorLog, null);
  assert.equal(r.errors.length, 1);
  assert.equal(r.errors[0].code, 'AL0118');
  assert.notEqual(r.errors[0].file, al, 'the console path is the garbled one');
});

test('compileProject: a log without errors cannot hide the errors the console shows', () => {
  const { r } = compileNonAscii('empty');
  assert.equal(r.diagSource, 'errorlog+console');
  assert.deepEqual(r.errors.map((e) => e.code), ['AL0118']);
});

test('diagSourceOf: one source, mixed, or null when nothing compiled', () => {
  assert.equal(env.diagSourceOf([{ diagSource: 'errorlog' }, { skipped: 'x' }, { diagSource: 'errorlog' }]), 'errorlog');
  assert.equal(env.diagSourceOf([{ diagSource: 'console' }]), 'console');
  assert.equal(env.diagSourceOf([{ diagSource: 'errorlog' }, { diagSource: 'console' }]), 'mixed');
  assert.equal(env.diagSourceOf([{ diagSource: 'errorlog+console' }]), 'mixed');
  assert.equal(env.diagSourceOf([{ skipped: 'x' }]), null);
});

// End to end through al-verify.js and the gate: the compiler path must be an executable, which a
// script is not on Windows (as in copilot.test.js), so these run on Linux and macOS.
const posix = { skip: process.platform === 'win32' ? 'needs a script as compiler' : false };

function shebangAlc() {
  const { args } = fakeAlc('log');
  const file = path.join(path.dirname(args[0]), 'alc');
  fs.writeFileSync(file, `#!/usr/bin/env node\n${fs.readFileSync(args[0], 'utf8')}`);
  fs.chmodSync(file, 0o755);
  return file;
}
function brokenRepo() {
  const repo = makeAlRepo();
  fs.mkdirSync(path.join(repo, 'App', '.alpackages'));
  fs.writeFileSync(path.join(repo, 'App', '.alpackages', 'Microsoft_System_27.0.0.0.app'), 'symbols');
  return repo;
}

test('al-verify: last-report.json names the source and keeps the error log beside state.json', posix, () => {
  const repo = brokenRepo();
  const r = runScript('al-verify.js', { env: hookEnv({ CLAUDE_PROJECT_DIR: repo, ALDC_VERIFY_ALC: shebangAlc() }) });
  assert.equal(r.code, 1, r.stdout);
  const report = JSON.parse(fs.readFileSync(path.join(repo, '.claude', '.aldc-verify', 'last-report.json'), 'utf8'));
  assert.equal(report.diagnostics, 'errorlog');
  const p = report.projects[0];
  assert.equal(p.diagnostics, 'errorlog');
  assert.equal(p.errorLog, '.claude/.aldc-verify/errorlogs/App.errorLog.json');
  assert.ok(fs.existsSync(path.join(repo, p.errorLog)));
  assert.equal(p.errors[0].file, 'App/src/Hello.Codeunit.al');
  assert.equal(p.errors[0].code, 'AL0118');
});

test('gate: a blocked compile records errorCodes and where they were read', posix, () => {
  const repo = brokenRepo();
  const r = runScript('al-verify-gate.js', { input: { hook_event_name: 'Stop', stop_hook_active: false }, env: hookEnv({ CLAUDE_PROJECT_DIR: repo, ALDC_VERIFY_ALC: shebangAlc() }) });
  assert.equal(r.code, 2, r.stderr);
  assert.match(r.stderr, /App\/src\/Hello\.Codeunit\.al\(3,9\): error AL0118/);
  const last = JSON.parse(fs.readFileSync(path.join(repo, '.claude', '.aldc-verify', 'state.json'), 'utf8')).history.at(-1);
  assert.equal(last.status, 'blocked');
  assert.deepEqual(last.errorCodes, ['AL0118']);
  assert.equal(last.diagnostics, 'errorlog');
});

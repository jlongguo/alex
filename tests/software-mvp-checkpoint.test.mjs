import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdtemp, readFile, readdir, rm, symlink, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {buildSoftwareMvpCheckpoint} from '../scripts/software-mvp-checkpoint.mjs';

async function fixture(t) {
  const cwd = await mkdtemp(join(tmpdir(), 'alex-checkpoint-test-'));
  t.after(() => rm(cwd, {recursive: true, force: true}));
  const git = (...args) => execFileSync('git', args, {cwd, encoding: 'utf8'});
  git('init', '-q');
  await writeFile(join(cwd, 'tracked.txt'), 'committed content');
  git('add', 'tracked.txt');
  git('-c','user.name=Test','-c','user.email=test@example.invalid','-c','commit.gpgsign=false','commit','-qm','fixture');
  return {cwd, commit: git('rev-parse', 'HEAD').trim()};
}

test('offline checkpoint pins commit and bytes, excluding untracked and modified data', async t => {
  const {cwd, commit} = await fixture(t);
  await writeFile(join(cwd, 'tracked.txt'), 'uncommitted content');
  await writeFile(join(cwd, '.env'), 'untracked local secret fixture');
  const first = await buildSoftwareMvpCheckpoint({cwd, commit, output:'first.tar'});
  const second = await buildSoftwareMvpCheckpoint({cwd, commit, output:'second.tar'});
  assert.deepEqual(first, second);
  const tar = await readFile(join(cwd,'first.tar'));
  assert.equal(first.commit, commit);
  assert.equal(execFileSync('git',['get-tar-commit-id'],{input:tar,encoding:'utf8'}).trim(), commit);
  assert.equal(first.archiveSha256, createHash('sha256').update(tar).digest('hex'));
  assert.equal(first.archiveBytes, tar.length);
  assert.ok(tar.includes('committed content'));
  assert.ok(!tar.includes('uncommitted content'));
  assert.ok(!tar.includes('untracked local secret fixture'));
  assert.equal(first.releaseApproved, false);
  assert.equal(first.deploymentPerformed, false);
  assert.equal(first.physicalSafetyCertified, false);
  assert.equal(first.automatedEvidence, 'not-evaluated-by-this-command');
  assert.deepEqual(first.outstandingRuntimeEvidence, ['provider-voice','real-acoustic-io','full-voice-turn','voice-soak']);
});

test('rejects ambiguous or drifted commits, refuses existing files and symlinks', async t => {
  const {cwd, commit} = await fixture(t);
  const build = (sha, output='candidate.tar') => buildSoftwareMvpCheckpoint({cwd, commit:sha, output});
  await assert.rejects(build('HEAD'), /CHECKPOINT_FULL_COMMIT_REQUIRED/);
  await assert.rejects(build('a'.repeat(40)), /CHECKPOINT_HEAD_MISMATCH/);
  await assert.rejects(build(commit,'candidate.zip'), /CHECKPOINT_TAR_PATH_REQUIRED/);
  await assert.rejects(readFile(join(cwd,'candidate.tar')), {code:'ENOENT'});
  await writeFile(join(cwd,'candidate.tar'),'do not overwrite');
  await symlink('candidate.tar',join(cwd,'link.tar'));
  await assert.rejects(build(commit), {code:'EEXIST'});
  await assert.rejects(build(commit,'link.tar'), {code:'EEXIST'});
  assert.equal(await readFile(join(cwd,'candidate.tar'),'utf8'),'do not overwrite');
  assert.ok(!(await readdir(cwd)).some(name=>name.startsWith('.alex-mvp-')));
});

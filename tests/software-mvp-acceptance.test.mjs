import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdtemp, readFile, rm, symlink, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {acceptSoftwareMvp,verifySoftwareMvpArchive} from '../scripts/software-mvp-acceptance.mjs';
import {buildSoftwareMvpCheckpoint} from '../scripts/software-mvp-checkpoint.mjs';

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

async function setup(t, {withSymlink = false} = {}) {
  const cwd = await mkdtemp(join(tmpdir(), 'alex-accept-fixture-'));
  t.after(() => rm(cwd, {recursive:true, force:true}));
  const git = (...args) => execFileSync('git', args, {cwd, encoding:'utf8'});
  git('init', '-q');
  await writeFile(join(cwd, 'sample.txt'), 'reviewed content');
  if (withSymlink) await symlink('sample.txt', join(cwd, 'tracked-link'));
  git('add', '.');
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid',
    '-c', 'commit.gpgsign=false', 'commit', '-qm', 'fixture');
  const commit = git('rev-parse', 'HEAD').trim();
  const archive = 'candidate.tar';
  const result = await buildSoftwareMvpCheckpoint({cwd, commit, output:archive});
  return {cwd, commit, archive, digest:result.archiveSha256};
}

test('archive verification binds SHA-256 to the reviewed HEAD and ignores dirty files', async t => {
  const input = await setup(t);
  const artifact = join(input.cwd, input.archive);
  await writeFile(join(input.cwd, 'sample.txt'), 'dirty edit');
  await writeFile(join(input.cwd, '.env'), 'untracked');
  const verified = await verifySoftwareMvpArchive(input);
  assert.deepEqual(verified, await readFile(artifact));
  assert.equal(sha256(verified), input.digest);
  assert.ok(!verified.includes('dirty edit'));
  await assert.rejects(verifySoftwareMvpArchive({...input, commit:'HEAD'}), /FULL_COMMIT_REQUIRED/);
  await assert.rejects(verifySoftwareMvpArchive({...input, commit:'c'.repeat(40)}), /HEAD_MISMATCH/);
});

test('tampering is rejected even when a new matching checksum is provided', async t => {
  const input = await setup(t);
  const dest = join(input.cwd, input.archive);
  const data = await readFile(dest);
  const offset = data.indexOf('reviewed content');
  assert.ok(offset >= 0);
  data[offset] ^= 1;
  await writeFile(dest, data);
  await assert.rejects(verifySoftwareMvpArchive(input), /DIGEST_MISMATCH/);
  await assert.rejects(verifySoftwareMvpArchive({...input, digest:sha256(data)}), /NOT_FROM_HEAD/);
  await writeFile(dest, data.subarray(0, 512));
  await assert.rejects(verifySoftwareMvpArchive(input), /ARCHIVE_SIZE/);
});

test('rejects symlink archives and tracked symlinks before extraction', async t => {
  const input = await setup(t);
  await symlink(input.archive, join(input.cwd, 'symlink.tar'));
  await assert.rejects(verifySoftwareMvpArchive({...input, archive:'symlink.tar'}), {code:'ELOOP'});
  const unsafe = await setup(t, {withSymlink:true});
  await assert.rejects(verifySoftwareMvpArchive(unsafe), /UNSAFE_TRACKED_ENTRY/);
});


test('R100 optional portable export rejects invalid or existing destinations before building', async t => {
  const input=await setup(t);
  await assert.rejects(acceptSoftwareMvp({...input,runtimeArchive:'runtime.zip'}),/RUNTIME_TAR_REQUIRED/);
  const previous=Buffer.from('keep this trial archive unchanged');
  await writeFile(join(input.cwd,'runtime.tar'),previous);
  await assert.rejects(acceptSoftwareMvp({...input,runtimeArchive:'runtime.tar'}),/RUNTIME_OUTPUT_EXISTS/);
  assert.deepEqual(await readFile(join(input.cwd,'runtime.tar')),previous);
});

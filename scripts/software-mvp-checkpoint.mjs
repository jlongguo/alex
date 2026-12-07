#!/usr/bin/env node
// Offline source snapshot only; not a release approval or runtime evidence.
import {execFile as execFileCallback} from 'node:child_process';
import {createHash} from 'node:crypto';
import {link, mkdtemp, rm, writeFile} from 'node:fs/promises';
import {dirname, join, resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {promisify} from 'node:util';

const execFile = promisify(execFileCallback);

export async function buildSoftwareMvpCheckpoint({commit, output, cwd = process.cwd()}) {
  if (typeof commit !== 'string' || !/^[0-9a-f]{40}$/.test(commit)) {
    throw new Error('CHECKPOINT_FULL_COMMIT_REQUIRED');
  }
  if (typeof output !== 'string' || !output.endsWith('.tar')) {
    throw new Error('CHECKPOINT_TAR_PATH_REQUIRED');
  }
  const destination = resolve(cwd, output);
  const git = args => execFile('git', ['--no-replace-objects', ...args],
    {cwd, encoding: 'buffer', maxBuffer: 32 * 1024 * 1024});
  const {stdout: head} = await git(['rev-parse', '--verify', 'HEAD^{commit}']);
  if (head.toString('ascii').trim() !== commit) throw new Error('CHECKPOINT_HEAD_MISMATCH');
  const {stdout: archive} = await git(['archive', '--format=tar', '--prefix=alex/', commit]);
  const directory = await mkdtemp(join(dirname(destination), '.alex-mvp-'));
  try {
    const temporary = join(directory, 'candidate.tar');
    await writeFile(temporary, archive, {flag: 'wx', mode: 0o600});
    // Atomic, exclusive publication to the local destination.
    await link(temporary, destination);
  } finally {
    await rm(directory, {recursive: true, force: true});
  }
  return {
    schema: 'alex.dev/offline-software-checkpoint/v1',
    scope: 'offline-software-review-only',
    commit,
    archiveBytes: archive.length,
    archiveSha256: createHash('sha256').update(archive).digest('hex'),
    automatedEvidence: 'not-evaluated-by-this-command',
    outstandingRuntimeEvidence: ['provider-voice', 'real-acoustic-io', 'full-voice-turn', 'voice-soak'],
    releaseApproved: false,
    deploymentPerformed: false,
    physicalSafetyCertified: false,
  };
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    if (process.argv.length !== 4) throw new Error('USAGE: npm run software:mvp -- <full-commit> <new-path.tar>');
    const result = await buildSoftwareMvpCheckpoint({commit: process.argv[2], output: process.argv[3]});
    console.log(JSON.stringify(result, null, 2));
  } catch (error) {
    console.error(error.code === 'EEXIST' ? 'CHECKPOINT_DESTINATION_EXISTS' :
      /^(CHECKPOINT_|USAGE:)/.test(error.message) ? error.message : 'CHECKPOINT_ARCHIVE_FAILED');
    process.exitCode = 1;
  }
}

#!/usr/bin/env node
// Accept only an archive made from the exact reviewed checkout, not arbitrary tar files.
import {execFile as execFileCallback} from 'node:child_process';
import {createHash} from 'node:crypto';
import {constants} from 'node:fs';
import {mkdir, mkdtemp, open, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {promisify} from 'node:util';

const execFile = promisify(execFileCallback);
const maxArchive = 32 * 1024 * 1024;
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

export async function verifySoftwareMvpArchive({commit, archive, digest, cwd = process.cwd()}) {
  if (!/^[0-9a-f]{40}$/.test(commit ?? '')) throw Error('ACCEPTANCE_FULL_COMMIT_REQUIRED');
  if (!/^[0-9a-f]{64}$/.test(digest ?? '')) throw Error('ACCEPTANCE_SHA256_REQUIRED');
  if (typeof archive !== 'string' || !archive.endsWith('.tar')) throw Error('ACCEPTANCE_TAR_REQUIRED');
  const git = args => execFile('git', ['--no-replace-objects', ...args], {
    cwd, encoding: 'buffer', maxBuffer: maxArchive, timeout: 20000,
    env: {PATH: process.env.PATH, LANG: 'C', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null'},
  }).then(result => result.stdout);

  const head = await git(['rev-parse', '--verify', 'HEAD^{commit}']);
  if (head.toString('ascii').trim() !== commit) throw Error('ACCEPTANCE_HEAD_MISMATCH');
  const tree = (await git(['ls-tree', '-rz', '--full-tree', commit])).toString('utf8');
  // Do not let an archive install write or follow tracked symlinks or submodules.
  if (tree.split('\0').filter(Boolean).some(entry => !/^100(?:644|755) blob /.test(entry))) {
    throw Error('ACCEPTANCE_UNSAFE_TRACKED_ENTRY');
  }
  const canonical = await git(['archive', '--format=tar', '--prefix=alex/', commit]);
  if (!canonical.length || canonical.length > maxArchive) throw Error('ACCEPTANCE_ARCHIVE_SIZE');
  const file = await open(resolve(cwd, archive), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await file.stat();
    if (!info.isFile() || info.size !== canonical.length) throw Error('ACCEPTANCE_ARCHIVE_SIZE');
    const candidate = Buffer.alloc(info.size);
    for (let offset = 0; offset < candidate.length;) {
      const {bytesRead} = await file.read(candidate, offset, candidate.length - offset, offset);
      if (!bytesRead) throw Error('ACCEPTANCE_ARCHIVE_SIZE');
      offset += bytesRead;
    }
    if ((await file.stat()).size !== candidate.length) throw Error('ACCEPTANCE_ARCHIVE_SIZE');
    if (sha256(candidate) !== digest) throw Error('ACCEPTANCE_DIGEST_MISMATCH');
    if (!candidate.equals(canonical)) throw Error('ACCEPTANCE_ARCHIVE_NOT_FROM_HEAD');
  } finally {
    await file.close();
  }
  // Return the verified Git-generated buffer, never a pathname read a second time.
  return canonical;
}

export async function acceptSoftwareMvp({commit, archive, digest, cwd = process.cwd()}) {
  const canonical = await verifySoftwareMvpArchive({commit, archive, digest, cwd});
  const scratch = await mkdtemp(join(tmpdir(), 'alex-mvp-acceptance-'));
  try {
    const home = join(scratch, 'home');
    await mkdir(home, {mode: 0o700});
    const env = {
      PATH: process.env.PATH, HOME: home, TMPDIR: scratch, LANG: 'C',
      COREPACK_HOME: join(home, 'corepack'), COREPACK_ENABLE_DOWNLOAD_PROMPT: '0',
      XDG_CACHE_HOME: join(home, 'cache'), XDG_CONFIG_HOME: join(home, 'config'),
    };
    const packed = join(scratch, 'verified.tar');
    await writeFile(packed, canonical, {mode: 0o600, flag: 'wx'});
    // A public registry may be reached through an anonymous transport proxy.
    // Never pass registry tokens, .npmrc, proxies or private CA overrides to Alex.
    const installEnv = {...env, NODE_USE_ENV_PROXY: '1'};
    for (const key of ['HTTP_PROXY', 'HTTPS_PROXY', 'http_proxy', 'https_proxy']) {
      try {
        const value = new URL(process.env[key]);
        if (!['http:', 'https:'].includes(value.protocol) || value.username || value.password ||
            value.pathname !== '/' || value.search || value.hash) continue;
        installEnv[key] = value.href;
      } catch {}
    }
    if (process.env.NODE_EXTRA_CA_CERTS) {
      installEnv.NODE_EXTRA_CA_CERTS = process.env.NODE_EXTRA_CA_CERTS;
    }
    async function stage(name, executable, args, directory, timeout, childEnv = env) {
      try {
        return await execFile(executable, args, {cwd: directory, env: childEnv, timeout,
          maxBuffer: 1024 * 1024, encoding: 'utf8'});
      } catch (error) {
        // Do not print raw child logs, credentials or paths in evidence.
        throw Error(`ACCEPTANCE_STAGE_FAILED:${name}`, {cause:error});
      }
    }
    await stage('extract', 'tar', ['-xf', packed], scratch, 20000);
    const extracted = join(scratch, 'alex');
    await stage('locked-install', 'corepack', ['pnpm','install','--frozen-lockfile','--ignore-scripts'], extracted, 120000, installEnv);
    await stage('build', 'corepack', ['pnpm','run','build'], extracted, 90000, {...env, COREPACK_ENABLE_NETWORK: '0'});
    const result = await stage('isolated-workspace', process.execPath,
      ['--test','--test-reporter=tap','tests/r91-local-workspace.test.mjs'], extracted, 65000);
    if (!/^# tests 5$/m.test(result.stdout) || !/^# pass 5$/m.test(result.stdout) ||
        !/^# fail 0$/m.test(result.stdout) || !/^# skipped 0$/m.test(result.stdout) ||
        !/^# todo 0$/m.test(result.stdout)) throw Error('ACCEPTANCE_INCOMPLETE_WORKSPACE_EVIDENCE');
    return {
      schema: 'alex.dev/offline-software-acceptance/v1',
      scope: 'isolated-offline-software-review-only',
      commit, archiveSha256: digest, archiveBytes: canonical.length,
      checks: ['archive-identity', 'locked-install', 'build', 'isolated-family-login-and-restore',
        'corrupt-restore-and-path-rejection', 'offline-courses-progress-and-story-recovery',
        'restored-sibling-isolation', 'local-port-conflict-and-recovery', 'read-only-backup-discovery'],
      localWorkspaceTestsPassed: 5,
      runtimeEvidence: 'not-tested',
      releaseApproved: false, deploymentPerformed: false, physicalSafetyCertified: false,
    };
  } finally {
    await rm(scratch, {recursive: true, force: true});
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    if (process.argv.length !== 5) {
      throw Error('USAGE: npm run software:mvp-accept -- <full-commit> <candidate.tar> <expected-sha256>');
    }
    const [commit, archive, digest] = process.argv.slice(2);
    console.log(JSON.stringify(await acceptSoftwareMvp({commit, archive, digest}), null, 2));
  } catch (error) {
    console.error(/^(ACCEPTANCE_|USAGE:)/.test(error.message) ? error.message : 'ACCEPTANCE_INPUT_OR_TOOL_FAILED');
    process.exitCode = 1;
  }
}

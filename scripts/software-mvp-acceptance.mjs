#!/usr/bin/env node
// Accept only an archive made from the exact reviewed checkout, not arbitrary tar files.
import {execFile as execFileCallback} from 'node:child_process';
import {createHash} from 'node:crypto';
import {constants} from 'node:fs';
import {cp, lstat, mkdir, mkdtemp, open, readFile, readdir, rm, writeFile} from 'node:fs/promises';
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

export async function acceptSoftwareMvp({commit, archive, digest, runtimeArchive, cwd = process.cwd()}) {
  if (runtimeArchive !== undefined && (typeof runtimeArchive !== 'string' || !runtimeArchive.endsWith('.tar'))) {
    throw Error('ACCEPTANCE_RUNTIME_TAR_REQUIRED');
  }
  if (runtimeArchive !== undefined) {
    try {
      await lstat(resolve(cwd,runtimeArchive));
      throw Error('ACCEPTANCE_RUNTIME_OUTPUT_EXISTS');
    } catch(error) {
      if(error.code!=='ENOENT')throw error;
    }
  }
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
    let runDirectory = extracted, runtimeBytes;
    if (runtimeArchive !== undefined) {
      const staged = join(scratch, 'alex-offline');
      await mkdir(join(staged, 'scripts'), {recursive:true,mode:0o700});
      for (const folder of ['dist','public']) {
        await cp(join(extracted,folder),join(staged,folder),{recursive:true});
      }
      for (const name of await readdir(join(extracted,'scripts'))) {
        if (/^[a-z0-9-]+\.mjs$/.test(name) && !name.startsWith('software-mvp-')) {
          await cp(join(extracted,'scripts',name),join(staged,'scripts',name));
        }
      }
      await writeFile(join(staged,'package.json'),JSON.stringify({
        name:'alex-offline-review',private:true,type:'module',engines:{node:'>=22'},
      })+'\n');
      await writeFile(join(staged,'SOURCE_COMMIT'),commit+'\n');
      await writeFile(join(staged,'LOCAL_WORKSPACE.md'),[
        '# Alex 离线软件试用包',
        '需要 Node.js 22 或更新版本。无须安装项目依赖。',
        '在 Bash/zsh 中运行以下命令，用空的新目录和测试账号：',
        '',
        '```bash',
        'node scripts/local-workspace.mjs init "$HOME/alex-family"',
        "printf 'Alex 家长密码: '; IFS= read -r -s ALEX_PARENT_PASSWORD; printf '\\n'",
        'export ALEX_PARENT_PASSWORD',
        'node scripts/local-workspace.mjs start "$HOME/alex-family"',
        'unset ALEX_PARENT_PASSWORD',
        '```',
        '密码至少 12 字符。打开终端显示的本机地址；已初始化的目录不要再次 init。',
        '默认不保存聊天和课程完成记录；停机或重启后会消失，也不会进入备份。儿童档案和 PIN 仍保存在工作区。',
        '如家长明确选择连同对话原文保存学习进度，可在 start 时设置 ALEX_CONVERSATION_PERSIST=1。',
        '停机后，可直接备份到工作区之外。先用 `mkdir -m 700 "$HOME/alex-saved-backups"` 创建私有父目录一次，再运行：',
        '`node scripts/local-workspace.mjs backup-to "$HOME/alex-family" "$HOME/alex-saved-backups/first"`',
        '备份不是加密文件；若离开设备，请存放到自己控制的加密位置。',
        '若复制失败而没有完成清单，该目录不能用于恢复。停机后改用新的备份名重试。',
        '无法启动时，用 `node scripts/local-workspace.mjs check "$HOME/alex-family"` 只读检查。',
        'lock-held 表示检测到进程占用，lock-review-required 表示需要人工确认；命令不会清锁。',
        '原工作区丢失时，使用仍在的备份目录（含清单和状态文件）：',
        '`node scripts/local-workspace.mjs restore-from "$HOME/alex-saved-backups/first" "$HOME/alex-recovered"`',
        '恢复到全新目录，不覆盖其他工作区。恢复后用上面的 start 命令启动新目录。',
        '本包只用于本地软件评审，不是发布许可，不含真实家庭数据。',
        '',
      ].join('\n'));
      const portable = join(scratch,'runtime.tar');
      await stage('runtime-pack','tar',['-cf',portable,'alex-offline'],scratch,20000);
      const clean = join(scratch,'runtime-check');
      await mkdir(clean,{mode:0o700});
      await stage('runtime-extract','tar',['-xf',portable],clean,20000);
      runDirectory = join(clean,'alex-offline');
      const entries = (await readdir(runDirectory)).sort().join(',');
      if (entries !== 'LOCAL_WORKSPACE.md,SOURCE_COMMIT,dist,package.json,public,scripts') {
        throw Error('ACCEPTANCE_UNEXPECTED_RUNTIME_LAYOUT');
      }
      // The packaged entry point must work without Git, node_modules or build tools.
      // The synthetic test itself is copied after extraction; it stays out of the artifact.
      await mkdir(join(runDirectory,'tests'),{mode:0o700});
      for (const testFile of ['r91-local-workspace.test.mjs','r43-offline-backup-cli.test.mjs']) {
        await cp(join(extracted,'tests',testFile),join(runDirectory,'tests',testFile));
      }
      runtimeBytes = await readFile(portable);
      if (runtimeBytes.length === 0 || runtimeBytes.length > maxArchive) throw Error('ACCEPTANCE_RUNTIME_ARCHIVE_SIZE');
    }
    const expectedWorkspaceTests = 12, expectedBackupTests = 6;
    async function requireAllTests(name, file, expected) {
      const result = await stage(name, process.execPath,
        ['--test','--test-reporter=tap','tests/'+file], runDirectory, 65000);
      const summaryCount = key => Number(result.stdout.match(new RegExp('^# '+key+' (\\d+)$','m'))?.[1]);
      if (summaryCount('tests') !== expected || summaryCount('pass') !== expected ||
          !/^# fail 0$/m.test(result.stdout) || !/^# skipped 0$/m.test(result.stdout) ||
          !/^# todo 0$/m.test(result.stdout)) throw Error('ACCEPTANCE_INCOMPLETE_WORKSPACE_EVIDENCE');
    }
    await requireAllTests('isolated-workspace','r91-local-workspace.test.mjs',expectedWorkspaceTests);
    await requireAllTests('isolated-backup-cli','r43-offline-backup-cli.test.mjs',expectedBackupTests);
    let runtime;
    if (runtimeBytes) {
      try{
        await writeFile(resolve(cwd,runtimeArchive),runtimeBytes,{mode:0o600,flag:'wx'});
      }catch(error){
        throw Error(error.code==='EEXIST'?'ACCEPTANCE_RUNTIME_OUTPUT_EXISTS':'ACCEPTANCE_RUNTIME_OUTPUT_FAILED',{cause:error});
      }
      runtime={archiveSha256:sha256(runtimeBytes),archiveBytes:runtimeBytes.length,
        workspaceTestsPassed:expectedWorkspaceTests,backupCliTestsPassed:expectedBackupTests,
        projectDependencyInstallRequiredOnTarget:false};
    }
    return {
      schema: 'alex.dev/offline-software-acceptance/v1',
      scope: 'isolated-offline-software-review-only',
      commit, archiveSha256: digest, archiveBytes: canonical.length,
      checks: ['archive-identity', 'locked-install', 'build', 'isolated-family-login-and-restore',
        'corrupt-restore-and-path-rejection', 'offline-courses-progress-and-story-recovery',
        'restored-sibling-isolation', 'local-port-conflict-and-recovery', 'read-only-backup-discovery',
        'standalone-private-backup-export', 'standalone-backup-recovery-without-original-workspace',
        'restored-unassigned-course-journey-totals', 'read-only-local-crash-lock-diagnostics',
        'default-conversation-and-progress-are-not-backed-up', 'local-launch-preflight-without-exposing-parent-password',
        'failed-backup-is-not-verifiable-or-restorable', 'backup-copies-one-file-at-a-time', 'launcher-crash-stops-local-server',
        'startup-failure-releases-only-its-writer-lease', 'startup-cancellation-allows-restart',
        'restore-pins-verified-backup', 'recovery-audit-pins-verified-backup'],
      localWorkspaceTestsPassed: expectedWorkspaceTests, backupCliTestsPassed: expectedBackupTests,
      ...(runtime?{portableRuntime:runtime}:{}),
      runtimeEvidence: 'not-tested',
      releaseApproved: false, deploymentPerformed: false, physicalSafetyCertified: false,
    };
  } finally {
    await rm(scratch, {recursive: true, force: true});
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const [commit, archive, digest, flag, runtimeArchive] = process.argv.slice(2);
    if (process.argv.length !== 5 && !(process.argv.length===7 && flag==='--runtime-tar' && runtimeArchive)) {
      throw Error('USAGE: npm run software:mvp-accept -- <full-commit> <candidate.tar> <expected-sha256> [--runtime-tar <new.tar>]');
    }
    console.log(JSON.stringify(await acceptSoftwareMvp({commit, archive, digest, runtimeArchive}), null, 2));
  } catch (error) {
    console.error(/^(ACCEPTANCE_|USAGE:)/.test(error.message) ? error.message : 'ACCEPTANCE_INPUT_OR_TOOL_FAILED');
    process.exitCode = 1;
  }
}

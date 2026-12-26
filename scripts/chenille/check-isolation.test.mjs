/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';

/** Run the actual CLI in a disposable repository without depending on a vendor tag or developer Git identity. */
function fixture(t) {
	const cwd = mkdtempSync(join(tmpdir(), 'chenille-isolation-'));
	t.after(() => rmSync(cwd, { recursive: true, force: true }));
	const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_') && key !== 'CHENILLE_BASE'));
	const options = { cwd, encoding: 'utf8', env };
	const git = (...args) => execFileSync('git', args, options).trim();
	const write = (path, content) => {
		mkdirSync(dirname(join(cwd, path)), { recursive: true });
		writeFileSync(join(cwd, path), content);
	};
	git('init', '-q');
	git('config', 'core.autocrlf', 'false');
	write('package.json', '{"version":"1.0.0"}\n');
	write('hook.ts', 'original\n');
	write('lock.yaml', 'original\n');
	write('extra/upstream.txt', 'original\n');
	git('add', '.');
	const sourceCommit = 'a'.repeat(40);
	git('-c', 'user.name=Test', '-c', 'user.email=test@example.org', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'vendor', '-m', `Source: https://github.com/microsoft/vscode/tree/${sourceCommit}`);
	const config = {
		upstream: { version: '1.0.0', tag: 'vendor-1.0.0', sourceCommit, commit: git('rev-parse', 'HEAD'), tree: git('rev-parse', 'HEAD^{tree}') },
		isolation: {
			owned: ['src/chenille/'],
			allowedNewPaths: ['CHENILLE_UPSTREAM.json', 'scripts/chenille/*', 'extra/**'],
			allowedUpstreamChanges: {
				'hook.ts': { maxChangedLines: 1 },
				'lock.yaml': { requiredMarkers: ['custom-a', 'custom-b'] }
			}
		}
	};
	const script = 'scripts/chenille/check-isolation.mjs';
	mkdirSync(join(cwd, 'scripts/chenille'), { recursive: true });
	copyFileSync(new URL('./check-isolation.mjs', import.meta.url), join(cwd, script));
	write('hook.ts', 'original\n// Chenille\n');
	write('lock.yaml', 'original\ncustom-a\ncustom-b\n');
	const check = (...args) => {
		write('CHENILLE_UPSTREAM.json', JSON.stringify(config));
		return spawnSync(process.execPath, [script, ...args], options);
	};
	return { cwd, config, git, write, check, options };
}

test('imports an exact vendor tree with a clean merge base and leaves the checkout alone', t => {
	const { cwd, config, git, write, options } = fixture(t);
	const release = fixture(t);
	release.write('package.json', '{"version":"1.1.0"}\n');
	release.write('new.ts', 'upstream\n');
	release.git('add', 'package.json', 'new.ts');
	release.git('-c', 'user.name=Test', '-c', 'user.email=test@example.org', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'release');
	release.git('tag', '1.1.0');
	const sha = release.git('rev-parse', 'HEAD');
	write('CHENILLE_UPSTREAM.json', JSON.stringify(config));
	const script = 'scripts/chenille/import-upstream.mjs';
	copyFileSync(new URL('./import-upstream.mjs', import.meta.url), join(cwd, script));
	const env = {
		...options.env,
		GIT_CONFIG_COUNT: '1',
		GIT_CONFIG_KEY_0: `url.${pathToFileURL(release.cwd).href}.insteadOf`,
		GIT_CONFIG_VALUE_0: 'https://github.com/microsoft/vscode.git',
		GIT_ALLOW_PROTOCOL: 'file',
		GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.org',
		GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.org'
	};
	const run = hash => spawnSync(process.execPath, [script, '1.1.0', hash], { ...options, env });
	const status = git('status', '--porcelain');
	assert.notEqual(run('0'.repeat(40)).status, 0);
	assert.equal(git('tag', '--list', 'vendor-1.1.0'), '');
	const result = run(sha);
	assert.equal(result.status, 0, result.stderr);
	const { commit, tree, tag, sourceCommit } = JSON.parse(result.stdout);
	assert.deepEqual([sourceCommit, tree, git('rev-parse', `${tag}^{tree}`), git('rev-parse', `${commit}^`), git('status', '--porcelain')], [
		sha, release.git('rev-parse', 'HEAD^{tree}'), tree, config.upstream.commit, status
	]);
	assert.notEqual(run(sha).status, 0);
});

test('accepts owned files, exact glob boundaries and original Unicode paths', t => {
	const { write, git, check } = fixture(t);
	write('src/chenille/中文.ts', '');
	write('extra/sub/中文.txt', '');
	git('add', 'src', 'extra');
	write('src/chenille/其他.ts', '');
	const result = check();
	assert.equal(result.status, 0, result.stderr);
	write('src/chenille-extra/file.ts', '');
	write('scripts/chenille/nested/file.ts', '');
	const rejected = check();
	assert.equal(rejected.status, 1);
	assert.match(rejected.stderr, /src\/chenille-extra\/file.ts/);
	assert.match(rejected.stderr, /scripts\/chenille\/nested\/file.ts/);
});

test('new path permissions never exempt modifications to existing upstream files', t => {
	const { write, check } = fixture(t);
	write('extra/upstream.txt', 'edited\n');
	assert.match(check().stderr, /不允许的上游改动：extra\/upstream.txt/);
});

test('detects hooks that disappear, exceed the limit or lose a required marker', t => {
	const { cwd, write, check } = fixture(t);
	unlinkSync(join(cwd, 'hook.ts'));
	assert.match(check().stderr, /被删除或改变类型：hook.ts/);
	write('hook.ts', 'original\n');
	assert.match(check().stderr, /没有差异：hook.ts/);
	write('hook.ts', 'original\nextra\nextra\n');
	write('lock.yaml', 'original\ncustom-a\n');
	const result = check();
	assert.match(result.stderr, /改动过大：hook.ts/);
	assert.match(result.stderr, /缺少挂钩标记：hook.ts/);
	assert.match(result.stderr, /缺少挂钩标记：lock.yaml/);
	write('hook.ts', 'Chenille\0');
	assert.match(check().stderr, /不能是二进制文件：hook.ts/);
});

test('verifies the configured tree and both package versions while allowing an explicit baseline', t => {
	const { config, check } = fixture(t);
	config.upstream.tree = '0'.repeat(40);
	config.upstream.version = '2.0.0';
	config.upstream.sourceCommit = '1'.repeat(40);
	const result = check();
	assert.match(result.stderr, /upstream.tree/);
	assert.match(result.stderr, /upstream.sourceCommit/);
	assert.match(result.stderr, /upstream.tag/);
	assert.match(result.stderr, /版本不一致/);
	const explicit = check('--base', 'HEAD');
	assert.equal(explicit.status, 0, explicit.stderr);
	config.upstream.commit = 'HEAD';
	assert.match(check().stderr, /完整的基线提交 ID/);
});

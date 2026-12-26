/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * Chenille 上游隔离检查。
 *
 * 规则：除 `src/vs/chenille/**` 外，所有相对上游基线的改动都必须出现在
 * CHENILLE_UPSTREAM.json 的 `allowedUpstreamChanges` 白名单中，且单个文件的
 * 改动行数不能超过上限。这样升级上游时只需要重新处理少量挂钩文件。
 *
 * 用法：
 *   node scripts/chenille/check-isolation.mjs
 *   node scripts/chenille/check-isolation.mjs --base <git-ref>
 *   CHENILLE_BASE=<git-ref> node scripts/chenille/check-isolation.mjs
 */

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const config = JSON.parse(readFileSync(join(repoRoot, 'CHENILLE_UPSTREAM.json'), 'utf8'));
const isolation = config.isolation ?? {};
const owned = isolation.owned ?? [];
const allowedUpstreamChanges = isolation.allowedUpstreamChanges ?? {};
const allowedNewPaths = isolation.allowedNewPaths ?? [];
const maxLines = isolation.maxChangedLinesPerUpstreamFile ?? 80;

const args = process.argv.slice(2);
const baseFlagIndex = args.indexOf('--base');
const override = baseFlagIndex >= 0 ? args[baseFlagIndex + 1] : process.env.CHENILLE_BASE;
const base = override ?? config.upstream?.commit;

const errors = [];

function git(gitArgs) {
	return execFileSync('git', gitArgs, { cwd: repoRoot, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
}

function isUnder(path, prefix) {
	return prefix.endsWith('/') ? path.startsWith(prefix) : path === prefix || path.startsWith(`${prefix}/`);
}

function matchesGlob(path, pattern) {
	const escaped = pattern
		.split('**')
		.map(part => part
			.split('*')
			.map(p => p.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
			.join('[^/]*'))
		.join('.*');
	return new RegExp(`^${escaped}$`).test(path);
}

function isOwned(path) {
	return owned.some(prefix => isUnder(path, prefix));
}

function isAllowedNewPath(path) {
	return allowedNewPaths.some(pattern => matchesGlob(path, pattern));
}

let commit;
if (baseFlagIndex >= 0 && !override) {
	errors.push('--base 需要指定 Git 引用。');
} else if (!base) {
	errors.push('CHENILLE_UPSTREAM.json 中缺少 upstream.commit，且没有通过 --base 指定基线。');
} else {
	try {
		commit = git(['rev-parse', '--verify', '--end-of-options', `${base}^{commit}`]).trim();
	} catch {
		errors.push(`找不到上游基线 "${base}"。请先在本地获取完整历史，例如：git fetch --tags origin`);
	}
}

if (commit && !override) {
	const { version, tree, tag, sourceCommit } = config.upstream;
	if (base !== commit) {
		errors.push('upstream.commit 必须是完整的基线提交 ID。');
	}
	if (git(['rev-parse', `${commit}^{tree}`]).trim() !== tree) {
		errors.push('基线源码树与 upstream.tree 不一致。');
	}
	if (tag !== `vendor-${version}`) {
		errors.push('upstream.tag 与上游版本不一致。');
	} else if (git(['tag', '--list', tag]).trim() && git(['rev-parse', `refs/tags/${tag}^{commit}`]).trim() !== commit) {
		errors.push('本地 vendor 标签与 upstream.commit 不一致。');
	}
	if (!/^[0-9a-f]{40}$/.test(sourceCommit) || !git(['log', '-1', '--format=%B', commit]).split('\n').includes(`Source: https://github.com/microsoft/vscode/tree/${sourceCommit}`)) {
		errors.push('upstream.sourceCommit 与快照的微软源码来源不一致。');
	}
	try {
		const vendorVersion = JSON.parse(git(['show', `${commit}:package.json`])).version;
		const currentVersion = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8')).version;
		if (!version || vendorVersion !== version || currentVersion !== version) {
			errors.push(`版本不一致：upstream.version=${version}，基线=${vendorVersion}，package.json=${currentVersion}。`);
		}
	} catch {
		errors.push('无法读取基线或当前的 package.json。');
	}
}

if (commit) {
	// --raw 先给出状态与路径，随后 --numstat 给出行数。-z 保留中文、制表符及换行等原始路径。
	const records = git(['diff', '--no-renames', '--no-ext-diff', '--no-textconv', '--raw', '--numstat', '-z', commit, '--', '.']).split('\0');
	const statuses = new Map();
	let index = 0;
	while (records[index].startsWith(':')) {
		statuses.set(records[index + 1], records[index].at(-1));
		index += 2;
	}
	const missing = new Set(Object.keys(allowedUpstreamChanges));
	for (const record of records.slice(index, -1)) {
		const [added, deleted, ...parts] = record.split('\t');
		const path = parts.join('\t');
		const status = statuses.get(path);
		if (status === 'A' && (isOwned(path) || isAllowedNewPath(path))) {
			continue;
		}

		if (!Object.hasOwn(allowedUpstreamChanges, path)) {
			errors.push(`不允许的上游改动：${path}\n  请把它迁移到 src/vs/chenille/**，或登记到 CHENILLE_UPSTREAM.json 的 allowedUpstreamChanges。`);
			continue;
		}

		missing.delete(path);
		if (status !== 'M' && status !== 'A') {
			errors.push(`上游挂钩文件被删除或改变类型：${path}`);
			continue;
		}
		const isBinaryAsset = /\.(ico|icns|png|bmp|jpg|jpeg|gif)$/i.test(path);
		if (added === '-' || deleted === '-') {
			if (!isBinaryAsset) {
				errors.push(`上游文本挂钩不能是二进制文件：${path}`);
			}
			continue;
		}
		const entry = allowedUpstreamChanges[path];
		const limit = entry.maxChangedLines ?? maxLines;
		const changed = Number(added) + Number(deleted);
		if (changed > limit) {
			errors.push(`上游挂钩文件改动过大：${path}（${changed} 行 > 上限 ${limit} 行）\n  上游挂钩应保持最小，复杂逻辑请放进 src/vs/chenille/**。`);
		}

		if (!isBinaryAsset) {
			const content = readFileSync(join(repoRoot, path), 'utf8');
			const markers = entry.requiredMarkers;
			const hasMarkers = markers?.length ? markers.every(marker => content.includes(marker)) : /\bchenille\b/i.test(content);
			if (!hasMarkers) {
				errors.push(`白名单文件缺少挂钩标记：${path}（${markers?.join('、') || 'Chenille'}）`);
			}
		}
	}
	for (const path of missing) {
		errors.push(`上游挂钩没有差异：${path}。请恢复挂钩或移除过期的白名单项。`);
	}

	// 未跟踪的新文件
	const untracked = git(['ls-files', '-z', '--others', '--exclude-standard']);
	for (const path of untracked.split('\0').filter(Boolean)) {
		if (isOwned(path) || isAllowedNewPath(path)) {
			continue;
		}
		errors.push(`未登记的新文件：${path}\n  Chenille 代码应放在 ${owned.join('、')}，其他文件请加入 allowedNewPaths。`);
	}
}

if (errors.length) {
	console.error('\nChenille 隔离检查失败：');
	for (const error of errors) {
		console.error(`  - ${error}`);
	}
	console.error(`\n基线：${base}`);
	process.exit(1);
}

console.log(`Chenille 隔离检查通过（基线：${base}，白名单挂钩文件：${Object.keys(allowedUpstreamChanges).length} 个）。`);

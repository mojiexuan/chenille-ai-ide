/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

// Create the vendor tag only. Never overlay a checkout or add Chenille files to a vendor snapshot.
const root = resolve(import.meta.dirname, '../..');
const { upstream } = JSON.parse(readFileSync(join(root, 'CHENILLE_UPSTREAM.json'), 'utf8'));
const [version, sourceCommit] = process.argv.slice(2);
if (!/^\d+\.\d+\.\d+$/.test(version) || !/^[0-9a-f]{40}$/.test(sourceCommit)) {
	throw new Error('Usage: node scripts/chenille/import-upstream.mjs <version> <official-commit-sha>');
}

function git(args, cwd = root, input) {
	return execFileSync('git', args, { cwd, encoding: 'utf8', input }).trim();
}

const tag = `vendor-${version}`;
if (git(['tag', '--list', tag])) {
	throw new Error(`Tag ${tag} already exists.`);
}
git(['merge-base', '--is-ancestor', upstream.commit, 'HEAD']);
const clone = mkdtempSync(join(tmpdir(), 'chenille-vendor-'));
try {
	const repo = 'https://github.com/microsoft/vscode';
	git(['clone', '--quiet', '--bare', '--depth=1', '--single-branch', '--no-tags', '--branch', version, repo + '.git', clone]);
	if (git(['rev-parse', 'HEAD'], clone) !== sourceCommit || JSON.parse(git(['show', 'HEAD:package.json'], clone)).version !== version) {
		throw new Error('The Microsoft release does not match the requested version and commit.');
	}

	// Copy only the exact tree and its objects, including file modes, symlinks and LFS pointers.
	// Parenting it on the previous vendor commit gives Git a clean merge base for the next upgrade.
	const tree = git(['rev-parse', 'HEAD^{tree}'], clone);
	const objects = git(['rev-parse', '--path-format=absolute', '--git-path', 'objects']);
	git(['pack-objects', '--revs', '--delta-base-offset', join(objects, 'pack', 'pack')], clone, tree + '\n');
	const commit = git(['commit-tree', tree, '-p', upstream.commit, '-m', `vendor: import VS Code ${version} baseline`, '-m', `Source: ${repo}/tree/${sourceCommit}`]);
	git(['tag', '-a', tag, commit, '-m', `VS Code ${version} vendor snapshot (microsoft/vscode@${sourceCommit})`]);
	console.log(JSON.stringify({ name: upstream.name, version, sourceCommit, tree, commit, tag }, null, '\t'));
} finally {
	rmSync(clone, { recursive: true, force: true });
}

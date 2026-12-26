/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Check either a local desktop bundle or the actual resources/app directory of a release.
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const repo = resolve(import.meta.dirname, '../..');
const app = process.argv[2] ? resolve(process.argv[2]) : repo;
const pack = join(app, 'extensions', 'chenille-language-pack-zh-hans');
const read = (...paths) => JSON.parse(readFileSync(join(...paths), 'utf8'));
const { version } = read(repo, 'CHENILLE_UPSTREAM.json').upstream;
const manifest = read(pack, 'package.json');
assert.equal(read(app, 'package.json').version, version, 'Unexpected Code - OSS version');
assert.equal(manifest.version, version, 'Stale Chenille language pack');
assert.equal(manifest.engines.vscode, '^' + version);

const locale = manifest.contributes.localizations.find(entry => entry.languageId === 'zh-cn');
const translations = new Map();
for (const { id, path } of locale.translations) {
	assert(!translations.has(id), 'Duplicate localization for ' + id);
	const { contents } = read(pack, path);
	assert(contents && Object.keys(contents).length, 'Empty localization for ' + id);
	translations.set(id, contents);
}

const core = translations.get('vscode');
const { keys, messages } = read(app, process.argv[2] ? 'out' : 'out-build', 'nls.metadata.json');
const errors = [];
let count = 0;
// Ignore translated Markdown link titles, but require the original destinations.
function tokens(text) {
	return (text.match(/\{\d+\}|\$\([\w~-]+\)|#[\w.]+#|\]\(command:[^\s)]+/g) ?? []).sort().join(' ');
}

function checkMessage(id, key, source, value) {
	if (typeof value !== 'string' || (source && !value)) {
		errors.push(`Missing ${id}#${key}`);
	} else if (tokens(source) !== tokens(value)) {
		errors.push(`Mismatched tokens in ${id}#${key}`);
	}
}

for (const [moduleId, entries] of Object.entries(keys)) {
	assert.equal(entries.length, messages[moduleId].length, moduleId);
	for (const [index, entry] of entries.entries()) {
		const key = typeof entry === 'string' ? entry : entry.key;
		checkMessage(moduleId, key, messages[moduleId][index], core[moduleId]?.[key]);
		count++;
	}
}
assert(count > 0, 'Empty NLS metadata');

// The set of shipped extensions includes separately bundled and marketplace extensions.
if (process.argv[2]) {
	let manifestCount = 0;
	for (const folder of readdirSync(join(app, 'extensions'))) {
		const dir = join(app, 'extensions', folder);
		if (!existsSync(join(dir, 'package.nls.json'))) {
			continue;
		}
		const { publisher, name } = read(dir, 'package.json');
		const id = `${publisher}.${name}`;
		const localized = translations.get(id)?.package;
		for (const [key, entry] of Object.entries(read(dir, 'package.nls.json'))) {
			const source = typeof entry === 'string' ? entry : entry.message;
			checkMessage(id, key, source, localized?.[key]);
			manifestCount++;
		}
	}
	assert(manifestCount > 0, 'No packaged extension manifest messages found');
	console.log(`Checked ${manifestCount} packaged extension manifest messages.`);
}
if (errors.length) {
	throw new Error(`${errors.length} localization errors:\n${errors.slice(0, 25).join('\n')}`);
}
console.log(`Chenille zh-cn ${version}: checked ${count} desktop messages and ${translations.size - 1} extension files.`);

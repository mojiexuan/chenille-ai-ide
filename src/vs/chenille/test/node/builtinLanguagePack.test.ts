/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { fileURLToPath } from 'url';
import { join } from '../../../base/common/path.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../base/test/common/utils.js';
import { ensureBuiltinLanguagePackConfig } from '../../node/builtinLanguagePack.js';

suite('Chenille bundled language pack', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const extensions = fileURLToPath(new URL('../../../../../extensions/', import.meta.url));
	let profile: string;
	let config: string;

	setup(() => {
		profile = mkdtempSync(join(tmpdir(), 'chenille-nls-'));
		config = join(profile, 'languagepacks.json');
	});

	teardown(() => rmSync(profile, { recursive: true, force: true }));

	test('registers the Chinese pack once and preserves other user packs', () => {
		writeFileSync(config, '{"fr":{"hash":"fr"}}');
		assert.strictEqual(ensureBuiltinLanguagePackConfig(profile, extensions), true);
		const contents = readFileSync(config, 'utf8');
		const packs = JSON.parse(contents);
		assert.deepStrictEqual(packs.fr, { hash: 'fr' });
		assert.strictEqual(packs['zh-cn'].extensions[0].extensionIdentifier.id, 'chenille.chenille-language-pack-zh-hans');
		assert.ok(existsSync(packs['zh-cn'].translations.vscode));
		assert.strictEqual(ensureBuiltinLanguagePackConfig(profile, extensions), true);
		assert.strictEqual(readFileSync(config, 'utf8'), contents);
	});

	test('refreshes bundled translations on upgrade and relocation without replacing other languages', () => {
		const name = 'chenille-language-pack-zh-hans';
		const install = (directory: string, version: string) => {
			const root = join(profile, directory);
			const folder = join(root, name);
			mkdirSync(folder, { recursive: true });
			writeFileSync(join(folder, 'package.json'), JSON.stringify({
				publisher: 'chenille', name, version,
				contributes: { localizations: [{ languageId: 'zh-cn', translations: [{ id: 'vscode', path: 'main.i18n.json' }] }] }
			}));
			writeFileSync(join(folder, 'main.i18n.json'), '{}');
			assert.strictEqual(ensureBuiltinLanguagePackConfig(profile, root), true);
			return JSON.parse(readFileSync(config, 'utf8'));
		};

		writeFileSync(config, '{"fr":{"hash":"fr"}}');
		const previous = install('original', '1.144.0');
		const upgraded = install('original', '1.151.1');
		const moved = install('moved', '1.151.1');
		assert.strictEqual(upgraded['zh-cn'].extensions[0].version, '1.151.1');
		assert.notStrictEqual(upgraded['zh-cn'].hash, previous['zh-cn'].hash);
		assert.notStrictEqual(moved['zh-cn'].hash, upgraded['zh-cn'].hash);
		assert.strictEqual(moved['zh-cn'].translations.vscode, join(profile, 'moved', name, 'main.i18n.json'));
		assert.deepStrictEqual(moved.fr, { hash: 'fr' });
	});

	test('leaves invalid configuration and user-installed Chinese packs alone', () => {
		const custom = { extensionIdentifier: { id: 'user.chinese' }, version: '1.0.0' };
		const builtin = { extensionIdentifier: { id: 'chenille.chenille-language-pack-zh-hans' }, version: '1.144.0' };
		for (const contents of [
			'{', '[]', '{"zh-cn":{"hash":"custom"}}',
			JSON.stringify({ 'zh-cn': { extensions: [custom] } }),
			JSON.stringify({ 'zh-cn': { extensions: [builtin, custom] } })
		]) {
			writeFileSync(config, contents);
			assert.strictEqual(ensureBuiltinLanguagePackConfig(profile, extensions), contents.includes('zh-cn'));
			assert.strictEqual(readFileSync(config, 'utf8'), contents);
		}
	});

	test('does not force a locale when the extensions directory is missing', () => {
		assert.strictEqual(ensureBuiltinLanguagePackConfig(profile, join(profile, 'missing')), false);
		assert.strictEqual(existsSync(config), false);
	});
});

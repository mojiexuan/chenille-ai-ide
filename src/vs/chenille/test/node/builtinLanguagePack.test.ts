/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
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

	test('leaves invalid configuration and user-installed Chinese packs alone', () => {
		for (const contents of ['{', '[]', '{"zh-cn":{"hash":"custom"}}']) {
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

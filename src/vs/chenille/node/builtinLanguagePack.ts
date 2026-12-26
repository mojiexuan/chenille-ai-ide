/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { createHash } from 'crypto';
import * as fs from 'fs';
import * as path from '../../base/common/path.js';

const builtinChinesePack = 'chenille-language-pack-zh-hans';

interface IBuiltinLanguagePack {
	hash: string;
	label: string;
	extensions: { extensionIdentifier: { id: string }; version: string }[];
	translations: Record<string, string>;
}

/**
 * Chenille: `languagepacks.json` 只记录用户安装的语言包，内置中文语言包不会被写入。
 * 首次启动时补齐该文件，后续仅刷新 Chenille 自带的中文包，保留用户安装的语言包。
 */
export function ensureBuiltinLanguagePackConfig(userDataPath: string, extensionsPath: string): boolean {
	const configFile = path.join(userDataPath, 'languagepacks.json');
	let existing: Record<string, IBuiltinLanguagePack> = {};
	if (fs.existsSync(configFile)) {
		try {
			const parsed = JSON.parse(fs.readFileSync(configFile, 'utf8'));
			if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
				return false;
			}
			existing = parsed;
		} catch {
			return false;
		}
	}

	const previous = existing['zh-cn'];
	if (Object.hasOwn(existing, 'zh-cn')) {
		const extensions = previous?.extensions;
		if (!Array.isArray(extensions) || extensions.length !== 1 || extensions[0]?.extensionIdentifier?.id !== `chenille.${builtinChinesePack}`) {
			return true;
		}
		delete existing['zh-cn'];
	}

	let entries: string[];
	try {
		entries = previous ? [builtinChinesePack] : fs.readdirSync(extensionsPath);
	} catch {
		return false;
	}

	const packs: Record<string, IBuiltinLanguagePack> = {};
	for (const entry of entries) {
		const location = path.join(extensionsPath, entry);
		let manifest: { publisher?: string; name?: string; version?: string; contributes?: { localizations?: unknown } };
		try {
			manifest = JSON.parse(fs.readFileSync(path.join(location, 'package.json'), 'utf8'));
		} catch {
			continue;
		}
		const localizations = manifest.contributes?.localizations;
		if (!Array.isArray(localizations)) {
			continue;
		}
		const extensionId = `${manifest.publisher}.${manifest.name}`;
		for (const localization of localizations) {
			if (!localization?.languageId || !Array.isArray(localization.translations) || Object.hasOwn(existing, localization.languageId)) {
				continue;
			}
			const pack: IBuiltinLanguagePack = packs[localization.languageId] ??= {
				hash: '',
				label: localization.localizedLanguageName ?? localization.languageName ?? localization.languageId,
				extensions: [],
				translations: {},
			};
			pack.extensions.push({ extensionIdentifier: { id: extensionId }, version: manifest.version ?? '' });
			for (const translation of localization.translations) {
				if (typeof translation?.id === 'string' && typeof translation?.path === 'string') {
					pack.translations[translation.id] = path.join(location, translation.path);
				}
			}
		}
	}

	if (!Object.keys(packs).length || (previous && !packs['zh-cn']?.translations.vscode)) {
		return false;
	}

	for (const pack of Object.values(packs)) {
		const hash = createHash('md5');
		for (const extension of pack.extensions) {
			hash.update(extension.extensionIdentifier.id).update(extension.version);
		}
		// tcf.json 按语言包哈希缓存绝对路径，移动同一版本的安装目录也要刷新。
		if (pack.translations.vscode) {
			hash.update(pack.translations.vscode);
		}
		pack.hash = hash.digest('hex');
	}

	if (previous && JSON.stringify(previous) === JSON.stringify(packs['zh-cn'])) {
		return true;
	}

	try {
		fs.mkdirSync(path.dirname(configFile), { recursive: true });
		fs.writeFileSync(configFile, JSON.stringify({ ...existing, ...packs }));
	} catch {
		return false;
	}
	return Object.hasOwn(packs, 'zh-cn');
}

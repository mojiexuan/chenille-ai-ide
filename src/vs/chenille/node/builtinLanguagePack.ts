/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { createHash } from 'crypto';
import * as fs from 'fs';
import * as path from '../../base/common/path.js';

interface IBuiltinLanguagePack {
	hash: string;
	label: string;
	extensions: { extensionIdentifier: { id: string }; version: string }[];
	translations: Record<string, string>;
}

/**
 * Chenille: `languagepacks.json` 只记录用户安装的语言包，内置中文语言包不会被写入。
 * 首次启动时扫描内置扩展补齐该文件，返回是否可默认使用简体中文。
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
		if (Object.hasOwn(existing, 'zh-cn')) {
			return true;
		}
	}

	let entries: string[];
	try {
		entries = fs.readdirSync(extensionsPath);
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

	if (!Object.keys(packs).length) {
		return false;
	}

	for (const pack of Object.values(packs)) {
		const hash = createHash('md5');
		for (const extension of pack.extensions) {
			hash.update(extension.extensionIdentifier.id).update(extension.version);
		}
		pack.hash = hash.digest('hex');
	}

	try {
		fs.mkdirSync(path.dirname(configFile), { recursive: true });
		fs.writeFileSync(configFile, JSON.stringify({ ...existing, ...packs }));
	} catch {
		return false;
	}
	return Object.hasOwn(packs, 'zh-cn');
}

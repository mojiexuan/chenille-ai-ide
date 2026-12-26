/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../base/test/common/utils.js';
import { toGoogleContents } from '../../node/ai/googleProvider.js';

suite('Chenille Google provider', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('matches out-of-order results by call ID and preserves text and object responses', () => {
		const contents = toGoogleContents([
			{
				role: 'assistant',
				content: '',
				tool_calls: [
					{ id: 'call_1', type: 'function', function: { name: 'read_file', arguments: '{}' } },
					{ id: 'call_2', type: 'function', function: { name: 'count_files', arguments: '{}' } },
				],
			},
			{ role: 'tool', tool_call_id: 'call_2', content: '{"count":42}' },
			{ role: 'tool', tool_call_id: 'call_1', content: 'plain text' },
		]);

		assert.deepStrictEqual(contents.slice(1).map(content => content.parts?.[0].functionResponse), [
			{ name: 'count_files', response: { count: 42 } },
			{ name: 'read_file', response: { output: 'plain text' } },
		]);
	});

	test('falls back to the historical ID when the original call is missing', () => {
		const contents = toGoogleContents([{ role: 'tool', tool_call_id: 'legacy_tool', content: '[1,2]' }]);
		assert.deepStrictEqual(contents[0].parts?.[0].functionResponse, { name: 'legacy_tool', response: { output: [1, 2] } });
	});
});

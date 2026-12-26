/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Chenille. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { GoogleGenAI, Content, Tool, FunctionDeclaration, Type as GoogleType, Part } from '@google/genai';
import { ChatCompletionOptions, ChatCompletionResult, IAIProvider, AiModelMessage, AiToolCall, generateToolCallId } from '../../common/types.js';
import { ChenilleError } from '../../common/errors.js';
import { loadSdkModule } from './sdkLoader.js';

const Type = {
	STRING: 'STRING' as unknown as GoogleType,
	NUMBER: 'NUMBER' as unknown as GoogleType,
	BOOLEAN: 'BOOLEAN' as unknown as GoogleType,
	OBJECT: 'OBJECT' as unknown as GoogleType,
	ARRAY: 'ARRAY' as unknown as GoogleType,
	INTEGER: 'INTEGER' as unknown as GoogleType,
};

/**
 * 将多模态内容转换为 Google 格式的 parts
 */
function toGoogleParts(msg: AiModelMessage): Part[] {
	// 如果有多模态内容，转换为 Google 格式
	if (msg.multiContent?.length) {
		return msg.multiContent.map(part => {
			if (part.type === 'text') {
				return { text: part.text };
			} else {
				// 图片内容
				return {
					inlineData: {
						mimeType: part.mimeType,
						data: part.data,
					},
				};
			}
		});
	}
	// 否则返回纯文本
	return [{ text: msg.content }];
}

/** Google 的工具响应必须是对象，文件和终端工具也可能直接返回文本。 */
function toGoogleToolResponse(content: string): Record<string, unknown> {
	try {
		const result: unknown = JSON.parse(content || '{}');
		if (result !== null && typeof result === 'object' && !Array.isArray(result)) {
			return result as Record<string, unknown>;
		}
		return { output: result };
	} catch {
		return { output: content };
	}
}

/**
 * 将统一消息格式转换为 Google 格式
 */
export function toGoogleContents(messages: AiModelMessage[]): Content[] {
	const toolNames = new Map<string, string>();
	return messages
		.filter(msg => msg.role !== 'system')
		.map(msg => {
			// 工具结果消息
			if (msg.role === 'tool' && msg.tool_call_id) {
				return {
					role: 'user' as const,
					parts: [{
						functionResponse: {
							name: toolNames.get(msg.tool_call_id) ?? msg.tool_call_id,
							response: toGoogleToolResponse(msg.content),
						},
					}],
				};
			}

			// assistant 消息（可能包含工具调用）
			if (msg.role === 'assistant') {
				if (msg.tool_calls?.length) {
					const parts: Part[] = [];

					if (msg.content) {
						parts.push({ text: msg.content });
					}

					for (const tc of msg.tool_calls) {
						toolNames.set(tc.id, tc.function.name);
						const part: Part = {
							functionCall: {
								name: tc.function.name,
								args: JSON.parse(tc.function.arguments || '{}'),
							},
						};
						// 保留 thoughtSignature（Gemini 3 必需）
						if (tc.thoughtSignature) {
							(part as Part & { thoughtSignature?: string }).thoughtSignature = tc.thoughtSignature;
						}
						parts.push(part);
					}

					return { role: 'model' as const, parts };
				}
			}

			return {
				role: msg.role === 'assistant' ? 'model' as const : 'user' as const,
				parts: toGoogleParts(msg),
			};
		});
}

/**
 * 提取 system 消息
 */
function extractSystemInstruction(messages: AiModelMessage[]): string | undefined {
	const systemMsg = messages.find(msg => msg.role === 'system');
	return systemMsg?.content;
}

/**
 * 将类型字符串转换为 Google Type
 */
function toGoogleType(type: string): GoogleType {
	const typeMap: Record<string, GoogleType> = {
		'string': Type.STRING,
		'number': Type.NUMBER,
		'boolean': Type.BOOLEAN,
		'object': Type.OBJECT,
		'array': Type.ARRAY,
		'integer': Type.INTEGER,
	};
	return typeMap[type] ?? Type.STRING;
}

/**
 * 将属性描述符转换为 Google 格式
 */
function toGoogleProperty(value: { type: string; description: string; items?: { type: string }; properties?: Record<string, { type: string; description: string }> }): Record<string, unknown> {
	const prop: Record<string, unknown> = {
		type: toGoogleType(value.type),
		description: value.description,
	};

	// 处理数组类型
	if (value.type === 'array' && value.items) {
		prop.items = { type: toGoogleType(value.items.type) };
	}

	// 处理嵌套对象
	if (value.type === 'object' && value.properties) {
		prop.properties = Object.fromEntries(
			Object.entries(value.properties).map(([k, v]) => [k, toGoogleProperty(v)])
		);
	}

	return prop;
}

/**
 * 将统一工具格式转换为 Google 格式
 */
function toGoogleTools(options: ChatCompletionOptions): Tool[] | undefined {
	if (!options.tools?.length) {
		return undefined;
	}
	const functionDeclarations = options.tools.map(t => ({
		name: t.function.name,
		description: t.function.description,
		parameters: {
			type: Type.OBJECT,
			properties: Object.fromEntries(
				Object.entries(t.function.parameters.properties).map(([key, value]) => [
					key,
					toGoogleProperty(value)
				])
			),
			required: t.function.parameters.required,
		},
	})) as unknown as FunctionDeclaration[];
	return [{ functionDeclarations }];
}

/**
 * Google Provider 实现
 */
export class GoogleProvider implements IAIProvider {
	readonly name = 'google';

	private async createClient(options: ChatCompletionOptions): Promise<GoogleGenAI> {
		const baseUrl = options.agent.model.baseUrl || undefined;
		const { GoogleGenAI: GoogleGenAIClient } = await loadSdkModule<{ GoogleGenAI: new (options: { apiKey: string; httpOptions?: { baseUrl: string } }) => GoogleGenAI }>('@google/genai', 'dist/node/index.mjs');
		return new GoogleGenAIClient({
			apiKey: options.agent.model.apiKey,
			httpOptions: baseUrl ? { baseUrl } : undefined,
		});
	}

	async chat(options: ChatCompletionOptions): Promise<ChatCompletionResult> {
		const client = await this.createClient(options);
		const { model } = options.agent;
		const temperature = Math.min(Math.max(0, model.temperature), 2) || 0.7;

		const response = await client.models.generateContent({
			model: model.model,
			contents: toGoogleContents(options.messages),
			config: {
				systemInstruction: extractSystemInstruction(options.messages),
				temperature,
				maxOutputTokens: model.maxTokens > 0 ? model.maxTokens : undefined,
				tools: toGoogleTools(options),
			},
		});

		if (!response.candidates?.length) {
			throw new ChenilleError('请求失败：无返回结果');
		}

		const candidate = response.candidates[0];
		const parts = candidate.content?.parts ?? [];

		const textParts = parts.filter((p): p is { text: string } => typeof (p as { text?: string }).text === 'string');
		const content = textParts.map(p => p.text).join('');

		const functionCalls = parts.filter((p): p is { functionCall: { name?: string; args?: Record<string, unknown> }; thoughtSignature?: string } =>
			typeof (p as { functionCall?: unknown }).functionCall === 'object');
		const toolCalls: AiToolCall[] | undefined = functionCalls.length > 0 ? functionCalls
			.filter(p => p.functionCall?.name) // 过滤掉没有 name 的
			.map(p => ({
				id: generateToolCallId(),
				type: 'function' as const,
				function: {
					name: p.functionCall.name!,
					arguments: JSON.stringify(p.functionCall?.args ?? {}),
				},
				// 保留 thoughtSignature（Gemini 3 必需）
				thoughtSignature: p.thoughtSignature,
			})) : undefined;

		const result: ChatCompletionResult = {
			content,
			tool_calls: toolCalls,
			done: true,
			usage: response.usageMetadata ? {
				promptTokens: response.usageMetadata.promptTokenCount ?? 0,
				completionTokens: response.usageMetadata.candidatesTokenCount ?? 0,
				totalTokens: response.usageMetadata.totalTokenCount ?? 0,
			} : undefined,
		};

		options.call?.(result);
		return result;
	}

	async stream(options: ChatCompletionOptions): Promise<void> {
		const client = await this.createClient(options);
		const { model } = options.agent;
		const temperature = Math.min(Math.max(0, model.temperature), 2) || 0.7;

		const response = await client.models.generateContentStream({
			model: model.model,
			contents: toGoogleContents(options.messages),
			config: {
				systemInstruction: extractSystemInstruction(options.messages),
				temperature,
				maxOutputTokens: model.maxTokens > 0 ? model.maxTokens : undefined,
				tools: toGoogleTools(options),
			},
		});

		// 累积工具调用
		const accumulatedToolCalls: { name: string; arguments: string; thoughtSignature?: string }[] = [];
		// 累积 usage
		let finalUsage: { promptTokens: number; completionTokens: number; totalTokens: number } | undefined;

		for await (const chunk of response) {
			// 检查取消
			if (options.token?.isCancellationRequested) {
				break;
			}

			// 捕获 usage
			if (chunk.usageMetadata) {
				finalUsage = {
					promptTokens: chunk.usageMetadata.promptTokenCount ?? 0,
					completionTokens: chunk.usageMetadata.candidatesTokenCount ?? 0,
					totalTokens: chunk.usageMetadata.totalTokenCount ?? 0,
				};
			}

			const parts = chunk.candidates?.[0]?.content?.parts ?? [];

			for (const part of parts) {
				const textPart = part as { text?: string };
				const funcPart = part as { functionCall?: { name?: string; args?: Record<string, unknown> }; thoughtSignature?: string };

				if (typeof textPart.text === 'string' && textPart.text) {
					const result: ChatCompletionResult = {
						content: textPart.text,
						done: false,
					};
					options.call?.(result);
				} else if (typeof funcPart.functionCall === 'object' && funcPart.functionCall) {
					// 累积工具调用，而不是立即发送
					accumulatedToolCalls.push({
						name: funcPart.functionCall.name ?? '',
						arguments: JSON.stringify(funcPart.functionCall.args ?? {}),
						thoughtSignature: funcPart.thoughtSignature,
					});
				}
			}
		}

		// 如果被取消，不发送工具调用和完成信号
		if (options.token?.isCancellationRequested) {
			return;
		}

		// 流结束后，发送累积的工具调用
		if (accumulatedToolCalls.length > 0) {
			const toolCalls: AiToolCall[] = accumulatedToolCalls
				.filter(tc => tc.name)
				.map(tc => ({
					id: generateToolCallId(),
					type: 'function' as const,
					function: {
						name: tc.name,
						arguments: tc.arguments,
					},
					// 保留 thoughtSignature（Gemini 3 必需）
					thoughtSignature: tc.thoughtSignature,
				}));

			if (toolCalls.length > 0) {
				options.call?.({
					content: '',
					tool_calls: toolCalls,
					done: false,
				});
			}
		}

		options.call?.({ content: '', done: true, usage: finalUsage });
	}
}

/**
 * 创建 Google Provider 实例
 */
export function createGoogleProvider(): IAIProvider {
	return new GoogleProvider();
}

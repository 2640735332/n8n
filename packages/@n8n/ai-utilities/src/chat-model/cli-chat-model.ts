import { spawn } from 'node:child_process';

import type { Message, MessageContent } from '../types/message';
import type { GenerateResult, StreamChunk } from '../types/output';
import type { Tool } from '../types/tool';
import { BaseChatModel } from './base';
import type { ChatModel, ChatModelConfig } from '../types/chat-model';

/**
 * Run a local CLI binary as a chat model: the process receives the prompt on stdin
 * and is expected to print the assistant reply to stdout.
 */
export interface CliChatModelConfig extends ChatModelConfig {
	/**
	 * Executable name or full path (must be on PATH or absolute).
	 */
	command: string;
	/**
	 * Extra argv segments after the command.
	 */
	args?: string[];
	/**
	 * Working directory for the child process.
	 */
	cwd?: string;
	/**
	 * How to build stdin from n8n messages.
	 * - `json-messages`: JSON array of `{ role, text }`
	 * - `last-user-text`: only the last user turn (plain text)
	 */
	inputMode?: 'json-messages' | 'last-user-text';
	/**
	 * When true, `command` is run via the system shell (less safe; can help on Windows if the binary is a `.cmd`).
	 */
	shell?: boolean;
}

function textFromMessageContent(content: MessageContent[]): string {
	return content
		.map((c) => {
			if (c.type === 'text') return c.text;
			if (c.type === 'reasoning') return c.text;
			if (c.type === 'tool-call') {
				return `[tool-call:${c.toolName ?? '?'}] ${c.input}`;
			}
			if (c.type === 'tool-result') {
				return typeof c.result === 'string' ? c.result : JSON.stringify(c.result);
			}
			if (c.type === 'invalid-tool-call') {
				return `[invalid-tool-call] ${c.error ?? c.args ?? ''}`;
			}
			return '';
		})
		.filter((s) => s.length > 0)
		.join('\n');
}

function buildStdinPayload(messages: Message[], inputMode: CliChatModelConfig['inputMode']): string {
	const mode = inputMode ?? 'json-messages';
	if (mode === 'last-user-text') {
		for (let i = messages.length - 1; i >= 0; i--) {
			const m = messages[i];
			if (m && m.role === 'user') {
				return textFromMessageContent(m.content);
			}
		}
		return '';
	}

	const payload = messages.map((m) => ({
		role: m.role,
		text: textFromMessageContent(m.content),
	}));
	return JSON.stringify(payload);
}

function runCommand(
	config: Required<Pick<CliChatModelConfig, 'command' | 'args' | 'inputMode'>> &
		CliChatModelConfig,
	stdin: string,
): Promise<{ stdout: string; stderr: string; exitCode: number | null }> {
	return new Promise((resolve, reject) => {
		const { command, args, cwd, shell, timeout, abortSignal } = config;
		const spawnArgs = args ?? [];
		const child = shell
			? // Single string for shell; join command + args (paths with spaces may need manual quoting in `command` / `args` entries)
				spawn([command, ...spawnArgs].join(' '), {
					cwd,
					shell: true,
					windowsHide: true,
					signal: abortSignal,
				})
			: spawn(command, spawnArgs, {
					cwd,
					windowsHide: true,
					signal: abortSignal,
				});

		const onAbort = () => {
			try {
				child.kill('SIGTERM');
			} catch {
				// ignore
			}
		};
		if (abortSignal) {
			if (abortSignal.aborted) {
				onAbort();
				reject(new Error('The CLI operation was aborted before it started.'));
				return;
			}
			abortSignal.addEventListener('abort', onAbort, { once: true });
		}

		let out = '';
		let err = '';
		const timer =
			timeout !== undefined && timeout > 0
				? setTimeout(() => {
						try {
							child.kill('SIGTERM');
						} catch {
							// ignore
						}
					}, timeout)
				: undefined;

		child.stdout?.setEncoding('utf8');
		child.stderr?.setEncoding('utf8');
		child.stdout?.on('data', (d: string | Buffer) => {
			out += typeof d === 'string' ? d : d.toString('utf8');
		});
		child.stderr?.on('data', (d: string | Buffer) => {
			err += typeof d === 'string' ? d : d.toString('utf8');
		});
		child.on('error', (e) => {
			if (timer) clearTimeout(timer);
			abortSignal?.removeEventListener('abort', onAbort);
			reject(e);
		});
		child.on('close', (code) => {
			if (timer) clearTimeout(timer);
			abortSignal?.removeEventListener('abort', onAbort);
			resolve({ stdout: out.trim(), stderr: err.trim(), exitCode: code });
		});

		if (child.stdin) {
			child.stdin.write(stdin, 'utf8', () => {
				try {
					child.stdin?.end();
				} catch {
					// ignore
				}
			});
		}
	});
}

export class CliChatModel extends BaseChatModel<CliChatModelConfig> {
	constructor(modelId: string, config: CliChatModelConfig, tools: Tool[] = []) {
		super('cli', modelId, config, tools);
	}

	async generate(messages: Message[], config?: CliChatModelConfig): Promise<GenerateResult> {
		if (this.tools.length > 0) {
			throw new Error(
				'The CLI chat model does not support tool calling. Use an API-based chat model for agents with tools.',
			);
		}

		const merged = { ...this.defaultConfig, ...config } as CliChatModelConfig;
		if (!merged.command?.trim()) {
			throw new Error('CLI chat model: command is required.');
		}

		const stdin = buildStdinPayload(messages, merged.inputMode);
		const { stdout, stderr, exitCode } = await runCommand(
			{
				...merged,
				args: merged.args ?? [],
				inputMode: merged.inputMode ?? 'json-messages',
				command: merged.command,
			},
			stdin,
		);

		if (exitCode !== 0) {
			const detail = stderr || stdout || 'no output';
			throw new Error(
				`CLI chat model: process exited with code ${exitCode}. stderr: ${detail.slice(0, 2000)}`,
			);
		}

		const outLen = stdout.length;
		return {
			finishReason: 'stop',
			usage: {
				promptTokens: 0,
				completionTokens: 0,
				totalTokens: 0,
				additionalMetadata: { cliCharEstimate: outLen + stdin.length },
			},
			message: {
				role: 'assistant',
				content: [{ type: 'text', text: stdout }],
			},
			providerMetadata: {
				cli: {
					stderr: stderr || undefined,
					exitCode,
				},
			},
		};
	}

	async *stream(
		messages: Message[],
		config?: CliChatModelConfig,
	): AsyncIterable<StreamChunk> {
		const result = await this.generate(messages, config);
		const text = result.message.content
			.filter((c): c is { type: 'text'; text: string } => c.type === 'text')
			.map((c) => c.text)
			.join('');
		if (text.length > 0) {
			yield { type: 'text-delta', delta: text };
		}
		yield { type: 'finish', finishReason: 'stop', usage: result.usage };
	}

	withTools(tools: Tool[]): ChatModel<CliChatModelConfig> {
		return new CliChatModel(this.modelId, (this.defaultConfig ?? { command: '' }) as CliChatModelConfig, [
			...this.tools,
			...tools,
		]);
	}
}

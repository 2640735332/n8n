import { CliChatModel, getConnectionHintNoticeField, supplyModel } from '@n8n/ai-utilities';
import {
	NodeConnectionTypes,
	type INodeType,
	type INodeTypeDescription,
	type ISupplyDataFunctions,
	type SupplyData,
} from 'n8n-workflow';

export class LmChatCli implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'CLI Chat Model',
		name: 'lmChatCli',
		icon: 'file:cli.svg',
		group: ['transform'],
		version: 1,
		description: 'Call a local CLI as the chat model (prompt on stdin, reply on stdout)',
		defaults: {
			name: 'CLI Chat Model',
		},
		codex: {
			categories: ['AI'],
			subcategories: {
				AI: ['Language Models', 'Root Nodes'],
				'Language Models': ['Chat Models (Recommended)'],
			},
		},

		inputs: [],

		outputs: [NodeConnectionTypes.AiLanguageModel],
		outputNames: ['Model'],

		properties: [
			getConnectionHintNoticeField([NodeConnectionTypes.AiChain, NodeConnectionTypes.AiAgent]),
			{
				displayName: 'Model ID (label)',
				name: 'modelId',
				type: 'string',
				default: 'cli',
				description:
					'Label used in traces and UI. Does not change which executable is run (see Command).',
			},
			{
				displayName: 'Command',
				name: 'command',
				type: 'string',
				default: '',
				placeholder: 'agent',
				required: true,
				description:
					'Executable name or full path. Must be on PATH for the n8n process, or be an absolute path.',
			},
			{
				displayName: 'Extra Arguments',
				name: 'extraArguments',
				type: 'string',
				default: '',
				typeOptions: {
					rows: 4,
				},
				description:
					'One argument per line (each line is a single argv). Example: a line with -p, next line with my prompt is two separate args.',
			},
			{
				displayName: 'Input Mode',
				name: 'inputMode',
				type: 'options',
				default: 'json-messages',
				options: [
					{
						name: 'JSON — all messages (role + text)',
						value: 'json-messages',
						description:
							'Writes a JSON array to stdin: {"role","text"}[] built from the conversation.',
					},
					{
						name: 'Last user text only',
						value: 'last-user-text',
						description: 'Sends only the last user turn as plain text (no JSON).',
					},
				],
			},
			{
				displayName: 'Run Via Shell',
				name: 'useShell',
				type: 'boolean',
				default: false,
				description:
					'If enabled, the command and arguments are joined and executed with the system shell (less safe; can help for Windows .cmd or complex invocations).',
			},
			{
				displayName: 'Options',
				name: 'options',
				type: 'collection',
				placeholder: 'Add option',
				default: {},
				options: [
					{
						displayName: 'Working Directory',
						name: 'cwd',
						type: 'string',
						default: '',
						description: 'If empty, the default is the n8n process current working directory',
					},
					{
						displayName: 'Timeout (ms)',
						name: 'timeout',
						type: 'number',
						default: 120000,
						typeOptions: {
							minValue: 1000,
						},
						description: 'Stops the child process with SIGTERM after this many milliseconds',
					},
				],
			},
		],
	};

	async supplyData(this: ISupplyDataFunctions, itemIndex: number): Promise<SupplyData> {
		const modelId = (this.getNodeParameter('modelId', itemIndex) as string) || 'cli';
		const command = (this.getNodeParameter('command', itemIndex) as string).trim();
		const extraArguments = this.getNodeParameter('extraArguments', itemIndex, '') as string;
		const inputMode = this.getNodeParameter('inputMode', itemIndex) as
			| 'json-messages'
			| 'last-user-text';
		const useShell = this.getNodeParameter('useShell', itemIndex) as boolean;
		const options = this.getNodeParameter('options', itemIndex, {}) as {
			cwd?: string;
			timeout?: number;
		};

		const args = extraArguments
			.split('\n')
			.map((a) => a.trim())
			.filter((a) => a.length > 0);

		const model = new CliChatModel(modelId, {
			command,
			args,
			cwd: options.cwd?.trim() || undefined,
			inputMode,
			shell: useShell,
			timeout: options.timeout,
		});

		return supplyModel(this, model);
	}
}

import { CliChatModel } from '../../chat-model/cli-chat-model';
import type { Message } from '../../types/message';

describe('CliChatModel', () => {
	const echoScript =
		"process.stdin.setEncoding('utf8');let b='';process.stdin.on('data',c=>b+=c);process.stdin.on('end',()=>process.stdout.write('OUT:'+b.trim()));";

	it('sends last user text on stdin and maps stdout to the assistant message', async () => {
		const m = new CliChatModel('test', {
			command: process.execPath,
			args: ['-e', echoScript],
			inputMode: 'last-user-text',
		});
		const messages: Message[] = [
			{ role: 'user', content: [{ type: 'text', text: 'ping' }] },
		];
		const r = await m.generate(messages);
		expect(r.message.content[0]).toEqual({ type: 'text', text: 'OUT:ping' });
	});

	it('sends json-messages on stdin and maps stdout to the assistant message', async () => {
		const m = new CliChatModel('test', {
			command: process.execPath,
			args: ['-e', echoScript],
			inputMode: 'json-messages',
		});
		const messages: Message[] = [
			{ role: 'user', content: [{ type: 'text', text: 'a' }] },
		];
		const r = await m.generate(messages);
		// echo returns OUT:<json>
		expect(r.message.content[0].type).toBe('text');
		expect((r.message.content[0] as { text: string }).text).toContain('OUT:');
		expect((r.message.content[0] as { text: string }).text).toContain('user');
	});

	it('rejects when tools are bound (tool calling not supported)', async () => {
		const m = new CliChatModel('test', {
			command: process.execPath,
			args: ['-e', echoScript],
			inputMode: 'last-user-text',
		});
		const withTools = m.withTools([
			{
				type: 'function',
				name: 'noop',
				description: 'd',
				inputSchema: { type: 'object', properties: {} },
			},
		]);
		const messages: Message[] = [
			{ role: 'user', content: [{ type: 'text', text: 'x' }] },
		];
		await expect(withTools.generate(messages)).rejects.toThrow(/tool calling/i);
	});
});

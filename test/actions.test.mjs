import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';

const require = createRequire(import.meta.url);
const { Postcapy } = require('../dist/nodes/Postcapy/Postcapy.node.js');

test('draft retries reuse the posting key and later loop iterations can create their own draft', async () => {
	const node = new Postcapy();
	const requests = [];
	const parameters = {
		resource: 'post',
		operation: 'create',
		postAction: 'draft',
		inputMode: 'simple',
		channelIds: ['01CH0000000000000000000001'],
		text: 'Check the release notes',
		additionalFields: {},
	};
	let run = 0;
	const context = {
		getCredentials: async () => ({ baseUrl: 'https://postcapy.example/' }),
		getNode: () => ({ id: 'my-node' }),
		getExecutionId: () => 'execution-1',
		getWorkflowDataProxy: () => ({ $thisRunIndex: run }),
		getInputData: () => [{ json: {} }],
		getNodeParameter: (key) => parameters[key],
		continueOnFail: () => false,
		helpers: {
			httpRequestWithAuthentication: (_, request) => {
				requests.push(request);

				return { data: { id: 'draft-id' } };
			},
			returnJsonArray: (json) => [{ json }],
			constructExecutionMetaData: (items) => items,
		},
	};

	const [[draft]] = await node.execute.call(context);
	await node.execute.call(context);
	run++;
	await node.execute.call(context);

	assert.equal(draft.json.id, 'draft-id');
	assert.equal(requests[0].url, 'https://postcapy.example/api/v1/posts');
	assert.equal(requests[0].body.action, 'draft');
	const keys = requests.map((request) => request.headers['Idempotency-Key']);
	assert.equal(keys[0], keys[1]);
	assert.notEqual(keys[0], keys[2]);
});

test('a failed workspace request reports the HTTP status and the affected input item', async () => {
	const node = new Postcapy();
	let calls = 0;
	const context = {
		getCredentials: async () => ({ baseUrl: 'https://postcapy.example' }),
		getNode: () => ({ id: 'my-node', name: 'Postcapy', type: 'postcapy' }),
		getInputData: () => [{ json: {} }, { json: {} }],
		getNodeParameter: (key) => ({ resource: 'workspace', operation: 'get' })[key],
		continueOnFail: () => false,
		helpers: {
			httpRequestWithAuthentication: () => {
				if (++calls === 2) {
					throw { statusCode: 429 };
				}

				return { data: { name: 'Demo' } };
			},
			returnJsonArray: (json) => [{ json }],
			constructExecutionMetaData: (items) => items,
		},
	};

	await assert.rejects(node.execute.call(context), { httpCode: '429', context: { itemIndex: 1 } });
});

import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';

const require = createRequire(import.meta.url);
const { Workflow } = require('n8n-workflow');
const { Postcapy } = require('../dist/nodes/Postcapy/Postcapy.node.js');
const { PostcapyTrigger } = require('../dist/nodes/Postcapy/PostcapyTrigger.node.js');

const action = new Postcapy();
const trigger = new PostcapyTrigger();
const nodeTypes = {
	getByNameAndVersion: (name) => ({
		'n8n-nodes-postcapy.postcapy': action,
		'n8n-nodes-postcapy.postcapyTrigger': trigger,
	})[name],
};

async function execute(workflow, node, input, request) {
	const [output] = await workflow.nodeTypes.getByNameAndVersion(node.type).execute.call({
		getNode: () => node,
		getExecutionId: () => 'execution-1',
		getWorkflowDataProxy: () => ({ $thisRunIndex: 0 }),
		getCredentials: async () => ({ baseUrl: 'https://postcapy.example' }),
		getInputData: () => input,
		getNodeParameter(key, index, fallback) {
			const value = key.split('.').reduce((data, part) => data?.[part], node.parameters);
			return workflow.expression.getParameterValue(
				value ?? fallback, null, 0, index, node.name, input, 'manual', {},
			);
		},
		continueOnFail: () => false,
		helpers: {
			httpRequestWithAuthentication: (_, options) => request(options),
			returnJsonArray: (data) => [data].flat().map((json) => ({ json })),
			constructExecutionMetaData: (items) => items,
		},
	});

	return output;
}

test('the example passes the selected channel to a single draft without scheduling or publishing', async () => {
	const example = structuredClone(require('../examples/create-draft.json'));
	const workflow = new Workflow({ ...example, nodeTypes });
	const start = example.nodes.find((node) => node.type === 'n8n-nodes-base.manualTrigger');
	const requests = [];
	const channel = { id: 'channel-1', name: 'News' };
	let input = [{ json: {} }];

	for (const name of workflow.getChildNodes(start.name).reverse()) {
		const node = workflow.getNode(name);
		input = await execute(workflow, node, input, (request) => {
			requests.push(request);
			return request.method === 'GET' ? { data: [channel] } : { data: { id: 'draft-1' } };
		});
	}

	assert.deepEqual(requests.map(({ method, url }) => [method, url]), [
		['GET', 'https://postcapy.example/api/v1/channels?limit=1'],
		['POST', 'https://postcapy.example/api/v1/posts'],
	]);
	assert.equal(requests[1].body.action, 'draft');
	assert.deepEqual(requests[1].body.channels, [{ channel_id: channel.id }]);
	assert.match(requests[1].body.text, /News/);
});

function runAction(parameters, request) {
	const node = { name: 'Postcapy', type: 'n8n-nodes-postcapy.postcapy', typeVersion: 1, parameters };
	const workflow = new Workflow({ nodes: [node], connections: {}, active: false, nodeTypes });
	return execute(workflow, node, [{ json: {} }], request);
}

test('media searches carry filters and stop at the requested limit across API pages', async () => {
	const urls = [];
	const items = await runAction({
		resource: 'media', operation: 'getAll', mediaFilters: { search: 'logo' }, limit: 51,
	}, ({ url }) => {
		urls.push(url);
		return {
			data: urls.length === 1 ? Array.from({ length: 50 }, (_, id) => ({ id })) : [{ id: 50 }],
			links: { next: 'more+items' },
		};
	});

	assert.deepEqual(urls, [
		'https://postcapy.example/api/v1/media?search=logo&limit=50',
		'https://postcapy.example/api/v1/media?search=logo&limit=1&cursor=more%2Bitems',
	]);
	assert.equal(items[50].json.id, 50);
});

test('media-only posts require an attachment and send no caption', async () => {
	const parameters = { resource: 'post', operation: 'create', channelIds: ['channel-1'], inputMode: 'media' };
	const posts = [];
	const request = ({ body }) => {
		posts.push(body);
		return { data: { id: 'draft-1' } };
	};

	await assert.rejects(runAction(parameters, request), { name: 'NodeOperationError' });
	assert.deepEqual(posts, []);
	await runAction({ ...parameters, additionalFields: { mediaIds: 'image-1' } }, request);
	assert.deepEqual(posts[0].media_ids, ['image-1']);
	assert.equal(posts[0].text, '');
});

test('the failure example looks up the post from the publication event', async () => {
	const example = structuredClone(require('../examples/inspect-failed-deliveries.json'));
	const workflow = new Workflow({ ...example, nodeTypes });
	const [start] = workflow.queryNodes((type) => Boolean(type.webhook));
	const [next] = workflow.getChildNodes(start.name);
	const event = { event: 'publication.failed', data: { post_group_id: 'post-1' } };
	const requests = [];

	await execute(workflow, workflow.getNode(next), [{ json: event }], ({ method, url }) => {
		requests.push([method, url]);
		return { data: [] };
	});

	assert.deepEqual(requests, [['GET', 'https://postcapy.example/api/v1/posts/post-1/deliveries']]);
});

test('custom keys are sent on raw JSON and batch creates', async () => {
	const requests = [];
	const request = ({ url, headers }) => {
		requests.push([url, headers['Idempotency-Key']]);
		return { data: {} };
	};

	await runAction({
		resource: 'post', operation: 'create', inputMode: 'json',
		jsonBody: '{"action":"draft","channels":[{"channel_id":"channel-1"}]}',
		jsonOptions: { idempotencyKey: 'draft-1' },
	}, request);
	await runAction({
		resource: 'post', operation: 'createBatch',
		batchPosts: '[{"channel_id":"channel-1","text":"Newsletter"}]',
		batchOptions: { idempotencyKey: 'batch-1' },
	}, request);

	assert.deepEqual(requests, [
		['https://postcapy.example/api/v1/posts', 'draft-1'],
		['https://postcapy.example/api/v1/posts/batch', 'batch-1'],
	]);
});

test('open slots and top posts are scoped to the selected channels', async () => {
	const requests = [];
	const request = ({ url }) => {
		requests.push(new URL(url));
		return { data: [] };
	};

	await runAction({
		resource: 'channel', operation: 'findNextSlot',
		slotOptions: { channelIds: ['news'], after: '2026-12-10T09:00:00+02:00' },
	}, request);
	await runAction({
		resource: 'channel', operation: 'listFreeSlots', slotOptions: { channelIds: ['blog'] },
		slotsFrom: '2026-12-10T00:00:00Z', slotsTo: '2026-12-11T00:00:00Z',
	}, request);
	await runAction({
		resource: 'analytics', operation: 'topPosts', topPostsOptions: { channelIds: ['blog', 'news'] },
	}, request);

	assert.equal(requests[0].searchParams.get('after'), '2026-12-10T07:00:00.000Z');
	assert.deepEqual(requests.map((url) => url.searchParams.getAll('channel_ids[]')), [
		['news'], ['blog'], ['blog', 'news'],
	]);
});

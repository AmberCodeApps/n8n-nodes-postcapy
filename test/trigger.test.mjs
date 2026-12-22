import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';

const require = createRequire(import.meta.url);
const { PostcapyTrigger } = require('../dist/nodes/Postcapy/PostcapyTrigger.node.js');
const { computePostcapySignature } = require('../dist/nodes/Postcapy/WebhookVerification.js');

const trigger = new PostcapyTrigger();
const hooks = trigger.webhookMethods.default;

function context(data, request) {
	return {
		getNode: () => ({ name: 'Postcapy Trigger', type: 'postcapyTrigger' }),
		getCredentials: async () => ({ baseUrl: 'https://postcapy.example' }),
		getWorkflowStaticData: () => data,
		getNodeWebhookUrl: () => 'https://example.com/trigger',
		getNodeParameter: (key, fallback) => (key === 'events' ? ['post.published'] : fallback),
		getWorkflow: () => ({ name: 'My workflow' }),
		helpers: { httpRequestWithAuthentication: (_, options) => request(options) },
	};
}

test('failed cleanup preserves the subscription for retry until Postcapy confirms deletion', async () => {
	const data = { webhookId: 'old', webhookSecret: 'whsec_example' };
	const calls = [];
	const ctx = context(data, ({ method, url }) => {
		calls.push([method, url]);

		throw { statusCode: calls.length === 1 ? 503 : 404 };
	});

	await assert.rejects(hooks.delete.call(ctx), { httpCode: '503' });
	assert.equal(data.webhookSecret, 'whsec_example');

	await hooks.delete.call(ctx);
	assert.deepEqual(calls, [
		['DELETE', 'https://postcapy.example/api/v1/webhooks/old'],
		['DELETE', 'https://postcapy.example/api/v1/webhooks/old'],
	]);
	assert.deepEqual(data, {});
});

test('activation replaces a rotated signing secret and reuses an unchanged registration', async () => {
	const data = {};
	let subscription;
	const ctx = context(data, ({ method, body }) => {
		if (method === 'POST') {
			subscription = { ...body, id: 'existing', secret_rotated_at: '2026-12-01T00:00:00Z' };

			return { data: { ...subscription, secret: 'whsec_example' } };
		}

		if (method === 'GET') {
			return { data: [subscription], links: { next: null } };
		}

		if (method === 'DELETE') {
			subscription = null;

			return { data: { deleted: true } };
		}

		throw new Error(method);
	});

	await hooks.create.call(ctx);
	assert.equal(await hooks.checkExists.call(ctx), true);

	subscription.secret_rotated_at = '2026-12-02T00:00:00Z';
	assert.equal(await hooks.checkExists.call(ctx), false);
	assert.equal(subscription, null);
	assert.deepEqual(data, {});
});

test('a subscription that never returns a signing secret is cleaned up', async () => {
	const data = {};
	const calls = [];
	const ctx = context(data, ({ method }) => {
		calls.push(method);

		return { data: { id: 'incomplete' } };
	});

	await assert.rejects(hooks.create.call(ctx));
	assert.deepEqual(calls, ['POST', 'DELETE']);
	assert.deepEqual(data, {});
});

test('only signed requests can enter the workflow, using the original JSON bytes', async (t) => {
	const timestamp = 1765000100;
	t.mock.timers.enable({ apis: ['Date'], now: timestamp * 1000 });
	const rawBody = Buffer.from('{"event":"post.published","ratio":1.0}');
	const secret = 'whsec_example';
	const headers = { 'X-Postcapy-Timestamp': String(timestamp) };
	let status;
	const response = {
		status: (code) => {
			status = code;

			return response;
		},
		json: () => {},
	};
	const ctx = {
		getRequestObject: () => ({ rawBody }),
		getResponseObject: () => response,
		getHeaderData: () => headers,
		getBodyData: () => JSON.parse(rawBody.toString()),
		getNodeParameter: () => ({ verifySignature: false }),
		getWorkflowStaticData: () => ({ webhookSecret: secret }),
		helpers: { returnJsonArray: (json) => [{ json }] },
	};

	assert.equal((await trigger.webhook.call(ctx)).workflowData, undefined);
	assert.equal(status, 401);

	headers['X-Postcapy-Signature'] = computePostcapySignature(secret, timestamp, rawBody);
	const accepted = await trigger.webhook.call(ctx);
	assert.equal(accepted.workflowData[0][0].json.event, 'post.published');
});

test('activation restricts the subscription to the selected channels and reuses it', async () => {
	let subscription;
	const ctx = context({}, ({ method, body }) => {
		if (method === 'POST') {
			subscription = { ...body, id: 'scoped' };
			return { data: { ...subscription, secret: 'whsec_example' } };
		}

		assert.equal(method, 'GET');
		return { data: [subscription], links: { next: null } };
	});
	ctx.getNodeParameter = (key) => ({
		events: ['post.published'],
		options: { channelIds: ['channel-1'] },
	})[key];

	await hooks.create.call(ctx);

	assert.equal(subscription.all_channels, false);
	assert.deepEqual(subscription.channel_ids, ['channel-1']);
	assert.equal(await hooks.checkExists.call(ctx), true);
});

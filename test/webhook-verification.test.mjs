import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';

const require = createRequire(import.meta.url);
const {
	computePostcapySignature,
	extractPostcapyWebhookHeaders,
	verifyPostcapyWebhookSignature,
	webhookMatchesConfig,
	buildWebhookOutputPayload,
} = require('../dist/nodes/Postcapy/WebhookVerification.js');

test('computePostcapySignature matches Postcapy v1=<hmac-sha256> format', () => {
	const secret = 'whsec_test_secret_123456';
	const timestamp = 1765000000;
	const rawBody = JSON.stringify({ event: 'publication.completed', post_id: '01JXYZ00000000000000000001' });

	const signature = computePostcapySignature(secret, timestamp, rawBody);
	assert.match(signature, /^v1=[0-9a-f]{64}$/);
	assert.equal(signature, computePostcapySignature(secret, String(timestamp), Buffer.from(rawBody, 'utf8')));
});

test('verifyPostcapyWebhookSignature accepts valid signed delivery with case-insensitive headers', () => {
	const secret = 'whsec_live_secret_abc';
	const now = 1765000100;
	const timestamp = now - 30;
	const rawBody = '{"event":"post.published","data":{"post_id":"01JXYZ00000000000000000002"}}';
	const signature = computePostcapySignature(secret, timestamp, rawBody);

	const result = verifyPostcapyWebhookSignature({
		rawBody,
		secret,
		nowSeconds: now,
		maxAgeSeconds: 300,
		headers: {
			'X-Postcapy-Event': 'post.published',
			'X-Postcapy-Delivery': '01JXYZDELIVERY000000000001',
			'X-Postcapy-Timestamp': String(timestamp),
			'X-Postcapy-Signature': signature,
		},
	});

	assert.equal(result.valid, true);
	assert.equal(result.event, 'post.published');
	assert.equal(result.deliveryId, '01JXYZDELIVERY000000000001');
	assert.equal(result.timestamp, timestamp);
});

test('verifyPostcapyWebhookSignature rejects tampered body, wrong secret, and expired timestamp', () => {
	const secret = 'whsec_live_secret_abc';
	const now = 1765000500;
	const rawBody = '{"event":"publication.failed"}';
	const signature = computePostcapySignature(secret, now, rawBody);

	const tampered = verifyPostcapyWebhookSignature({
		rawBody: '{"event":"publication.completed"}',
		secret,
		nowSeconds: now,
		headers: {
			'x-postcapy-timestamp': String(now),
			'x-postcapy-signature': signature,
		},
	});
	assert.equal(tampered.valid, false);
	assert.match(tampered.reason, /signature/i);

	const wrongSecret = verifyPostcapyWebhookSignature({
		rawBody,
		secret: 'whsec_different',
		nowSeconds: now,
		headers: {
			'x-postcapy-timestamp': String(now),
			'x-postcapy-signature': signature,
		},
	});
	assert.equal(wrongSecret.valid, false);

	const stale = verifyPostcapyWebhookSignature({
		rawBody,
		secret,
		nowSeconds: now + 600,
		maxAgeSeconds: 300,
		headers: {
			'x-postcapy-timestamp': String(now),
			'x-postcapy-signature': signature,
		},
	});
	assert.equal(stale.valid, false);
	assert.match(stale.reason, /tolerance/i);
});

test('verifyPostcapyWebhookSignature allows disabling replay window when maxAgeSeconds is 0', () => {
	const secret = 'whsec_live_secret_abc';
	const oldTimestamp = 1700000000;
	const rawBody = '{"event":"publication.completed"}';
	const signature = computePostcapySignature(secret, oldTimestamp, rawBody);

	const result = verifyPostcapyWebhookSignature({
		rawBody,
		secret,
		nowSeconds: 1765000000,
		maxAgeSeconds: 0,
		headers: {
			'x-postcapy-timestamp': String(oldTimestamp),
			'x-postcapy-signature': signature,
		},
	});

	assert.equal(result.valid, true);
});

test('webhookMatchesConfig compares active state, URL, events, and channel scoping regardless of order', () => {
	const existing = {
		id: '01JXYZWEB00000000000000001',
		url: 'https://n8n.example.com/webhook/postcapy',
		events: ['publication.failed', 'publication.completed'],
		all_channels: false,
		channel_ids: ['01CH0000000000000000000002', '01CH0000000000000000000001'],
		is_active: true,
	};

	assert.equal(
		webhookMatchesConfig(existing, {
			url: 'https://n8n.example.com/webhook/postcapy',
			events: ['publication.completed', 'publication.failed'],
			channelIds: ['01CH0000000000000000000001', '01CH0000000000000000000002'],
		}),
		true,
	);

	assert.equal(
		webhookMatchesConfig(existing, {
			url: 'https://n8n.example.com/webhook/postcapy',
			events: ['publication.completed'],
			channelIds: ['01CH0000000000000000000001', '01CH0000000000000000000002'],
		}),
		false,
	);

	assert.equal(
		webhookMatchesConfig({ ...existing, is_active: false }, {
			url: existing.url,
			events: existing.events,
			channelIds: existing.channel_ids,
		}),
		false,
	);
});

test('buildWebhookOutputPayload enriches body with delivery metadata without overwriting existing fields', () => {
	const headers = extractPostcapyWebhookHeaders({
		'X-Postcapy-Event': 'publication.completed',
		'X-Postcapy-Delivery': '01JXYZDELIVERY000000000099',
		'X-Postcapy-Timestamp': '1765000123',
	});

	const enriched = buildWebhookOutputPayload({ post_id: '01POST00000000000000000001' }, headers);
	assert.deepEqual(enriched, {
		post_id: '01POST00000000000000000001',
		event: 'publication.completed',
		delivery_id: '01JXYZDELIVERY000000000099',
		timestamp: 1765000123,
	});
});

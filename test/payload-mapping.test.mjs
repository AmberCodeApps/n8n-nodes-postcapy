import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';

const require = createRequire(import.meta.url);
const {
	buildBatchPostsPayload,
	buildCreatePostPayload,
	buildQueryString,
	buildUpdatePostPayload,
	describeApiError,
	sanitizeIdempotencyKey,
	toIdList,
} = require('../dist/nodes/Postcapy/GenericFunctions.js');

test('buildCreatePostPayload maps simple scheduled post with media, tags, repeat, and settings', () => {
	const payload = buildCreatePostPayload({
		action: 'schedule',
		channelIds: ['01CH0000000000000000000001', '01CH0000000000000000000002'],
		text: 'Launching our n8n node!',
		scheduledAt: '2026-12-10T14:30:00Z',
		mediaIds: ['01MD0000000000000000000001'],
		shortenLinks: true,
		tags: ['launch', 'n8n'],
		repeatEveryDays: 7,
		providerSettings: { post_type: 'reel' },
	});

	assert.deepEqual(payload, {
		action: 'schedule',
		scheduled_at: '2026-12-10T14:30:00.000Z',
		text: 'Launching our n8n node!',
		media_ids: ['01MD0000000000000000000001'],
		shorten_links: true,
		tags: ['launch', 'n8n'],
		repeat_every_days: 7,
		channels: [
			{ channel_id: '01CH0000000000000000000001', settings: { post_type: 'reel' } },
			{ channel_id: '01CH0000000000000000000002', settings: { post_type: 'reel' } },
		],
	});
});

test('buildCreatePostPayload moves text and media into channel segments when thread replies are provided', () => {
	const payload = buildCreatePostPayload({
		action: 'draft',
		channelIds: ['01CH0000000000000000000001'],
		text: 'Thread opener',
		mediaIds: ['01MD0000000000000000000001'],
		replies: ['Reply 1', '   ', 'Reply 2'],
	});

	assert.equal(payload.text, undefined);
	assert.equal(payload.media_ids, undefined);
	assert.deepEqual(payload.channels, [
		{
			channel_id: '01CH0000000000000000000001',
			segments: [
				{ text: 'Thread opener', media_ids: ['01MD0000000000000000000001'] },
				{ text: 'Reply 1' },
				{ text: 'Reply 2' },
			],
		},
	]);
});

test('buildBatchPostsPayload normalizes timestamps and media IDs for /api/v1/posts/batch', () => {
	const payload = buildBatchPostsPayload([
		{
			channel_id: '01CH0000000000000000000001',
			text: 'Post A',
			scheduled_at: '2026-12-15T10:00:00Z',
			media_ids: '01MD1, 01MD2',
		},
		{
			channel_id: '01CH0000000000000000000002',
			text: 'Draft B',
		},
	]);

	assert.deepEqual(payload, {
		posts: [
			{
				channel_id: '01CH0000000000000000000001',
				text: 'Post A',
				scheduled_at: '2026-12-15T10:00:00.000Z',
				media_ids: ['01MD1', '01MD2'],
			},
			{
				channel_id: '01CH0000000000000000000002',
				text: 'Draft B',
			},
		],
	});
});

test('buildUpdatePostPayload maps optional text, media_ids, and channel_id', () => {
	assert.deepEqual(
		buildUpdatePostPayload({
			text: 'Updated copy',
			mediaIds: '01MD1, 01MD2',
			channelId: ' 01CH1 ',
		}),
		{
			text: 'Updated copy',
			media_ids: ['01MD1', '01MD2'],
			channel_id: '01CH1',
		},
	);
});

test('buildQueryString serializes arrays with Laravel bracket notation and skips empty values', () => {
	const qs = buildQueryString({
		window: 30,
		channel_ids: ['01CH1', '01CH2'],
		empty: '',
		ignored: undefined,
	});

	assert.equal(qs, 'window=30&channel_ids%5B%5D=01CH1&channel_ids%5B%5D=01CH2');
});

test('toIdList handles comma strings, arrays of strings, and arrays of { id } objects', () => {
	assert.deepEqual(toIdList(' id1, id2 , '), ['id1', 'id2']);
	assert.deepEqual(toIdList([{ id: '01A' }, { id: '01B' }]), ['01A', '01B']);
});

test('sanitizeIdempotencyKey enforces Postcapy regex and 200-char limit', () => {
	const key = sanitizeIdempotencyKey(`  n8n/exec 123/${'a'.repeat(250)}  `);
	assert.match(key, /^[A-Za-z0-9._:-]{1,200}$/);
	assert.equal(key.length, 200);
});

test('describeApiError formats Postcapy validation error envelopes', () => {
	const message = describeApiError({
		response: {
			body: {
				error: {
					code: 'validation_error',
					message: 'The given data was invalid.',
					fields: {
						scheduled_at: ['Must be in the future.'],
					},
				},
			},
		},
	});

	assert.equal(message, 'Postcapy: The given data was invalid. — scheduled_at: Must be in the future.');
});

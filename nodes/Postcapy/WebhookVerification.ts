import { createHmac, timingSafeEqual } from 'crypto';
import type { IDataObject } from 'n8n-workflow';

export const POSTCAPY_EVENT_HEADER = 'x-postcapy-event';
export const POSTCAPY_DELIVERY_HEADER = 'x-postcapy-delivery';
export const POSTCAPY_TIMESTAMP_HEADER = 'x-postcapy-timestamp';
export const POSTCAPY_SIGNATURE_HEADER = 'x-postcapy-signature';

export interface PostcapyWebhookHeaders {
	event?: string;
	deliveryId?: string;
	timestamp?: string;
	signature?: string;
}

export interface VerifyPostcapyWebhookInput {
	rawBody: string | Buffer;
	headers: Record<string, unknown>;
	secret: string;
	maxAgeSeconds?: number;
	nowSeconds?: number;
}

export interface VerifyPostcapyWebhookResult {
	valid: boolean;
	reason?: string;
	event?: string;
	deliveryId?: string;
	timestamp?: number;
}

/**
 * Computes Postcapy's `X-Postcapy-Signature` header value:
 * `v1=<hmac-sha256-hex>` over `<timestamp>.<raw_body>`.
 */
export function computePostcapySignature(
	secret: string,
	timestamp: string | number,
	rawBody: string | Buffer,
): string {
	const payload = Buffer.isBuffer(rawBody) ? rawBody.toString('utf8') : rawBody;
	const digest = createHmac('sha256', secret)
		.update(`${String(timestamp)}.${payload}`)
		.digest('hex');

	return `v1=${digest}`;
}

/**
 * Reads Postcapy webhook headers case-insensitively from an incoming HTTP request.
 */
export function extractPostcapyWebhookHeaders(
	headers: Record<string, unknown>,
): PostcapyWebhookHeaders {
	const normalized: Record<string, string> = {};

	for (const [key, value] of Object.entries(headers)) {
		const lower = key.toLowerCase();

		if (typeof value === 'string') {
			normalized[lower] = value;
		} else if (Array.isArray(value) && typeof value[0] === 'string') {
			normalized[lower] = value[0];
		}
	}

	return {
		event: normalized[POSTCAPY_EVENT_HEADER],
		deliveryId: normalized[POSTCAPY_DELIVERY_HEADER],
		timestamp: normalized[POSTCAPY_TIMESTAMP_HEADER],
		signature: normalized[POSTCAPY_SIGNATURE_HEADER],
	};
}

/**
 * Verifies an incoming Postcapy webhook delivery using `X-Postcapy-Timestamp` and
 * `X-Postcapy-Signature` with constant-time comparison and optional replay protection.
 */
export function verifyPostcapyWebhookSignature(
	input: VerifyPostcapyWebhookInput,
): VerifyPostcapyWebhookResult {
	const { rawBody, headers, secret, maxAgeSeconds = 300 } = input;
	const extracted = extractPostcapyWebhookHeaders(headers);

	if (typeof secret !== 'string' || secret.trim() === '') {
		return { valid: false, reason: 'Missing webhook signing secret' };
	}

	if (!extracted.timestamp || !/^\d+$/.test(extracted.timestamp)) {
		return { valid: false, reason: 'Missing or invalid X-Postcapy-Timestamp header' };
	}

	const parsedTimestamp = Number.parseInt(extracted.timestamp, 10);

	if (!Number.isSafeInteger(parsedTimestamp) || parsedTimestamp <= 0) {
		return { valid: false, reason: 'Invalid X-Postcapy-Timestamp value' };
	}

	if (maxAgeSeconds > 0) {
		const now = input.nowSeconds ?? Math.floor(Date.now() / 1000);

		if (Math.abs(now - parsedTimestamp) > maxAgeSeconds) {
			return { valid: false, reason: 'Webhook timestamp outside allowed tolerance window' };
		}
	}

	if (!extracted.signature || !extracted.signature.startsWith('v1=')) {
		return { valid: false, reason: 'Missing or malformed X-Postcapy-Signature header' };
	}

	const expected = computePostcapySignature(secret, extracted.timestamp, rawBody);
	const expectedBuf = Buffer.from(expected, 'utf8');
	const receivedBuf = Buffer.from(extracted.signature, 'utf8');

	if (expectedBuf.length !== receivedBuf.length || !timingSafeEqual(expectedBuf, receivedBuf)) {
		return { valid: false, reason: 'Invalid webhook signature' };
	}

	return {
		valid: true,
		event: extracted.event,
		deliveryId: extracted.deliveryId,
		timestamp: parsedTimestamp,
	};
}

/**
 * Checks whether an existing Postcapy webhook subscription matches the desired n8n Trigger config.
 */
export function webhookMatchesConfig(
	existing: IDataObject,
	expected: { url: string; events: string[]; channelIds: string[] },
): boolean {
	if (existing.is_active !== true) {
		return false;
	}

	if (String(existing.url ?? '') !== expected.url) {
		return false;
	}

	const existingEvents = Array.isArray(existing.events)
		? existing.events.map((entry) => String(entry)).sort()
		: [];
	const expectedEvents = [...expected.events].sort();

	if (
		existingEvents.length !== expectedEvents.length ||
		existingEvents.some((event, index) => event !== expectedEvents[index])
	) {
		return false;
	}

	const expectedAllChannels = expected.channelIds.length === 0;

	if (Boolean(existing.all_channels) !== expectedAllChannels) {
		return false;
	}

	if (!expectedAllChannels) {
		const existingChannels = Array.isArray(existing.channel_ids)
			? existing.channel_ids.map((entry) => String(entry)).sort()
			: [];
		const expectedChannels = [...expected.channelIds].sort();

		if (
			existingChannels.length !== expectedChannels.length ||
			existingChannels.some((channelId, index) => channelId !== expectedChannels[index])
		) {
			return false;
		}
	}

	return true;
}

/**
 * Enriches an incoming webhook JSON body with Postcapy delivery metadata headers when present.
 */
export function buildWebhookOutputPayload(
	body: IDataObject,
	headers: PostcapyWebhookHeaders,
): IDataObject {
	return {
		...body,
		...(headers.event && body.event === undefined ? { event: headers.event } : {}),
		...(headers.deliveryId && body.delivery_id === undefined
			? { delivery_id: headers.deliveryId }
			: {}),
		...(headers.timestamp && body.timestamp === undefined
			? { timestamp: Number.parseInt(headers.timestamp, 10) }
			: {}),
	};
}

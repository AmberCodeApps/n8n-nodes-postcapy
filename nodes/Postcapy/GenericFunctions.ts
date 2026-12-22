import type {
	IDataObject,
	IExecuteFunctions,
	IHookFunctions,
	IHttpRequestMethods,
	IHttpRequestOptions,
	ILoadOptionsFunctions,
	JsonObject,
} from 'n8n-workflow';
import { NodeApiError } from 'n8n-workflow';

export type PostcapyRequestContext = IExecuteFunctions | IHookFunctions | ILoadOptionsFunctions;

export interface CreatePostPayloadInput {
	action: string;
	channelIds: string[];
	text: string;
	scheduledAt?: string;
	mediaIds?: string[];
	replies?: string[];
	shortenLinks?: boolean;
	tags?: string[];
	repeatEveryDays?: number;
	providerSettings?: IDataObject;
}

/**
 * Calls the Postcapy REST API (`/api/v1`) with the stored workspace key.
 * Responses use `{ data, api_version }` for items or `{ data, links: { next }, meta }` for lists.
 */
export async function postcapyApiRequest(
	this: PostcapyRequestContext,
	method: IHttpRequestMethods,
	path: string,
	options: {
		body?: IDataObject | FormData;
		qs?: IDataObject;
		headers?: IDataObject;
	} = {},
): Promise<IDataObject> {
	const credentials = await this.getCredentials('postcapyApi');
	const baseUrl = String(credentials.baseUrl).replace(/\/+$/, '');
	const queryString = buildQueryString(options.qs);
	const url = `${baseUrl}/api/v1${path}${queryString !== '' ? `?${queryString}` : ''}`;

	const request: IHttpRequestOptions = {
		method,
		url,
		headers: {
			Accept: 'application/json',
			'X-Postcapy-Client': 'n8n',
			...(options.headers ?? {}),
		},
		body: options.body,
		json: !(options.body instanceof FormData),
	};

	try {
		return (await this.helpers.httpRequestWithAuthentication.call(
			this,
			'postcapyApi',
			request,
		)) as IDataObject;
	} catch (error) {
		throw new NodeApiError(this.getNode(), error as JsonObject, {
			message: describeApiError(error as JsonObject),
		});
	}
}

/**
 * Follows cursor pagination (`links.next`) used across all `/api/v1` list endpoints.
 */
export async function postcapyCursorRequest(
	this: PostcapyRequestContext,
	path: string,
	qs: IDataObject = {},
	limit = Infinity,
): Promise<IDataObject[]> {
	const pageSize = path === '/media' ? 50 : 100;
	const items: IDataObject[] = [];
	let cursor: string | null = null;

	do {
		const response: IDataObject = await postcapyApiRequest.call(this, 'GET', path, {
			qs: { ...qs, limit: Math.min(pageSize, limit - items.length), ...(cursor !== null ? { cursor } : {}) },
		});
		items.push(...((response.data as IDataObject[]) ?? []));
		const links = (response.links as IDataObject | undefined) ?? {};
		cursor = typeof links.next === 'string' && links.next !== '' ? links.next : null;
	} while (cursor !== null && items.length < limit);

	return items;
}

/**
 * Sanitizes an Idempotency-Key value to Postcapy's allowed character set `[A-Za-z0-9._:-]{1,200}`.
 */
export function sanitizeIdempotencyKey(raw: string): string {
	return raw.trim().replace(/[^A-Za-z0-9._:-]/g, '-').slice(0, 200);
}

/**
 * `POST /api/v1/posts` and `POST /api/v1/posts/batch` require an `Idempotency-Key`
 * matching `[A-Za-z0-9._:-]{1,200}`. Deriving it from execution, node, loop iteration, and item prevents
 * n8n's "Retry On Fail" from creating duplicate posts.
 */
export function idempotencyKeyFor(
	context: IExecuteFunctions,
	itemIndex: number,
	suffix = '',
	customKey?: string,
): string {
	if (typeof customKey === 'string' && customKey.trim() !== '') {
		const sanitized = sanitizeIdempotencyKey(customKey);

		if (sanitized !== '') {
			return sanitized;
		}
	}

	const executionId = context.getExecutionId();
	const runIndex = context.getWorkflowDataProxy(itemIndex).$thisRunIndex;

	return sanitizeIdempotencyKey(`n8n:${executionId}:${context.getNode().id}:${runIndex}:${itemIndex}${suffix}`);
}

/**
 * Accepts "id1, id2", an array of IDs, or an array of `{ id }` objects (such as Media upload output).
 */
export function toIdList(value: unknown): string[] {
	if (Array.isArray(value)) {
		return value
			.map((entry) => (typeof entry === 'object' && entry !== null ? (entry as IDataObject).id : entry))
			.filter((entry): entry is string => typeof entry === 'string' && entry.trim() !== '')
			.map((entry) => entry.trim());
	}

	if (typeof value === 'string') {
		return value
			.split(',')
			.map((entry) => entry.trim())
			.filter((entry) => entry !== '');
	}

	return [];
}

/**
 * Parses a JSON object parameter value (string or already-parsed object).
 */
export function parseJsonObject(value: unknown): IDataObject {
	if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
		return value as IDataObject;
	}

	if (typeof value === 'string' && value.trim() !== '') {
		const parsed: unknown = JSON.parse(value);

		if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
			return parsed as IDataObject;
		}
	}

	return {};
}

/**
 * Parses a JSON array parameter value (string or already-parsed array).
 */
export function parseJsonArray(value: unknown): IDataObject[] {
	const raw: unknown = typeof value === 'string' ? JSON.parse(value) : value;

	if (!Array.isArray(raw)) {
		throw new Error('Expected a JSON array of post objects');
	}

	return raw as IDataObject[];
}

/**
 * Builds the `POST /api/v1/posts` request body from Simple mode parameters.
 */
export function buildCreatePostPayload(input: CreatePostPayloadInput): IDataObject {
	const mediaIds = input.mediaIds ?? [];
	const extraSettings = input.providerSettings ?? {};
	const hasSettings = Object.keys(extraSettings).length > 0;
	const replies = (input.replies ?? []).filter((reply) => reply.trim() !== '');

	const channels: IDataObject[] = input.channelIds.map((channelId) => {
		const entry: IDataObject = { channel_id: channelId };

		if (hasSettings) {
			entry.settings = extraSettings;
		}

		if (replies.length > 0) {
			entry.segments = [
				{ text: input.text, ...(mediaIds.length > 0 ? { media_ids: mediaIds } : {}) },
				...replies.map((reply) => ({ text: reply })),
			];
		}

		return entry;
	});

	const body: IDataObject = { action: input.action, channels };

	if (replies.length === 0) {
		body.text = input.text;

		if (mediaIds.length > 0) {
			body.media_ids = mediaIds;
		}
	}

	if (input.action === 'schedule' && typeof input.scheduledAt === 'string' && input.scheduledAt.trim() !== '') {
		body.scheduled_at = new Date(input.scheduledAt).toISOString();
	}

	if (input.shortenLinks === true) {
		body.shorten_links = true;
	}

	const tags = (input.tags ?? []).filter((tag) => tag.trim() !== '');

	if (tags.length > 0) {
		body.tags = tags;
	}

	if (typeof input.repeatEveryDays === 'number' && input.repeatEveryDays > 0) {
		body.repeat_every_days = input.repeatEveryDays;
	}

	return body;
}

/**
 * Builds and normalizes the `POST /api/v1/posts/batch` request body.
 */
export function buildBatchPostsPayload(posts: IDataObject[]): IDataObject {
	const normalized = posts.map((post) => {
		const entry: IDataObject = {
			channel_id: String(post.channel_id ?? '').trim(),
			text: post.text === null || post.text === undefined ? null : String(post.text),
		};

		if (typeof post.scheduled_at === 'string' && post.scheduled_at.trim() !== '') {
			entry.scheduled_at = new Date(post.scheduled_at).toISOString();
		} else if (post.scheduled_at === null) {
			entry.scheduled_at = null;
		}

		if (post.media_ids !== undefined) {
			const mediaIds = toIdList(post.media_ids);

			if (mediaIds.length > 0) {
				entry.media_ids = mediaIds;
			}
		}

		return entry;
	});

	return { posts: normalized };
}

/**
 * Builds the `PATCH /api/v1/posts/{id}` request body from Update Fields.
 */
export function buildUpdatePostPayload(updateFields: IDataObject): IDataObject {
	const body: IDataObject = {};

	if (updateFields.text !== undefined) {
		body.text = updateFields.text;
	}

	if (updateFields.mediaIds !== undefined && String(updateFields.mediaIds).trim() !== '') {
		body.media_ids = toIdList(updateFields.mediaIds);
	}

	if (typeof updateFields.channelId === 'string' && updateFields.channelId.trim() !== '') {
		body.channel_id = updateFields.channelId.trim();
	}

	return body;
}

/**
 * Serializes query parameters deterministically, using PHP/Laravel bracket notation (`key[]=a&key[]=b`)
 * for arrays so endpoints like `/free-slots/next` and `/analytics/top-posts` receive lists reliably.
 */
export function buildQueryString(qs?: IDataObject): string {
	if (!qs) {
		return '';
	}

	const params = new URLSearchParams();

	for (const [key, value] of Object.entries(qs)) {
		if (value === undefined || value === null || value === '') {
			continue;
		}

		if (Array.isArray(value)) {
			for (const entry of value) {
				if (entry !== undefined && entry !== null && entry !== '') {
					params.append(`${key}[]`, String(entry));
				}
			}
		} else {
			params.append(key, String(value));
		}
	}

	return params.toString();
}

/**
 * Extracts a human-readable message from Postcapy's `{ error: { code, message, fields, request_id } }` envelope.
 */
export function describeApiError(error: JsonObject): string {
	const body = ((error.response as JsonObject | undefined)?.body ?? error.description) as
		| JsonObject
		| undefined;
	const apiError = body?.error as JsonObject | undefined;

	if (apiError && typeof apiError.message === 'string') {
		const fields = apiError.fields as Record<string, string[]> | undefined;
		const fieldMessages = fields
			? Object.entries(fields)
					.map(([field, messages]) => `${field}: ${messages.join(' ')}`)
					.join('; ')
			: '';

		return [`Postcapy: ${apiError.message}`, fieldMessages].filter(Boolean).join(' — ');
	}

	return 'Postcapy request failed';
}

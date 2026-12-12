import type {
	IDataObject,
	IExecuteFunctions,
	ILoadOptionsFunctions,
	INodeExecutionData,
	INodePropertyOptions,
	INodeType,
	INodeTypeDescription,
} from 'n8n-workflow';
import { NodeApiError, NodeConnectionTypes, NodeOperationError } from 'n8n-workflow';

import {
	buildBatchPostsPayload,
	buildCreatePostPayload,
	buildUpdatePostPayload,
	idempotencyKeyFor,
	parseJsonArray,
	parseJsonObject,
	postcapyApiRequest,
	postcapyCursorRequestAll,
	toIdList,
} from './GenericFunctions';

export class Postcapy implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'Postcapy',
		name: 'postcapy',
		icon: 'file:postcapy.svg',
		group: ['output'],
		version: 1,
		subtitle: '={{$parameter["operation"] + ": " + $parameter["resource"]}}',
		description:
			'Schedule and publish social media posts, manage media, find free slots, and read analytics with Postcapy',
		defaults: { name: 'Postcapy' },
		usableAsTool: true,
		inputs: [NodeConnectionTypes.Main],
		outputs: [NodeConnectionTypes.Main],
		credentials: [{ name: 'postcapyApi', required: true }],
		properties: [
			{
				displayName: 'Resource',
				name: 'resource',
				type: 'options',
				noDataExpression: true,
				options: [
					{ name: 'Analytic', value: 'analytics' },
					{ name: 'Channel', value: 'channel' },
					{ name: 'Media', value: 'media' },
					{ name: 'Post', value: 'post' },
					{ name: 'Workspace', value: 'workspace' },
				],
				default: 'post',
			},

			// ---------------- Workspace ----------------
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: { show: { resource: ['workspace'] } },
				options: [
					{
						name: 'Get Overview',
						value: 'get',
						action: 'Get workspace overview',
						description:
							'Workspace time zone, channels, writing rules, weekly posting times, and writing guides',
					},
				],
				default: 'get',
			},

			// ---------------- Post ----------------
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: { show: { resource: ['post'] } },
				options: [
					{
						name: 'Create',
						value: 'create',
						action: 'Create a post',
						description: 'Save a draft, schedule, or publish immediately',
					},
					{
						name: 'Create Batch',
						value: 'createBatch',
						action: 'Create posts in batch',
						description: 'Create up to 40 single-channel drafts or scheduled posts in one request',
					},
					{
						name: 'Delete',
						value: 'delete',
						action: 'Delete or cancel a post',
						description: 'Delete a draft or cancel a scheduled post',
					},
					{
						name: 'Get',
						value: 'get',
						action: 'Get a post',
						description: 'Get one post with its channels and recent publishing attempts',
					},
					{
						name: 'Get Deliveries',
						value: 'getDeliveries',
						action: 'Get post deliveries',
						description: 'Per-channel delivery state, remote URLs, and errors',
					},
					{
						name: 'Get Many',
						value: 'getAll',
						action: 'Get many posts',
					},
					{
						name: 'Reschedule',
						value: 'reschedule',
						action: 'Reschedule a post',
						description: 'Change when a scheduled post goes out, or schedule a draft',
					},
					{
						name: 'Update',
						value: 'update',
						action: 'Update a post',
						description: 'Change the text or media of a draft or scheduled post',
					},
				],
				default: 'create',
			},
			{
				displayName: 'Input Mode',
				name: 'inputMode',
				type: 'options',
				displayOptions: { show: { resource: ['post'], operation: ['create'] } },
				options: [
					{
						name: 'Raw JSON',
						value: 'json',
						description: 'Send the full /api/v1/posts body (per-channel segments and settings)',
					},
					{
						name: 'Simple',
						value: 'simple',
						description: 'Same text and media on every selected channel',
					},
				],
				default: 'simple',
			},
			{
				displayName: 'Channel Names or IDs',
				name: 'channelIds',
				type: 'multiOptions',
				typeOptions: { loadOptionsMethod: 'getChannels' },
				required: true,
				default: [],
				displayOptions: { show: { resource: ['post'], operation: ['create'], inputMode: ['simple'] } },
				description:
					'Channels to post to. Choose from the list, or specify IDs using an <a href="https://docs.n8n.io/code/expressions/">expression</a>.',
			},
			{
				displayName: 'Action',
				name: 'postAction',
				type: 'options',
				displayOptions: { show: { resource: ['post'], operation: ['create'], inputMode: ['simple'] } },
				options: [
					{ name: 'Publish Now', value: 'publish' },
					{ name: 'Save as Draft', value: 'draft' },
					{ name: 'Schedule', value: 'schedule' },
				],
				default: 'schedule',
			},
			{
				displayName: 'Scheduled At',
				name: 'scheduledAt',
				type: 'dateTime',
				required: true,
				default: '',
				displayOptions: {
					show: {
						resource: ['post'],
						operation: ['create'],
						inputMode: ['simple'],
						postAction: ['schedule'],
					},
				},
				description:
					'ISO-8601 date and time to publish. Use Channel → Find Next Free Slot to fill a posting schedule.',
			},
			{
				displayName: 'Text',
				name: 'text',
				type: 'string',
				typeOptions: { rows: 5 },
				default: '',
				displayOptions: { show: { resource: ['post'], operation: ['create'], inputMode: ['simple'] } },
				description: 'Post text. Required when publishing or scheduling unless media alone is allowed.',
			},
			{
				displayName: 'Additional Fields',
				name: 'additionalFields',
				type: 'collection',
				placeholder: 'Add Field',
				default: {},
				displayOptions: { show: { resource: ['post'], operation: ['create'], inputMode: ['simple'] } },
				options: [
					{
						displayName: 'Idempotency Key',
						name: 'idempotencyKey',
						type: 'string',
						default: '',
						description:
							'Optional custom Idempotency-Key header (max 200 chars: letters, digits, . _ : -). Leave empty to auto-generate one from the workflow execution and item.',
					},
					{
						displayName: 'Media IDs',
						name: 'mediaIds',
						type: 'string',
						default: '',
						description:
							'Comma-separated media IDs returned by Media → Upload, Import From URL, or Generate Image',
					},
					{
						displayName: 'Media URLs',
						name: 'mediaUrls',
						type: 'string',
						default: '',
						description:
							'Comma-separated public HTTPS URLs. Each is imported into the media library before the post is created.',
					},
					{
						displayName: 'Provider Settings (JSON)',
						name: 'providerSettings',
						type: 'json',
						default: '{}',
						description:
							'Extra network settings applied to each channel, for example {"post_type": "reel"}. Use Channel → Get Schema to see what a channel accepts.',
					},
					{
						displayName: 'Repeat Every (Days)',
						name: 'repeatEveryDays',
						type: 'options',
						options: [
							{ name: 'Do Not Repeat', value: 0 },
							{ name: '1 Day', value: 1 },
							{ name: '2 Days', value: 2 },
							{ name: '3 Days', value: 3 },
							{ name: '4 Days', value: 4 },
							{ name: '5 Days', value: 5 },
							{ name: '6 Days', value: 6 },
							{ name: '7 Days', value: 7 },
							{ name: '14 Days', value: 14 },
							{ name: '30 Days', value: 30 },
						],
						default: 0,
					},
					{
						displayName: 'Shorten Links',
						name: 'shortenLinks',
						type: 'boolean',
						default: false,
						description: 'Whether to shorten URLs in the post text',
					},
					{
						displayName: 'Tags',
						name: 'tags',
						type: 'string',
						default: '',
						description: 'Comma-separated tag names (created automatically if they do not exist yet)',
					},
					{
						displayName: 'Thread Replies',
						name: 'replies',
						type: 'string',
						typeOptions: { multipleValues: true, rows: 3 },
						default: [],
						description:
							'Follow-up segments published as a thread or first comment, where the network supports it',
					},
				],
			},
			{
				displayName: 'Body (JSON)',
				name: 'jsonBody',
				type: 'json',
				required: true,
				default:
					'{\n  "action": "draft",\n  "text": "Hello from n8n",\n  "channels": [\n    { "channel_id": "CHANNEL_ID" }\n  ]\n}',
				displayOptions: { show: { resource: ['post'], operation: ['create'], inputMode: ['json'] } },
			},
			{
				displayName: 'Idempotency Key',
				name: 'jsonIdempotencyKey',
				type: 'string',
				default: '',
				displayOptions: {
					show: { resource: ['post'], operation: ['create'], inputMode: ['json'] },
				},
				description:
					'Optional custom Idempotency-Key header. Leave empty to auto-generate one from the workflow execution and item.',
			},
			{
				displayName: 'Posts (JSON Array)',
				name: 'batchPosts',
				type: 'json',
				required: true,
				default:
					'[\n  {\n    "channel_id": "CHANNEL_ID",\n    "text": "First draft"\n  }\n]',
				displayOptions: { show: { resource: ['post'], operation: ['createBatch'] } },
				description:
					'Array of 1 to 40 single-channel post objects (`channel_id`, `text`, optional `scheduled_at`, optional `media_ids`). Omit `scheduled_at` to save a draft.',
			},
			{
				displayName: 'Idempotency Key',
				name: 'batchIdempotencyKey',
				type: 'string',
				default: '',
				displayOptions: { show: { resource: ['post'], operation: ['createBatch'] } },
				description:
					'Optional custom Idempotency-Key header. Leave empty to auto-generate one from the workflow execution and item.',
			},
			{
				displayName: 'Post ID',
				name: 'postId',
				type: 'string',
				required: true,
				default: '',
				displayOptions: {
					show: {
						resource: ['post'],
						operation: ['get', 'getDeliveries', 'update', 'reschedule', 'delete'],
					},
				},
			},
			{
				displayName: 'Scheduled At',
				name: 'rescheduleAt',
				type: 'dateTime',
				required: true,
				default: '',
				displayOptions: { show: { resource: ['post'], operation: ['reschedule'] } },
				description: 'New date and time for the post',
			},
			{
				displayName: 'Update Fields',
				name: 'updateFields',
				type: 'collection',
				placeholder: 'Add Field',
				default: {},
				displayOptions: { show: { resource: ['post'], operation: ['update'] } },
				options: [
					{
						displayName: 'Channel ID',
						name: 'channelId',
						type: 'string',
						default: '',
						description: 'Required only when the post targets multiple channels',
					},
					{
						displayName: 'Media IDs',
						name: 'mediaIds',
						type: 'string',
						default: '',
						description: 'Comma-separated media IDs to replace the post media',
					},
					{
						displayName: 'Text',
						name: 'text',
						type: 'string',
						typeOptions: { rows: 4 },
						default: '',
					},
				],
			},
			{
				displayName: 'Return All',
				name: 'returnAll',
				type: 'boolean',
				default: false,
				displayOptions: { show: { resource: ['post', 'channel', 'media'], operation: ['getAll'] } },
				description: 'Whether to return all results or only up to a given limit',
			},
			{
				displayName: 'Limit',
				name: 'limit',
				type: 'number',
				typeOptions: { minValue: 1, maxValue: 100 },
				default: 50,
				displayOptions: {
					show: { resource: ['post', 'channel', 'media'], operation: ['getAll'], returnAll: [false] },
				},
				description: 'Max number of results to return',
			},
			{
				displayName: 'Summary Only',
				name: 'summaryOnly',
				type: 'boolean',
				default: false,
				displayOptions: { show: { resource: ['post'], operation: ['getAll'] } },
				description:
					'Whether to use /posts/summaries for compact items with times in the workspace time zone',
			},
			{
				displayName: 'Filters',
				name: 'filters',
				type: 'collection',
				placeholder: 'Add Filter',
				default: {},
				displayOptions: { show: { resource: ['post'], operation: ['getAll'] } },
				options: [
					{ displayName: 'Channel Group ID', name: 'group_id', type: 'string', default: '' },
					{ displayName: 'From', name: 'from', type: 'dateTime', default: '' },
					{
						displayName: 'State',
						name: 'state',
						type: 'options',
						options: [
							{ name: 'All', value: 'all' },
							{ name: 'Draft', value: 'draft' },
							{ name: 'Published', value: 'published' },
							{ name: 'Scheduled', value: 'scheduled' },
						],
						default: 'all',
					},
					{ displayName: 'To', name: 'to', type: 'dateTime', default: '' },
				],
			},

			// ---------------- Channel ----------------
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: { show: { resource: ['channel'] } },
				options: [
					{
						name: 'Find Next Free Slot',
						value: 'findNextSlot',
						action: 'Find the next free posting slot',
						description: 'Next open time in the posting schedule (shared across selected channels)',
					},
					{ name: 'Get', value: 'get', action: 'Get a channel' },
					{ name: 'Get Many', value: 'getAll', action: 'Get many channels' },
					{
						name: 'Get Schema',
						value: 'getSchema',
						action: 'Get a channel settings schema',
						description: 'Capabilities, text/media rules, and provider settings schema',
					},
					{
						name: 'List Free Slots',
						value: 'listFreeSlots',
						action: 'List free posting slots in a date range',
						description: 'Open posting times per channel between two dates (up to 62 days)',
					},
				],
				default: 'getAll',
			},
			{
				displayName: 'Channel Name or ID',
				name: 'channelId',
				type: 'options',
				typeOptions: { loadOptionsMethod: 'getChannels' },
				required: true,
				default: '',
				displayOptions: {
					show: {
						resource: ['channel', 'analytics'],
						operation: ['get', 'getSchema', 'channel'],
					},
				},
				description:
					'Choose from the list, or specify an ID using an <a href="https://docs.n8n.io/code/expressions/">expression</a>',
			},
			{
				displayName: 'Channel Names or IDs',
				name: 'slotChannelIds',
				type: 'multiOptions',
				typeOptions: { loadOptionsMethod: 'getChannels' },
				default: [],
				displayOptions: { show: { resource: ['channel'], operation: ['findNextSlot', 'listFreeSlots'] } },
				description:
					'Channels to check for open posting slots. Leave empty to check all channels. Choose from the list, or specify IDs using an <a href="https://docs.n8n.io/code/expressions/">expression</a>.',
			},
			{
				displayName: 'From',
				name: 'slotsFrom',
				type: 'dateTime',
				required: true,
				default: '',
				displayOptions: { show: { resource: ['channel'], operation: ['listFreeSlots'] } },
				description: 'Start of the date range (ISO-8601)',
			},
			{
				displayName: 'To',
				name: 'slotsTo',
				type: 'dateTime',
				required: true,
				default: '',
				displayOptions: { show: { resource: ['channel'], operation: ['listFreeSlots'] } },
				description: 'End of the date range (ISO-8601, at most 62 days after From)',
			},
			{
				displayName: 'After',
				name: 'after',
				type: 'dateTime',
				default: '',
				displayOptions: { show: { resource: ['channel'], operation: ['findNextSlot'] } },
				description: 'Only return slots after this time. Leave empty for now.',
			},
			{
				displayName: 'Slot Count',
				name: 'slotLimit',
				type: 'number',
				typeOptions: { minValue: 1, maxValue: 20 },
				default: 1,
				displayOptions: { show: { resource: ['channel'], operation: ['findNextSlot'] } },
				description: 'How many upcoming free slots to return',
			},

			// ---------------- Media ----------------
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: { show: { resource: ['media'] } },
				options: [
					{
						name: 'Generate Image',
						value: 'generateImage',
						action: 'Generate an AI image',
						description: 'Create an image with AI and save it to the media library (spends AI credits)',
					},
					{ name: 'Get Many', value: 'getAll', action: 'Get many media items' },
					{
						name: 'Import From URL',
						value: 'importFromUrl',
						action: 'Import a file from a URL',
						description: 'Import an image or video from a public HTTPS URL',
					},
					{
						name: 'Upload',
						value: 'upload',
						action: 'Upload a file',
						description: 'Upload binary data from a previous node',
					},
				],
				default: 'upload',
			},
			{
				displayName: 'Input Binary Field',
				name: 'binaryPropertyName',
				type: 'string',
				required: true,
				default: 'data',
				displayOptions: { show: { resource: ['media'], operation: ['upload'] } },
			},
			{
				displayName: 'URL',
				name: 'url',
				type: 'string',
				required: true,
				default: '',
				placeholder: 'https://…',
				displayOptions: { show: { resource: ['media'], operation: ['importFromUrl'] } },
			},
			{
				displayName: 'Prompt',
				name: 'imagePrompt',
				type: 'string',
				typeOptions: { rows: 4 },
				required: true,
				default: '',
				displayOptions: { show: { resource: ['media'], operation: ['generateImage'] } },
				description: 'Description of the image to generate',
			},
			{
				displayName: 'Name',
				name: 'imageName',
				type: 'string',
				required: true,
				default: '',
				placeholder: 'Launch graphic',
				displayOptions: { show: { resource: ['media'], operation: ['generateImage'] } },
				description: 'Name for the saved media asset',
			},
			{
				displayName: 'Options',
				name: 'imageOptions',
				type: 'collection',
				placeholder: 'Add Option',
				default: {},
				displayOptions: { show: { resource: ['media'], operation: ['generateImage'] } },
				options: [
					{
						displayName: 'Alt Text',
						name: 'altText',
						type: 'string',
						default: '',
					},
					{
						displayName: 'Aspect Ratio',
						name: 'aspectRatio',
						type: 'options',
						options: [
							{ name: '1:1 (Square)', value: '1:1' },
							{ name: '4:5 (Portrait)', value: '4:5' },
							{ name: '9:16 (Vertical / Reels / TikTok)', value: '9:16' },
							{ name: '16:9 (Landscape)', value: '16:9' },
						],
						default: '1:1',
					},
					{
						displayName: 'Quality',
						name: 'quality',
						type: 'options',
						options: [
							{ name: 'Balanced', value: 'balanced' },
							{ name: 'Best', value: 'best' },
						],
						default: 'balanced',
					},
					{
						displayName: 'Source Media IDs',
						name: 'sourceMediaIds',
						type: 'string',
						default: '',
						description: 'Up to 4 comma-separated workspace media IDs to use as visual references',
					},
				],
			},
			{
				displayName: 'Filters',
				name: 'mediaFilters',
				type: 'collection',
				placeholder: 'Add Filter',
				default: {},
				displayOptions: { show: { resource: ['media'], operation: ['getAll'] } },
				options: [
					{ displayName: 'Search', name: 'search', type: 'string', default: '' },
					{
						displayName: 'Type',
						name: 'type',
						type: 'options',
						options: [
							{ name: 'Image', value: 'image' },
							{ name: 'Video', value: 'video' },
						],
						default: 'image',
					},
				],
			},

			// ---------------- Analytics ----------------
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: { show: { resource: ['analytics'] } },
				options: [
					{ name: 'Get Channel Analytics', value: 'channel', action: 'Get analytics for a channel' },
					{ name: 'Get Post Analytics', value: 'post', action: 'Get analytics for a post' },
					{ name: 'Get Top Posts', value: 'topPosts', action: 'Get top performing posts' },
				],
				default: 'channel',
			},
			{
				displayName: 'Post ID',
				name: 'analyticsPostId',
				type: 'string',
				required: true,
				default: '',
				displayOptions: { show: { resource: ['analytics'], operation: ['post'] } },
			},
			{
				displayName: 'Channel Names or IDs',
				name: 'topPostsChannelIds',
				type: 'multiOptions',
				typeOptions: { loadOptionsMethod: 'getChannels' },
				default: [],
				displayOptions: { show: { resource: ['analytics'], operation: ['topPosts'] } },
				description:
					'Optionally limit top posts to specific channels. Choose from the list, or specify IDs using an <a href="https://docs.n8n.io/code/expressions/">expression</a>.',
			},
			{
				displayName: 'Limit',
				name: 'topPostsLimit',
				type: 'number',
				typeOptions: { minValue: 1, maxValue: 50 },
				default: 10,
				displayOptions: { show: { resource: ['analytics'], operation: ['topPosts'] } },
				description: 'Max number of results to return',
			},
			{
				displayName: 'Window',
				name: 'window',
				type: 'options',
				options: [
					{ name: 'Last 7 Days', value: 7 },
					{ name: 'Last 30 Days', value: 30 },
					{ name: 'Last 90 Days', value: 90 },
				],
				default: 30,
				displayOptions: { show: { resource: ['analytics'] } },
			},
		],
	};

	methods = {
		loadOptions: {
			async getChannels(this: ILoadOptionsFunctions): Promise<INodePropertyOptions[]> {
				const channels = await postcapyCursorRequestAll.call(this, '/channels');

				return channels
					.filter((channel) => channel.disabled !== true)
					.map((channel) => ({
						name: `${String(channel.name)} (${String(channel.provider)})`,
						value: String(channel.id),
					}));
			},
		},
	};

	async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
		const items = this.getInputData();
		const returnData: INodeExecutionData[] = [];

		for (let i = 0; i < items.length; i++) {
			try {
				const resource = this.getNodeParameter('resource', i) as string;
				const operation = this.getNodeParameter('operation', i) as string;
				let result: IDataObject | IDataObject[];

				if (resource === 'workspace' && operation === 'get') {
					result = await unwrap(postcapyApiRequest.call(this, 'GET', '/workspace'));
				} else if (resource === 'post' && operation === 'create') {
					result = await createPost.call(this, i);
				} else if (resource === 'post' && operation === 'createBatch') {
					const rawPosts = this.getNodeParameter('batchPosts', i);
					const customKey = this.getNodeParameter('batchIdempotencyKey', i, '') as string;
					const posts = parseJsonArray(rawPosts);

					if (posts.length === 0) {
						throw new NodeOperationError(this.getNode(), 'Provide at least one post in the batch array', {
							itemIndex: i,
						});
					}

					const body = buildBatchPostsPayload(posts);
					result = await unwrap(
						postcapyApiRequest.call(this, 'POST', '/posts/batch', {
							body,
							headers: { 'Idempotency-Key': idempotencyKeyFor(this, i, ':batch', customKey) },
						}),
					);
				} else if (resource === 'post' && operation === 'get') {
					const postId = this.getNodeParameter('postId', i) as string;
					result = await unwrap(
						postcapyApiRequest.call(this, 'GET', `/posts/${encodeURIComponent(postId)}`),
					);
				} else if (resource === 'post' && operation === 'getDeliveries') {
					const postId = this.getNodeParameter('postId', i) as string;
					result = await unwrap(
						postcapyApiRequest.call(this, 'GET', `/posts/${encodeURIComponent(postId)}/deliveries`),
					);
				} else if (resource === 'post' && operation === 'getAll') {
					const summaryOnly = this.getNodeParameter('summaryOnly', i) as boolean;
					const path = summaryOnly ? '/posts/summaries' : '/posts';
					const filters = this.getNodeParameter('filters', i) as IDataObject;
					const qs: IDataObject = { ...filters };

					for (const key of ['from', 'to']) {
						if (typeof qs[key] === 'string' && qs[key] !== '') {
							qs[key] = new Date(qs[key] as string).toISOString();
						} else {
							delete qs[key];
						}
					}

					if (this.getNodeParameter('returnAll', i) as boolean) {
						result = await postcapyCursorRequestAll.call(this, path, qs);
					} else {
						const limit = this.getNodeParameter('limit', i) as number;
						const response = await postcapyApiRequest.call(this, 'GET', path, { qs: { ...qs, limit } });
						result = (response.data as IDataObject[]) ?? [];
					}
				} else if (resource === 'post' && operation === 'update') {
					const postId = this.getNodeParameter('postId', i) as string;
					const updateFields = this.getNodeParameter('updateFields', i) as IDataObject;
					const body = buildUpdatePostPayload(updateFields);
					result = await unwrap(
						postcapyApiRequest.call(this, 'PATCH', `/posts/${encodeURIComponent(postId)}`, {
							body,
							headers: { 'Idempotency-Key': idempotencyKeyFor(this, i, ':update') },
						}),
					);
				} else if (resource === 'post' && operation === 'reschedule') {
					const postId = this.getNodeParameter('postId', i) as string;
					const scheduledAt = new Date(this.getNodeParameter('rescheduleAt', i) as string).toISOString();
					result = await unwrap(
						postcapyApiRequest.call(this, 'POST', `/posts/${encodeURIComponent(postId)}/reschedule`, {
							body: { scheduled_at: scheduledAt },
							headers: { 'Idempotency-Key': idempotencyKeyFor(this, i, ':reschedule') },
						}),
					);
				} else if (resource === 'post' && operation === 'delete') {
					const postId = this.getNodeParameter('postId', i) as string;
					result = await unwrap(
						postcapyApiRequest.call(this, 'DELETE', `/posts/${encodeURIComponent(postId)}`, {
							headers: { 'Idempotency-Key': idempotencyKeyFor(this, i, ':delete') },
						}),
					);
				} else if (resource === 'channel' && operation === 'getAll') {
					if (this.getNodeParameter('returnAll', i) as boolean) {
						result = await postcapyCursorRequestAll.call(this, '/channels');
					} else {
						const limit = this.getNodeParameter('limit', i) as number;
						const response = await postcapyApiRequest.call(this, 'GET', '/channels', { qs: { limit } });
						result = (response.data as IDataObject[]) ?? [];
					}
				} else if (resource === 'channel' && operation === 'get') {
					const channelId = this.getNodeParameter('channelId', i) as string;
					result = await unwrap(
						postcapyApiRequest.call(this, 'GET', `/channels/${encodeURIComponent(channelId)}`),
					);
				} else if (resource === 'channel' && operation === 'getSchema') {
					const channelId = this.getNodeParameter('channelId', i) as string;
					result = await unwrap(
						postcapyApiRequest.call(this, 'GET', `/channels/${encodeURIComponent(channelId)}/schema`),
					);
				} else if (resource === 'channel' && operation === 'findNextSlot') {
					const channelIds = toIdList(this.getNodeParameter('slotChannelIds', i));
					const after = this.getNodeParameter('after', i, '') as string;
					const limit = this.getNodeParameter('slotLimit', i, 1) as number;
					const qs: IDataObject = { limit };

					if (channelIds.length > 0) {
						qs.channel_ids = channelIds;
					}

					if (after !== '') {
						qs.after = new Date(after).toISOString();
					}

					result = await unwrap(postcapyApiRequest.call(this, 'GET', '/free-slots/next', { qs }));
				} else if (resource === 'channel' && operation === 'listFreeSlots') {
					const channelIds = toIdList(this.getNodeParameter('slotChannelIds', i));
					const from = new Date(this.getNodeParameter('slotsFrom', i) as string).toISOString();
					const to = new Date(this.getNodeParameter('slotsTo', i) as string).toISOString();
					const qs: IDataObject = { from, to };

					if (channelIds.length > 0) {
						qs.channel_ids = channelIds;
					}

					result = await unwrap(postcapyApiRequest.call(this, 'GET', '/free-slots', { qs }));
				} else if (resource === 'media' && operation === 'getAll') {
					const filters = this.getNodeParameter('mediaFilters', i) as IDataObject;

					if (this.getNodeParameter('returnAll', i) as boolean) {
						result = await postcapyCursorRequestAll.call(this, '/media', filters, 50);
					} else {
						const limit = Math.min(50, this.getNodeParameter('limit', i) as number);
						const response = await postcapyApiRequest.call(this, 'GET', '/media', {
							qs: { ...filters, limit },
						});
						result = (response.data as IDataObject[]) ?? [];
					}
				} else if (resource === 'media' && operation === 'upload') {
					const binaryPropertyName = this.getNodeParameter('binaryPropertyName', i) as string;
					const binary = this.helpers.assertBinaryData(i, binaryPropertyName);
					const buffer = await this.helpers.getBinaryDataBuffer(i, binaryPropertyName);
					const form = new FormData();
					form.append(
						'file',
						new Blob([new Uint8Array(buffer)], { type: binary.mimeType }),
						binary.fileName ?? `upload.${binary.fileExtension ?? 'bin'}`,
					);
					result = await unwrap(
						postcapyApiRequest.call(this, 'POST', '/media', {
							body: form,
							headers: { 'Idempotency-Key': idempotencyKeyFor(this, i, ':upload') },
						}),
					);
				} else if (resource === 'media' && operation === 'importFromUrl') {
					const url = this.getNodeParameter('url', i) as string;
					result = await importMedia.call(this, url, i, ':import');
				} else if (resource === 'media' && operation === 'generateImage') {
					const prompt = this.getNodeParameter('imagePrompt', i) as string;
					const name = this.getNodeParameter('imageName', i) as string;
					const options = this.getNodeParameter('imageOptions', i) as IDataObject;
					const body: IDataObject = { prompt, name };

					if (typeof options.aspectRatio === 'string' && options.aspectRatio !== '') {
						body.aspect_ratio = options.aspectRatio;
					}

					if (typeof options.quality === 'string' && options.quality !== '') {
						body.quality = options.quality;
					}

					if (typeof options.altText === 'string' && options.altText !== '') {
						body.alt_text = options.altText;
					}

					const sourceIds = toIdList(options.sourceMediaIds);

					if (sourceIds.length > 0) {
						body.source_media_ids = sourceIds;
					}

					result = await unwrap(
						postcapyApiRequest.call(this, 'POST', '/media/generate-image', {
							body,
							headers: { 'Idempotency-Key': idempotencyKeyFor(this, i, ':generate-image') },
						}),
					);
				} else if (resource === 'analytics' && operation === 'channel') {
					const channelId = this.getNodeParameter('channelId', i) as string;
					const window = this.getNodeParameter('window', i) as number;
					result = await unwrap(
						postcapyApiRequest.call(this, 'GET', `/channels/${encodeURIComponent(channelId)}/analytics`, {
							qs: { window },
						}),
					);
				} else if (resource === 'analytics' && operation === 'post') {
					const postId = this.getNodeParameter('analyticsPostId', i) as string;
					const window = this.getNodeParameter('window', i) as number;
					result = await unwrap(
						postcapyApiRequest.call(this, 'GET', `/posts/${encodeURIComponent(postId)}/analytics`, {
							qs: { window },
						}),
					);
				} else if (resource === 'analytics' && operation === 'topPosts') {
					const window = this.getNodeParameter('window', i) as number;
					const limit = this.getNodeParameter('topPostsLimit', i) as number;
					const channelIds = toIdList(this.getNodeParameter('topPostsChannelIds', i));
					const qs: IDataObject = { window, limit };

					if (channelIds.length > 0) {
						qs.channel_ids = channelIds;
					}

					result = await unwrap(postcapyApiRequest.call(this, 'GET', '/analytics/top-posts', { qs }));
				} else {
					throw new NodeOperationError(this.getNode(), `Unsupported operation ${resource}.${operation}`, {
						itemIndex: i,
					});
				}

				const executionData = this.helpers.constructExecutionMetaData(
					this.helpers.returnJsonArray(result),
					{ itemData: { item: i } },
				);
				returnData.push(...executionData);
			} catch (error) {
				if (this.continueOnFail()) {
					returnData.push({ json: { error: (error as Error).message }, pairedItem: { item: i } });
					continue;
				}

				if (error instanceof NodeApiError) {
					throw new NodeApiError(this.getNode(), { message: error.message }, {
						httpCode: error.httpCode ?? undefined,
						description: error.description ?? undefined,
						itemIndex: i,
					});
				}

				throw new NodeOperationError(this.getNode(), error instanceof Error ? error : String(error), {
					itemIndex: i,
				});
			}
		}

		return [returnData];
	}
}

async function unwrap(response: Promise<IDataObject>): Promise<IDataObject> {
	const body = await response;

	return (body.data as IDataObject | undefined) ?? body;
}

async function importMedia(
	this: IExecuteFunctions,
	url: string,
	itemIndex: number,
	suffix: string,
): Promise<IDataObject> {
	return unwrap(
		postcapyApiRequest.call(this, 'POST', '/media/import', {
			body: { url },
			headers: { 'Idempotency-Key': idempotencyKeyFor(this, itemIndex, suffix) },
		}),
	);
}

async function createPost(this: IExecuteFunctions, itemIndex: number): Promise<IDataObject> {
	const inputMode = this.getNodeParameter('inputMode', itemIndex) as string;

	if (inputMode === 'json') {
		const raw = this.getNodeParameter('jsonBody', itemIndex);
		const customKey = this.getNodeParameter('jsonIdempotencyKey', itemIndex, '') as string;
		const headers = { 'Idempotency-Key': idempotencyKeyFor(this, itemIndex, ':post', customKey) };
		const body = (typeof raw === 'string' ? JSON.parse(raw) : raw) as IDataObject;

		return unwrap(postcapyApiRequest.call(this, 'POST', '/posts', { body, headers }));
	}

	const channelIds = toIdList(this.getNodeParameter('channelIds', itemIndex));
	const action = this.getNodeParameter('postAction', itemIndex) as string;
	const text = this.getNodeParameter('text', itemIndex) as string;
	const additional = this.getNodeParameter('additionalFields', itemIndex) as IDataObject;
	const customKey = typeof additional.idempotencyKey === 'string' ? additional.idempotencyKey : '';
	const headers = { 'Idempotency-Key': idempotencyKeyFor(this, itemIndex, ':post', customKey) };

	if (channelIds.length === 0) {
		throw new NodeOperationError(this.getNode(), 'Select at least one channel', { itemIndex });
	}

	const mediaIds = toIdList(additional.mediaIds);
	const mediaUrls = toIdList(additional.mediaUrls);

	for (const [index, url] of mediaUrls.entries()) {
		const media = await importMedia.call(this, url, itemIndex, `:media:${index}`);
		mediaIds.push(String(media.id));
	}

	const body = buildCreatePostPayload({
		action,
		channelIds,
		text,
		scheduledAt: action === 'schedule' ? (this.getNodeParameter('scheduledAt', itemIndex) as string) : undefined,
		mediaIds,
		replies: Array.isArray(additional.replies)
			? additional.replies.filter((reply): reply is string => typeof reply === 'string')
			: [],
		shortenLinks: additional.shortenLinks === true,
		tags: toIdList(additional.tags),
		repeatEveryDays: Number(additional.repeatEveryDays ?? 0),
		providerSettings: parseJsonObject(additional.providerSettings),
	});

	return unwrap(postcapyApiRequest.call(this, 'POST', '/posts', { body, headers }));
}

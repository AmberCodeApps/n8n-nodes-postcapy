import type {
	IDataObject,
	IHookFunctions,
	ILoadOptionsFunctions,
	INodePropertyOptions,
	INodeType,
	INodeTypeDescription,
	IWebhookFunctions,
	IWebhookResponseData,
} from 'n8n-workflow';
import { NodeApiError, NodeConnectionTypes, NodeOperationError } from 'n8n-workflow';

import { postcapyApiRequest, postcapyCursorRequest, toIdList } from './GenericFunctions';
import {
	buildWebhookOutputPayload,
	extractPostcapyWebhookHeaders,
	verifyPostcapyWebhookSignature,
	webhookMatchesConfig,
} from './WebhookVerification';

function clearSubscription(data: IDataObject): void {
	delete data.webhookId;
	delete data.webhookSecret;
	delete data.rotatedAt;
}

async function removeSubscription(this: IHookFunctions): Promise<void> {
	const data = this.getWorkflowStaticData('node');

	if (typeof data.webhookId === 'string' && data.webhookId !== '') {
		try {
			await postcapyApiRequest.call(this, 'DELETE', `/webhooks/${encodeURIComponent(data.webhookId)}`);
		} catch (error) {
			if (!(error instanceof NodeApiError)) {
				throw new NodeOperationError(this.getNode(), error instanceof Error ? error : String(error));
			}

			if (error.httpCode !== '404') {
				throw new NodeApiError(this.getNode(), { message: error.message }, {
					httpCode: error.httpCode ?? undefined,
					description: error.description ?? undefined,
				});
			}
		}
	}

	clearSubscription(data);
}

export class PostcapyTrigger implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'Postcapy Trigger',
		name: 'postcapyTrigger',
		icon: { light: 'file:postcapy.svg', dark: 'file:postcapy.dark.svg' },
		group: ['trigger'],
		version: 1,
		subtitle: '={{$parameter["events"].join(", ")}}',
		description: 'Starts the workflow when Postcapy emits publishing, channel, or automation events',
		defaults: { name: 'Postcapy Trigger' },
		// The bundled CLI requires this field. Triggers must stay out of n8n’s agent tool picker.
		usableAsTool: undefined,
		inputs: [],
		outputs: [NodeConnectionTypes.Main],
		credentials: [{ name: 'postcapyApi', required: true }],
		webhooks: [
			{
				name: 'default',
				httpMethod: 'POST',
				responseMode: 'onReceived',
				path: 'webhook',
			},
		],
		properties: [
			{
				displayName: 'Events',
				name: 'events',
				type: 'multiOptions',
				required: true,
				default: ['publication.completed', 'publication.failed'],
				options: [
					{
						name: 'Automation Failed',
						value: 'automation.failed',
						description: 'A feed automation run failed',
					},
					{
						name: 'Channel Reconnect Required',
						value: 'channel.reconnect_required',
						description: 'A connected channel credential expired or was revoked',
					},
					{
						name: 'Post Published',
						value: 'post.published',
						description: 'A post finished publishing',
					},
					{
						name: 'Publication Completed',
						value: 'publication.completed',
						description: 'All channel deliveries for a post succeeded',
					},
					{
						name: 'Publication Failed',
						value: 'publication.failed',
						description: 'Publishing failed for a post',
					},
					{
						name: 'Publication Partially Completed',
						value: 'publication.partially_completed',
						description: 'Some channel deliveries succeeded while others failed',
					},
				],
				description: 'Postcapy events that trigger this workflow',
			},
			{
				displayName: 'Options',
				name: 'options',
				type: 'collection',
				placeholder: 'Add Option',
				default: {},
				options: [
					{
						displayName: 'Channel Names or IDs',
						name: 'channelIds',
						type: 'multiOptions',
						typeOptions: { loadOptionsMethod: 'getChannels' },
						default: [],
						description:
							'Optionally limit events to specific channels. Leave empty for all channels. Choose from the list, or specify IDs using an <a href="https://docs.n8n.io/code/expressions/">expression</a>.',
					},
					{
						displayName: 'Max Timestamp Age (Seconds)',
						name: 'maxTimestampAgeSeconds',
						type: 'number',
						typeOptions: { minValue: 0 },
						default: 300,
						description:
							'Reject signed deliveries whose X-Postcapy-Timestamp differs from current time by more than this many seconds (0 disables replay window checks)',
					},
					{
						displayName: 'Webhook Name',
						name: 'webhookName',
						type: 'string',
						default: '',
						description:
							'Optional label shown in Postcapy Settings → Webhooks (max 100 characters). Defaults to the n8n workflow name.',
					},
				],
			},
		],
	};

	methods = {
		loadOptions: {
			async getChannels(this: ILoadOptionsFunctions): Promise<INodePropertyOptions[]> {
				const channels = await postcapyCursorRequest.call(this, '/channels');

				return channels
					.filter((channel) => channel.disabled !== true)
					.map((channel) => ({
						name: `${String(channel.name)} (${String(channel.provider)})`,
						value: String(channel.id),
					}));
			},
		},
	};

	webhookMethods = {
		default: {
			async checkExists(this: IHookFunctions): Promise<boolean> {
				const webhookData = this.getWorkflowStaticData('node');
				const webhookUrl = this.getNodeWebhookUrl('default');
				const events = this.getNodeParameter('events', []) as string[];
				const options = this.getNodeParameter('options', {}) as IDataObject;
				const channelIds = toIdList(options.channelIds);

				if (!webhookUrl || typeof webhookData.webhookId !== 'string') {
					return false;
				}

				const webhooks = await postcapyCursorRequest.call(this, '/webhooks');
				const existing = webhooks.find((webhook) => String(webhook.id) === webhookData.webhookId);

				if (!existing) {
					clearSubscription(webhookData);

					return false;
				}

				if (
					typeof webhookData.webhookSecret === 'string' &&
					webhookData.webhookSecret !== '' &&
					existing.secret_rotated_at === webhookData.rotatedAt &&
					webhookMatchesConfig(existing, { url: webhookUrl, events, channelIds })
				) {
					return true;
				}

				await removeSubscription.call(this);

				return false;
			},

			async create(this: IHookFunctions): Promise<boolean> {
				const webhookUrl = this.getNodeWebhookUrl('default');

				if (!webhookUrl) {
					throw new NodeOperationError(this.getNode(), 'Could not determine n8n webhook URL');
				}

				const events = this.getNodeParameter('events', []) as string[];

				if (events.length === 0) {
					throw new NodeOperationError(this.getNode(), 'Select at least one Postcapy webhook event');
				}

				const options = this.getNodeParameter('options', {}) as IDataObject;
				const channelIds = toIdList(options.channelIds);
				const customName = typeof options.webhookName === 'string' ? options.webhookName.trim() : '';
				const workflowName = this.getWorkflow().name?.trim() ?? '';
				const resolvedName = (customName || (workflowName ? `n8n: ${workflowName}` : 'n8n trigger')).slice(
					0,
					100,
				);

				const body: IDataObject = {
					name: resolvedName,
					url: webhookUrl,
					events,
					all_channels: channelIds.length === 0,
					is_active: true,
				};

				if (channelIds.length > 0) {
					body.channel_ids = channelIds;
				}

				const response = await postcapyApiRequest.call(this, 'POST', '/webhooks', { body });
				const created = (response.data as IDataObject | undefined) ?? response;

				if (typeof created.id !== 'string' || created.id === '') {
					return false;
				}

				const webhookData = this.getWorkflowStaticData('node');
				webhookData.webhookId = created.id;

				if (typeof created.secret !== 'string' || created.secret === '') {
					await removeSubscription.call(this);

					throw new NodeOperationError(this.getNode(), 'Postcapy did not return a webhook signing secret');
				}

				webhookData.webhookSecret = created.secret;
				webhookData.rotatedAt = created.secret_rotated_at;

				return true;
			},

			async delete(this: IHookFunctions): Promise<boolean> {
				await removeSubscription.call(this);

				return true;
			},
		},
	};

	async webhook(this: IWebhookFunctions): Promise<IWebhookResponseData> {
		const req = this.getRequestObject() as { rawBody?: Buffer | string; body?: unknown };
		const res = this.getResponseObject();
		const headers = this.getHeaderData() as Record<string, unknown>;
		const body = (this.getBodyData() ?? {}) as IDataObject;
		const options = this.getNodeParameter('options', {}) as IDataObject;
		const webhookData = this.getWorkflowStaticData('node');
		const secret = typeof webhookData.webhookSecret === 'string' ? webhookData.webhookSecret : '';
		const rawBody =
			req.rawBody !== undefined
				? req.rawBody
				: typeof req.body === 'string'
					? req.body
					: JSON.stringify(body);
		const maxAgeSeconds =
			typeof options.maxTimestampAgeSeconds === 'number' ? options.maxTimestampAgeSeconds : 300;

		const verification = verifyPostcapyWebhookSignature({
			rawBody,
			headers,
			secret,
			maxAgeSeconds,
		});

		if (!verification.valid) {
			res.status(401).json({ error: verification.reason ?? 'Invalid webhook signature' });

			return { noWebhookResponse: true };
		}

		const extractedHeaders = extractPostcapyWebhookHeaders(headers);
		const payload = buildWebhookOutputPayload(body, extractedHeaders);

		return {
			workflowData: [this.helpers.returnJsonArray(payload)],
		};
	}
}

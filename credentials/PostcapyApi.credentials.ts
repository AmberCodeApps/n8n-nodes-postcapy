import type {
	IAuthenticateGeneric,
	Icon,
	ICredentialTestRequest,
	ICredentialType,
	INodeProperties,
} from 'n8n-workflow';

/**
 * Workspace API credential from Postcapy → Settings → Developers.
 * Keys start with `pwa_` and carry the abilities selected when the key was created.
 */
export class PostcapyApi implements ICredentialType {
	name = 'postcapyApi';

	displayName = 'Postcapy API';

	icon: Icon = 'file:../nodes/Postcapy/postcapy.svg';

	documentationUrl = 'https://postcapy.com/docs/n8n';

	properties: INodeProperties[] = [
		{
			displayName: 'API Key',
			name: 'apiKey',
			type: 'string',
			typeOptions: { password: true },
			default: '',
			required: true,
			placeholder: 'pwa_…',
			description:
				'Create a pre-scoped key at <a href="https://postcapy.com/settings/developers?preset=n8n" target="_blank">Postcapy Settings → Developers (n8n preset)</a>. Recommended scopes: channels:read, posts:read, posts:write, media:read, media:write, media:generate, analytics:read, webhooks:read, webhooks:write.',
		},
		{
			displayName: 'Base URL',
			name: 'baseUrl',
			type: 'string',
			default: 'https://postcapy.com',
			required: true,
			description: 'Your Postcapy address, without a trailing slash',
		},
	];

	authenticate: IAuthenticateGeneric = {
		type: 'generic',
		properties: {
			headers: {
				Authorization: '=Bearer {{$credentials.apiKey}}',
			},
		},
	};

	test: ICredentialTestRequest = {
		request: {
			baseURL: '={{$credentials.baseUrl.replace(/\\/+$/, "")}}',
			url: '/api/v1/workspace',
			method: 'GET',
		},
	};
}

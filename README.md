# n8n-nodes-postcapy

An [n8n](https://n8n.io) community node package for [Postcapy](https://postcapy.com). Schedule or publish posts across your connected social channels, batch-schedule posts, upload or generate media, find free posting slots, read analytics, and trigger workflows in real time with HMAC-verified Postcapy webhooks.

## Install

After publication, open **Settings → Community Nodes → Install** in a self-hosted n8n instance and enter `n8n-nodes-postcapy`.

## Credentials

1. Open [Postcapy Settings → Developers (n8n preset)](https://postcapy.com/settings/developers?preset=n8n) to create a pre-scoped API key.
2. Confirm the scopes your workflow needs (`channels:read`, `posts:read`, `posts:write`, `media:read`, `media:write`, `analytics:read`, `webhooks:read`, `webhooks:write`, plus `media:generate` if using AI image generation).
3. In n8n, create a **Postcapy API** credential and paste the key (starts with `pwa_`).

API access requires an active Postcapy plan or 7-day trial. See the [Postcapy n8n & Workflow Automation docs](https://postcapy.com/docs/n8n).

> Note: Due to YouTube API Services Developer Policies, YouTube channels and posts targeting YouTube are not available via `/api/v1`.

## Nodes

### Postcapy (Action & AI Agent Tool)

| Resource  | Operation           | API call                                                        |
| --------- | ------------------- | --------------------------------------------------------------- |
| Workspace | Get Overview        | `GET /api/v1/workspace`                                         |
| Post      | Create              | `POST /api/v1/posts`                                            |
| Post      | Create Batch        | `POST /api/v1/posts/batch`                                      |
| Post      | Get                 | `GET /api/v1/posts/{id}`                                        |
| Post      | Get Deliveries      | `GET /api/v1/posts/{id}/deliveries`                             |
| Post      | Get Many            | `GET /api/v1/posts` or `/api/v1/posts/summaries`                |
| Post      | Update              | `PATCH /api/v1/posts/{id}`                                      |
| Post      | Reschedule          | `POST /api/v1/posts/{id}/reschedule`                            |
| Post      | Delete              | `DELETE /api/v1/posts/{id}`                                     |
| Channel   | Get Many            | `GET /api/v1/channels`                                          |
| Channel   | Get                 | `GET /api/v1/channels/{id}`                                     |
| Channel   | Get Schema          | `GET /api/v1/channels/{id}/schema`                              |
| Channel   | Find Next Free Slot | `GET /api/v1/free-slots/next`                                   |
| Channel   | List Free Slots     | `GET /api/v1/free-slots`                                        |
| Media     | Get Many            | `GET /api/v1/media`                                             |
| Media     | Upload              | `POST /api/v1/media`                                            |
| Media     | Import From URL     | `POST /api/v1/media/import`                                     |
| Media     | Generate Image      | `POST /api/v1/media/generate-image`                             |
| Analytics | Get Channel / Post  | `GET /api/v1/channels/{id}/analytics`, `/posts/{id}/analytics`  |
| Analytics | Get Top Posts       | `GET /api/v1/analytics/top-posts`                               |

**Post → Create** supports two modes:

- **Simple**: pick channels, write text, attach media IDs or HTTPS URLs (imported automatically), add thread replies, tags, repeat interval, or provider settings.
- **Raw JSON**: send the full `/api/v1/posts` body for per-channel text, segments, and settings.

Post creation sends a deterministic `Idempotency-Key` per execution, node, loop iteration and item. Retries within the same execution reuse it. Supply a stable, unique key per post or batch for retries across executions.

The **Postcapy** node sets `usableAsTool: true`, so it works directly inside n8n AI Agent workflows.

### Postcapy Trigger (Instant Webhooks)

Automatically registers and cleans up outbound webhooks via `GET/POST/DELETE /api/v1/webhooks` when workflows are activated or deactivated, and verifies every incoming delivery with HMAC-SHA256 (`X-Postcapy-Signature` and `X-Postcapy-Timestamp`).

Supported events:

- `publication.completed`
- `publication.partially_completed`
- `publication.failed`
- `post.published`
- `channel.reconnect_required`
- `automation.failed`

## Example workflow

1. Connect **Manual Trigger** to **Postcapy → Channel → Get Many**. Set **Limit** to 1.
2. Connect that node to **Postcapy → Post → Create**. Select **Simple** and **Save as Draft**.
3. Set **Channel Names or IDs** to the expression `{{ [$json.id] }}` and enter a test message.
4. Execute the workflow and check your draft in Postcapy before scheduling any posts.

The trigger needs a publicly reachable HTTPS webhook URL. Its signing secret is stored in the workflow's node-specific static data. Restrict access to workflow backups. After rotating the secret in Postcapy, reactivate the workflow to obtain a fresh subscription.

## Rate limits

Default API traffic is limited to **600 requests/hour** per key (**30 requests/minute** for post creation & batch scheduling, **15 requests/minute** for media URL imports). Batch high-volume workflows with **Post → Create Batch** or **Loop Over Items** and **Wait**.

## Development

```bash
npm ci --ignore-scripts
npm run dev     # starts n8n with this node linked
npm run lint
npm run typecheck
npm test        # includes a fresh build
npm pack --dry-run
```

## Release

Run the **Publish Postcapy nodes** workflow from the default branch of the public `AmberCodeApps/n8n-nodes-postcapy` repository. Enter the version in `package.json` and leave publishing unchecked to inspect the tested package first.

Protect the GitHub `npm` environment with reviewer approval. Configure [npm trusted publishing](https://docs.npmjs.com/trusted-publishers/) for `publish.yml` and the `npm` environment. If the package has no npm settings yet, provision a short-lived granular `NPM_TOKEN` in that environment for the first release. Remove it once trusted publishing is in place. Only check the publish option when ready for a public release with provenance.

## License

MIT

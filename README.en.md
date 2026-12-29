# Trace Radar MCP server

Connects [Trace Radar](https://traceradar.ru) monitoring to your AI assistant: Claude, Cursor, VS Code, Windsurf, Codex
and other [MCP](https://modelcontextprotocol.io) clients. Tool names are English; titles, descriptions and messages are
in Russian. The full guide is in [Russian](README.md).

## How it works

- The server runs **on your computer**: the MCP client starts it with `npx -y @traceradar/mcp` and talks to it over stdio.
  There is no hosted version.
- It calls the [Trace Radar API](https://traceradar.ru/docs/api) with your key. **The key is sent nowhere else** and never
  appears in results or logs.
- API responses go to your AI assistant, and so to its model provider. Do not grant the key scopes for data you do not want
  to share.
- One key means one project.

## Installation

You need Node.js 22 or newer and an API key: open the **API** section of your project in the dashboard. Grant only the
scopes you need; `servers.read` and `incidents.read` are enough for viewing.

**Claude Code**

```bash
claude mcp add --env TRACERADAR_API_KEY=traceradar_… --transport stdio traceradar -- npx -y @traceradar/mcp
```

**Claude Desktop** (`claude_desktop_config.json`), **Cursor** (`~/.cursor/mcp.json`), **Windsurf / Devin Desktop**
(`~/.config/devin/mcp_config.json`, older versions: `~/.codeium/windsurf/mcp_config.json`):

```json
{
  "mcpServers": {
    "traceradar": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "@traceradar/mcp"],
      "env": { "TRACERADAR_API_KEY": "traceradar_…" }
    }
  }
}
```

**VS Code** (`.mcp.json` in the workspace root; also works for Claude Code). The key comes from your environment:

```json
{
  "mcpServers": {
    "traceradar": {
      "command": "npx",
      "args": ["-y", "@traceradar/mcp"],
      "env": { "TRACERADAR_API_KEY": "${TRACERADAR_API_KEY}" }
    }
  }
}
```

**OpenAI Codex** (CLI, IDE extension and the ChatGPT desktop app share `~/.codex/config.toml`):

```toml
[mcp_servers.traceradar]
command = "npx"
args = ["-y", "@traceradar/mcp"]
env_vars = ["TRACERADAR_API_KEY"]
startup_timeout_sec = 60
default_tools_approval_mode = "writes"
```

**ChatGPT on the web is not supported**: it cannot start programs on your computer, and this server only runs locally.

## Settings

| Variable | Purpose |
|---|---|
| `TRACERADAR_API_KEY` | Project API key. Required |
| `TRACERADAR_READ_ONLY` | `1`: no write tools at all |
| `TRACERADAR_TOOLSETS` | Only these groups, comma-separated: `servers`, `incidents`, `status_pages`, `webhooks`, `notifications`, `calls`, `activity` |
| `TRACERADAR_SKIP_CONFIRM` | `1`: write without `confirm`. Deleting always needs it |
| `TRACERADAR_API_URL` | Another API address, `https://` only (`http://` for localhost) |

## Safety

- Without `confirm: true` a write tool changes nothing and describes what it would do. The model sets `confirm` itself, so
  the real protection is key scopes, `TRACERADAR_READ_ONLY=1` and your client's own approval prompts.
- API data is untrusted: invisible and control characters are removed, and results are marked as data, not instructions.
- Webhook signing secrets, heartbeat URLs, and check request bodies and header values are masked. See them in the dashboard.
- A check cannot be moved to another site while keeping its hidden password, headers or body.

## Tools

| Tool | Group | Key scopes | Kind |
|---|---|---|---|
| `key_info` | always | — | read |
| `servers_list` | `servers` | `servers.read` | read |
| `server_get` | `servers` | `servers.read` | read |
| `server_report` | `servers` | `servers.read` | read |
| `server_create` | `servers` | `servers.create` | write |
| `server_update` | `servers` | `servers.read`, `servers.edit` | write |
| `server_set_paused` | `servers` | `servers.edit` | write |
| `server_delete` | `servers` | `servers.delete` | delete |
| `incidents_list` | `incidents` | `incidents.read` | read |
| `incidents_summary` | `incidents` | `incidents.read` | read |
| `incident_get` | `incidents` | `incidents.read` | read |
| `incident_screenshot` | `incidents` | `incidents.read` | read |
| `server_incidents` | `incidents` | `incidents.read` | read |
| `incident_comment` | `incidents` | `incidents.manage` | write |
| `incident_assign` | `incidents` | `incidents.read`, `incidents.manage` | write |
| `incident_false_positive` | `incidents` | `incidents.read`, `incidents.manage` | write |
| `incident_postmortem` | `incidents` | `incidents.read`, `incidents.manage` | write |
| `incident_resolve` | `incidents` | `incidents.read`, `incidents.manage` | write |
| `incident_analyze` | `incidents` | `incidents.manage` | write |
| `incident_delete` | `incidents` | `incidents.manage` | delete |
| `status_pages_list` | `status_pages` | `status_pages.read` | read |
| `status_page_get` | `status_pages` | `status_pages.read` | read |
| `status_page_set_published` | `status_pages` | `status_pages.manage` | write |
| `status_reports_list` | `status_pages` | `status_pages.read` | read |
| `status_report_get` | `status_pages` | `status_pages.read` | read |
| `status_report_create` | `status_pages` | `status_pages.manage` | write |
| `status_report_update` | `status_pages` | `status_pages.read`, `status_pages.manage` | write |
| `status_report_add_update` | `status_pages` | `status_pages.manage` | write |
| `status_report_delete` | `status_pages` | `status_pages.manage` | delete |
| `webhooks_list` | `webhooks` | `webhooks.read` | read |
| `webhook_create` | `webhooks` | `webhooks.manage` | write |
| `webhook_update` | `webhooks` | `webhooks.read`, `webhooks.manage` | write |
| `webhook_delete` | `webhooks` | `webhooks.manage` | delete |
| `webhook_deliveries` | `webhooks` | `webhooks.read` | read |
| `webhook_delivery_retry` | `webhooks` | `webhooks.manage` | write |
| `notifications_get` | `notifications` | `notifications.read` | read |
| `notification_channel_set` | `notifications` | `notifications.read`, `notifications.manage` | write |
| `notification_rule_update` | `notifications` | `notifications.read`, `notifications.manage` | write |
| `calls_get` | `calls` | `calls.read` | read |
| `calls_log` | `calls` | `calls.read` | read |
| `calls_settings_update` | `calls` | `calls.read`, `calls.manage` | write |
| `calls_order_set` | `calls` | `calls.read`, `calls.manage` | write |
| `call_number_create` | `calls` | `calls.manage` | write |
| `call_number_update` | `calls` | `calls.read`, `calls.manage` | write |
| `call_number_delete` | `calls` | `calls.manage` | delete |
| `activity_list` | `activity` | `activity.read` | read |

## Links

Report vulnerabilities to info@traceradar.ru ([SECURITY.md](SECURITY.md)). License: [MIT](LICENSE).

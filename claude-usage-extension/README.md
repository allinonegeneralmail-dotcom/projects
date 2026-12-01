# Claude Usage Meter

A small Chrome extension that shows the usage and limits of your Claude
subscription: your plan, the current 5-hour session, the weekly limits
(all models and per model), and extra-usage credits. The toolbar badge shows
the current session percentage.

It reads the same numbers as <https://claude.ai/settings/usage>, from your own
signed-in claude.ai session. Nothing is sent anywhere else, and no
conversation content is read.

## Install

1. Open `chrome://extensions` and turn on **Developer mode**.
2. Click **Load unpacked** and choose the `extension/` folder.
3. Sign in to <https://claude.ai> in the same browser profile, then click the
   extension icon.

Usage refreshes every 5 minutes and whenever you open the popup.

## How it works

claude.ai has no public usage API. Like other community usage trackers, this
extension calls the endpoints the claude.ai web app itself uses, with your
existing login cookie:

| Endpoint | Used for |
| --- | --- |
| `GET /api/organizations` | organization id, plan tier |
| `GET /api/organizations/{id}/usage` | session, weekly and per-model limits |
| `GET /api/organizations/{id}/overage_spend_limit` | extra-usage credits (optional) |
| `GET /api/organizations/{id}/prepaid/credits` | prepaid balance (optional) |

Host permissions are limited to exactly these four URLs. Because the endpoints
are undocumented, Anthropic can change them without notice; the parsing lives
in `extension/lib/usage.js` so there is one place to update.

## Development

```bash
npm test
```

runs the unit tests for the parsing code (Node 20+, no dependencies).
`node scripts/make-icons.cjs` regenerates the icons (needs Playwright).

Not affiliated with or endorsed by Anthropic.

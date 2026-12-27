# Elysian Activity

The Discord Activity front end for Elysian's shared whiteboards and YouTube link
sharing. The UI is a static site hosted on GitHub Pages at
<https://letrollologist.github.io/elysian-activity/>; the authoritative
whiteboard, watch-party rooms, and WebSockets live in the Elysian API on the
Elysian host.

## How it works

1. Discord loads this static site through the app's Activity URL mapping.
2. The client authorizes with the Embedded App SDK using OAuth2 + PKCE.
3. It asks the Elysian API (through the app's tunnel URL mapping) to exchange
   the code. The API verifies the Discord member and the Elysian server, then
   returns a short-lived Elysian session token and the Discord access token.
4. The client opens `/api/whiteboards` and a WebSocket on the Elysian API for
   the selected board.
5. Board selection, strokes, text, shapes, clearing, and erasing all use the
   same Elysian whiteboard records as `/board` in Discord.
6. The **YouTube** tab shares a YouTube URL or video ID. It opens YouTube in the
   user's browser instead of embedding the player. Discord's Activity CSP blocks
   YouTube's IFrame script, frame, and `googlevideo.com` media, so an embedded
   player cannot work without a media relay. **Solo** keeps the link local;
   **Group** shares it over `/api/watch-parties/{channel_id}/ws` and
   `watch_party_rooms`, and everyone opens the same video in their own browser.
   Synchronized listening is handled by the bot's `/voice play` feature, not by
   this tab.

The Activity does not add an ad-blocker. YouTube ads are served from the same
origin and are not reliably removed by Pi-hole/DNS filtering. Use a
browser-level blocker or a privacy frontend such as Piped/Invidious if you need
that; those are separate services and are not built into Elysian.

`public/runtime-config.json` carries the current Quick Tunnel subdomain. It is
updated by the Elysian Activity tunnel script. The API base is always a
Discord-proxied path (`/tunnel/<subdomain>`), never a direct public URL.

## Discord Developer Portal setup

These settings are required once on the Elysian Discord application:

- **OAuth2 → Redirects:** add `https://127.0.0.1` (the placeholder used by the
  Embedded App SDK).
- **Activities → Settings:** enable Activities. Under **Supported Platforms**,
  check **Web**, **iOS**, and **Android**. Leave **Proxy Authentication** off;
  the Activity uses its own OAuth session. Set **Maximum Participants** high
  enough for your group (5 is enough for the current server). The phone/tablet
  orientation lock defaults can stay **Unlocked**, or set phones to
  **Landscape** if you want to force the 16:9 board sideways.
- **Activities → URL Mappings:** set the **Root Mapping** to
  `/` → `letrollologist.github.io/elysian-activity`. Then click
  **Add Another URL Mapping** under **Proxy Path Mappings** and add
  `/tunnel/{subdomain}` → `{subdomain}.trycloudflare.com`. A `/youtube` mapping
  is not needed; YouTube links open externally. Do not include `https://` in
  any target, and keep the `{subdomain}` placeholder.

  Add the bot/app to the server or test as a developer/tester as required by
  Discord's Activity rollout. The client supports touch input and safe-area
  insets on both mobile platforms.

The Elysian bot's command registration preserves the Activity's
`PRIMARY_ENTRY_POINT` command; do not bulk-overwrite guild commands from another
tool without preserving it.

### Unverified Activity access

Elysian's Activity is not a verified public Activity. Discord limits unverified
Activities to servers with fewer than 25 members, and only the app owner,
developer team, and up to 50 added App Testers can launch it. To let friends
use it:

1. Add each Discord account under **App Testers** in the Developer Portal.
2. Have them accept the email invitation.
3. Have them enable **Developer Mode** and **Application Test Mode** in Discord
   settings (App Testers need to paste the application ID into Application Test
   Mode).
4. Keep the server membership below 25 while the Activity remains unverified.

Making the Activity available to everyone in larger servers requires Discord's
Activity verification process, which is outside this repository.

## Development and deployment

```sh
npm install
npm run typecheck
npm run build
npm run dev
```

The built site is in `dist/`. `npm run pages` rebuilds and copies the static
site into `docs/`. GitHub Pages is served from the `docs/` directory on `main`,
so the Activity tunnel can update `docs/runtime-config.json` directly without a
CI build. The `public/runtime-config.json` source is kept in step with it for
future page rebuilds.

For local browser testing outside Discord, Vite proxies `/api` to
`http://127.0.0.1:3000`, and the client has a development-only
`?dev=1&token=<Elysian Activity session>` path. That path is gated by
`import.meta.env.DEV` and is not active in the production build.

## Repository

- Source and issues: <https://github.com/LeTrollologist/elysian-activity>
- Discord server app id: `1586416419967340666`

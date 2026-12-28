# Emoji update system

The renderer does not keep the giant Apple emoji artwork JSON file in the repo. It is downloaded automatically instead, and every other provider's artwork is fetched on demand and stored in the local runtime cache.

## Runtime flow

`grapheme -> EmojiManager -> fresh cache -> provider -> download -> cache -> canvas`

Only emoji that are actually rendered are cached.

## Apple artwork auto-download

`database/data/emoji-apple-image.json` (a codepoint -> base64 PNG/SVG map) is downloaded from Google Drive automatically:

- **On startup** — as soon as an `EmojiRenderer` (or `UnicodeRenderer`) is constructed with the default Apple settings, a background download begins if the file is missing.
- **While running** — every time the Apple provider is actually used, it double-checks the file is present and well-formed, and re-downloads it if not (e.g. if it was deleted, or a previous startup download failed or produced a corrupt file).
- **On demand** — call `ensureAppleEmojiJson({ force: true })` (exported from `emoji/apple-assets.js`) to force a fresh download at any time, e.g. from an admin command.

If a download attempt fails, it's logged via `logIt.error` **and** reported by email through `GoogleEmailSender` (from `#services/email.google.js`), so the failure isn't only visible in logs nobody may be watching. Only one alert email is sent per failure streak — it won't re-send on every single emoji lookup while offline — and a failed attempt isn't retried again for 10 minutes unless forced. The renderer keeps working on its fallback providers (Twemoji, OpenMoji, Noto) the whole time; only Apple-style artwork is affected.

> This assumes `#services/email.google.js` exports `GoogleEmailSender` (`new GoogleEmailSender(true).subject(...).html(...).send()`). If that's not an exact match, update the import at the top of `emoji/apple-assets.js`.

## Providers

- `apple` — default (`appleEmojiSource: 'cdn'`); fetches crisp 160x160 Apple PNGs on demand via jsDelivr (`iamcal/emoji-data` primary + `emoji-datasource-apple@16.0.0` 64px fallback) and caches only the rendered emojis locally in `data/cache/`. Set `appleEmojiSource: 'json'` for the legacy Drive JSON pack or `'directory'` for local individual files.
- `twemoji` — fallback; version-pinned to Twemoji 17.0.3.
- `openmoji` — fallback; latest by default.
- `noto` — fallback.
- `custom` — optional local provider for your own assets (`customEmojiDir`).

The provider layer is independent from generators, so adding future emoji does not require generator changes.

## Cache updates

`emojiCacheMaxAge` defaults to 30 days. A cached asset older than that is eligible for refresh. Set it to `0` to disable cache reuse, or use `emojiOffline: true` to render only already-cached assets.

## Repository size / gitignore

Since this now lives inside the bot's own repo rather than a standalone one, add these to the bot's root `.gitignore` if they aren't covered already:

```
cache/
temp/
database/data/emoji-apple-image.json
```

`cache/` and `temp/` are created and populated only at runtime. `database/data/emoji-apple-image.json` is a ~30MB downloaded artifact — regenerable via the auto-download above, so it doesn't need to be committed.

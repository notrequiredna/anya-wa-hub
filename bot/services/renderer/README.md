# Unicode renderer

A shared `@napi-rs/canvas` text renderer, living at `src/renderer/` as part of the bot itself (not a standalone package).

## Architecture

`generator -> UnicodeRenderer.drawText() -> grapheme segmentation -> emoji image OR font resolver -> canvas`

Generators never need to know which font or emoji provider contains a character.

## Unicode fonts

Font discovery is cross-platform and uses `fontkit` to inspect installed TTF/OTF/TTC/OTC files. It does not depend on Linux-only `fc-match`. Fonts are registered with `@napi-rs/canvas`'s `GlobalFonts.registerFromPath`.

**Call `await ensureRendererFonts()` once at startup, before creating any `UnicodeRenderer`.** Font discovery scans disk exactly once, so a few specific-purpose Unicode blocks — Mathematical Alphanumeric Symbols ("fancy text" like 𝕻𝖎𝖐𝖆, used by online stylized-name generators), and the Symbols/Symbols2 blocks — aren't reliably covered by whatever a given host happens to have installed. `ensureRendererFonts()` downloads Noto's dedicated fonts for those blocks into `assets/fonts/` (which is already always scanned) the first time it runs on a host, and does nothing on later runs. Without this, text that happens to render fine on your own machine can fall back to the replacement-character glyph (looks like a diamond with a `?`) on a host with a barer font set — that's the renderer correctly reporting "no font has this," not a bug.

```js
import { ensureRendererFonts, UnicodeRenderer } from './src/renderer/index.js'

await ensureRendererFonts()
const renderer = new UnicodeRenderer({ primaryFamily: 'Noto Sans' })
```

For a font this foundational, network access at runtime is a weaker guarantee than just committing the result: run `ensureRendererFonts()` once, then `git add assets/fonts/*.ttf` so every future deploy has them with no download involved at all. Keep calling `ensureRendererFonts()` at startup regardless — it's a no-op once the files exist, and it's what fixes a host that's missing them.

## Emoji

Emoji artwork is **not bundled as a giant JSON file in the repo**. `EmojiManager` downloads or reads an individual asset only when the renderer actually needs it, then stores it in `cache/`. The cache is expected to be gitignored (see `EMOJI_UPDATE_SYSTEM.md`).

Default provider order:

1. Apple assets from `database/data/emoji-apple-image.json`
2. Twemoji 17.0.3
3. OpenMoji
4. Noto

The Apple JSON pack is downloaded automatically from Google Drive the first time it's needed (and re-downloaded automatically if it's ever missing or corrupt) — see `EMOJI_UPDATE_SYSTEM.md` for details. A different pack can be supplied with `appleEmojiFile`, or per-emoji files with `appleEmojiSource: 'directory'` and `appleEmojiDir`.

The cache has a 30-day freshness window by default, so stale assets can be refreshed without changing the renderer or generators. Use `emojiOffline: true` when network access is unavailable.

## Logging

The renderer only ever logs through the bot's global `logIt` (`global.logIt.info/success/warn/error`), never `console.*`, called directly with no wrapper layer.

## Example

```js
import { UnicodeRenderer, ensureRendererFonts } from './src/renderer/index.js'

await ensureRendererFonts()
const renderer = new UnicodeRenderer({
  primaryFamily: 'Noto Sans',
  emojiProvider: 'twemoji'
})

await renderer.drawText(ctx, 'ϙᴜᴇᴇɴ ᴀɴʏᴀ v2 🌟 ✧𝕻𝖎𝖐𝖆≈𝕶𝖚𝖓𒀖', {
  x: 100,
  y: 200,
  fontSize: 48
})
```

## Important limitation

Unicode defines characters, not emoji artwork. A new Unicode emoji becomes renderable when the selected artwork provider publishes it. No renderer can guarantee a glyph/artwork that does not exist in any installed font or provider.

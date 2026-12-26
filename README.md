# Strong Player

A browser video player for local files, remote streams and protected playback. Open a movie with its subtitle files, paste a link, or use the player inside an existing Mkvplex portal.

## Run locally

The browser assets and WebAssembly decoders are included. With Git and Python 3.10+ installed, run the following commands.

```sh
git clone https://github.com/codex-ironman/Strong-Player.git
cd Strong-Player
python3 -m http.server 8080 --bind 127.0.0.1 --directory public
```

Open [Strong Player on localhost](http://127.0.0.1:8080/). Choose **Open files** and select a video, or drop a video and matching subtitles together. For a quick check, open the silent test pattern in [tests/fixture/plain.mp4](tests/fixture/plain.mp4).

To host the standalone player, serve the contents of `public/` over HTTPS. The root page opens `play/?standalone=1`. Serve WebAssembly as `application/wasm` and JavaScript modules as `text/javascript`. Opening the HTML directly from disk can prevent workers and modules from loading.

## Playback

| Mode | What it does |
| --- | --- |
| Auto | Chooses a playback path for the source and device |
| HW | Uses the browser's native media element |
| HW+ | Unpacks media in a WebAssembly worker and sends compatible video to the browser decoder |
| SW | Decodes supported video formats in WebAssembly and renders to a canvas |
| HLS | Uses native HLS or hls.js for playlists and live streams |
| DRM | Loads Shaka Player on demand and uses the browser's Encrypted Media Extensions |

Use **Player settings** to change the layout, gestures, preferred languages, subtitle styling and playback speed. The player also supports audio presets, picture adjustments, A–B looping, a sleep timer and selected mpv.conf options. Codec support, HDR, Dolby Vision and surround sound depend on the browser, OS and hardware. Protected video skips canvas effects.

## Protected streams

1. Paste an HTTPS DASH or HLS manifest into **Video link**.
2. Expand **DRM settings** and choose the system used by your provider.
3. Enter the license information and press **Play**.

| System | Input | Verification |
| --- | --- | --- |
| Widevine | HTTPS license URL | Configuration tested, provider playback unverified |
| PlayReady | HTTPS license URL | Configuration tested, provider playback unverified |
| ClearKey | HTTPS license URL or comma-separated KID:KEY pairs | Encrypted DASH tested in Chromium with local keys and a mock license endpoint |

ClearKey IDs and keys each represent 16 bytes in hexadecimal or base64url. Only use keys or license access provided for your content. The player sends license requests directly from the browser. The provider must allow the player origin to access the manifest, media segments and license endpoint. Custom request headers, provider-specific challenge wrappers and FairPlay are outside this implementation.

### Mkvplex X links

The link box also accepts the following syntax. This example uses placeholder domains. Percent-encode a license URL that contains query parameters so its ampersands remain part of the URL.

```text
https://media.example/movie.mpd|drmScheme=widevine&drmLicense=https%3A%2F%2Flicense.example%2Fwidevine
```

Settings apply to one stream. The home screen skips DRM streams in **Last played**. Ordinary links may be saved locally along with playback preferences. Keep real keys and signed links out of issues, screenshots and browser address bars.

## Portal integration

The [Mkvplex deployment](https://mkvplex.bridgex.dpdns.org/play/) requires a portal login. Its player assets correspond to `public/play/`. Opening that directory without the standalone flag enables the existing portal integration. The parent can supply `frameElement.strongHost` for embedded playback.

The standalone site runs without the portal backend. Server conversion, URL relay, synchronized preferences, shared links and device handoff require the portal's authenticated `/x/` routes. Those services, accounts and deployment configuration are separate from this repository. The optional Windows launcher in `public/play/` opens the hosted Mkvplex site in a dedicated Edge profile and creates a desktop shortcut.

## Development

| Path | Contents |
| --- | --- |
| [public/play/main.js](public/play/main.js) | Home screen, queue and embedded player API |
| [public/play/core.js](public/play/core.js) | Playback selection, lifecycle and recovery |
| [public/play/drm.js](public/play/drm.js) | DRM link parsing and validation |
| [public/play/engines.js](public/play/engines.js) | Native, HLS, DRM and portal engines |
| [public/play/engine](public/play/engine) | Direct playback worker, rendering and WASM builds |
| [wasm/bridge](wasm/bridge) | C bridge and FFmpeg build scripts |
| [tests](tests) | Parser checks, browser tests and synthetic media |

### Tests

Use Node.js 22 or later. Parser tests have no external dependencies. The browser test uses Playwright and Chromium.

```sh
npm test
npm install --no-save --package-lock=false playwright@1.66.1
npx playwright install chromium
npm run test:browser
```

The browser test serves local files through Playwright request interception. It checks decoded frames, switching from ClearKey to ordinary MP4 and HW+ playback, local key storage and unexpected portal requests. The silent test pattern was generated with FFmpeg testsrc2 and packaged with Shaka Packager. The test key works only with this synthetic fixture.

### Rebuild the direct engine

On Linux with Docker, Bash, tar, xz and sha256sum, run `bash wasm/build.sh`. The script checks the included FFmpeg source archive, builds the selected codecs and links the C bridge into JSPI and Asyncify variants. It writes the results to `public/play/engine/dp/`. Set `EMSDK_IMAGE` to override the Emscripten image. If your deployment caches versioned WASM files, update `DP_VERSION` in `engine/direct.js` when replacing them.

Run `npm run compress` to generate optional Brotli and gzip copies for servers configured to serve them. Generated copies are ignored by Git.

## Third-party components

The bundled components retain their own licenses. See [hls.js](public/play/vendor/hls.LICENSE), [JASSUB](public/play/vendor/jassub/LICENSE), [Shaka Player](public/play/vendor/shaka-license.txt) and [FFmpeg](wasm/COPYING.LGPLv2.1). The FFmpeg 8.1.4 source archive is in [wasm/dl](wasm/dl).

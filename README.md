# Strong Player

A browser video player for local files, remote streams and protected playback. Open a movie with its subtitle files, paste a link, or use the player inside an existing Mkvplex portal.

[Support](#what-can-i-play) · [IPTV setup](#iptv-and-m3u-guide) · [Run locally](#run-locally) · [DRM](#protected-streams) · [Troubleshooting](#troubleshooting) · [Tests](#tests)

## What can I play?

**Tested** means the browser test decoded video frames. **Conditional** means the code includes a playback path, but the device, file, network or provider still determines whether it works. **Import tested** covers reading the entry and its settings.

| Input | How to open it | Status |
| --- | --- | --- |
| Local video or audio | **Open files** or drag and drop | Tested with H.264 MP4 through HW+ |
| Direct video URL | Paste the link and press **Play** | Tested with an MP4 through HW |
| IPTV channel list | Paste an M3U URL or open one local playlist file | Import, search, group filtering and channel selection tested |
| HLS live or on-demand video | Paste a single `.m3u8` link or select a channel | Tested with synthetic HLS and selected live news channels |
| Protected MPEG-DASH | Enter the manifest and DRM details or select a tagged IPTV entry | ClearKey tested. Widevine and PlayReady require a compatible browser and a valid license |
| Protected HLS | Supply the manifest and compatible DRM configuration | Conditional, provider playback unverified |
| Clear MPEG-DASH | A plain `.mpd` uses the portal server path when available, otherwise native playback | Conditional. Standalone mode has no dedicated clear DASH engine |
| Mkvplex X links | Paste a URL with `drmScheme` and `drmLicense` | Tested with ClearKey |
| YouTube | Paste a recognized watch, short or share URL | Opens the YouTube embed when the video allows it |
| Magnet links | Open through a compatible Stremio add-on | No standalone torrent client |

### Containers, video and sound

A file extension identifies the container. The tracks inside it determine which decoder can play it. For example, two MKV files can require different playback paths.

| Component | Included support | Limits |
| --- | --- | --- |
| Containers | Matroska/MKV, WebM, MP4, MOV, 3GP, AVI, MPEG-TS/M2TS, MPEG-PS/VOB, FLV, ASF/WMV, RealMedia, Ogg, WAV and more | FFmpeg demuxer coverage. Individual combinations have not all been tested |
| HW+ video | H.264/AVC, H.265/HEVC, VP9, AV1 | Requires browser support for the stream profile and Media Source Extensions or Managed Media Source |
| SW video | H.264, HEVC, MPEG-1/2/4, VP8/9, Theora, WMV, VC-1, RealVideo, MJPEG, ProRes and other compiled decoders | CPU and memory intensive. The bundled small build has no AV1 software decoder |
| Direct audio | AAC, MP3, Opus, FLAC, AC-3 and E-AC-3 | Requires browser support and compatible output settings |
| Audio decoding | Includes Vorbis, ALAC, PCM, DTS, TrueHD, WMA, AC-3 and E-AC-3 | The direct engine can convert decoded audio to FLAC or AAC. Atmos and DTS:X metadata do not guarantee object-based output |
| HDR and Dolby Vision | HDR controls and Dolby Vision profile 5/8 capability checks | Depends on the source, decoder, display and OS. No guarantee of 4K, HDR or Dolby Vision output |
| Subtitles | SRT, WebVTT, ASS/SSA, TTML, SAMI and MicroDVD text. Embedded picture subtitles include PGS and DVD subtitles | ASS rendering uses JASSUB. Embedded tracks depend on the selected engine |

The [FFmpeg build configuration](wasm/bridge/build-ffmpeg-small.sh) lists the exact enabled demuxers and decoders. [Direct engine selection](public/play/engine/direct.js) shows how the browser chooses track formats.

### Browser and device coverage

- **Chromium on Linux** is the automated test environment. The 390 × 844 viewport checks a narrow layout. Physical phones, TVs and other operating systems have not been certified.
- **Chrome, Edge, Firefox and Android browsers** use capability checks for native playback, Media Source Extensions, WebAssembly SIMD and protected content. JSPI and Asyncify builds are included. A browser can support regular video while lacking a provider's DRM module.
- **Safari, iPhone and iPad** have a native HLS path. The player also checks for Managed Media Source. FairPlay integration is unavailable.
- **TV and external players** can use the available Cast, AirPlay or external-app controls on compatible devices. The receiving device needs access to the media URL. DRM credentials are not transferred by the player.

## IPTV and M3U guide

1. Leave **DRM settings** on **Off** when importing a list that already contains per-channel DRM settings.
2. Paste a playlist and click **Open IPTV playlist**. **Play** also detects `.m3u`, `type=m3u`, `output=m3u` and their `m3u_plus` query variants. For a channel directory ending in `.m3u8` or an extensionless URL, use the IPTV button explicitly.
3. Alternatively, choose one local `.m3u` or `.m3u8` file. Use absolute HTTPS media URLs inside local playlists. Relative web URLs resolve against the final remote playlist URL.
4. Search by channel name, group or language, choose a group and select a channel. The filtered results become the queue. Use **Back** to return to the list or **Close** to clear it.

The importer reads `#EXTM3U`, `#EXTINF`, `tvg-name`, `tvg-language` and `group-title`. It recognizes HLS master and media tags so a single stream can open directly. Transient playlist fetch failures get up to three attempts. Entries marked **Unsupported options** are skipped in the playback queue.

### Example playlist

These placeholder domains illustrate the format. Replace them with authorized URLs. The first entry uses HLS. The second shows an extensionless DASH URL with a Widevine license.

```m3u
#EXTM3U
#EXTINF:-1 tvg-name="Local News" tvg-language="Hindi" group-title="News",Local News
https://media.example/news/index.m3u8
#EXTINF:-1 tvg-name="Documentary" group-title="TV",Documentary
#KODIPROP:inputstream.adaptive.manifest_type=mpd
#KODIPROP:inputstream.adaptive.license_type=com.widevine.alpha
#KODIPROP:inputstream.adaptive.license_key=https://license.example/widevine
https://media.example/live/mpd/42
```

| Kodi property | Recognized values |
| --- | --- |
| `manifest_type` | `mpd` supplies a DASH MIME hint for DRM streams. `hls` requests HLS playback |
| `license_type` | `com.widevine.alpha`, `com.microsoft.playready`, `org.w3.clearkey`, or the corresponding short scheme names |
| `license_key` | HTTPS endpoint, root-relative web endpoint, or ClearKey pairs |

Each entry has its own settings. Kodi header or challenge templates, arbitrary HTTP headers, provider login flows, XMLTV programme guides, catch-up scheduling and Xtream Codes account login are outside this importer. An M3U export from a service can still work if it follows the supported syntax. No account, subscription, channel catalogue or production key is bundled.

### JioTV Go field test · 26 December 2026

The test playlist contained **1,052 entries**. The importer identified **847 tagged Widevine/DASH entries** and **205 other entries**. The test Chromium environment lacked Widevine, so the 847 protected entries were counted without confirming playback.

| Check | Observed result |
| --- | --- |
| Five simultaneous HLS downloads | All five channels returned fresh video segments in three rounds. Downloading a segment alone does not confirm playback |
| Separate browser players | ANN News and ETV News advanced together for at least 20 seconds. ETV News was loading again at the 30-second check |
| Single-channel comparison | NDTV MPCG, APN News and NDTV Rajasthan returned HTTP 450 on key requests even when opened individually |

These results establish brief overlap for two HLS channels. The maximum number of simultaneous streams remains unknown. The player displays one selected channel per instance. There is no built-in multi-view grid. An account's permitted concurrency depends on the provider.

## Troubleshooting

| Symptom | What to check |
| --- | --- |
| A channel list opens as one stream | Use **Open IPTV playlist** and check that the remote response begins with `#EXTM3U` |
| No list or HTTP 500 | Check that the playlist URL is current and the provider responds. Use **Retry** after the service recovers |
| A list loads but video stalls | Inspect the manifest, variant, redirects, segments and key or license responses separately. Cross-origin responses must allow the player origin |
| HTTP 450 on a key request | Check provider authorization and service availability. This status alone cannot establish a device limit |
| DRM error | Use HTTPS, enable protected playback, check the required key system and verify that your provider accepts browser license requests |
| Player is muted or its volume is zero | Tap **Sound on** or press **M**. A zero level returns to the last audible player volume in this session, or 50% if unavailable. Check device volume separately. |
| Audio without video | Check the video codec and profile. For clear media, try **Auto** or **SW** on a capable device |
| Local files fail after opening HTML from disk | Run the local HTTP server below and check the JavaScript and WASM MIME types |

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

### Controls and preferences

Vertical swipes and mouse-wheel scrolling over video target **device controls only**. The left half requests screen brightness and the right half requests system media volume. A normal browser has no direct access to these settings. In that case, the player shows a device-control hint and leaves the picture, mute state and player volume unchanged. The separate picture settings, volume slider and keyboard controls still adjust the player.

An optional native host can supply `strongHost.systemControls` on the embedding frame or `window.strong.systemControls` after initialization. Its synchronous `adjust(control, delta)` method receives `brightness` or `volume` and a signed fraction of full scale per movement. Return `true` only when the host accepts the adjustment. The native host must handle device permissions and limits. The browser tests use a simulated host.

Choose Modern, Classic, Cinema, Minimal, Compact, Big, One hand or Floating under **Player settings**. Touch controls include double-tap seeking, horizontal swipe seeking and long-press speed. The default language order is Hindi then English for audio and English then Hindi for subtitles.

| Keys | Action |
| --- | --- |
| Space or K | Play or pause |
| J / L or left / right | Seek backward or forward. Hold Shift for a larger step |
| Up / down and M | Volume and mute |
| F / W | Fullscreen and picture-in-picture where available |
| A / V / C | Cycle audio, cycle subtitles, toggle subtitles |
| G / H | Adjust subtitle timing |
| P / N / Q | Previous item, next item, queue |
| I / D / T | Media information, statistics, tools |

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

Settings apply to one stream. The home screen skips imported IPTV channels and DRM streams in **Last played**. Ordinary links may be saved locally along with playback preferences. Keep real keys and signed links out of issues, screenshots and browser address bars.

## Portal integration

The [Mkvplex deployment](https://mkvplex.bridgex.dpdns.org/play/) requires a portal login. Its player assets correspond to `public/play/`. Opening that directory without the standalone flag enables the existing portal integration. The parent can supply `frameElement.strongHost` for embedded playback.

The standalone site runs without the portal backend. Server conversion, URL relay, synchronized preferences, shared links and device handoff require the portal's authenticated `/x/` routes. Those services, accounts and deployment configuration are separate from this repository. The optional Windows launcher in `public/play/` opens the hosted Mkvplex site in a dedicated Edge profile and creates a desktop shortcut.

## Development

| Path | Contents |
| --- | --- |
| [public/play/main.js](public/play/main.js) | Home screen, queue and embedded player API |
| [public/play/core.js](public/play/core.js) | Playback selection, lifecycle and recovery |
| [public/play/iptv.js](public/play/iptv.js) | M3U parsing, channel search, group filters and queue selection |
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

The browser test serves local files through Playwright request interception. It imports a synthetic M3U, selects HLS by group and ClearKey DASH by search, and checks decoded frames, switching from ClearKey to ordinary MP4 and HW+ playback, local key storage and unexpected portal requests. The silent test pattern was generated with FFmpeg testsrc2 and packaged with Shaka Packager. The HLS segments are remuxed from the same silent sample. A separate 440 Hz test tone checks decoded audio after unmuting from a saved volume of zero. The public test key is for this fixture only.

### Rebuild the direct engine

On Linux with Docker, Bash, tar, xz and sha256sum, run `bash wasm/build.sh`. The script checks the included FFmpeg source archive, builds the selected codecs and links the C bridge into JSPI and Asyncify variants. It writes the results to `public/play/engine/dp/`. Set `EMSDK_IMAGE` to override the Emscripten image. If your deployment caches versioned WASM files, update `DP_VERSION` in `engine/direct.js` when replacing them.

Run `npm run compress` to generate optional Brotli and gzip copies for servers configured to serve them. Generated copies are ignored by Git.

## Third-party components

The bundled components retain their own licenses. See [hls.js](public/play/vendor/hls.LICENSE), [JASSUB](public/play/vendor/jassub/LICENSE), [Shaka Player](public/play/vendor/shaka-license.txt) and [FFmpeg](wasm/COPYING.LGPLv2.1). The FFmpeg 8.1.4 source archive is in [wasm/dl](wasm/dl).

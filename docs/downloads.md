# Offline downloads (desktop)

On desktop and Android, in **Movies & Series**, open a movie and choose **Download for later**, or use the download button beside an episode. You can also start a download from the playback screen, including the selected external subtitle. Open **Downloads** to see progress, cancel a transfer or play a completed video. On Android this button is above the catalogue.

Android stores videos and associated subtitles in the application's private data directory. Use **Remove → Delete saved file** in Downloads to free space; this removes the video and its saved subtitle. Uninstalling the app or clearing its storage in Android settings also removes the library and other app settings. Keep the app open while downloading; transfers do not run as an Android background download service.

The Downloads library is local and does not require the provider's catalogue to load. **Play offline** serves the saved file to the built-in player over the app's local loopback server, with byte ranges for seeking. It never requests a new stream address from the provider. Resume positions are shared with online playback of the same item. **Open in VLC** works offline too, with the selected subtitle and timing offset; TuxPlayerX must remain open because its local server supplies the file.

## Supported sources

The source must provide a complete HTTP/HTTPS video file with a verifiable total size: Content-Length for HTTP 200, or Content-Range for HTTP 206. Both full-file and partial-content responses are supported. MP4/MOV-family containers, MKV, WebM, AVI and MPEG-TS are recognized from the file contents. Native playback depends on the system WebView's codec support; use VLC for unsupported files.

HLS/DASH playlists cannot be saved by this implementation: saving the playlist would not save the video segments. Such sources, HTML error pages, empty files, HTTP errors, mismatched sizes and interrupted transfers are rejected and never marked ready offline. Two downloads can run at once; each file is limited to 100 GB. The library stores up to 1000 entries. The source must allow the transfer; the feature does not bypass encryption or access restrictions.

Keep the application open until downloads finish. The UI shows bytes and percentage. A slow source has up to 120 seconds to send more data. Interrupted transfers reconnect automatically, with up to five consecutive attempts without progress. The app resumes through HTTP byte ranges and checks overlapping saved bytes, the original total size and available source validators before appending. Sources that serve successful bounded ranges continue without consuming the failure budget. If the source ignores Range, the file restarts safely rather than appending a second copy.

Cancel stops the transfer and removes the partial file. A disk-full error, exhausted reconnection attempts or app exit leaves an entry explaining the failure. Partial transfers do not survive application exit or manual cancellation: remove the failed/cancelled entry and start again from the catalogue. Once complete, the file can be watched without internet or another provider login.

## Files and subtitles

Video files and the local library index are stored in the application's data directory, under `downloads/`. They remain until you choose **Remove → Delete saved file**, or **Settings → Storage → Delete all**, which keeps only running downloads. The same section shows the space used and, on desktop, opens the folder. Removing a library item deletes only that item's app-managed video, subtitle and metadata. Application backup/restore does not include these large media files.

If an external subtitle is selected when a download begins, it is copied into the library. Subtitles selected afterward for the same movie/episode are saved with the library item too. Closing playback saves the current subtitle and delay; the delay is also saved when its field loses focus. The offline subtitle copy survives clearing the temporary subtitle cache. You may search for a different subtitle when online or import a local `.srt` while offline.

Stream URLs, portal commands and provider credentials are not persisted in download metadata. File names use random library IDs and verified container extensions; neither provider titles nor remote file names become filesystem paths. The loopback server serves only files explicitly verified by the library, requires a random session token and supports GET/HEAD with single byte ranges.

## Checks

`npm run test:subtitles:browser` (with the Vite dev server running) includes mocked download tests for progress, cancellation, deletion confirmation, subtitle retention, offline playback without provider resolution and restoring subtitle delay. `cargo test --manifest-path src-tauri/Cargo.toml` includes range parsing, source/container validation and path validation checks. A real provider transfer and installed-player check must use a source you can access.

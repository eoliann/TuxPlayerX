# Subtitles in Movies & Series

Start a movie or episode, then choose **Subtitles · Search / Load .srt** on desktop or **Subtitles** on Android. The same API key setup, Romanian search and local SRT import are available in both editions. Configure the key separately on each device.

- **Search** checks all configured sources in parallel by default. Select a single source to limit where your query goes. Romanian (`ro`) is the default language. Check the suggested title, year, season and episode. You can also paste an IMDb ID like `tt1375666` in the title field. Use the series ID for episodes. OpenSubtitles and SubDL retry a title without the year if the first search returns no results. This can consume a second request. Results prioritize matching titles and years and show their source. Choose the release that matches your video. The first result page is shown; refine the search when there are more results.
- **Load .srt** works without an API key or account. Extract ZIP/RAR archives first. Files must be under 4 MB. UTF-8, UTF-16 with BOM and legacy Windows-1250 Romanian files are supported.
- **Delay** adjusts timing in seconds, from -600 to +600. Positive values display the subtitle later. **Off** removes the external subtitle; embedded subtitle tracks remain available through the player's existing menu.
- **Remembered per title**: reopening a movie or episode from the same subscription restores its last external subtitle and delay from this device, without another search or download. **Off** (or **Turn off external subtitle**) forgets it. If the system has cleared the cache, load the subtitle again.
- **Open in VLC** on desktop passes the selected subtitle and delay to VLC. The built-in player closes only after the external player starts successfully.

## Configure sources

Expand **API key & optional account** and save a personal key for each service you want to use. Any one service is enough. An error from one service leaves other results available.

- [Subs.ro](https://subs.ro/api) supports title or IMDb searches. The app selects episodes from ZIP archives using filenames such as `Show.S01E02.srt` or `Show.1x02.srt`.
- [SubDL](https://subdl.com/api-doc) supports individual SRT downloads from season packs and ZIP downloads.
- ZIP files and extracted SRT files are limited to 4 MB each. For RAR or ambiguous multi-file releases, extract the desired SRT manually and use **Load .srt**.

## Get an OpenSubtitles API key

1. Register/sign in at https://www.opensubtitles.com/ (use the `.com` account).
2. Visit https://www.opensubtitles.com/en/consumers and create an API consumer for your use of TuxPlayerX. Follow the service's current consumer registration requirements.
3. Copy the generated API key.
4. In the subtitles panel, expand **API key & optional account**, paste the key and click **Save key**.
5. Search without signing in, or optionally enter your OpenSubtitles username and password and choose **Sign in (optional)** for the account's download allowance.

The API key is required even for anonymous search/download. Downloads are subject to the service's current quotas and terms; exceeding a quota or rate limit produces an explanatory message. No paid plan is purchased by the application.

## Storage and privacy

Keys are stored separately from application backups, in `opensubtitles-key`, `subsro-key` and `subdl-key` under the application data directory. Windows encrypts it with DPAPI for the current Windows account. Other platforms use the application's existing private-file protection (Unix permissions / Android private storage). The key is never embedded in the source or frontend bundle. **Remove key** deletes the configured value and clears the login session. Each installation configures its own key; distributing a common key in a public desktop binary would expose it.

Passwords are sent over HTTPS only for login and are not persisted by TuxPlayerX. Bearer tokens stay in backend memory until sign-out or application exit. Selected services receive the title or IMDb ID, language and applicable year and episode filters. Stream URLs and IPTV credentials stay private. Searches are performed only on request.

Imported/downloaded subtitles are cached as content-addressed SRT files in the application's cache directory (`subtitles/`), so VLC can read them. They are not included in application backups. **Settings → Storage** shows how much space they use and can delete them all; on desktop it also opens the folder. Reopened titles then need their subtitle loaded again. VLC receives a local subtitle file; no OpenSubtitles credentials are passed to VLC. Downloads use HTTPS. Subs.ro requires its own key for downloads. OpenSubtitles and SubDL file requests are anonymous.

Title searches do not verify the exact video release. A different edit or frame rate may require another subtitle rather than a constant timing offset. Native subtitle support can vary with the installed WebView and stream; VLC remains the fallback.

## Validation

Run `npm run test:subtitles`, `npm run lint`, `npm run build`, and `cargo test --manifest-path src-tauri/Cargo.toml` on a machine with Rust and the Tauri build prerequisites installed. A live search/download/login check requires a valid API key (and an account for the optional login). No credentials are included in tests.

For browser integration checks, start `npm run dev -- --host 127.0.0.1`, then run `npm run test:subtitles:browser` in another terminal. This uses a fresh headless Chrome profile and mocked service calls, and exercises the real desktop movie screen, anonymous search, optional login/logout, SRT import, caption rendering/timing and VLC handoff success/failure. Set `CHROME_PATH` if Chrome is installed somewhere other than the default Windows location. This does not test the actual OpenSubtitles servers or launch VLC.

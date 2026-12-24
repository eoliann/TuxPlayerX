# Device Portal

The optional HTTPS portal sends new subscriptions to paired TuxPlayerX devices on Windows, Linux and Android/Android TV. The player and downloaded videos continue to work without signing in or contacting the portal.

## Use

1. Install the portal on your own PHP host and sign in with the account created by the installer. Change its initial password using **Parolă**.
2. In TuxPlayerX open **Settings → Device Portal**, enter the HTTPS address and device name, then **Generate pairing code**.
3. In the web portal choose **Asociază dispozitiv** and enter the eight-character code. It expires after ten minutes and can be claimed only once.
4. Choose the paired device and enter a list URL or a portal URL and provider-authorized MAC address. The physical network MAC is not used as authentication or as the device identifier.
5. Keep TuxPlayerX open. It polls every 15 seconds; **Sync now** checks immediately. Delivery changes from pending to applied after the device confirms saving the subscription. Existing local subscriptions are preserved.

You can cancel pending deliveries or revoke a device in the portal. Revocation prevents further delivery and does not erase the device's existing subscriptions or files. **Disconnect** in the app removes its local association. If the server was offline during disconnect, revoke the old association from the web portal too.

## Watchlist sync

Pair each device to the same account and send the same saved line to each one. Once both devices acknowledge delivery, open **Movies & Series**, select the imported subscription and choose **Add to watchlist** on a movie or series. **Watchlist** shows the saved titles for that line. Manually entered subscriptions and older imports without a saved line stay local.

The app merges existing local titles on first sync. It stores offline edits on the device and retries them during portal polling. Changes to different titles are combined. For the same title, the last change processed by the portal wins. With both apps open, allow a polling cycle (about 15 seconds) after delivery or an edit. **Settings → Device Portal → Sync now** starts an immediate check.

The portal stores an encrypted list per saved line, including title IDs, display metadata, poster URLs and provider playback metadata such as MAC commands and episode numbers. Downloaded videos stay on the device. Disconnecting leaves the local list in place. Deleting the saved line from the portal deletes its server copy. Use a separate line for a different catalogue, as editing an existing line retains its list.

Upgrade the portal API and migrations together (SQLite schema 8), then update the player on each device. Older portal versions continue to provide subscription delivery without watchlist sync.

## Resume on another device

Use desktop 2.2.5 or Android 1.3.6 and a portal with schema 8. Pair both devices with the same account and send the same saved line to each. In the built-in player, pause a film or episode or close its player. Open the same title on your other device and choose **Resume from**. Each episode has its own position. The title does not need to be on your watchlist.

The player saves the position locally every five seconds and requests an immediate sync on pause, exit from playback or when the app goes into the background. Allow a polling cycle (about 15 seconds) or use **Settings → Device Portal → Sync now**. An open video keeps playing without jumping when another device syncs.

Positions start at 30 seconds. Passing 95% clears the resume point on paired devices. Offline changes retry on reconnect. The most recent timestamp wins, even after a rewind, so keep device clocks set automatically. The portal encrypts the 200 most recent positions or completion markers for each line. These include the provider ID, media type, episode number when applicable, playback time, duration and update time. Removing a line deletes its server copy. Manual subscriptions and external players do not sync progress.

## Watched movies and episodes

Playback past 95% marks a movie or an individual episode as watched. Use the movie details button or the circle next to an episode to change that status. Replaying a video remains possible. The series itself never gets a badge.

All lists on the same paired account share these marks, including manually configured subscriptions and downloads. Matching uses the normalized title without release year or common quality tags, plus season and episode numbers for shows. Remakes with identical titles share a mark. Translated titles can differ. Marks are separate from subscription-specific resume positions.

The portal stores encrypted records per account. Devices exchange changes during polling and retry offline edits. The latest timestamp wins, including manual removals. Unpaired history stays local and is not uploaded when pairing.

## Verify and remove sent subscriptions

In the account-level **Verificare linii** section, add an M3U URL or authorized portal + MAC, then press **Verifică acum** on that individual line. Verification never starts automatically and there is no batch-check action. Checks run directly on the PHP server and work without any paired or online device. The selected result appears in place without reloading the page. The catalogue does not poll in the background or retry failed checks automatically. A request exceeding 25 seconds ends with a visible error and permits another manual attempt. The source is encrypted at rest until **Șterge linia din platformă** removes it; pending deliveries for that source are cancelled too.

New subscriptions sent to devices are also saved in this account catalogue. Sources that were already acknowledged before this update were intentionally erased, so those URLs must be entered once to enable independent checking. Platform removal leaves already imported device subscriptions and downloaded videos accessible; use the device-history removal below to delete an imported subscription.

Functional means the playlist or portal responded with channel metadata. It does not test each video stream. Server-IP restrictions and temporary network failures can produce an inconclusive result. No line is removed automatically. The checker only uses saved owner-authorized sources, blocks private/reserved destinations, pins validated DNS addresses and revalidates redirects, with bounded response sizes and TLS certificate verification.

Choose **Șterge abonamentul** and confirm to remove a sent subscription from its device. Offline devices receive the request when they reconnect. The entry disappears from portal history immediately. A separate count reports outstanding automatic device removals. The device applies removal when connected, without an approval prompt or a manual Sync action. Its delivery command is retained until acknowledgement so offline removal is not lost. Downloaded videos remain saved. Receipt tracking prevents an interrupted or replayed add from restoring the removed subscription. Manually added local subscriptions are outside remote deletion's scope.

Older clients continue receiving new subscriptions and do not receive unsupported verification or deletion commands. Existing associations survive updates. The portal's database migration preserves accounts, passwords, device keys and deliveries and creates a private SQLite backup before updating the original schema.

## cPanel installation

Requirements: PHP 8.1 or later with native `sqlite3` and `openssl`, an HTTPS domain, and a private writable directory outside every document root. No Node.js, Docker, persistent server process or cron is required on the host. CLI and web PHP must both provide these extensions.

Build the installer on a development computer:

```text
composer install --working-dir=portal --no-dev --no-scripts --no-plugins --prefer-dist
npx tsc --project portal/tsconfig.json --noEmit
npx vite build --config portal/vite.config.ts
node scripts/package-portal.mjs
```

Upload `portal/dist-package` outside the web root, then in cPanel Terminal run its `install.php`:

```sh
php install.php --url=https://tpx.example.com --target=/home/ACCOUNT/tpx.example.com
```

The target must not contain files with the same names. Existing cPanel PHP directives in `.htaccess` are preserved. The installer generates an admin account and prints its initial password once in your terminal. Keep it private. SQLite, session files and the encryption key are placed in `$HOME/.tuxplayerx-portals/…`, not in the domain's public directory. Back up the entire private directory, including `config.php`, together. Losing the encryption key makes pending configurations unreadable.

For an update, use the same arguments with `--upgrade`. Never deploy a development configuration to a public site. `--development` is restricted to loopback addresses for automated tests.

## Authentication and storage

Browser login uses PHP password hashes, secure HttpOnly SameSite cookies, session rotation, CSRF/origin validation and server-side account ownership checks. Login and pairing attempts are rate limited. Changing the password invalidates other sessions. Users can create an account from the portal login page without administrator intervention. New accounts remain pending until the email link is confirmed. Password recovery uses a one-use 30-minute email link, requires a new password and invalidates existing sessions; it never signs the user in automatically. Account passwords require at least 15 characters. Existing installation credentials remain valid.

Each app receives its own random, revocable device key. The key stays out of the web UI, addresses and logs, and is stored with Windows DPAPI or private Linux/Android storage. Configurations in the delivery queue use AES-256-GCM encryption. After acknowledgement, cancellation or expiry (30 days), the portal removes their credential payloads. Its history keeps only names, type and status. Device removal deletes its queue and history.

Imports and delivery receipts commit in one local database transaction. If an acknowledgement is lost, the app recognizes the command on retry rather than adding the subscription again. A replay also does not recreate a subscription deleted locally afterward.

## Verification

`python -m unittest discover -s tests -p test_portal.py -v` runs real PHP HTTP checks with temporary accounts and loopback storage. The browser fixtures cover login, pairing, both subscription forms, pending status, cancellation, revocation and phone-sized layouts. Rust tests cover address validation, incoming subscription validation and idempotent imports.

## Self-service accounts and administration

The installation owner becomes the administrator during the non-destructive schema migration. Signing up or creating an account through the API always creates a regular user; client-supplied role, status and verification fields cannot grant privileges. The administrator opens **Administrează conturile** to add accounts, suspend them temporarily, block them, reactivate them or confirm permanent deletion. Sensitive actions require the current administrator password. The administrator account cannot delete or disable itself.

Suspension/blocking invalidates web sessions and prevents device delivery without changing local playback or offline files. Timed suspensions expire automatically; an unverified email remains unverified. Password recovery cannot bypass suspension or blocking. Account deletion cascades to its portal device associations, queued commands, saved lines and email tokens. Administrator listings never expose playlist credentials or password hashes.

SMTP credentials belong only in `mail.json` inside the existing private data directory, outside every public root. Example (replace the empty password privately, never in Git):

```json
{
  "host": "mail.example.com",
  "port": 465,
  "security": "ssl",
  "username": "notifications@example.com",
  "password": "",
  "from": "notifications@example.com"
}
```

Port 465 uses implicit TLS (`ssl`); port 587 uses mandatory STARTTLS (`tls`). Certificate/hostname checks remain enabled. The packaged PHPMailer dependency is fixed in `portal/composer.lock`; production does not need Composer. SMTP settings and failures are not returned to public callers. If PHP `mail()` is available, `install.php --mail-from=notifications@example.com` can alternatively configure the native transport. Native mail must not be assumed available on shared hosting. No public registration is activated without a configured transport.

Verification links expire after 24 hours. **Retrimite confirmarea** issues a replacement; **Am uitat parola** requests password recovery. Tokens are random, hashed in SQLite, single-use, and delivered in URL fragments that the browser removes before submitting them. Login, signup, mail requests and token attempts are rate limited. Responses for recovery and duplicate signup do not disclose which accounts exist. Test mail is written only to a private fixture folder when development is explicitly restricted to loopback; public deployments never use that fallback.

## Edit and send a saved line

Choose **Editează** on a saved line to load its source into the owner-only form. **Salvează modificările** updates the encrypted catalogue entry and clears the old health result; it does not modify devices automatically. Source details are returned only to an authenticated owner with CSRF/Origin validation and no-store responses.

Choose **Trimite către dispozitiv**, select the associated device (name, platform and ID suffix are displayed), optionally mark it default, then **Trimite linia salvată**. The browser sends the saved-line ID rather than copying its credentials again. Identical repeated sends reuse the current delivery; an edited version queues removal of the earlier import followed by the new add. Replacement requires Windows/Linux 2.2.1 / Android 1.3.1 or later. Devices apply both actions automatically when connected. This affects imported subscriptions, not saved videos or manual local subscriptions.

Manual checks now show a sanitized reason: account credentials rejected/disabled/expired, HTTP refusal/rate limit/server error, DNS/connection failure, timeout, invalid playlist or an accessible catalogue. Dates from provider timestamps are shown as UTC dates, consistent with the desktop parser; a date typed into a line name is only a label. The HTTP reader honors Content-Length even when the provider keeps a connection open, and handles bounded gzip decompression. No raw provider error, source URL or credentials are displayed in diagnostic results.

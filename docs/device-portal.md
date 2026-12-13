# Device Portal

The optional HTTPS portal sends new subscriptions to paired TuxPlayerX devices on Windows, Linux and Android/Android TV. The player and downloaded videos continue to work without signing in or contacting the portal.

## Use

1. Install the portal on your own PHP host and sign in with the account created by the installer. Change its initial password using **Parolă**.
2. In TuxPlayerX open **Settings → Device Portal**, enter the HTTPS address and device name, then **Generate pairing code**.
3. In the web portal choose **Asociază dispozitiv** and enter the eight-character code. It expires after ten minutes and can be claimed only once.
4. Choose the paired device and enter a list URL or a portal URL and provider-authorized MAC address. The physical network MAC is not used as authentication or as the device identifier.
5. Keep TuxPlayerX open. It polls every 15 seconds; **Sync now** checks immediately. Delivery changes from pending to applied after the device confirms saving the subscription. Existing local subscriptions are preserved.

You can cancel pending deliveries or revoke a device in the portal. Revocation prevents further delivery and does not erase the device's existing subscriptions or files. **Disconnect** in the app removes its local association. If the server was offline during disconnect, revoke the old association from the web portal too.

## cPanel installation

Requirements: PHP 8.1 or later with native `sqlite3` and `openssl`, an HTTPS domain, and a private writable directory outside every document root. No Node.js, Docker, persistent server process or cron is required on the host. CLI and web PHP must both provide these extensions.

Build the installer on a development computer:

```text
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

Browser login uses PHP password hashes, secure HttpOnly SameSite cookies, session rotation, CSRF/origin validation and server-side account ownership checks. Login and pairing attempts are rate limited. Changing the password invalidates other sessions. New accounts are provisioned by the server owner; public self-registration is not enabled.

Each app receives its own random, revocable device key. The key stays out of the web UI, addresses and logs, and is stored with Windows DPAPI or private Linux/Android storage. Configurations in the delivery queue use AES-256-GCM encryption. After acknowledgement, cancellation or expiry (30 days), the portal removes their credential payloads. Its history keeps only names, type and status. Device removal deletes its queue and history.

Imports and delivery receipts commit in one local database transaction. If an acknowledgement is lost, the app recognizes the command on retry rather than adding the subscription again. A replay also does not recreate a subscription deleted locally afterward.

## Verification

`python -m unittest discover -s tests -p test_portal.py -v` runs real PHP HTTP checks with temporary accounts and loopback storage. The browser fixtures cover login, pairing, both subscription forms, pending status, cancellation, revocation and phone-sized layouts. Rust tests cover address validation, incoming subscription validation and idempotent imports.

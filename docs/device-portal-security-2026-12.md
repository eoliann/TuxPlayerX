# Device Portal security verification — 13 December 2026

Scope: portal HTTP authorization, browser session handling and the TuxPlayerX remote subscription protocol. This is a targeted application review, not a penetration test of the cPanel installation, operating system or third-party media decoders.

No authentication bypass was identified in the tested scenarios. This finding applies to the checks below and is not a guarantee that every possible vulnerability has been excluded.

## Authorization boundary

- Sending, checking, deleting and revoking require a signed-in PHP session, a session-bound CSRF token, the expected Origin and ownership of the selected device. Tests use direct HTTP requests rather than relying on hidden UI buttons.
- Anonymous session bootstrap supplies a CSRF nonce without granting an account. Combining that nonce with forged owner fields, device headers or user-id headers still cannot authorize portal actions.
- Public device registration creates only an unpaired device. Pairing requires an authenticated web account and a single-use expiring code. New codes use a keyed digest; codes issued during rollout keep only their original ten-minute validity.
- Device endpoints require the individual random device key and only access deliveries assigned to that device. A known device id, MAC address or another device's key does not grant browser authorization or access to other deliveries.
- Password changes invalidate other web sessions. Expired authentication clears privileged browser UI. Player access and offline playback remain independent as explicitly requested.

## Link and command handling

Only typed add, check and delete operations are accepted. There is no remote shell/execute action. Additions must be HTTP/HTTPS network subscription sources. Local paths, UNC shares, `file:`, `javascript:`, `data:` and unsupported protocols are rejected.

Platform checks are account-level operations against an encrypted saved source and do not require a device. Supplying another URL in a check request has no effect. Private, loopback, link-local, CGNAT, mapped/transition and multicast destinations are blocked; every resolved address is checked, the validated address is pinned at socket creation, and redirect destinations are revalidated. TLS verifies the provider certificate and hostname. Cross-origin redirects drop custom authorization/cookie headers. Responses, redirect counts and network work are bounded. Checks fetch playlist/account metadata without opening video streams or executing content; only a bounded status/date/channel count is returned. Raw provider responses and errors are withheld. Remote removal targets only a previously recorded import scoped to its portal/device.

The public PHP handlers do not execute shell commands. Existing external-player launches use validated URLs as separate process arguments; cloud subscription data cannot change the external-player command setting.

## Checks and hardening

The PHP integration suite covers anonymous requests with valid anonymous CSRF tokens, cross-session CSRF tokens, wrong origins, SQL injection in login, account isolation, device-key isolation, expired/replayed pairing codes, unpaired-device restrictions, password-session revocation, invalid URL schemes, check-result redaction, safe migrations and deletion/acknowledgement races.

Browser checks cover authentication, session expiry, pairing, checking, filtering, confirmed deletion and history removal on desktop and phone layouts. Rust checks cover the remote action allowlist, source schemes, receipt-based deletion, duplicate/replayed commands and metadata-only checks.

Twenty production anonymous authorization probes cover the independent-check routes too. An isolated live HTTPS fixture additionally proves that the server reads playlist metadata and persists its result without any paired device. No real account password, device or provider address is used by these probes. The live portal already redirected HTTP to HTTPS; HSTS is additionally configured for the portal host. Secure HttpOnly SameSite cookies, no-store session responses, CSP and frame denial are checked during deployment.

The design was reviewed against [OWASP authorization guidance](https://cheatsheetseries.owasp.org/cheatsheets/Authorization_Cheat_Sheet.html), [CSRF prevention](https://cheatsheetseries.owasp.org/cheatsheets/Cross-Site_Request_Forgery_Prevention_Cheat_Sheet.html) and [TLS guidance](https://cheatsheetseries.owasp.org/cheatsheets/Transport_Layer_Security_Cheat_Sheet.html).

Independent checks retain source credentials encrypted at rest until explicit platform removal; delivery acknowledgements still erase the separate queue payload. Previously erased historical sources cannot be recovered and must be entered again. Review also covered [OWASP SSRF prevention](https://cheatsheetseries.owasp.org/cheatsheets/Server_Side_Request_Forgery_Prevention_Cheat_Sheet.html) and PHP TLS peer-name verification.

## Account lifecycle extension

Self-registration is email-verified and rate-limited; regular accounts cannot select their role or activation state. The original owner alone is migrated to admin. Session status/version and role are checked from SQLite on every privileged request; device polls also enforce owner status. Suspensions and blocks revoke existing sessions, timed expiry does not activate unverified accounts, recovery cannot unblock users, and deletion cascades through owner data. Admin mutations require both existing CSRF/Origin controls and current-password verification; the admin account is protected from self-deactivation/deletion.

Verification and recovery use hashed, expiring, single-use random tokens. Reset changes the hash and session version without signing in automatically. Tokens are delivered in fragments and removed from the address bar; logs and JSON responses omit raw tokens. SMTP uses the pinned PHPMailer package, TLS with certificate/hostname validation and a private credentials file outside the public root. Native PHP mail was found disabled on this specific hosting account, so SMTP configuration is required. No credentials enter source control or portal archives.

The expanded checks cover registration, token replay/expiry, recovery-session invalidation, forged admin roles, account isolation, administrator reauthentication, suspension/blocked-device delivery and deletion cascades. Desktop/mobile browser fixtures exercise the user and admin flows. Review references: OWASP Authentication and Forgot Password cheat sheets.

Saved-line editing requires an authenticated owner, CSRF and Origin checks; the explicit editor is the only new response returning its decrypted source. Device sends resolve both line and device ownership and use a server-side delivery fingerprint to avoid duplicate imports. Resending an edited line queues scoped receipt-based removal before the replacement add. Health explanations use a fixed reason-code allowlist and never expose provider bodies/errors or credentials. A local TCP regression verifies that Content-Length completes without waiting for EOF; bounded gzip and account isolation are tested.

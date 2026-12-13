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

Verification and removal target a previously recorded import, using a command identifier scoped to the portal and device. A check cannot supply a different URL. Network checks fetch playlist/account metadata without opening the video streams or executing downloaded content. Their result contains only a bounded status, date and channel count; provider responses and credential-bearing errors are not sent back to the portal.

The public PHP handlers do not execute shell commands. Existing external-player launches use validated URLs as separate process arguments; cloud subscription data cannot change the external-player command setting.

## Checks and hardening

The PHP integration suite covers anonymous requests with valid anonymous CSRF tokens, cross-session CSRF tokens, wrong origins, SQL injection in login, account isolation, device-key isolation, expired/replayed pairing codes, unpaired-device restrictions, password-session revocation, invalid URL schemes, check-result redaction, safe migrations and deletion/acknowledgement races.

Browser checks cover authentication, session expiry, pairing, checking, filtering, confirmed deletion and history removal on desktop and phone layouts. Rust checks cover the remote action allowlist, source schemes, receipt-based deletion, duplicate/replayed commands and metadata-only checks.

Production anonymous probes use no account password, no real device id and no real provider address. The live portal already redirected HTTP to HTTPS; HSTS is additionally configured for the portal host. Secure HttpOnly SameSite cookies, no-store session responses, CSP and frame denial are checked during deployment.

The design was reviewed against [OWASP authorization guidance](https://cheatsheetseries.owasp.org/cheatsheets/Authorization_Cheat_Sheet.html), [CSRF prevention](https://cheatsheetseries.owasp.org/cheatsheets/Cross-Site_Request_Forgery_Prevention_Cheat_Sheet.html) and [TLS guidance](https://cheatsheetseries.owasp.org/cheatsheets/Transport_Layer_Security_Cheat_Sheet.html).

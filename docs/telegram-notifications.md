# Telegram release notifications

Destinations remain in the repository's existing `TG_CHATS`, `TG_CHATS_WINDOWS`, `TG_CHATS_LINUX` and `TG_CHATS_ANDROID` secrets. Each entry is `chat_id` or `chat_id:topic_id`; separate multiple entries with commas. The bot token stays in `TG_BOT_TOKEN`.

The General forum topic has ID 1. Configure either `chat_id` or `chat_id:1`; delivery omits `message_thread_id` for this route. Other numbered topics keep their explicit ID. A missing named topic is reported against its secret list and entry number; the workflow does not silently send that message to General.

Use **Actions → Notify Telegram on Release → Run workflow** on `main` with **dry_run=true** for read-only diagnostics. This calls only `getMe` and `getChat`, labels the configured routes and does not print private chat names/IDs. A reachable chat does not prove that a particular numbered topic still exists or that the bot can post there.

If Telegram reports `message thread not found`, correct the topic in the indicated secret. Obtain the actual topic ID from a link to a message in that forum topic; a message ID is not always the topic ID. Never paste the bot token into issue comments or logs.

Only when an announcement should actually be sent, run with **dry_run=false** and select the intended **destination_list**. Choosing a single list avoids resending announcements to the other lists. Re-running an old failed release job uses that job's original workflow revision; use a new manual run on `main` for the corrected implementation.

Tests: `python -m unittest discover -s tests -p test_telegram_release.py`. All delivery requests are mocked in these tests.

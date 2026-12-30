import contextlib
import io
import os
from pathlib import Path
import sys
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import telegram_release as telegram


class TelegramReleaseTests(unittest.TestCase):
    def test_general_topic_is_omitted_but_named_topic_is_preserved(self):
        targets = telegram.destinations({"TG_CHATS_WINDOWS": "-100111:1,-100222:42"}, "v2.1.1")
        calls = []
        with contextlib.redirect_stdout(io.StringIO()):
            result = telegram.deliver("test-token", targets, {"TG_CHATS_WINDOWS": "Announcement"}, lambda token, method, fields: calls.append((method, fields)) or {"ok": True})
        self.assertEqual(result, 0)
        self.assertNotIn("message_thread_id", calls[0][1])
        self.assertEqual(calls[1][1]["message_thread_id"], 42)
        self.assertEqual(calls[0][1]["chat_id"], "-100111")

    def test_missing_topic_is_labelled_and_never_redirected_to_general(self):
        targets = telegram.destinations({"TG_CHATS_WINDOWS": "-100111", "TG_CHATS_LINUX": "-100222:42", "TG_CHATS": "-100333"}, "v2.1.1")
        calls = []
        def fake(token, method, fields):
            calls.append(fields)
            return {"ok": False, "description": "Bad Request: message thread not found"} if fields["chat_id"] == "-100222" else {"ok": True}
        output = io.StringIO()
        with contextlib.redirect_stdout(output):
            result = telegram.deliver("test-token", targets, {key: key for key in telegram.LISTS}, fake)
        self.assertEqual(result, 1)
        self.assertEqual(len(calls), 3)  # No fallback send and no aborted delivery to the remaining chat.
        self.assertIn("TG_CHATS_LINUX entry #1", output.getvalue())
        self.assertIn("2 successful, 1 failed", output.getvalue())
        self.assertNotIn("-100222", output.getvalue())

    def test_dry_run_only_reads_and_does_not_claim_to_verify_topic_existence(self):
        targets = telegram.destinations({"TG_CHATS_LINUX": "-100222:42"}, "v2.1.1", dry_run=True)
        methods = []
        def fake(token, method, fields):
            methods.append(method)
            return {"ok": True, "result": {"username": "test_bot"}} if method == "getMe" else {"ok": True, "result": {"type": "supergroup", "is_forum": True, "title": "Private name", "id": -100222}}
        output = io.StringIO()
        with contextlib.redirect_stdout(output):
            self.assertEqual(telegram.diagnose("test-token", targets, fake), 0)
        self.assertEqual(methods, ["getMe", "getChat"])
        self.assertIn("Topic existence is not verified", output.getvalue())
        self.assertNotIn("Private name", output.getvalue())
        self.assertNotIn("-100222", output.getvalue())

    def test_numbered_topic_on_nonforum_chat_is_a_configuration_error(self):
        targets = telegram.destinations({"TG_CHATS": "-100222:42"}, "v2.1.1", dry_run=True)
        def fake(token, method, fields):
            return {"ok": True, "result": {"username": "test_bot", "type": "supergroup", "is_forum": False}}
        with contextlib.redirect_stdout(io.StringIO()):
            self.assertEqual(telegram.diagnose("test-token", targets, fake), 1)

    def test_selected_list_does_not_resend_to_other_lists(self):
        env = {"TG_CHATS": "-100111", "TG_CHATS_WINDOWS": "-100222", "TG_CHATS_LINUX": "-100333:42", "TG_CHATS_ANDROID": "-100444"}
        targets = telegram.destinations(env, "v2.1.1", "TG_CHATS_LINUX")
        self.assertEqual([(t.list_name, t.chat_id) for t in targets], [("TG_CHATS_LINUX", "-100333")])
        android = telegram.destinations(env, "android-v1.1.5")
        self.assertEqual({t.list_name for t in android}, {"TG_CHATS_ANDROID", "TG_CHATS"})
        with self.assertRaises(ValueError):
            telegram.destinations(env, "v2.1.1", "TG_CHATS_ANDROID")

    def test_group_topics_get_one_message_per_matching_release(self):
        env = {"TG_GROUP_DESKTOP": "-100555:2", "TG_GROUP_ANDROID": "-100555:4"}
        assets = [{"name": name, "url": f"https://example.test/{name}"} for name in ("TuxPlayerXSetup.exe", "TuxPlayerX_amd64.deb", "TuxPlayerX_x86_64.rpm", "TuxPlayerX-android.apk")]
        for tag, topic, included, excluded in (("v2.2.9", 2, (".exe", ".deb", ".rpm"), (".apk",)), ("android-v1.4.0", 4, (".apk",), (".exe", ".deb", ".rpm"))):
            calls = []
            texts = telegram.messages({"name": tag, "url": "https://example.test/release", "assets": assets}, tag)
            with contextlib.redirect_stdout(io.StringIO()):
                self.assertEqual(telegram.deliver("test-token", telegram.destinations(env, tag), texts, lambda token, method, fields: calls.append(fields) or {"ok": True}), 0)
            self.assertEqual([call["message_thread_id"] for call in calls], [topic])
            for part in included:
                self.assertIn(part, calls[0]["text"])
            for part in excluded:
                self.assertNotIn(part, calls[0]["text"])
            for part in ("New TuxPlayerX version", "Versiune nouă TuxPlayerX", "Free and open source", "Gratuit și open source"):
                self.assertIn(part, calls[0]["text"])

    def test_bad_configuration_does_not_echo_secret_values(self):
        for value in ["-100222:0", "-100222:42:43", "bad-private-value"]:
            with self.assertRaises(ValueError) as error:
                telegram.destinations({"TG_CHATS_LINUX": value}, "v2.1.1")
            self.assertNotIn(value, str(error.exception))
            self.assertIn("TG_CHATS_LINUX entry #1", str(error.exception))

    def test_release_title_and_links_are_escaped_for_telegram_html(self):
        texts = telegram.messages({"name": "v2.1.1 <test>&", "url": "https://example.test/?a=1&b=2", "assets": [{"name": "TuxPlayerXSetup.exe", "url": "https://example.test/app.exe?a=1&b=2"}]}, "v2.1.1")
        self.assertIn("&lt;test&gt;&amp;", texts["TG_CHATS_WINDOWS"])
        self.assertIn("a=1&amp;b=2", texts["TG_CHATS_WINDOWS"])
        self.assertNotIn("Windows (.exe)", texts["TG_CHATS_LINUX"])

    def test_main_dry_run_never_loads_a_release_or_delivers(self):
        with patch.dict(os.environ, {"TG_BOT_TOKEN": "test-token", "TG_CHATS": "-100111", "RELEASE_TAG": "v2.1.1", "TG_DESTINATION_LIST": "all"}, clear=True), patch.object(telegram, "diagnose", return_value=0) as diagnose, patch.object(telegram, "deliver") as deliver, patch.object(telegram.subprocess, "run") as load:
            self.assertEqual(telegram.main(["--dry-run"]), 0)
            diagnose.assert_called_once()
            deliver.assert_not_called()
            load.assert_not_called()


if __name__ == "__main__":
    unittest.main()

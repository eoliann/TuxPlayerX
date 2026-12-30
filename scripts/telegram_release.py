"""Telegram release delivery with labelled destinations and a read-only diagnostic mode."""
import argparse
import html
import json
import os
import re
import subprocess
import sys
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import dataclass

LISTS = ("TG_CHATS", "TG_CHATS_WINDOWS", "TG_CHATS_LINUX", "TG_CHATS_ANDROID", "TG_GROUP_DESKTOP", "TG_GROUP_ANDROID")


@dataclass(frozen=True)
class Destination:
    list_name: str
    index: int
    chat_id: str
    topic: int | None
    general: bool = False

    @property
    def label(self):
        return f"{self.list_name} entry #{self.index}"


def destinations(env, tag, selected="all", dry_run=False):
    if selected not in (*LISTS, "all"):
        raise ValueError("Unknown Telegram destination list.")
    relevant = ("TG_CHATS_ANDROID", "TG_CHATS", "TG_GROUP_ANDROID") if tag.startswith("android-") else ("TG_CHATS_WINDOWS", "TG_CHATS_LINUX", "TG_CHATS", "TG_GROUP_DESKTOP")
    keys = LISTS if dry_run else relevant
    if selected != "all":
        if not dry_run and selected not in relevant:
            raise ValueError("The selected destination list does not match this release platform.")
        keys = (selected,)
    result = []
    for key in keys:
        for index, raw in enumerate(env.get(key, "").split(","), 1):
            raw = raw.strip()
            if not raw:
                continue
            match = re.fullmatch(r"(-?[1-9]\d*|@[A-Za-z0-9_]{5,})(?::([1-9]\d*))?", raw)
            if not match:
                raise ValueError(f"{key} entry #{index}: expected chat_id or chat_id:positive_topic_id.")
            topic = int(match[2]) if match[2] else None
            # Telegram's non-deletable General topic is id=1 and uses topic-less sends.
            result.append(Destination(key, index, match[1], None if topic == 1 else topic, topic == 1))
    return result


def bot_api(token, method, fields):
    request = urllib.request.Request(
        f"https://api.telegram.org/bot{token}/{method}",
        data=urllib.parse.urlencode(fields).encode(), method="POST",
    )
    try:
        try:
            response = urllib.request.urlopen(request, timeout=30)
        except urllib.error.HTTPError as error:
            response = error  # Telegram supplies useful JSON for HTTP 400/401 too.
        with response:
            body = response.read(64 * 1024 + 1)
        if len(body) > 64 * 1024:
            raise ValueError("Response too large")
        result = json.loads(body)
        if not isinstance(result, dict):
            raise ValueError("Response must be an object")
        return result
    except (OSError, ValueError):
        # Exception strings can include the request URL and bot token.
        return {"ok": False, "description": "Telegram request failed or returned invalid JSON."}


def failure(destination, response, token):
    description = str(response.get("description", "Telegram rejected the request.")).replace(token, "[redacted]")
    description = description.replace(destination.chat_id, "[redacted]")
    if "message thread not found" in description.lower():
        description = "Configured topic was not found. Correct this entry's topic ID; no fallback message was sent."
    return f"{destination.label}: {description[:300]}"


def annotation(level, text):
    text = text.replace("%", "%25").replace("\r", "%0D").replace("\n", "%0A")
    print(f"::{level}::{text}")


def diagnose(token, targets, api=bot_api):
    bot = api(token, "getMe", {})
    if not bot.get("ok"):
        annotation("error", "TG_BOT_TOKEN was rejected or Telegram is unavailable.")
        return 1
    username = bot.get("result", {}).get("username", "unknown")
    print(f"Bot: @{username}")
    if not targets:
        annotation("error", "No Telegram destinations are configured for this check.")
        return 1
    failed = False
    for destination in targets:
        response = api(token, "getChat", {"chat_id": destination.chat_id})
        if not response.get("ok"):
            annotation("error", failure(destination, response, token))
            failed = True
            continue
        chat = response.get("result", {})
        if destination.topic is not None:
            if chat.get("type") in ("group", "supergroup", "channel") and not chat.get("is_forum"):
                annotation("error", f"{destination.label}: a numbered topic is configured but this chat is not a forum.")
                failed = True
            else:
                print(f"{destination.label}: chat reachable; numbered topic configured. Topic existence is not verified by getChat.")
        else:
            route = "General (id=1, message_thread_id omitted)" if destination.general else "default chat route"
            print(f"{destination.label}: chat reachable; {route}.")
    print("Read-only check completed. No messages were sent; named-topic existence and posting permission are not proven by this check.")
    return int(failed)


def messages(release, tag):
    escape = lambda value: html.escape(str(value), quote=True)
    name = escape(release.get("name") or tag)
    url = escape(release["url"])
    assets = {asset["name"]: asset["url"] for asset in release.get("assets", [])}

    def link(filename, label):
        return f'\n⬇️ <a href="{escape(assets[filename])}">{label}</a>' if filename in assets else ""

    def message(title, description, links):
        return f'📢 <b>{title}</b>\n<b>{name}</b> (tag: <code>{escape(tag)}</code>)\n\n👉 {description}\nCod gratuit și open source, fără reclame sau spyware.\n\n👉 <a href="{url}">Mergi la pagina noii versiuni</a>{links}'

    def bilingual(title_en, title_ro, text_en, text_ro, links):
        return (
            f'📢 <b>{title_en}</b>\n📢 <b>{title_ro}</b>\n\n<b>{name}</b> (tag: <code>{escape(tag)}</code>)\n\n'
            f'🇬🇧 {text_en} Free and open source, no ads or spyware.\n\n'
            f'🇷🇴 {text_ro} Gratuit și open source, fără reclame sau spyware.\n\n'
            f'👉 <a href="{url}">Release page / Pagina versiunii</a>{links}'
        )

    if tag.startswith("android-"):
        group = bilingual(
            "New TuxPlayerX version for Android and Android TV!",
            "Versiune nouă TuxPlayerX pentru Android și Android TV!",
            "IPTV player for phones, tablets and Android TV: M3U playlists, MAC portal subscriptions, TV guide and catch-up.",
            "Player IPTV pentru telefoane, tablete și Android TV: liste M3U, abonamente MAC portal, ghid TV și catch-up.",
            link("TuxPlayerX-android.apk", "Android (.apk)"),
        )
        text = message("TuxPlayerX pentru Android are o nouă versiune!", "Player IPTV pentru telefoane, tablete și Android TV: liste M3U, abonamente MAC portal, ghid TV și catch-up.", link("TuxPlayerX-android.apk", "Descarcă APK-ul"))
        return {"TG_CHATS_ANDROID": text, "TG_CHATS": text, "TG_GROUP_ANDROID": group}
    windows = link("TuxPlayerXSetup.exe", "Windows (.exe)")
    linux = link("TuxPlayerX_amd64.deb", "Linux Debian/Ubuntu/Mint (.deb)") + link("TuxPlayerX_x86_64.rpm", "Linux Fedora/openSUSE (.rpm)")
    return {
        "TG_CHATS_WINDOWS": message("TuxPlayerX pentru Windows are o nouă versiune!", "Player IPTV pentru Windows: liste M3U, abonamente MAC portal, ghid TV, filme și seriale.", windows),
        "TG_CHATS_LINUX": message("TuxPlayerX pentru Linux are o nouă versiune!", "Player IPTV pentru Linux: liste M3U, abonamente MAC portal, ghid TV, filme și seriale.", linux),
        "TG_CHATS": message("TuxPlayerX are o nouă versiune pe GitHub!", "Player IPTV pentru Linux și Windows: liste M3U, abonamente MAC portal, ghid TV, filme și seriale.", windows + linux),
        "TG_GROUP_DESKTOP": bilingual(
            "New TuxPlayerX version for Windows and Linux!",
            "Versiune nouă TuxPlayerX pentru Windows și Linux!",
            "IPTV player for Windows and Linux: M3U playlists, MAC portal subscriptions, TV guide, movies and series.",
            "Player IPTV pentru Windows și Linux: liste M3U, abonamente MAC portal, ghid TV, filme și seriale.",
            windows + linux,
        ),
    }


def deliver(token, targets, text_by_list, api=bot_api):
    if not targets:
        annotation("error", "No Telegram destinations are configured for this release.")
        return 1
    sent = failed = 0
    for destination in targets:
        fields = {"chat_id": destination.chat_id, "text": text_by_list[destination.list_name], "parse_mode": "HTML", "disable_web_page_preview": "true"}
        if destination.topic is not None:
            fields["message_thread_id"] = destination.topic
        response = api(token, "sendMessage", fields)
        if response.get("ok"):
            print(f"{destination.label}: sent successfully.")
            sent += 1
        else:
            annotation("error", failure(destination, response, token))
            failed += 1
    print(f"Telegram delivery: {sent} successful, {failed} failed.")
    return int(failed > 0)


def main(argv=None):
    parser = argparse.ArgumentParser()
    parser.add_argument("--dry-run", action="store_true")
    args = parser.parse_args(argv)
    token = os.environ.get("TG_BOT_TOKEN", "").strip()
    tag = os.environ.get("RELEASE_TAG", "").strip()
    if not token:
        annotation("error", "TG_BOT_TOKEN is not set.")
        return 1
    try:
        targets = destinations(os.environ, tag, os.environ.get("TG_DESTINATION_LIST", "all"), args.dry_run)
        if args.dry_run:
            return diagnose(token, targets)
        if not re.fullmatch(r"(?:android-)?v\d+\.\d+\.\d+(?:[-+][\w.-]+)?", tag):
            raise ValueError("Invalid release tag.")
        release = json.loads(subprocess.run(["gh", "release", "view", tag, "-R", os.environ["GITHUB_REPOSITORY"], "--json", "name,url,assets"], check=True, capture_output=True, text=True).stdout)
        return deliver(token, targets, messages(release, tag))
    except (ValueError, KeyError) as error:
        annotation("error", str(error).replace(token, "[redacted]"))
        return 1
    except subprocess.CalledProcessError:
        annotation("error", "Could not read the GitHub release.")
        return 1


if __name__ == "__main__":
    sys.exit(main())

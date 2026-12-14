#!/usr/bin/env python3
"""Observed GitHub package counters. No inferred history, installs or unique-user claims."""
from __future__ import annotations

import argparse
import copy
import json
import math
import os
import re
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timezone
from html import escape
from pathlib import Path

PLATFORMS = ("windows", "linux", "android")
LABELS = {"windows": "Windows", "linux": "Linux", "android": "Android"}
COLORS = {"windows": "#218bff", "linux": "#2da44e", "android": "#d97706"}
OUTPUTS = ("downloads-state.json", "stats.json", "chart.svg", "chart-monthly.svg", "chart-yearly.svg",
           "badge-windows.json", "badge-linux.json", "badge-android.json", "badge-total.json", "downloads_chart.py")
LIMIT = 16 * 1024 * 1024
LEGACY_SHIM = '#!/usr/bin/env python3\nprint("Legacy updater retired; use the Downloads chart workflow on main.")\n'


class DataError(ValueError):
    pass


def timestamp(value: str) -> datetime:
    try:
        result = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except (ValueError, AttributeError) as error:
        raise DataError("Invalid observation timestamp") from error
    if result.tzinfo is None:
        raise DataError("Observation timestamps must include a timezone")
    return result.astimezone(timezone.utc)


def utc_now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")


def integer(value, label: str, minimum: int = 0) -> int:
    if type(value) is not int or value < minimum:
        raise DataError(f"Invalid {label}")
    return value


def platform(name: str) -> str:
    value = name.lower()
    if not value.startswith(("tuxplayerx", "tux-player-x")) or "portal" in value:
        return "auxiliary"
    if value.endswith((".exe", ".msi", ".msix", ".msixbundle")):
        return "windows"
    if value.endswith(".apk"):
        return "android"
    if value.endswith((".deb", ".rpm", ".appimage", ".pkg.tar.zst", ".pkg.tar.xz")):
        return "linux"
    return "auxiliary"


class SafeRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, request, fp, code, message, headers, new_url):
        target = urllib.parse.urlsplit(new_url)
        if target.scheme != "https" or target.netloc != "api.github.com":
            raise DataError("Refusing an API redirect outside GitHub")
        return super().redirect_request(request, fp, code, message, headers, new_url)


class GitHub:
    def __init__(self, repository: str, token: str = "", opener=None, sleep=time.sleep):
        if not re.fullmatch(r"[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+", repository):
            raise DataError("Invalid GitHub repository")
        self.repository, self.token = repository, token
        self.opener = opener or urllib.request.build_opener(SafeRedirect()).open
        self.sleep = sleep

    def get(self, path: str):
        url = f"https://api.github.com/repos/{self.repository}/{path}"
        headers = {"Accept": "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28",
                   "User-Agent": "TuxPlayerX-download-statistics"}
        if self.token:
            headers["Authorization"] = "Bearer " + self.token
        for attempt in range(4):
            try:
                with self.opener(urllib.request.Request(url, headers=headers), timeout=20) as response:
                    body = response.read(LIMIT + 1)
                if len(body) > LIMIT:
                    raise DataError("API response exceeds the size limit")
                try:
                    return json.loads(body)
                except (ValueError, UnicodeError) as error:
                    raise DataError("GitHub returned invalid JSON") from error
            except urllib.error.HTTPError as error:
                response_headers = error.headers or {}
                error.close()
                limited = error.code == 403 and (response_headers.get("X-RateLimit-Remaining") == "0" or response_headers.get("Retry-After"))
                if attempt == 3 or (error.code not in (408, 429, 500, 502, 503, 504) and not limited):
                    raise DataError(f"GitHub API request failed: HTTP {error.code}; previous statistics retained") from None
                try:
                    delay = max(2 ** attempt, int(response_headers.get("Retry-After", "0")))
                    if limited and response_headers.get("X-RateLimit-Remaining") == "0":
                        delay = max(delay, int(response_headers.get("X-RateLimit-Reset", "0")) - int(time.time()))
                except ValueError:
                    delay = 2 ** attempt
                if delay > 60:
                    raise DataError("GitHub rate-limit delay is too long; previous statistics retained") from None
                self.sleep(delay)
            except (urllib.error.URLError, TimeoutError, OSError):
                if attempt == 3:
                    raise DataError("GitHub API unavailable; previous statistics retained") from None
                self.sleep(2 ** attempt)

    def pages(self, path: str):
        seen = set()
        for page in range(1, 101):
            chunk = self.get(f"{path}?per_page=100&page={page}")
            if not isinstance(chunk, list):
                raise DataError("Expected a complete API list")
            for item in chunk:
                if not isinstance(item, dict):
                    raise DataError("Invalid API list entry")
                ident = integer(item.get("id"), "API object id", 1)
                if ident in seen:
                    raise DataError("Duplicate API object; pagination was not consistent")
                seen.add(ident)
                yield item
            if len(chunk) < 100:
                return
        raise DataError("API pagination limit exceeded")

    def collect(self) -> dict:
        assets, identifiers = [], set()
        for release in self.pages("releases"):
            if not isinstance(release.get("draft"), bool) or not isinstance(release.get("prerelease"), bool):
                raise DataError("Release visibility is missing")
            if release["draft"] or release["prerelease"]:
                continue
            tag = release.get("tag_name")
            if not isinstance(tag, str) or not tag:
                raise DataError("Release tag is missing")
            # Embedded release.assets may be truncated: independently paginate every asset list.
            for asset in self.pages(f"releases/{release['id']}/assets"):
                if asset.get("state") == "starter":
                    continue
                if asset.get("state") != "uploaded":
                    raise DataError("Unknown release asset state")
                ident, count = integer(asset.get("id"), "asset id", 1), integer(asset.get("download_count"), "download counter")
                name = asset.get("name")
                if not isinstance(name, str) or not name or len(name) > 1024:
                    raise DataError("Invalid asset name")
                if ident in identifiers:
                    raise DataError("Duplicate asset across releases")
                identifiers.add(ident)
                assets.append({"id": ident, "name": name, "count": count, "platform": platform(name),
                               "release_id": release["id"], "tag": tag})
        return {"schema_version": 1, "repository": self.repository, "observed_at": utc_now(), "assets": assets}


def totals(assets: dict, present_only=False) -> dict:
    result = dict.fromkeys(PLATFORMS, 0)
    for asset in assets.values():
        if asset["platform"] in result and (not present_only or asset["present"]):
            result[asset["platform"]] += asset["count"] if present_only else asset["max_count"]
    return result


def validate_snapshot(snapshot: dict) -> None:
    if not isinstance(snapshot, dict) or snapshot.get("schema_version") != 1 or not isinstance(snapshot.get("assets"), list):
        raise DataError("Invalid API snapshot")
    timestamp(snapshot.get("observed_at"))
    if not isinstance(snapshot.get("repository"), str) or not re.fullmatch(r"[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+", snapshot["repository"]):
        raise DataError("Invalid snapshot repository")
    seen = set()
    for asset in snapshot["assets"]:
        ident = integer(asset.get("id"), "asset id", 1)
        integer(asset.get("count"), "asset counter")
        integer(asset.get("release_id"), "release id", 1)
        if ident in seen or not isinstance(asset.get("name"), str) or platform(asset["name"]) != asset.get("platform"):
            raise DataError("Invalid or duplicated snapshot asset")
        seen.add(ident)


def validate_state(state: dict, repository: str) -> None:
    if not isinstance(state, dict) or state.get("schema_version") != 2 or state.get("repository") != repository:
        raise DataError("Invalid statistics state; refusing to discard history")
    timestamp(state.get("started_at")); timestamp(state.get("last_snapshot_at"))
    if not isinstance(state.get("assets"), dict) or not isinstance(state.get("daily"), list) or not state["daily"]:
        raise DataError("Statistics history is missing")
    for ident, asset in state["assets"].items():
        if str(integer(asset.get("id"), "stored asset id", 1)) != ident or asset.get("platform") not in (*PLATFORMS, "auxiliary"):
            raise DataError("Invalid stored asset")
        integer(asset.get("max_count"), "stored maximum"); integer(asset.get("count"), "stored counter")
        if type(asset.get("present")) is not bool or asset["count"] > asset["max_count"]:
            raise DataError("Stored asset counters are inconsistent")
        if timestamp(asset.get("first_seen_at")) > timestamp(asset.get("last_seen_at")) or timestamp(asset["last_seen_at"]) > timestamp(state["last_snapshot_at"]):
            raise DataError("Stored asset timestamps are inconsistent")
    baseline = state.get("baseline", {})
    running = {key: integer(baseline.get(key), "baseline counter") for key in PLATFORMS}
    previous_date = ""
    for day in state["daily"]:
        try:
            datetime.strptime(day["date"], "%Y-%m-%d")
        except (ValueError, KeyError, TypeError) as error:
            raise DataError("Invalid history date") from error
        if day["date"] <= previous_date:
            raise DataError("History dates are duplicated or unordered")
        previous_date = day["date"]
        for key in ("totals", "increases"):
            for category in PLATFORMS:
                integer(day.get(key, {}).get(category), "history counter")
        running = {key: running[key] + day["increases"][key] for key in PLATFORMS}
        if running != day["totals"]:
            raise DataError("History totals do not reconcile with observed increases")
    if running != totals(state["assets"]) or state["daily"][-1]["date"] != timestamp(state["last_snapshot_at"]).date().isoformat():
        raise DataError("History and asset ledger do not reconcile")


def apply_snapshot(previous: dict | None, snapshot: dict) -> dict:
    validate_snapshot(snapshot)
    observed = snapshot["observed_at"]
    if previous is not None:
        validate_state(previous, snapshot["repository"])
        if timestamp(observed) < timestamp(previous["last_snapshot_at"]):
            raise DataError("Stale snapshot; fetch fresh counters before retrying")
    state = copy.deepcopy(previous) if previous is not None else {
        "schema_version": 2, "repository": snapshot["repository"], "started_at": observed,
        "last_snapshot_at": observed, "assets": {}, "daily": [], "baseline": {}}
    before = totals(state["assets"])
    for asset in state["assets"].values():
        asset["present"] = False
    regressions = []
    for asset in snapshot["assets"]:
        key = str(asset["id"]); old = state["assets"].get(key)
        if old is not None and (old["platform"] != asset["platform"] or old["release_id"] != asset["release_id"]):
            raise DataError("Asset identity/category changed; manual review required")
        if old is not None and asset["count"] < old["max_count"]:
            regressions.append(asset["id"])
        state["assets"][key] = {**asset, "max_count": max(asset["count"], old["max_count"] if old else 0),
                                "first_seen_at": old["first_seen_at"] if old else observed,
                                "last_seen_at": observed, "present": True}
    current = totals(state["assets"])
    if previous is None:
        state["baseline"] = current.copy()
    increase = {key: current[key] - before[key] if previous is not None else 0 for key in PLATFORMS}
    day = timestamp(observed).date().isoformat()
    if state["daily"] and state["daily"][-1]["date"] == day:
        record = state["daily"][-1]
        record["increases"] = {key: record["increases"][key] + increase[key] for key in PLATFORMS}
        record["totals"] = current.copy(); record["observed_at"] = observed
    else:
        state["daily"].append({"date": day, "totals": current.copy(), "increases": increase, "observed_at": observed})
    state["last_snapshot_at"] = observed
    state["counter_regressions"] = regressions
    validate_state(state, snapshot["repository"])
    return state


def summary(state: dict) -> dict:
    observed, active = totals(state["assets"]), totals(state["assets"], present_only=True)
    return {"schema_version": 2, "repository": state["repository"], "updated_at": state["last_snapshot_at"],
            "tracking_started_at": state["started_at"], "observed_package_downloads": {**observed, "total": sum(observed.values())},
            "currently_available_asset_counters": {**active, "total": sum(active.values())},
            "baseline_not_attributed_to_periods": state["baseline"],
            "increases_since_baseline": {key: observed[key] - state["baseline"][key] for key in PLATFORMS},
            "retired_package_assets": sum(not value["present"] and value["platform"] in PLATFORMS for value in state["assets"].values()),
            "counter_regressions": state["counter_regressions"],
            "definition": "Observed GitHub file-download counters for Windows/Linux/Android packages; not unique users or installs. Retired asset observations are retained. Historical downloads lost before collection cannot be reconstructed. Periods show observed increases after the initial baseline, in UTC."}


def svg(state: dict, period: str = "daily") -> str:
    width, height, left, right, top, bottom = 760, 290, 56, 20, 62, 52
    if period == "daily":
        rows = [(day["date"], sum(day["totals"].values())) for day in state["daily"]]
        historical = state.get("chart_history", [])
        cutoff = rows[0][0]
        older = [(item["d"], item["n"]) for item in historical if item["d"] < cutoff]
        rows = older + rows
        estimated_until = max((item["d"] for item in historical if item.get("e") and item["d"] < cutoff), default=None)
        title = f"Download progress · {sum(totals(state['assets']).values()):,} total"
        subtitle = f"Cumulative, daily · since {rows[0][0]}"
        if estimated_until:
            subtitle += f" · dashed = estimated until {estimated_until}"
    else:
        groups = {}
        historical = state.get("chart_history", [])
        if historical:
            cutoff = state["daily"][0]["date"]
            cumulative = [(item["d"], item["n"]) for item in historical if item["d"] < cutoff]
            cumulative += [(day["date"], sum(day["totals"].values())) for day in state["daily"]]
            previous = 0
            for date, value in cumulative:
                key = date[:7 if period == "monthly" else 4]
                groups[key] = groups.get(key, 0) + value - previous
                previous = value
            estimated_until = max((item["d"] for item in historical if item.get("e") and item["d"] < cutoff), default=None)
            subtitle = f"New downloads per {'month' if period == 'monthly' else 'year'} · since {cumulative[0][0]}"
            if estimated_until:
                subtitle += f" · estimated until {estimated_until}"
        else:
            for day in state["daily"]:
                key = day["date"][:7 if period == "monthly" else 4]
                groups[key] = groups.get(key, 0) + sum(day["increases"].values())
            subtitle = "New package downloads · UTC · initial historical counters excluded"
        rows = list(groups.items())
        title = f"{period.title()} downloads · {sum(v for _, v in rows):,} total"
    maximum = max((value for _, value in rows), default=0)
    power = 10 ** math.floor(math.log10(max(maximum, 1)))
    ymax = next(value * power for value in (1, 2, 2.5, 5, 10) if maximum <= value * power)
    y = lambda value: top + (1 - value / ymax) * (height - top - bottom)
    output = [f'<svg xmlns="http://www.w3.org/2000/svg" width="{width}" height="{height}" viewBox="0 0 {width} {height}" role="img" aria-labelledby="title desc"><title id="title">{escape(title)}</title><desc id="desc">{escape(summary(state)["definition"])}</desc>',
              '<style>text{font:12px -apple-system,Segoe UI,Helvetica,Arial,sans-serif;fill:#57606a}.title{font-weight:600;font-size:15px;fill:#1f2328}.grid{stroke:#d0d7de;stroke-width:1}.line{stroke:#0969da;stroke-width:2.5;stroke-linejoin:round;fill:none}.estimated{stroke-dasharray:5 4;opacity:.55}.area{fill:#0969da;opacity:.12}.blue{fill:#0969da}.bg{fill:#fff;stroke:#d0d7de}@media(prefers-color-scheme:dark){text{fill:#9198a1}.title{fill:#f0f6fc}.grid{stroke:#3d444d}.line{stroke:#4493f8}.area,.blue{fill:#4493f8}.bg{fill:#0d1117;stroke:#3d444d}}</style>',
              f'<rect class="bg" x=".5" y=".5" width="{width-1}" height="{height-1}" rx="8"/><text class="title" x="{left}" y="26">{escape(title)}</text><text x="{left}" y="45">{escape(subtitle)}</text>']
    for index in range(5):
        value = ymax * index / 4
        output.append(f'<line class="grid" x1="{left}" x2="{width-right}" y1="{y(value):.1f}" y2="{y(value):.1f}"/><text x="{left-8}" y="{y(value)+4:.1f}" text-anchor="end">{value:,.0f}</text>')
    slot = (width-left-right) / max(len(rows), 1)
    dates = [datetime.strptime(label, "%Y-%m-%d").date() for label, _ in rows] if period == "daily" else []
    span = max((dates[-1]-dates[0]).days, 1) if dates else 1
    def x(index):
        if period != "daily": return left + slot*(index+.5)
        if len(rows) == 1: return (left+width-right)/2
        return left + (dates[index]-dates[0]).days/span*(width-left-right)
    if period == "daily":
        coords = " ".join(f"{x(i):.1f},{y(v):.1f}" for i, (_, v) in enumerate(rows))
        if len(rows) > 1:
            output.append(f'<polygon class="area" points="{x(0):.1f},{height-bottom} {coords} {x(len(rows)-1):.1f},{height-bottom}"/>')
            estimated = [i for i, (date, _) in enumerate(rows) if estimated_until and date <= estimated_until]
            last_estimated = estimated[-1] if estimated else 0
            if estimated:
                segment = " ".join(f"{x(i):.1f},{y(rows[i][1]):.1f}" for i in estimated)
                output.append(f'<polyline class="line estimated" points="{segment}"/>')
            segment = " ".join(f"{x(i):.1f},{y(rows[i][1]):.1f}" for i in range(last_estimated, len(rows)))
            output.append(f'<polyline class="line" points="{segment}"/>')
        output.append(f'<circle class="blue" cx="{x(len(rows)-1):.1f}" cy="{y(rows[-1][1]):.1f}" r="3.5"/>')
    else:
        bar = min(slot*.7, 60)
        for i, (_, value) in enumerate(rows):
            output.append(f'<rect class="blue" x="{x(i)-bar/2:.1f}" y="{y(value):.1f}" width="{bar:.1f}" height="{height-bottom-y(value):.1f}" rx="2"><title>{value:,}</title></rect>')
            if slot >= 26:
                output.append(f'<text x="{x(i):.1f}" y="{y(value)-5:.1f}" text-anchor="middle">{value:,}</text>')
    step = max(1, math.ceil(len(rows)/6))
    for i, (label, _) in enumerate(rows):
        if i % step == 0 or i == len(rows)-1:
            anchor = ("start" if i == 0 else "end" if i == len(rows)-1 else "middle") if period == "daily" else "middle"
            output.append(f'<text x="{x(i):.1f}" y="{height-bottom+22}" text-anchor="{anchor}">{escape(label)}</text>')
    output.append("</svg>")
    return "".join(output)


def read_json(path: Path):
    raw = path.read_bytes()
    if len(raw) > LIMIT:
        raise DataError("Stored statistics exceed the size limit")
    try:
        return json.loads(raw)
    except (ValueError, UnicodeError) as error:
        raise DataError("Stored JSON is invalid; previous files retained") from error


def json_bytes(value) -> bytes:
    return (json.dumps(value, ensure_ascii=False, indent=2, sort_keys=True) + "\n").encode("utf-8")


def write_outputs(directory: Path, state: dict) -> None:
    info = summary(state)
    chart_state = state
    history_path = directory / "legacy-history.json"
    if not history_path.exists():
        history_path = directory / "history.json"
    if history_path.exists():
        history = read_json(history_path)
        if not isinstance(history, list):
            raise DataError("Invalid legacy chart history")
        for item in history:
            datetime.strptime(item["d"], "%Y-%m-%d")
            integer(item["n"], "legacy chart counter")
        chart_state = {**state, "chart_history": sorted(history, key=lambda item: item["d"])}
    files = {"downloads-state.json": json_bytes(state), "stats.json": json_bytes(info),
             "chart.svg": svg(chart_state).encode(), "chart-monthly.svg": svg(chart_state, "monthly").encode(),
             "chart-yearly.svg": svg(chart_state, "yearly").encode(), "downloads_chart.py": LEGACY_SHIM.encode()}
    for category in (*PLATFORMS, "total"):
        files[f"badge-{category}.json"] = json_bytes({"schemaVersion": 1, "label": f"{LABELS.get(category, 'App packages')} downloads",
                                                     "message": str(info["observed_package_downloads"][category]), "color": "blue", "cacheSeconds": 300})
    legacy = directory / "history.json"
    if legacy.exists() and not (directory / "legacy-history.json").exists():
        if legacy.stat().st_size > LIMIT:
            raise DataError("Legacy history exceeds the archive size limit")
        files["legacy-history.json"] = legacy.read_bytes()
    # Render/validate everything before replacing any output. Git publishes the complete set atomically.
    for name, content in files.items():
        handle, temporary = tempfile.mkstemp(prefix=".statistics-", dir=directory)
        try:
            with os.fdopen(handle, "wb") as stream:
                stream.write(content); stream.flush(); os.fsync(stream.fileno())
            os.replace(temporary, directory / name)
        finally:
            if os.path.exists(temporary):
                os.unlink(temporary)


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repository", default=os.environ.get("GITHUB_REPOSITORY"), required=not bool(os.environ.get("GITHUB_REPOSITORY")))
    parser.add_argument("--data-dir", type=Path, required=True)
    parser.add_argument("--snapshot", type=Path, help="Use a complete local API fixture instead of making requests")
    args = parser.parse_args(argv)
    try:
        snapshot = read_json(args.snapshot) if args.snapshot else GitHub(args.repository, os.environ.get("GITHUB_TOKEN", "")).collect()
        if snapshot.get("repository") != args.repository:
            raise DataError("Snapshot belongs to another repository")
        previous = read_json(args.data_dir / "downloads-state.json") if (args.data_dir / "downloads-state.json").exists() else None
        state = apply_snapshot(previous, snapshot)
        args.data_dir.mkdir(parents=True, exist_ok=True)
        write_outputs(args.data_dir, state)
        info = summary(state)
        print(json.dumps({"repository": args.repository, "updated_at": state["last_snapshot_at"], "observed_package_downloads": info["observed_package_downloads"], "retired_package_assets": info["retired_package_assets"], "counter_regressions": len(state["counter_regressions"])}))
        return 0
    except (DataError, OSError, TypeError, KeyError) as error:
        # Never log HTTP headers, tokens or response bodies.
        print(f"Statistics update stopped: {error}", file=__import__('sys').stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())

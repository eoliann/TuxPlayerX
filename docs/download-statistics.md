# Download statistics

The separate platform charts measure **observed GitHub package file-download counters**, separately for Windows, Linux and Android. It does not measure installations or unique people. GitHub does not provide those numbers through release asset counters.

Included files are TuxPlayerX EXE/MSI/MSIX packages, DEB/RPM/AppImage/Arch packages and Android APK files. PKGBUILD, checksums, source archives, portal ZIPs and unrelated auxiliary files are excluded. Draft and prerelease downloads are excluded.

## Counters and history

Each GitHub asset ID has its own ledger entry. Replacing a file creates another asset generation; already observed counters for old or deleted assets remain recorded. Repeated snapshots do not count downloads twice. If a counter decreases, the previous observed maximum is retained and the regression is explicitly recorded. `stats.json` also exposes the currently available API counters, so that distinction can be inspected.

The first snapshot establishes a baseline from all currently available package counters. Those historical downloads have no individual timestamps, so they are **not assigned to the first day's, month's or year's increases**. Subsequent increments are attributed to the UTC observation date. Gaps are not filled with invented measurements. The monthly/yearly charts therefore show changes observed after baseline, rather than a reconstruction of past downloads.

Downloads lost through asset replacements before monitoring began, or between observations, cannot be recovered exactly. The ledger contains observed counters, not an assurance of a complete lifetime total. To prevent avoidable losses, release build workflows retain existing assets and upload only missing packages. Publishing a new version is the supported way to replace released application binaries.

The original `history.json` continues to feed the original cumulative daily, monthly and yearly charts. Its earlier estimated values remain marked as estimates; it includes all release assets. A verbatim copy before this restoration is retained as `legacy-history.json`. The old history cannot be split retrospectively into measured platform counts.

## Reliability

- Updates run hourly, on release publication/deletion, and manually through **Actions → Downloads chart → Run workflow**.
- Only one writer runs at a time; additional writers queue. A rejected push triggers a fresh fetch of both the committed ledger and API counters, with at most three publication attempts. There is no force push.
- Releases and each release's asset list are paginated independently. Duplicate IDs, malformed counters and incomplete/error responses stop the update rather than publishing an empty total.
- Transient HTTP/network failures have bounded retries; rate-limit delays are respected within the job budget. Permanent authorization errors fail clearly.
- Output files are rendered and validated before replacement. A single Git commit publishes the complete snapshot/charts/badges. Collection errors leave the last committed charts available, with their original update timestamp.
- Updater code lives in `main`. The data branch's legacy script is replaced with an inert compatibility message so rerunning an older release workflow cannot restore the estimated charts.
- API credentials are used only for GitHub API requests and cannot follow redirects to external hosts. Tokens do not enter statistics files or command-line URLs.

`downloads-state.json` is the authoritative ledger and daily observation history. `stats.json` is the public summary. `chart.svg`, `chart-monthly.svg`, `chart-yearly.svg` display the original cumulative history. `chart-platforms*.svg` display the new platform figures. `badge-*.json` are generated views. All live in the `downloads-data` branch. The SVG update time is UTC. GitHub/Shields caches can delay visible image refresh after a successful update.

## Verification

```text
python -m unittest discover -s tests -p test_downloads_chart.py -v
python -m unittest discover -s tests -p test_release_assets.py -v
```

Tests cover package filtering, asset replacement/deletion, duplicate collection, counter regressions, empty data, legacy preservation, malformed snapshots, API pagination/retries, external redirect rejection, upload races and a real competing Git push using local fixture repositories.

For a local preview using a complete API fixture:

```text
python scripts/downloads_chart.py --repository eoliann/TuxPlayerX --snapshot snapshot.json --data-dir preview
```

The publishing driver is restricted to the isolated GitHub Actions checkout. It must not be used to reset a normal development checkout.

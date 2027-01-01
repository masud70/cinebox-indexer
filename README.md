# CineBox Indexer

A data-only Node.js 24 project for indexing public HTTPS directory listings. The scheduled GitHub Actions workflow publishes a versioned SQLite database and JSON files to GitHub Pages. Android, desktop and web clients use the same data. Media stays on the original servers.

[Live manifest](https://masud70.github.io/cinebox-indexer/v1/manifest.json) · [Download SQLite](https://masud70.github.io/cinebox-indexer/v1/catalog.sqlite.gz) · [Workflow status](https://github.com/masud70/cinebox-indexer/actions/workflows/index.yml)

## Run locally

```sh
npm ci --ignore-scripts
npm test
npm run export
npm run index:status
```

The export works offline from the included directory and metadata snapshots. It creates the consumer database at `.cache/catalog.sqlite` and the downloadable gzip archive at `dist/v1/catalog.sqlite.gz`. Copy the archive to a device and use CineBox's import action to use it before publication.

| Command                | Purpose                                                                               |
| ---------------------- | ------------------------------------------------------------------------------------- |
| `npm run sync`         | Refresh due listings, add new folders, update metadata, export and verify             |
| `npm run index:full`   | Also retry unavailable directories immediately while retaining fresh successful scans |
| `npm run index:status` | Show counts of indexed, pending, unavailable and overdue directories                  |
| `npm run verify`       | Validate the SQLite database and all JSON files                                       |
| `npm run snapshot`     | Refresh the two fallback files under data from the local database                     |

Local sync does not publish. A full rescan that deliberately ignores all freshness checks is available with `node scripts/sync.mjs --refresh` followed by `npm run export`. This may take hours.

## Hosting with one public repository

Both the repository and its generated data are public, including the scan checkpoints and source URLs. Add only public directory listings you have permission to index. Never commit credentials, secret parameters or private network locations.

The initial setup is complete for `masud70/cinebox-indexer`. For a new standalone deployment, create an empty public repository named `cinebox-indexer` with default branch `main`, set the Git remote, then run `git push -u origin main`. The scanner is disabled on forks. Enable **Settings → Pages → GitHub Actions**. Open **Actions → Refresh CineBox catalog → Run workflow** if the initial push ran before Pages was enabled. The workflow uses GitHub's built-in token. No service account or second repo is required.

Check the deployed `v1/manifest.json` from a signed-out browser. Clients use the `v1/` directory as their base URL. The project root has no home page. Each successful index job also retains a downloadable `cinebox-catalog` artifact for one day. Unzip it and import `v1/catalog.sqlite.gz` for offline use.

GitHub can [disable schedules after 60 days of repository inactivity](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#schedule). Check the latest run under Actions if updates stop and re-enable the workflow there if needed. Monitor [Pages limits](https://docs.github.com/en/pages/getting-started-with-github-pages/github-pages-limits), particularly the 100 GB monthly soft bandwidth limit, as usage grows.

## Add a server or push an update

Append a public HTTPS folder URL to [sources.json](sources.json), with a comma between entries. Use a directly accessible HTML directory listing with child links. Raw FTP, logins, redirects and JavaScript-only navigation are unsupported. Avoid overlapping roots. Delete the corresponding entry to remove a server.

```sh
git add sources.json
git diff --cached
git commit -m "Update directory sources"
git push origin main
```

For code changes, stage the changed files and dependency lockfile as appropriate. Changes to sources, scripts, data, package files and the workflow trigger a scan automatically. No manual rerun is needed for ordinary updates.

## Refresh and recovery

[The workflow](.github/workflows/index.yml) is scheduled every two hours at minute 17 UTC, starting at 00:17. [Scheduled jobs can be delayed](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#schedule). The computer running this checkout can be off.

The goal is a successful listing of every reachable directory within a rolling 24 hours. The first run after a long gap can take several checkpointed jobs. No manual run or client update is required.

- Each two-hour UTC window refreshes the roots and the first two levels. The scanner follows new directories immediately. A new file appears after its containing folder is successfully checked and published.
- A stable hash of each deeper directory URL assigns it to one of eight two-hour windows. That gives a 16-hour cycle with eight hours left for scheduling delays and retries. If a run is missed, the scanner compares the last successful check with the most recent due window and catches up on the next run. Previously indexed folders overdue by 24 hours take priority over routine refreshes.
- Each source gets at most two concurrent requests and one pair per half second. Throttling or repeated connection failures pause that source. Failed listings are eligible for another attempt in the next two-hour window. Existing files stay available until a successful listing confirms a removal.
- GitHub scheduling, server outages and throttling can delay coverage beyond 24 hours. Check the Actions run summary for each server. The last column counts indexed folders without a successful refresh in 24 hours. Never-indexed folders appear under waiting or unavailable. The local equivalent is `npm run index:status` against your local checkpoint.
- The crawler SQLite state in `.cache/listings.db` is saved to the public `cinebox-index` branch in 32 MiB parts with the metadata cache. The next run reconstructs pending work from parent links. After 35 minutes of scanning, remaining eligible work triggers another run. A failed job resumes from the last saved checkpoint on the next successful run.
- Only verified files are staged for Pages. A failed export leaves the last successful publication in place. Use **Run workflow → full** to retry failures immediately. Directory scanning never downloads the listed media. Cinemeta supplies optional title metadata.

## Data contract v1

The live base URL is `https://masud70.github.io/cinebox-indexer/v1/`. Every file under this path is read-only. There is no server-side query endpoint.

| Resource            | Use                                                                                                                                 |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `manifest.json`     | Schema version, generation time in UTC, counts, content revision and per-file byte size and SHA-256                                 |
| `catalog.sqlite.gz` | Gzip archive of one standalone SQLite database. Decompress it locally and open read-only                                            |
| `catalog.json`      | Title metadata and zero-based servers                                                                                               |
| `versions-xx.json`  | Releases by title ID. Replace xx with the first two characters of the title ID                                                      |
| `files-N.json`      | Every listed file and folder on zero-based server N. Keys are encoded relative directory paths and the root key is the empty string |

The database has `PRAGMA user_version = 1`. See [the schema](scripts/sqlite.mjs). Search `titles`, traverse `folders` by parent ID, or query `file_urls` for every file with its complete URL. Use `subtitles.video_id` and `subtitles.file_id` to join releases and subtitle files. The audio, genres and cast columns are JSON arrays when present. Folder status is indexed, pending, stale or unavailable. Quality and audio labels are inferred from filenames.

```sql
SELECT t.name, f.season, f.episode, f.quality, f.url
FROM titles AS t JOIN file_urls AS f ON t.id = f.title_id
WHERE t.search_key = 'moonknight'
ORDER BY f.preference_order;
```

Use the checksum for the specific archive to skip unchanged downloads. Fetch the archive with a revision query parameter, verify its size and digest, decompress and validate it in a temporary location, then replace the old copy. If validation fails, keep the last working database and retry from the manifest. The archive is a complete snapshot. Clients using JSON can fetch only changed parts. Store personal data outside the downloaded database. Row IDs and server positions can change between snapshots. Use original file URLs for playback progress.

[Browser and Node client](examples/catalog.mjs) · [Desktop download and offline search example](examples/download.mjs)

```sh
node examples/download.mjs https://masud70.github.io/cinebox-indexer/v1/ .cache/client "Moon Knight"
```


## Newly added files

FTP Hub uses an optional v1 SQLite table, `arrivals(file_id, first_seen)`. Join it to `file_urls.id` and sort by `first_seen DESC, file_id`. Times are UTC Unix milliseconds from the first successful discovery of a new file URL. A matching link already in the checkpoint when tracking began has no arrival date. A failed scan, metadata refresh or return of a previously recorded URL does not reset its timestamp. Only currently reachable files are exported. The source servers do not provide reliable original upload dates. Older clients can keep using all existing tables unchanged.

# CineBox Indexer

A private Node.js 24 project for indexing public HTTPS directory listings. The only output intended for public distribution is the versioned data in `dist/v1/`. The Android app, websites and desktop clients are independent projects. All videos, subtitles and other files remain on their original servers.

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
| `npm run index:status` | Show counts of indexed, pending and unavailable directories                           |
| `npm run verify`       | Validate the SQLite database and all JSON files                                       |
| `npm run snapshot`     | Refresh the two fallback files under data from the local database                     |

Local sync does not publish. A full rescan that deliberately ignores all freshness checks is available with `node scripts/sync.mjs --refresh` followed by `npm run export`. This may take hours.

## Activate one private GitHub repository

1. Create an empty **private** GitHub repository named `cinebox-indexer`. Keep the default branch named `main`. For a new checkout without a remote, run `git remote add origin https://github.com/masud70/cinebox-indexer.git`. Substitute your account if needed. Check `git remote -v` before pushing.
2. Run `git push -u origin main`. Under **Actions → Refresh CineBox catalog**, check that the first scan succeeds. The workflow uses the built-in repository token to write the private `cinebox-index` checkpoint branch and dispatch continuations. No personal access token is needed.
3. Download the private **cinebox-catalog** artifact from the latest successful run. Extract the zip and import `v1/catalog.sqlite.gz` into Android. Each run retains its export for one day. The checkpoint survives artifact expiry.
4. Public hosting is optional. The indexer continues to run with hosting turned off. To publish from this same repo on an [eligible GitHub plan](https://docs.github.com/en/pages/getting-started-with-github-pages/what-is-github-pages), enable **Settings → Pages → GitHub Actions**, set the Actions repository variable `PUBLISH_PAGES` to `true` and run the workflow once. Leave this variable unset on GitHub Free for private repos. Alternatively, serve the contents of `dist/` on an HTTPS host.
5. Verify `v1/manifest.json` in a signed-out browser before sharing the `v1/` directory URL with clients. There is no home page. A private Actions artifact requires GitHub authentication and cannot be used as the public update URL.

**Anyone with the published URL can read and copy the catalog, including filenames and direct source URLs.** Use only sources you have permission to list. Do not include login credentials, secret parameters or private network addresses. Private repository Actions use [included compute and potentially paid usage](https://docs.github.com/en/billing/concepts/product-billing/github-actions).

## Public downloads with a private repo on GitHub Free

[Cloudflare Pages Direct Upload](https://developers.cloudflare.com/pages/how-to/use-direct-upload-with-continuous-integration/) can serve these static files without access to the repository. This option does not require GitHub Pages, another repository, a website, or an Android update for each scan.

1. In Cloudflare Workers & Pages create a **Pages Direct Upload** project with production branch `main`. Choose a project name, for example `cinebox-catalog`. Note the actual production domain assigned by Cloudflare.
2. Under **GitHub → Settings → Secrets and variables → Actions**, add repository secrets `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN`. Scope the token to **Account → Cloudflare Pages → Edit** for that account. Keep all credentials out of the app, Git and chat.
3. Set the Actions **variable** `CLOUDFLARE_PROJECT` to the exact project name. Leave `PUBLISH_PAGES` unset. Run **Refresh CineBox catalog** once manually or wait for the next schedule. The isolated publishing job downloads only the verified artifact and adds CORS and cache headers. It never checks out this repository.
4. Use `https://<assigned-domain>/v1/` in Android and other clients. Check it with `node examples/download.mjs https://<assigned-domain>/v1/ .cache/check`. Verify access to the manifest in a signed-out browser.
5. Watch [asset size limits](https://developers.cloudflare.com/pages/platform/limits/) as the catalog grows. Currently the largest single asset is about 14 MiB against the 25 MiB limit. A failed publication leaves the previous deployment intact. Unsetting the variable stops new deployments. Remove the project on Cloudflare to take existing downloads offline.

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

[The workflow](.github/workflows/index.yml) runs at minute 17 every six hours UTC. [Scheduled jobs can be delayed](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#schedule). The computer running this checkout can be off.

- New directories are followed as they appear. Roots and levels 1–2 become due after five hours, level 3 after 24–47 hours, and deeper folders after 72–167 hours. The refresh ages are staggered to spread work across runs. A file change is discovered on the next successful check of its containing directory.
- Each source gets at most two concurrent requests and one pair per half second. Throttling or repeated connection failures pause that source. Failed child listings normally wait 24 hours before another attempt. Existing files stay available until a successful listing confirms a removal.
- The private SQLite state in `.cache/listings.db` is saved to the private data branch in 32 MiB parts with the metadata cache. The next run reconstructs pending work from parent links. After 35 minutes of scanning, remaining eligible work triggers another run. A failed job resumes from the last saved checkpoint on the next successful run.
- Only verified files are staged for Pages. A failed export leaves the last successful publication in place. Use **Run workflow → full** to retry failures immediately. Directory scanning never downloads the listed media. Cinemeta supplies optional title metadata.

## Data contract v1

The expected default base URL is `https://masud70.github.io/cinebox-indexer/v1/` after activation. Every file under this path is read-only. There is no server-side query endpoint.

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

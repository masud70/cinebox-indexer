#!/usr/bin/env bash
# The orphan branch contains data only. No code from that branch is checked out.
set -euo pipefail
export LC_ALL=C
store="${RUNNER_TEMP:?Runner scratch directory required}/cinebox-index"
branch=cinebox-index
ref="refs/heads/$branch"
format=cinebox-sqlite-v1

state_git() {
  git -C "$store" -c credential.helper= -c 'credential.helper=!gh auth git-credential' "$@"
}

check_database() {
  node --input-type=module - "$1" <<'JS'
import { DatabaseSync } from 'node:sqlite'
const db = new DatabaseSync(process.argv[2], { readOnly: true })
if (db.prepare('PRAGMA quick_check').get().quick_check !== 'ok') throw new Error('Invalid SQLite checkpoint')
db.prepare('SELECT url, checked, links, version FROM pages LIMIT 1').get()
db.close()
JS
}

case "${1:-}" in
  restore)
    # Each runner gets its own immutable view of the last successful push.
    mkdir "$store"
    state_git init -q -b "$branch"
    state_git remote add origin "$(git remote get-url origin)"
    remote_ref=$(state_git ls-remote --heads origin "$ref")
    if [[ -z "$remote_ref" ]]; then
      echo "First scan. Using the directory snapshot in data/."
      exit 0
    fi
    state_git fetch --quiet --depth=1 --no-tags origin "$ref"
    if [[ "$(state_git show FETCH_HEAD:format)" != "$format" ]]; then
      echo "Unrecognized index branch. Refusing to overwrite it." >&2
      exit 1
    fi
    state_git update-ref "$ref" FETCH_HEAD
    mkdir -p .cache
    if [[ -e .cache/listings.db ]]; then
      echo "Restore requires an empty local database path." >&2
      exit 1
    fi
    state_git ls-tree --name-only HEAD > "$store/.git/manifest"
    while IFS= read -r name; do
      case "$name" in
        listings.db.[a-z][a-z]) state_git cat-file blob "HEAD:$name" >> .cache/restore.db ;;
        metadata.json|cursor.json) state_git cat-file blob "HEAD:$name" > ".cache/$name" ;;
        format) ;;
        *) echo "Unexpected file in index branch: $name" >&2; exit 1 ;;
      esac
    done < "$store/.git/manifest"
    check_database .cache/restore.db
    mv .cache/restore.db .cache/listings.db
    echo "Restored $(state_git rev-parse --short HEAD)"
    ;;
  save)
    # Called after SQLite has closed. Only the index workflow has write access.
    check_database .cache/listings.db
    printf '%s\n' "$format" > "$store/format"
    # Keep each blob below GitHub's file limit. Preserve binary deltas between runs.
    split -b 33554432 .cache/listings.db "$store/listings.db."
    for name in metadata.json cursor.json; do
      if [[ -f .cache/$name ]]; then cp ".cache/$name" "$store/$name"; fi
    done
    state_git add -A
    if ! state_git diff --cached --quiet; then
      state_git -c user.name='github-actions[bot]' -c user.email='41898282+github-actions[bot]@users.noreply.github.com' \
        commit -q -m 'Save CineBox directory index'
      state_git push origin "HEAD:$ref"
    fi
    ;;
  *) echo "Usage: bash scripts/index-store.sh restore|save" >&2; exit 2 ;;
esac

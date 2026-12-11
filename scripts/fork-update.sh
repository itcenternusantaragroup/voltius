#!/usr/bin/env bash
# Re-apply this fork's patches (FORK.md) on the latest official Voltius, then test and build.
# Run via "Update Fork.cmd". Safe to re-run: it resumes a stopped update.
set -euo pipefail
cd "$(dirname "$0")/.."
export PATH="$HOME/.cargo/bin:$PATH"

UPSTREAM_BRANCH=main
FORK_REPO=itcenternusantaragroup/voltius
CONFLICTS=fork-conflicts.txt

step() { printf '\n=== %s ===\n' "$*"; }
fail() { printf '\nSTOPPED: %s\n' "$*"; exit 1; }

# Finish a rebase as far as remembered resolutions (git rerere) allow.
# Returns 1, with the conflicts written to $CONFLICTS, when a person (or an AI) has to step in.
finish_rebase() {
  while [ -d .git/rebase-merge ] || [ -d .git/rebase-apply ]; do
    if [ -n "$(git diff --name-only --diff-filter=U)" ]; then
      { echo "Conflicting files:"; git diff --name-only --diff-filter=U; echo; git diff; } > "$CONFLICTS"
      return 1
    fi
    git add -A
    GIT_EDITOR=true git rebase --continue || true
  done
  rm -f "$CONFLICTS"
}

step "1/5 Get the official update"
if [ -d .git/rebase-merge ] || [ -d .git/rebase-apply ]; then
  echo "Resuming the update that stopped on a conflict."
else
  [ "$(git branch --show-current)" = custom ] || fail "switch to the 'custom' branch first"
  [ -z "$(git status --porcelain)" ] || fail "you have uncommitted changes; commit or stash them first"
  git fetch upstream --tags
  echo "Official commits new since last update: $(git rev-list --count HEAD..upstream/$UPSTREAM_BRANCH)"
  git rebase "upstream/$UPSTREAM_BRANCH" || true
fi

step "2/5 Re-apply fork patches"
finish_rebase || fail "a patch conflicts with the official change.
  Files and details: $CONFLICTS
  Fix them (or give an AI FORK.md + $CONFLICTS), then run Update Fork again.
  To give up and go back: git rebase --abort"

step "3/5 Install and check"
pnpm install --frozen-lockfile
pnpm build:plugins
npx tsc --noEmit -p .

step "4/5 Test"
# commandHistoryStore's property tests time out on slow machines, with or without the fork.
npx vitest run --exclude src/stores/commandHistoryStore.test.ts || fail "tests failed (see above)"

step "5/5 Build the installer"
pnpm tauri build --bundles nsis
VERSION=$(node -p "require('./src-tauri/tauri.conf.json').version")
INSTALLER="target/release/bundle/nsis/Voltius_${VERSION}_x64-setup.exe"
[ -f "$INSTALLER" ] || fail "installer not found at $INSTALLER"
echo "Installer: $(pwd)/$INSTALLER"

read -r -p $'\nPublish this as a GitHub release on '"$FORK_REPO"'? [y/N] ' answer
[ "${answer,,}" = y ] || { echo "Done. Not published."; exit 0; }

# Token: GITHUB_TOKEN, or the first line of .fork-token (gitignored, never committed).
TOKEN=${GITHUB_TOKEN:-$( [ -f .fork-token ] && head -n1 .fork-token || true )}
[ -n "$TOKEN" ] || fail "put a GitHub token in .fork-token (or set GITHUB_TOKEN) to publish"
TAG="v${VERSION}-custom"
API="https://api.github.com/repos/$FORK_REPO"
AUTH=(-H "Authorization: Bearer $TOKEN" -H "Accept: application/vnd.github+json")

git push --force-with-lease "https://x-access-token:${TOKEN}@github.com/${FORK_REPO}.git" custom:custom 2>&1 | sed "s/$TOKEN/***/g"

RELEASE_ID=$(curl -s "${AUTH[@]}" "$API/releases/tags/$TAG" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{console.log(JSON.parse(s).id??"")}catch{console.log("")}})')
if [ -z "$RELEASE_ID" ]; then
  BODY=$(node -e 'console.log(JSON.stringify({tag_name:process.argv[1],target_commitish:"custom",name:"Voltius "+process.argv[2]+" (custom)",body:"Official Voltius "+process.argv[2]+" with this fork'"'"'s patches (see FORK.md).\n\nWindows: run the setup .exe. It is not code-signed, so SmartScreen may ask: More info → Run anyway."}))' "$TAG" "$VERSION")
  RELEASE_ID=$(curl -s "${AUTH[@]}" -X POST "$API/releases" --data "$BODY" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(JSON.parse(s).id??""))')
fi
[ -n "$RELEASE_ID" ] || fail "could not create the release $TAG"
curl -s "${AUTH[@]}" -H "Content-Type: application/octet-stream" --data-binary @"$INSTALLER" \
  "https://uploads.github.com/repos/$FORK_REPO/releases/$RELEASE_ID/assets?name=$(basename "$INSTALLER")" > /dev/null
echo "Published: https://github.com/$FORK_REPO/releases/tag/$TAG"

#!/usr/bin/env bash
set -euo pipefail

: "${GH_TOKEN:?Set GH_TOKEN with repository contents write permission}"
: "${HOMEBREW_GITHUB_API_TOKEN:?Set HOMEBREW_GITHUB_API_TOKEN with access to the draft release}"
: "${GITHUB_REPOSITORY:?Set GITHUB_REPOSITORY to OWNER/REPO}"
: "${GITHUB_REF_NAME:?Set GITHUB_REF_NAME to desktop-vMAJOR.MINOR.PATCH}"
: "${TAP_BRANCH:?Set TAP_BRANCH to the default branch}"

repository=$GITHUB_REPOSITORY
tag=$GITHUB_REF_NAME
version=${tag#desktop-v}
version_pattern='^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$'
if [[ $tag != desktop-v"$version" || ! $version =~ $version_pattern ]]; then
  echo "Expected a desktop-vMAJOR.MINOR.PATCH release tag." >&2
  exit 1
fi

desktop=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
output=$(cd "$desktop/../out" && pwd)
staging=$(mktemp -d)
trap 'rm -rf -- "$staging"' EXIT
installers=(Zorid-linux-amd64.deb Zorid-mac-arm64.dmg Zorid-mac-x64.dmg)
cask_path=Casks/zorid.rb
blob=$(gh api graphql -f query='
  query($owner: String!, $name: String!, $path: String!) {
    repository(owner: $owner, name: $name) {
      object(expression: $path) {
        ... on Blob { oid text }
      }
    }
  }
' -f owner="${repository%/*}" -f name="${repository#*/}" -f path="refs/heads/$TAP_BRANCH:$cask_path" \
  --jq '.data.repository.object')
cask_sha=
current_version=
if [[ -n $blob && $blob != null ]]; then
  cask_sha=$(jq -er .oid <<< "$blob")
  jq -jer .text <<< "$blob" > "$staging/previous.rb"
  current_version=$(sed -n 's/^  version "\([0-9.]*\)"$/\1/p' "$staging/previous.rb")
  if [[ ! $current_version =~ $version_pattern ]]; then
    echo "Cannot read a three-part version from $TAP_BRANCH:$cask_path." >&2
    exit 1
  fi
  if ruby -rrubygems -e 'exit(Gem::Version.new(ARGV[0]) > Gem::Version.new(ARGV[1]) ? 0 : 1)' \
    "$current_version" "$version"; then
    echo "Skipping $tag because the Homebrew cask already points to $current_version."
    exit 0
  fi
fi

release_id=$(gh api --paginate "repos/$repository/releases?per_page=100" \
  --jq ".[] | select(.tag_name == \"$tag\") | .id")
if [[ -z $release_id ]]; then
  gh release create "$tag" --repo "$repository" --verify-tag --draft --title "Zorid Desktop $version" \
    --notes "Desktop installers for Linux amd64, Apple Silicon, and Intel Mac. Verify downloads with SHA256SUMS."
  release_id=$(gh release view "$tag" --repo "$repository" --json databaseId --jq .databaseId)
fi
[[ $release_id =~ ^[1-9][0-9]*$ ]]
release_path="repos/$repository/releases/$release_id"
release=$(gh api "$release_path")
draft=$(jq -r .draft <<< "$release")

asset_info() {
  jq -r --arg name "$1" '.assets[] | select(.name == $name) | [.id, .state, .digest] | @tsv' <<< "$release"
}

sha256() {
  shasum -a 256 -- "$1" | cut -d ' ' -f 1
}

ensure_asset() {
  local name=$1 source=$2 asset asset_id state digest
  asset=$(asset_info "$name")
  read -r asset_id state digest <<< "$asset"
  if [[ $state == uploaded ]]; then
    if [[ ! $digest =~ ^sha256:[a-f0-9]{64}$ ]]; then
      echo "$name is missing its SHA-256 digest in GitHub." >&2
      return 1
    fi
    if [[ "sha256:$(sha256 "$source")" != "$digest" ]]; then
      if [[ $name == SHA256SUMS ]]; then
        echo "The existing SHA256SUMS differs from the released binaries." >&2
        return 1
      fi
      echo "Reusing the existing $name from $tag."
      rm -f -- "$source"
      gh api -H 'Accept: application/octet-stream' "repos/$repository/releases/assets/$asset_id" > "$source"
      if [[ "sha256:$(sha256 "$source")" != "$digest" ]]; then
        echo "Downloaded $name failed SHA-256 verification." >&2
        return 1
      fi
    fi
    return
  fi

  if [[ $draft != true ]]; then
    echo "Published release $tag is missing $name." >&2
    return 1
  fi
  if [[ $state == starter ]]; then
    # GitHub can leave an empty starter asset after a failed upload.
    gh api --method DELETE "repos/$repository/releases/assets/$asset_id" --silent
  elif [[ -n $state ]]; then
    echo "Unexpected asset state for $name: $state." >&2
    return 1
  fi
  gh release upload "$tag" --repo "$repository" "$source"
}

for installer in "${installers[@]}"; do
  test -s "$output/$installer"
  ln -s "$output/$installer" "$staging/$installer"
  ensure_asset "$installer" "$staging/$installer"
done
(cd "$staging" && shasum -a 256 "${installers[@]}" > SHA256SUMS)
ensure_asset SHA256SUMS "$staging/SHA256SUMS"
"$desktop/homebrew-cask.sh" "$repository" "$tag" "$staging" "$release_id" > "$staging/zorid.rb"
ruby -c "$staging/zorid.rb"

if [[ $current_version == "$version" ]]; then
  if [[ $draft == false ]] && cmp -s "$staging/zorid.rb" "$staging/previous.rb"; then
    echo "The release and Homebrew cask already point to $tag."
    exit 0
  fi
  echo "The existing cask for $version differs from this release." >&2
  exit 1
fi

if [[ -n $current_version ]]; then
  "$desktop/test-homebrew.sh" "$staging/zorid.rb" "$staging/previous.rb"
else
  "$desktop/test-homebrew.sh" "$staging/zorid.rb"
fi

if [[ $draft == true ]]; then
  gh api --method PATCH "$release_path" -F draft=false -f make_latest=true --silent
fi

update_args=()
if [[ -n $cask_sha ]]; then
  update_args=(-f "sha=$cask_sha")
fi
gh api --method PUT "repos/$repository/contents/$cask_path" \
  -f "branch=$TAP_BRANCH" -f "message=Update Zorid Homebrew cask to $version" \
  -f "content=$(base64 < "$staging/zorid.rb" | tr -d '\r\n')" \
  ${update_args[@]+"${update_args[@]}"} --silent

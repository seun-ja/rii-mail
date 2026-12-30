#!/bin/sh
set -eu

SIGNING_KEY=${GPG_SIGNING_KEY:-}

check_signing_key() {
    if [ -z "$SIGNING_KEY" ]; then
        printf '%s\n' 'Set GPG_SIGNING_KEY to the fingerprint or key ID of your GPG secret key.' >&2
        return 1
    fi

    if ! command -v gpg >/dev/null 2>&1; then
        printf '%s\n' 'GnuPG is required on the host to sign Linux packages.' >&2
        return 1
    fi

    if ! gpg --list-secret-keys "$SIGNING_KEY" >/dev/null 2>&1; then
        printf 'No GPG secret key found for GPG_SIGNING_KEY=%s\n' "$SIGNING_KEY" >&2
        return 1
    fi
}

if [ "$#" -eq 1 ] && [ "$1" = "--check" ]; then
    check_signing_key
    exit 0
fi

if [ "$#" -ne 1 ]; then
    printf 'usage: GPG_SIGNING_KEY=<key-id-or-fingerprint> %s <package.deb>\n' \
        "$(basename -- "$0")" >&2
    exit 2
fi

check_signing_key

PACKAGE_PATH=$1
if [ ! -f "$PACKAGE_PATH" ]; then
    printf 'Debian package not found: %s\n' "$PACKAGE_PATH" >&2
    exit 1
fi

SIGNATURE_PATH="$PACKAGE_PATH.asc"
gpg --yes \
    --armor \
    --detach-sign \
    --local-user "$SIGNING_KEY" \
    --output "$SIGNATURE_PATH" \
    "$PACKAGE_PATH"
gpg --verify "$SIGNATURE_PATH" "$PACKAGE_PATH"
printf 'Signed package:\n%s\n%s\n' "$PACKAGE_PATH" "$SIGNATURE_PATH"

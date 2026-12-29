# macOS code signing for RiiMail

RiiMail uses a persistent, locally generated self-signed code-signing
certificate. It is not an Apple Developer ID certificate, it does not provide
Apple Gatekeeper trust, and it is not notarized.

The configured identity is:

```text
RiiMail Self-Signed Code Signing
```

Keep the same common name, private key, and certificate fingerprint across
machines and releases. A common name alone does not identify the certificate;
always verify the SHA-256 fingerprint and designated requirement.

## Generate the certificate

Use an isolated directory outside the repository:

```bash
mkdir -p ~/.riimail-signing
cd ~/.riimail-signing
openssl req -x509 -newkey rsa:3072 -sha256 -nodes \
  -keyout riimail-code-signing.key \
  -out riimail-code-signing.crt \
  -days 3650 \
  -subj "/CN=RiiMail Self-Signed Code Signing/O=RiiMail/C=US" \
  -addext "basicConstraints=critical,CA:false" \
  -addext "keyUsage=critical,digitalSignature" \
  -addext "extendedKeyUsage=critical,codeSigning"

read -s RIIMAIL_P12_PASSWORD
export RIIMAIL_P12_PASSWORD
openssl pkcs12 -export \
  -inkey riimail-code-signing.key \
  -in riimail-code-signing.crt \
  -name "RiiMail Self-Signed Code Signing" \
  -out riimail-code-signing.p12 \
  -passout env:RIIMAIL_P12_PASSWORD
unset RIIMAIL_P12_PASSWORD

security import riimail-code-signing.p12 \
  -k ~/Library/Keychains/login.keychain-db \
  -T /usr/bin/codesign
```

The P12 password is entered interactively by `read -s` and is not stored in
Git or in the shell history. In macOS Keychain Access, open the certificate,
expand **Trust**, and set it to trust code signing only if your use case
requires that trust. Do not grant unrestricted application trust and do not
commit the key, certificate, P12, or password.

Verify the identity:

```bash
security find-identity -v -p codesigning
security find-certificate -c "RiiMail Self-Signed Code Signing" -p |
  openssl x509 -sha256 -fingerprint -noout
```

Do not generate a new certificate for updates. Back up the P12 and a copy of
the certificate/password in an encrypted password manager or encrypted
removable media.

## Install on another developer/build Mac

The P12 and private key belong only to developers or build machines that create
RiiMail releases. Do not transfer or distribute them to RiiMail end users.
End users receive only the signed application bundle; they do not need to
import the P12 or private key.

1. Transfer the P12 through an approved encrypted channel.
2. Import it into the login keychain:

```bash
security import riimail-code-signing.p12 \
  -k ~/Library/Keychains/login.keychain-db \
  -T /usr/bin/codesign
```

3. Optionally import and trust the public certificate for code signing:

```bash
security import riimail-code-signing.crt \
  -k ~/Library/Keychains/login.keychain-db \
  -T /usr/bin/codesign
```

4. Use the identity name and fingerprint to verify it:

```bash
security find-identity -v -p codesigning
security find-certificate -c "RiiMail Self-Signed Code Signing" -p |
  openssl x509 -sha256 -fingerprint -noout
```

Stop if the fingerprint differs from the approved backup.

## Build and package

Build from the repository root on the matching architecture:

```bash
npm run build:macos-arm64
# or
npm run build:macos-intel
```

The build:

1. refuses to build unless the certificate and corresponding private key can sign;
2. uses Tauri's native `signingIdentity`;
3. signs each discovered Mach-O component;
4. deep-signs the final `RiiMail.app`;
5. verifies the app and rejects an ad-hoc signature;
6. creates the DMG after the app is signed.

The resulting `RiiMail.app` bundle is signed. The outer DMG disk image is not
signed by this process.

To use a separately managed stable identity name:

```bash
export RIIMAIL_SIGNING_IDENTITY="RiiMail Self-Signed Code Signing"
```

When changing the name, update both macOS Tauri config files and all build
audits. The export must match the certificate's exact `security` identity.

## Verify signatures

Run the standard checks on the built app:

```bash
codesign -dv --verbose=4 RiiMail.app
codesign -d -r- RiiMail.app
codesign --verify --deep --strict --verbose=2 RiiMail.app
security find-certificate -c "RiiMail Self-Signed Code Signing" -p |
  openssl x509 -sha256 -fingerprint -noout
```

The first command must show `Signature` and an `Authority` matching the
identity. It must not show `Signature=adhoc`. The second command prints the
designated requirement. The strict verification must succeed.

To compare two builds:

```bash
python3 packaging/macos/verify-self-signed-builds.py \
  RiiMail-A.app RiiMail-B.app
```

This verifies both bundles, compares their exact designated requirements, and
prints the Keychain certificate SHA-256 fingerprint.

## Update test

1. Build version A and retain `RiiMail-A.app`.
2. Install version A and launch RiiMail.
3. Log in to an email account and confirm the credential is stored.
4. Quit RiiMail and confirm it is retrievable on restart.
5. Record:

   ```bash
   codesign -dv --verbose=4 RiiMail-A.app
   codesign -d -r- RiiMail-A.app
   ```

6. Build version B with the exact same P12/certificate and identity.
7. Replace version A in `/Applications` with version B.
8. Launch version B and attempt to retrieve the same credential.
9. Compare version B with the verifier above.

There is no assurance that macOS will suppress an existing Keychain prompt
solely because the signing identity is stable. For a generic-password item,
Keychain stores an application or designated-requirement ACL. Existing items
created while RiiMail was ad-hoc signed may be ACL-bound to the ad-hoc
identity. Do not broadly loosen the Keychain ACL. In that migration case,
existing users may receive one prompt, or may need to sign out and log in once
after the first persistent-signed update to recreate the item. Existing
service name `com.seunaminu.riimail`, lowercase account identifier, password
format, and migration behavior are unchanged.

### Migration test from an ad-hoc build

This test has not been claimed as completed until it is run with the actual
previously published ad-hoc RiiMail build and a preserved test credential:

1. Install the previously published ad-hoc-signed RiiMail build.
2. Store a test email credential in the existing Keychain service and account.
3. Record the existing item and do not delete or recreate it.
4. Install the new self-signed build and launch it.
5. Attempt to retrieve the same credential.
6. Record whether macOS requests Keychain authorization.
7. If access is approved, repeat the retrieval and install a subsequent
   self-signed version B to confirm that access remains available.

Do not report migration as seamless unless this migration test is observed
on the actual prior ad-hoc build. The result may be a one-time prompt,
continued denial, or automatic reuse depending on the existing item ACL.

## Backup and restore

Back up:

- `riimail-code-signing.p12`
- `riimail-code-signing.crt`
- the P12 password in an encrypted password manager
- the SHA-256 certificate fingerprint

Restore by importing the P12 into the login keychain on the target Mac, then
run the identity and fingerprint checks above. Never restore or distribute the
private key by adding it to Git or a build artifact. If the certificate
expires or is lost, generate a replacement certificate only as an intentional
identity migration, document the fingerprint change, and plan one-time
Keychain reauthorization or credential recreation.

## Verified machine report

The following values and results were produced on this macOS build machine:

- Certificate subject/issuer:
  `CN=RiiMail Self-Signed Code Signing, O=RiiMail, C=US`
- Certificate serial:
  `F10E333D9C6334EA`
- Validity:
  `2026-12-27` through `2036-12-24`
- SHA-1 fingerprint:
  `43:BE:18:B5:26:12:B6:51:B8:58:0F:AF:30:D0:45:37:2B:60:A8:49`
- SHA-256 fingerprint:
  `17:3D:46:6C:72:F3:86:6D:AD:03:93:37:87:29:3C:A1:E5:75:98:A1:43:FF:D7:39:F1:17:E1:CC:79:E8:40:51`
- Extended key usage:
  critical `Code Signing`
- Certificate storage:
  the certificate and private-key identity are in
  `~/Library/Keychains/login.keychain-db`; builds read the existing identity
  and do not regenerate it
- Mach-O components inspected:
  42
- Components with an unexpected authority:
  0
- Main executable and framework:
  signed with `RiiMail Self-Signed Code Signing`
- Remaining ad-hoc signing commands:
  none in the macOS packaging scripts

Both A and B satisfied strict deep verification. Their designated
requirement was identical:

```text
designated => identifier "com.seunaminu.riimail" and certificate root = H"43be18b52612b651b8580faf30d045372b60a849"
```

The certificate-root hash shown above is the SHA-1 certificate identity
of the RiiMail self-signed leaf.

The Keychain test used the existing service name
`com.seunaminu.riimail` and account
`riimail-keychain-audit@example.com`. A temporary generic-password item was
provisioned without adding or modifying a real-user item. Version A retrieved
that test credential. Version B replaced version A under `/Applications` and
retrieved the unchanged credential. The logs from that test contained
`Requesting stored password from Apple Keychain` followed by
`Stored password retrieved from Apple Keychain`. The current password manager
logs `Stored password retrieved` after a successful lookup. No
Keychain authorization prompt appeared during this test. The temporary
credential was removed after the test, and the previous application and
configuration were restored.

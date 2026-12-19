## SETUP (RDP/VPS Windows)

### 1. Install Node.js 18+ (Windows RDP)

Run in PowerShell:

```powershell
$msi = "$env:TEMP\node.msi"
Invoke-WebRequest "https://nodejs.org/dist/v18.20.2/node-v18.20.2-x64.msi" -OutFile $msi
Start-Process msiexec.exe -Wait -ArgumentList "/i `"$msi`" /quiet /norestart"
$env:Path = "C:\Program Files\nodejs;" + $env:Path
node -v
npm -v
```

### 2. Install dependencies

```bash
npm install
```

### 3. Run the bot

```bash
npm start
```

## License Identity

The Lua license verifier identifies a user with a SHA-256 License Identity. The identity contract is:

```text
SHA256("lucifer-license-v1\n" + trim(getUsername()))
```

The result must be a 64-character lowercase hexadecimal string. This is an identifier, not a password or proof of authenticity.

### Optional environment variables

Set these environment variables when enabling the License panels:

- `LICENSE_BUYER_PANEL_CHANNEL_ID`: Discord channel ID where the Buyer License Identity Control Panel is posted.
- `LICENSE_LOG_CHANNEL_ID`: dedicated Discord channel ID for masked License Identity activity logs.

### Verification endpoint

The Lua verifier calls:

```http
GET /api/check?script=<productId>&licenseIdentity=<sha256>&epoch=<unixTimestampSeconds>
```

Query parameters:

- `script`: Script Product ID.
- `licenseIdentity`: 64-character lowercase SHA-256 License Identity.
- `epoch`: client Unix timestamp in seconds. The timestamp must be within 120 seconds of server time.

The endpoint checks that the Script Product exists and is configured, finds the matching Script Access record, fetches the mapped Discord member, and verifies the member's current buyer role.

### Plain-text responses

Successful verification returns HTTP 200:

```text
OK|<serverEpoch>|<licenseIdentity>|<encodedProductName>
```

A denied verification returns HTTP 200:

```text
NO|<encodedProductName>|<reasonCode>
```

An invalid or stale timestamp returns:

```text
NO||INVALID_TIMESTAMP
```

The product name is URL-encoded. Clients should percent-decode it before displaying it.

Known denial reason codes:

- `INVALID_PRODUCT`: missing or invalid Product ID.
- `SCRIPT_NOT_FOUND`: no matching Script Product exists.
- `ROLE_NOT_CONFIGURED`: the Script Product has no configured buyer role.
- `INVALID_LICENSE_IDENTITY`: the supplied identity is not a valid lowercase SHA-256 digest.
- `LICENSE_NOT_REGISTERED`: no Script Access record matches the product and identity.
- `DISCORD_MEMBER_NOT_FOUND`: the mapped Discord member could not be found.
- `MISSING_SCRIPT_ROLE`: the Discord member does not currently have a required buyer role.
- `INVALID_TIMESTAMP`: the client timestamp is outside the accepted 120-second window.

Rate limiting returns HTTP 429 with the plain-text body `RETRY`. Unexpected verification errors return HTTP 503 with `TEMPORARY_ERROR` and a `Retry-After: 5` header.

The timestamp check is a freshness check only. It is not a cryptographic signature or nonce and does not prevent replay within the accepted time window. The License Identity is not a secret, and client-side verdicts must not be treated as authorization for protected server-side actions. Those actions must independently enforce entitlement and authorization.

## Tests

Run the test suite with:

```bash
npm test
```

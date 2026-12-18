
## SETUP (RDP/VPS Windows)

# 1. Node.js 18+ (Windows RDP: install via PowerShell)
$msi = "$env:TEMP\node.msi"
Invoke-WebRequest "https://nodejs.org/dist/v18.20.2/node-v18.20.2-x64.msi" -OutFile $msi
Start-Process msiexec.exe -Wait -ArgumentList "/i `"$msi`" /quiet /norestart"
$env:Path = "C:\Program Files\nodejs;" + $env:Path
node -v
npm -v

# 2. Install dependencies
npm install

# 3. Running bot
npm start

## HWID

Set these optional environment variables before enabling the HWID panels:

- `HWID_BUYER_PANEL_CHANNEL_ID`: Discord channel ID where the Buyer HWID Control Panel is posted.
- `HWID_LOG_CHANNEL_ID`: dedicated Discord channel ID for masked HWID activity logs.

The Lua verifier uses the existing GET protocol:

```text
GET /api/check?script=<productId>&hwid=<rawHwid>&epoch=<unixTimestampSeconds>
```

The endpoint responds with plain text `OK` or `NO`. The timestamp must be within 120 seconds of server time. Verification checks the Script Product binding and the mapped Discord member's current buyer role. The endpoint does not return the buyer's Discord ID. The epoch check is only a freshness check; it is not a cryptographic signature or nonce and does not prevent replay within the accepted time window.

Run the HWID unit tests with:

```bash
npm test
```

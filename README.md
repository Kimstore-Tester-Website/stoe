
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
# Install the Stream Save binary and bundled yt-dlp on Windows.
$ErrorActionPreference = 'Stop'

$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$prefix = if ($env:PREFIX) { $env:PREFIX } else { Join-Path $env:USERPROFILE 'bin' }

New-Item -ItemType Directory -Force -Path $prefix | Out-Null
Copy-Item -Force (Join-Path $here 'stream-save.exe') $prefix
Write-Host "installed $prefix\stream-save.exe"

$ytdlp = Join-Path $here 'yt-dlp.exe'
if (Test-Path $ytdlp) {
  Copy-Item -Force $ytdlp $prefix
  Write-Host "installed $prefix\yt-dlp.exe"
}

$requirements = Join-Path $here 'REQUIREMENTS.txt'
if (Test-Path $requirements) {
  Write-Host ''
  Get-Content $requirements
}

if (-not (($env:Path -split ';') -contains $prefix)) {
  Write-Host ''
  Write-Host "Add $prefix to your PATH, then run: stream-save --help"
}

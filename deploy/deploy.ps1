# Validate and deploy the static site to Cloudflare Pages (project: bu-friends-web-emu).
# Usage: deploy\deploy.ps1 [-SiteDir <dir>] [-CheckOnly] [-CreateProject]
param(
  [string]$SiteDir = "",
  [switch]$CheckOnly,
  [switch]$CreateProject
)
$ErrorActionPreference = "Stop"
$Project = "bu-friends-web-emu"; $Branch = "main"
$MaxFiles = 20000; $MaxBytes = 25MB
$Root = Split-Path -Parent $PSScriptRoot
if (-not $SiteDir) { $SiteDir = Join-Path $Root "build\site" }
if (-not (Test-Path $SiteDir -PathType Container)) { throw "site dir not found: $SiteDir" }

$files = Get-ChildItem -LiteralPath $SiteDir -Recurse -File -Force
$count = @($files).Count
$total = ($files | Measure-Object Length -Sum).Sum
$largest = $files | Sort-Object Length -Descending | Select-Object -First 1
$big = @($files | Where-Object { $_.Length -ge $MaxBytes })
Write-Host "site dir : $SiteDir"
Write-Host "files    : $count (limit $MaxFiles)"
Write-Host ("total    : {0:N0} MiB" -f ($total / 1MB))
Write-Host ("largest  : {0} {1}" -f $largest.Length, $largest.FullName)

$fail = $false
if ($count -gt $MaxFiles) { Write-Error "too many files" -ErrorAction Continue; $fail = $true }
if ($big.Count -gt 0) { Write-Error ("files >= 25 MiB: " + ($big.FullName -join ", ")) -ErrorAction Continue; $fail = $true }
if (-not (Test-Path (Join-Path $SiteDir "index.html"))) { Write-Warning "no index.html in site dir" }
if (-not (Test-Path (Join-Path $SiteDir "_headers")))   { Write-Warning "no _headers in site dir (cache headers will not apply)" }
if ($fail) { exit 1 }
Write-Host "validation OK"
if ($CheckOnly) { exit 0 }

Push-Location (Join-Path $Root "tools\deploy")
try {
  if (-not (Test-Path node_modules)) { npm install --no-audit --no-fund }
  if ($CreateProject) { npx wrangler pages project create $Project --production-branch $Branch }
  npx wrangler pages deploy $SiteDir --project-name $Project --branch $Branch
} finally { Pop-Location }

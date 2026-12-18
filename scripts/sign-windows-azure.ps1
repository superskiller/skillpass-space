param(
  [Parameter(Mandatory = $true, Position = 0)]
  [string]$FilePath
)

$ErrorActionPreference = "Stop"

if (-not (Test-Path -LiteralPath $FilePath)) {
  throw "sign-windows-azure.ps1: Target file not found: $FilePath"
}

if ([string]::IsNullOrWhiteSpace($env:AZURE_CLIENT_ID) -or
    [string]::IsNullOrWhiteSpace($env:AZURE_TENANT_ID) -or
    [string]::IsNullOrWhiteSpace($env:AZURE_CLIENT_SECRET)) {
  Write-Host "Azure Artifact Signing credentials missing; skipping signing for $FilePath"
  exit 0
}

$endpoint = if ($env:AZURE_SIGN_ENDPOINT) { $env:AZURE_SIGN_ENDPOINT } else { "https://neu.codesigning.azure.net/" }
$account = if ($env:AZURE_SIGN_ACCOUNT) { $env:AZURE_SIGN_ACCOUNT } else { "superskiller-signing" }
$profile = if ($env:AZURE_SIGN_PROFILE) { $env:AZURE_SIGN_PROFILE } else { "superskiller-public" }
$tsa = "http://timestamp.acs.microsoft.com"

$signCmd = Get-Command sign -ErrorAction SilentlyContinue
if (-not $signCmd) {
  $candidate = Join-Path $env:USERPROFILE ".dotnet\tools\sign.exe"
  if (Test-Path -LiteralPath $candidate) {
    $signCmd = $candidate
  } else {
    throw "sign CLI not found in PATH or $candidate"
  }
} else {
  $signCmd = $signCmd.Source
}

$resolved = (Resolve-Path -LiteralPath $FilePath).Path
$baseDir = Split-Path -Parent $resolved
$fileName = Split-Path -Leaf $resolved

$codeHelp = (& $signCmd code --help 2>&1 | Out-String)
$sub = if ($codeHelp -match "artifact-signing") { "artifact-signing" } else { "trusted-signing" }
$subHelp = (& $signCmd code $sub --help 2>&1 | Out-String)

$epFlag = if ($subHelp -match "--artifact-signing-endpoint") {
  "--artifact-signing-endpoint"
} elseif ($subHelp -match "--trusted-signing-endpoint") {
  "--trusted-signing-endpoint"
} elseif ($subHelp -match "(?m)(?:^|\s)-tse(?:\s|,|$)") {
  "-tse"
} else {
  "--endpoint"
}

$acctFlag = if ($subHelp -match "--artifact-signing-account") {
  "--artifact-signing-account"
} elseif ($subHelp -match "--trusted-signing-account") {
  "--trusted-signing-account"
} elseif ($subHelp -match "--code-signing-account-name") {
  "--code-signing-account-name"
} elseif ($subHelp -match "--account-name") {
  "--account-name"
} else {
  "-tsa"
}

$profFlag = if ($subHelp -match "--artifact-signing-certificate-profile") {
  "--artifact-signing-certificate-profile"
} elseif ($subHelp -match "--trusted-signing-certificate-profile") {
  "--trusted-signing-certificate-profile"
} elseif ($subHelp -match "--certificate-profile-name") {
  "--certificate-profile-name"
} else {
  "-tscp"
}

$tsFlag = if ($subHelp -match "--timestamp-url") { "--timestamp-url" } else { "-t" }

$signArgs = @(
  "code", $sub,
  "-b", $baseDir,
  $epFlag, $endpoint,
  $acctFlag, $account,
  $profFlag, $profile,
  $tsFlag, $tsa
)

if ($subHelp -match "--file-digest") {
  $signArgs += @("--file-digest", "SHA256")
}
if ($subHelp -match "--timestamp-digest") {
  $signArgs += @("--timestamp-digest", "SHA256")
}

$signArgs += $fileName

& $signCmd @signArgs

if ($LASTEXITCODE -ne 0) {
  Write-Host "--- dotnet sign code $sub --help ---"
  Write-Host $subHelp
  throw "Azure sign CLI ($sub) failed for $resolved with exit code $LASTEXITCODE"
}

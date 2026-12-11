$ErrorActionPreference = "Stop"

[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12 -bor [Net.SecurityProtocolType]::Tls13

$Repo = "superskiller/skillpass-space"
$AssetName = "SkillPass-Space-Windows-x64-Setup.exe"
$BaseUrl = "https://github.com/$Repo/releases/latest/download"
$InstallerUrl = "$BaseUrl/$AssetName"
$ChecksumsUrl = "$BaseUrl/checksums.txt"

$TempDir = Join-Path $env:TEMP ("skillpass-space-install-" + [guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Force -Path $TempDir | Out-Null

try {
    $InstallerPath = Join-Path $TempDir $AssetName
    $ChecksumsPath = Join-Path $TempDir "checksums.txt"

    Write-Host ">>> Downloading SkillPass Space ($AssetName)..." -ForegroundColor Cyan
    Invoke-WebRequest -Uri $InstallerUrl -OutFile $InstallerPath -UseBasicParsing

    try {
        Invoke-WebRequest -Uri $ChecksumsUrl -OutFile $ChecksumsPath -UseBasicParsing
        $match = Get-Content $ChecksumsPath | ForEach-Object {
            if ($_ -match '^([a-fA-F0-9]{64})\s+(.+)$') {
                $hash = $Matches[1].ToLowerInvariant()
                $file = [System.IO.Path]::GetFileName($Matches[2].Trim())
                if ($file -eq $AssetName) { $hash }
            }
        } | Select-Object -First 1

        if ($match) {
            $actual = (Get-FileHash -Path $InstallerPath -Algorithm SHA256).Hash.ToLowerInvariant()
            if ($actual -ne $match) {
                throw "SHA-256 checksum mismatch for $AssetName! Expected: $match, Actual: $actual"
            }
            Write-Host ">>> SHA-256 verified ($AssetName)." -ForegroundColor Green
        }
    } catch {
        if ($_.Exception.Message -like "*SHA-256 checksum mismatch*") {
            throw
        }
        Write-Host ">>> Warning: checksum verification skipped ($($_.Exception.Message))" -ForegroundColor Yellow
    }

    Unblock-File -Path $InstallerPath -ErrorAction SilentlyContinue

    Get-Process -Name "skillpass-space", "filepass-commander-tauri" -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
    Start-Sleep -Milliseconds 500

    Write-Host ">>> Installing SkillPass Space silently..." -ForegroundColor Cyan
    $proc = Start-Process -FilePath $InstallerPath -ArgumentList "/S" -Wait -PassThru
    if ($proc.ExitCode -ne 0) {
        throw "Installer exited with code $($proc.ExitCode)."
    }

    $AppExe = Join-Path $env:LOCALAPPDATA "SkillPass Space\skillpass-space.exe"
    if (Test-Path $AppExe) {
        Write-Host ">>> Launching SkillPass Space..." -ForegroundColor Cyan
        Start-Process -FilePath $AppExe
    }

    Write-Host ""
    Write-Host "==========================================================" -ForegroundColor Green
    Write-Host " SkillPass Space installed successfully!" -ForegroundColor Green
    Write-Host " Uninstall later with:"
    Write-Host "   irm https://raw.githubusercontent.com/$Repo/main/uninstall.ps1 | iex"
    Write-Host "=========================================================="
} finally {
    Remove-Item -LiteralPath $TempDir -Recurse -Force -ErrorAction SilentlyContinue
}

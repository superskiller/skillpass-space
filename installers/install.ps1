$ErrorActionPreference = "Stop"

$Repo = "superskiller/skillpass-space"
$BinDir = Join-Path $env:LOCALAPPDATA "SkillPass\bin"
$BinPath = Join-Path $BinDir "skillpass.exe"
$Archive = "skillpass-x86_64-pc-windows-msvc.zip"
$Url = "https://github.com/$Repo/releases/latest/download/$Archive"

$TmpDir = Join-Path $env:TEMP ("skillpass_install_" + [Guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Force -Path $TmpDir | Out-Null

try {
    Write-Host ">>> SkillPass (FilePass) letoltese (Windows x86_64) · https://skillpass.space ..."
    $ZipPath = Join-Path $TmpDir $Archive
    Invoke-WebRequest -Uri $Url -OutFile $ZipPath -UseBasicParsing

    New-Item -ItemType Directory -Force -Path $BinDir | Out-Null
    Expand-Archive -Path $ZipPath -DestinationPath $TmpDir -Force

    Get-Process -Name "skillpass" -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
    Start-Sleep -Milliseconds 400
    Copy-Item -Path (Join-Path $TmpDir "skillpass.exe") -Destination $BinPath -Force

    $UserPath = [Environment]::GetEnvironmentVariable("Path", "User")
    if (-not $UserPath) { $UserPath = "" }
    if ($UserPath -notlike "*$BinDir*") {
        $NewUserPath = if ($UserPath.Trim() -eq "") { $BinDir } else { "$UserPath;$BinDir" }
        [Environment]::SetEnvironmentVariable("Path", $NewUserPath, "User")
    }

    Write-Host ">>> SkillPass telepitve: $BinPath"
    Write-Host ">>> Eltavolitas: irm https://raw.githubusercontent.com/$Repo/main/installers/uninstall.ps1 | iex"
} finally {
    Remove-Item -Path $TmpDir -Recurse -Force -ErrorAction SilentlyContinue
}

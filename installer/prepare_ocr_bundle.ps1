<#
.SYNOPSIS
  Menyiapkan komponen Tesseract OCR offline terbundel untuk Universal Offline Library (Windows x64).
.DESCRIPTION
  Mengunduh installer UB-Mannheim Tesseract 5.5.0.20241111 (verified SHA-256) dan data bahasa
  tessdata_fast tag 4.1.0 (ind.traineddata, eng.traineddata, osd.traineddata), mengekstrak
  tesseract.exe dan seluruh dependensi DLL ke resources/ocr/, lalu memverifikasi eksekusi
  terisolasi termasuk pada path yang mengandung spasi.
#>
[CmdletBinding()]
param(
  [string]$OutputDir = "",
  [string]$StageDir = ""
)

$ErrorActionPreference = "Stop"
Set-StrictMode -Version Latest

$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
if (-not $OutputDir) {
  $OutputDir = Join-Path $RepoRoot "resources\ocr"
}
if (-not $StageDir) {
  $StageDir = Join-Path $RepoRoot "installer\.ocr-stage"
}

$TesseractCandidates = @(
  @{
    Version = "5.5.0.20241111"
    File = "tesseract-ocr-w64-setup-5.5.0.20241111.exe"
    Sha256 = "f3fc4236425b690c8be756f35793f77394ee004be0a6460a440c754d892f68bc"
    Urls = @(
      "https://github.com/tesseract-ocr/tesseract/releases/download/5.5.0/tesseract-ocr-w64-setup-5.5.0.20241111.exe",
      "https://digi.bib.uni-mannheim.de/tesseract/tesseract-ocr-w64-setup-5.5.0.20241111.exe",
      "https://github.com/UB-Mannheim/tesseract/releases/download/v5.5.0.20241111/tesseract-ocr-w64-setup-5.5.0.20241111.exe"
    )
  },
  @{
    Version = "5.4.0.20240606"
    File = "tesseract-ocr-w64-setup-5.4.0.20240606.exe"
    Sha256 = "c885fff6998e0608ba4bb8ab51436e1c6775c2bafc2559a19b423e18678b60c9"
    Urls = @(
      "https://github.com/UB-Mannheim/tesseract/releases/download/v5.4.0.20240606/tesseract-ocr-w64-setup-5.4.0.20240606.exe",
      "https://digi.bib.uni-mannheim.de/tesseract/tesseract-ocr-w64-setup-5.4.0.20240606.exe"
    )
  }
)

$TessdataTag = "4.1.0"
$TessdataSpecs = @(
  @{
    File = "ind.traineddata"
    Urls = @(
      "https://raw.githubusercontent.com/tesseract-ocr/tessdata_fast/$TessdataTag/ind.traineddata",
      "https://github.com/tesseract-ocr/tessdata_fast/raw/refs/tags/$TessdataTag/ind.traineddata"
    )
    MinBytes = 800000
    Sha256 = "69786901da87ab8766c1ea7fbb10b28f2110c14da3f6c8f2735df131fba95d88"
  },
  @{
    File = "eng.traineddata"
    Urls = @(
      "https://raw.githubusercontent.com/tesseract-ocr/tessdata_fast/$TessdataTag/eng.traineddata",
      "https://github.com/tesseract-ocr/tessdata_fast/raw/refs/tags/$TessdataTag/eng.traineddata"
    )
    MinBytes = 3500000
    Sha256 = "7d4322bd2a7749724879683fc3912cb542f19906c83bcc1a52132556427170b2"
  },
  @{
    File = "osd.traineddata"
    Urls = @(
      "https://raw.githubusercontent.com/tesseract-ocr/tessdata_fast/$TessdataTag/osd.traineddata",
      "https://github.com/tesseract-ocr/tessdata_fast/raw/refs/tags/$TessdataTag/osd.traineddata"
    )
    MinBytes = 5000000
    Sha256 = "9cf5d576fcc47564f11265841e5ca839001e7e6f38ff7f7aacf46d15a96b00ff"
  }
)

function Find-SevenZip {
  $cmd = Get-Command "7z" -ErrorAction SilentlyContinue
  if ($cmd) { return $cmd.Source }
  $candidates = @(
    "C:\Program Files\7-Zip\7z.exe",
    "C:\Program Files (x86)\7-Zip\7z.exe"
  )
  foreach ($cand in $candidates) {
    if (Test-Path $cand) { return $cand }
  }
  throw "7-Zip (7z.exe) diperlukan untuk mengekstrak paket biner Tesseract."
}

function Download-WithRetry {
  param(
    [string[]]$Urls,
    [string]$Destination
  )
  [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
  foreach ($url in $Urls) {
    for ($attempt = 1; $attempt -le 3; $attempt++) {
      try {
        Write-Host "Mengunduh ($attempt/3): $url"
        Invoke-WebRequest -Uri $url -OutFile $Destination -UseBasicParsing -MaximumRedirection 10 -TimeoutSec 120
        if ((Test-Path $Destination) -and ((Get-Item $Destination).Length -gt 0)) {
          return $url
        }
      } catch {
        $statusCode = $null
        if ($_.Exception.PSObject.Properties['Response'] -and $null -ne $_.Exception.Response) {
          if ($_.Exception.Response.PSObject.Properties['StatusCode']) {
            $statusCode = [int]$_.Exception.Response.StatusCode
          }
        }
        Write-Warning "Percobaan $attempt gagal untuk $url : $($_.Exception.Message)"
        if ($statusCode -in @(404, 410)) {
          break
        }
        Start-Sleep -Seconds (2 * $attempt)
      }
    }
  }
  throw "Gagal mengunduh berkas dari seluruh mirror: $($Urls -join ', ')"
}

$SevenZip = Find-SevenZip
New-Item -ItemType Directory -Force -Path $StageDir | Out-Null

$SetupPath = $null
$TesseractVersion = $null
$ExpectedSetupSha256 = $null
$UsedTesseractUrl = $null
$LastDownloadErrors = @()

foreach ($cand in $TesseractCandidates) {
  $candFile = $cand.File
  $candSha = $cand.Sha256.ToLowerInvariant()
  $candPath = Join-Path $StageDir $candFile

  if (Test-Path $candPath) {
    $existingHash = (Get-FileHash -Path $candPath -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($existingHash -eq $candSha) {
      Write-Host "Menggunakan cache installer Tesseract terverifikasi ($candPath)."
      $SetupPath = $candPath
      $TesseractVersion = $cand.Version
      $ExpectedSetupSha256 = $candSha
      $UsedTesseractUrl = $cand.Urls[0]
      break
    }
  }

  try {
    $usedUrl = Download-WithRetry -Urls $cand.Urls -Destination $candPath
    $actualHash = (Get-FileHash -Path $candPath -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($actualHash -ne $candSha) {
      Remove-Item -Force $candPath -ErrorAction SilentlyContinue
      throw "Verifikasi SHA-256 $candFile gagal. Diharapkan: $candSha, aktual: $actualHash"
    }
    Write-Host "SHA-256 $candFile terverifikasi: $actualHash"
    $SetupPath = $candPath
    $TesseractVersion = $cand.Version
    $ExpectedSetupSha256 = $candSha
    $UsedTesseractUrl = $usedUrl
    break
  } catch {
    $LastDownloadErrors += "$candFile -> $($_.Exception.Message)"
    Write-Warning "Gagal menyiapkan kandidat Tesseract $($cand.Version): $($_.Exception.Message)"
  }
}

if (-not $SetupPath) {
  throw "Gagal mengunduh installer Tesseract dari seluruh sumber terverifikasi:`n$($LastDownloadErrors -join "`n")"
}

$ExtractDir = Join-Path $StageDir "extracted"
if (Test-Path $ExtractDir) {
  Remove-Item -Recurse -Force $ExtractDir
}
New-Item -ItemType Directory -Force -Path $ExtractDir | Out-Null

Write-Host "Mengekstrak biner dan DLL Tesseract ke $ExtractDir..."
& $SevenZip x -y "-o$ExtractDir" "$SetupPath" | Out-Null
if ($LASTEXITCODE -ne 0) {
  throw "7-Zip gagal mengekstrak $SetupPath (exit code $LASTEXITCODE)."
}

$DllDir = Join-Path $OutputDir "dll"
$TessdataDir = Join-Path $OutputDir "tessdata"
New-Item -ItemType Directory -Force -Path $OutputDir | Out-Null
if (Test-Path $DllDir) { Remove-Item -Recurse -Force $DllDir }
if (Test-Path $TessdataDir) { Remove-Item -Recurse -Force $TessdataDir }
New-Item -ItemType Directory -Force -Path $DllDir | Out-Null
New-Item -ItemType Directory -Force -Path $TessdataDir | Out-Null

$TesseractExeSource = Get-ChildItem -Path $ExtractDir -Recurse -File -Filter "tesseract.exe" |
  Where-Object { $_.FullName -notmatch '\\\$PLUGINSDIR\\' } |
  Select-Object -First 1

if (-not $TesseractExeSource) {
  throw "tesseract.exe tidak ditemukan di dalam arsip ekstraksi."
}

$DestExe = Join-Path $OutputDir "tesseract.exe"
Copy-Item -Path $TesseractExeSource.FullName -Destination $DestExe -Force

$DllSources = @(Get-ChildItem -Path $ExtractDir -Recurse -File -Filter "*.dll" |
  Where-Object {
    $_.FullName -notmatch '\\\$PLUGINSDIR\\' -and
    $_.Name -notmatch '^(uninstall|System|InstallOptions)'
  })

if ($DllSources.Count -eq 0) {
  throw "Tidak ada DLL dependensi Tesseract yang ditemukan pada hasil ekstraksi."
}

$CopiedDllNames = @{}
foreach ($dll in $DllSources) {
  if (-not $CopiedDllNames.ContainsKey($dll.Name.ToLowerInvariant())) {
    Copy-Item -Path $dll.FullName -Destination (Join-Path $DllDir $dll.Name) -Force
    $CopiedDllNames[$dll.Name.ToLowerInvariant()] = $true
  }
}
Write-Host "Disalin $($CopiedDllNames.Count) berkas DLL ke $DllDir"

# Unduh model tessdata_fast yang dipin pada tag 4.1.0
$FileHashes = @{}
$FileHashes["tesseract.exe"] = (Get-FileHash -Path $DestExe -Algorithm SHA256).Hash.ToLowerInvariant()

foreach ($spec in $TessdataSpecs) {
  $DestTrained = Join-Path $TessdataDir $spec.File
  Download-WithRetry -Urls $spec.Urls -Destination $DestTrained | Out-Null
  $Size = (Get-Item $DestTrained).Length
  if ($Size -lt $spec.MinBytes) {
    throw "Ukuran $($spec.File) terlalu kecil ($Size bytes), kemungkinan unduhan korup."
  }
  $Hash = (Get-FileHash -Path $DestTrained -Algorithm SHA256).Hash.ToLowerInvariant()
  if ($spec.Sha256 -and ($Hash -ne $spec.Sha256.ToLowerInvariant())) {
    throw "Verifikasi SHA-256 $($spec.File) gagal. Diharapkan: $($spec.Sha256), aktual: $Hash"
  }
  $FileHashes["tessdata/$($spec.File)"] = $Hash
  Write-Host "Terverifikasi tessdata/$($spec.File) ($([math]::Round($Size / 1MB, 2)) MB, sha256: $Hash)"
}

# Verifikasi eksekusi terisolasi (tanpa PATH global) termasuk path dengan spasi
$SpaceVerifyRoot = Join-Path $StageDir "Space Install Path\Universal Offline Library\resources\ocr"
if (Test-Path (Join-Path $StageDir "Space Install Path")) {
  Remove-Item -Recurse -Force (Join-Path $StageDir "Space Install Path")
}
New-Item -ItemType Directory -Force -Path $SpaceVerifyRoot | Out-Null
Copy-Item -Path (Join-Path $OutputDir "*") -Destination $SpaceVerifyRoot -Recurse -Force

$SpaceExe = Join-Path $SpaceVerifyRoot "tesseract.exe"
$SpaceDll = Join-Path $SpaceVerifyRoot "dll"
$SpaceTess = Join-Path $SpaceVerifyRoot "tessdata"

$OrigPath = $env:PATH
$OrigTessPrefix = $env:TESSDATA_PREFIX
try {
  $env:PATH = "$SpaceDll;$SpaceVerifyRoot;$env:SystemRoot\System32;$env:SystemRoot"
  $env:TESSDATA_PREFIX = $SpaceTess

  $VerOut = & $SpaceExe --version 2>&1 | Out-String
  if ($LASTEXITCODE -ne 0) {
    throw "Verifikasi tesseract.exe --version gagal: $VerOut"
  }
  Write-Host "Verifikasi versi Tesseract (path berspasi):`n$($VerOut.Trim())"

  $LangsOut = & $SpaceExe --tessdata-dir "$SpaceTess" --list-langs 2>&1 | Out-String
  if ($LASTEXITCODE -ne 0) {
    throw "Verifikasi --list-langs gagal: $LangsOut"
  }
  foreach ($reqLang in @("ind", "eng", "osd")) {
    if ($LangsOut -notmatch "(?m)^\s*$reqLang\s*$") {
      throw "Bahasa '$reqLang' tidak terdeteksi oleh tesseract --list-langs!`nOutput:`n$LangsOut"
    }
  }
  Write-Host "Bahasa terverifikasi pada path berspasi: ind, eng, osd"
} finally {
  $env:PATH = $OrigPath
  if ($null -eq $OrigTessPrefix) {
    Remove-Item Env:TESSDATA_PREFIX -ErrorAction SilentlyContinue
  } else {
    $env:TESSDATA_PREFIX = $OrigTessPrefix
  }
  Remove-Item -Recurse -Force (Join-Path $StageDir "Space Install Path") -ErrorAction SilentlyContinue
}

$TotalBytes = (Get-ChildItem -Path $OutputDir -Recurse -File | Measure-Object -Property Length -Sum).Sum
$Manifest = [ordered]@{
  tesseract_version = $TesseractVersion
  tesseract_source = $UsedTesseractUrl
  tesseract_setup_sha256 = $ExpectedSetupSha256
  tessdata_variant = "tessdata_fast"
  tessdata_tag = $TessdataTag
  languages = @("ind", "eng", "osd")
  dll_count = $CopiedDllNames.Count
  total_size_bytes = $TotalBytes
  total_size_mb = [math]::Round($TotalBytes / 1MB, 2)
  files_sha256 = $FileHashes
}
$ManifestPath = Join-Path $OutputDir "ocr-bundle-manifest.json"
$Manifest | ConvertTo-Json -Depth 4 | Set-Content -Path $ManifestPath -Encoding UTF8

Write-Host "Bundel OCR siap di $OutputDir (total $([math]::Round($TotalBytes / 1MB, 2)) MB, $($CopiedDllNames.Count) DLL)."

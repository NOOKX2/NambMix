# Installs the VB-CABLE virtual audio driver from the official VB-Audio download if it is missing.
# Run by the NambMix Windows installer (build/installer.nsh).
# Exit codes: 0 = already installed, 10 = installed now (reboot required), 1 = not installed.

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

function Test-VbCable {
  if (Test-Path 'HKLM:\SYSTEM\CurrentControlSet\Services\VBAudioVACMME') { return $true }
  $dev = Get-CimInstance Win32_SoundDevice -ErrorAction SilentlyContinue |
    Where-Object { $_.Name -like '*VB-Audio Virtual Cable*' }
  return [bool]$dev
}

if (Test-VbCable) {
  Write-Output 'VB-CABLE is already installed.'
  exit 0
}

$work = Join-Path $env:TEMP 'nambmix-vbcable'
Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction SilentlyContinue
New-Item -ItemType Directory -Force -Path $work | Out-Null
$zip = Join-Path $work 'vbcable.zip'

[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
$urls = @(
  'https://download.vb-audio.com/Download_CABLE/VBCABLE_Driver_Pack46.zip',
  'https://download.vb-audio.com/Download_CABLE/VBCABLE_Driver_Pack43.zip'
)
$downloaded = $false
foreach ($url in $urls) {
  try {
    Write-Output "Downloading $url"
    Invoke-WebRequest -Uri $url -OutFile $zip -UseBasicParsing -TimeoutSec 90
    $downloaded = $true
    break
  } catch {
    Write-Output "Download failed: $($_.Exception.Message)"
  }
}
if (-not $downloaded) { exit 1 }

Expand-Archive -LiteralPath $zip -DestinationPath $work -Force
$setup = Join-Path $work 'VBCABLE_Setup_x64.exe'
if (-not (Test-Path -LiteralPath $setup)) {
  Write-Output 'VBCABLE_Setup_x64.exe was not found in the package.'
  exit 1
}

try {
  # VB-CABLE setup needs admin rights; Windows also shows its own driver trust prompt.
  Start-Process -FilePath $setup -ArgumentList '-i', '-h' -Verb RunAs -Wait
} catch {
  Write-Output "VB-CABLE setup was cancelled or failed: $($_.Exception.Message)"
  exit 1
}

Start-Sleep -Seconds 2
if (Test-VbCable) {
  Write-Output 'VB-CABLE installed. A reboot is required.'
  exit 10
}
Write-Output 'VB-CABLE was not detected after setup.'
exit 1

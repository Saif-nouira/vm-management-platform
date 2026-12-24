# Creates .env with a random agent token, and fills in what it can find on this PC.
# Safe to run again: an existing .env is never overwritten.
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
$envFile = Join-Path $root '.env'

$vmware = @("$env:ProgramFiles\VMware\VMware Workstation", "${env:ProgramFiles(x86)}\VMware\VMware Workstation") |
  Where-Object { Test-Path (Join-Path $_ 'vmrun.exe') } | Select-Object -First 1
$iso = Get-ChildItem (Join-Path $env:USERPROFILE 'Downloads') -Filter 'ubuntu-22.04*.iso' -ErrorAction SilentlyContinue |
  Sort-Object Length | Select-Object -First 1

if (Test-Path $envFile) {
  Write-Host '.env already exists, so it was left unchanged.'
} else {
  $bytes = New-Object byte[] 32
  $rng = [Security.Cryptography.RandomNumberGenerator]::Create()
  $rng.GetBytes($bytes)
  $rng.Dispose()
  $token = -join ($bytes | ForEach-Object { $_.ToString('x2') })
  $text = [IO.File]::ReadAllText((Join-Path $root '.env.example'))
  $text = $text -replace '(?m)^AGENT_TOKEN=\r?$', "AGENT_TOKEN=$token"
  if ($iso) { $text = $text -replace '(?m)^ISO_PATH=\r?$', ('ISO_PATH=' + $iso.FullName.Replace('$', '$$')) }
  [IO.File]::WriteAllText($envFile, $text)
  Write-Host 'Created .env with a new agent token.'
}

if ($vmware) { Write-Host "VMware Workstation: $vmware" }
else { Write-Host 'VMware Workstation: not found. Install it before using VM_PROVIDER=vmware.' }
if ($iso) { Write-Host "Ubuntu 22.04 image: $($iso.FullName)" }
else { Write-Host 'Ubuntu 22.04 image: not found in Downloads. Set ISO_PATH in .env.' }

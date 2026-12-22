# Creates the production secrets in AWS SSM Parameter Store (SecureString, ap-south-1).
# Random values are generated locally and never printed. Existing parameters are kept
# unless -Force is given. Usage:  powershell -File scripts/put-secrets.ps1
param([switch]$Force)
# 'Continue': Windows PowerShell treats a native command's stderr as an error under 'Stop'.
$ErrorActionPreference = 'Continue'
$region = 'ap-south-1'

function New-Secret([int]$bytes) {
  $buf = New-Object byte[] $bytes
  [System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($buf)
  return ([System.BitConverter]::ToString($buf) -replace '-', '').ToLower()
}

function Test-Param([string]$name) {
  aws ssm get-parameter --region $region --name $name --query Parameter.Name --output text 2>$null | Out-Null
  return $LASTEXITCODE -eq 0
}

function Set-Param([string]$name, [string]$value) {
  if ((Test-Param $name) -and -not $Force) { Write-Host "keep   $name"; return }
  aws ssm put-parameter --region $region --name $name --type SecureString --value $value --overwrite | Out-Null
  if ($LASTEXITCODE -ne 0) { throw "failed to set $name" }
  Write-Host "set    $name"
}

Set-Param '/krikbuzz/JWT_SECRET' (New-Secret 48)
Set-Param '/krikbuzz/SIM_SEED_SECRET' (New-Secret 32)
Set-Param '/krikbuzz/POSTGRES_PASSWORD' (New-Secret 24)
Set-Param '/krikbuzz/ORIGIN_VERIFY' (New-Secret 24)
# Test logins are intentionally public (listed in the README for graders).
Set-Param '/krikbuzz/ADMIN_EMAIL' 'admin@krikbuzz.test'
Set-Param '/krikbuzz/ADMIN_PASSWORD' 'KrikbuzzAdmin#2026'
Set-Param '/krikbuzz/FAN_PASSWORD' 'KrikbuzzFan#2026'

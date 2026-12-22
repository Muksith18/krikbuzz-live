# Deploy the latest `main` to the EC2 host via SSM (no SSH). Zero-downtime rolling restart.
# Usage: powershell -File scripts/deploy.ps1
$ErrorActionPreference = 'Continue'
$region = 'ap-south-1'
$instance = aws cloudformation describe-stacks --region $region --stack-name krikbuzz-live --query "Stacks[0].Outputs[?OutputKey=='InstanceId'].OutputValue" --output text
$cmd = aws ssm send-command --region $region --instance-ids $instance --document-name AWS-RunShellScript `
  --comment "krikbuzz deploy" --timeout-seconds 900 `
  --parameters 'commands=["sudo bash /opt/krikbuzz/repo/infra/deploy.sh 2>&1 | tail -n 40"]' `
  --query Command.CommandId --output text
Write-Host "deploy command $cmd sent to $instance; waiting..."
do {
  Start-Sleep -Seconds 10
  $status = aws ssm get-command-invocation --region $region --command-id $cmd --instance-id $instance --query Status --output text 2>$null
  Write-Host "  $status"
} while ($status -eq 'InProgress' -or $status -eq 'Pending' -or $status -eq 'Delayed')
aws ssm get-command-invocation --region $region --command-id $cmd --instance-id $instance --query StandardOutputContent --output text
if ($status -ne 'Success') { exit 1 }

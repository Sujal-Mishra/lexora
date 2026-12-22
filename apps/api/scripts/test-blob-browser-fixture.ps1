param(
  [Parameter(Mandatory=$true)][ValidatePattern('^[A-Za-z0-9]+$')][string]$ExpectedDevelopmentStoreId,
  [string]$ChromeExecutable='C:\Program Files\Google\Chrome\Application\chrome.exe',
  [switch]$StorageOnly,
  [string]$RemoteOcrOrigin,
  [string]$RemoteOcrTokenFile
)
# Run with powershell -File for child-process-only environment.
$ErrorActionPreference='Stop'
Set-Location (Join-Path $PSScriptRoot '..')
if(!(Test-Path -LiteralPath $ChromeExecutable -PathType Leaf)){throw 'Chrome browser unavailable; set -ChromeExecutable to its executable.'}
$name='lexora-blob-browser-fixture-'+[Guid]::NewGuid().ToString('N')
$tempRoot=(Resolve-Path -LiteralPath ([System.IO.Path]::GetTempPath())).Path.TrimEnd('\')
$temp=Join-Path $tempRoot ($name+'-tooling')
$credential=[Guid]::NewGuid().ToString('N')
$container=$null
try {
  New-Item -ItemType Directory -Path $temp | Out-Null
  Set-Content -LiteralPath (Join-Path $temp 'package.json') -Value '{"name":"lexora-browser-fixture-tooling","private":true}'
  npm install --prefix $temp --save-exact playwright-core@1.66.1 --ignore-scripts --no-audit --no-fund
  if($LASTEXITCODE -ne 0){throw 'Isolated browser test dependency failed to install'}
  $env:LEXORA_BROWSER_DRIVER=Join-Path $temp 'node_modules\playwright-core\index.mjs'
  $env:LEXORA_CHROME_EXECUTABLE=$ChromeExecutable
  # dotenv loads only these development Blob credentials from ignored apps/api/.env.
  # Never print them or copy this env to the frontend. This check is repeated in tests.
  $env:LEXORA_BLOB_REAL_TEST_STORE_ID=$ExpectedDevelopmentStoreId
  $env:LEXORA_BLOB_REAL_TEST='1'
  $env:LEXORA_ISOLATED_INGESTION_TEST='1'
  $env:LEXORA_STORAGE_MODE='blob'
  $env:LEXORA_OCR_BROWSER_TEST=if($StorageOnly){'0'}else{'1'}
  $env:LEXORA_OCR_PROVIDER='native'
  if($RemoteOcrOrigin -or $RemoteOcrTokenFile){
    if($StorageOnly -or !$RemoteOcrOrigin -or !$RemoteOcrTokenFile -or !(Test-Path -LiteralPath $RemoteOcrTokenFile -PathType Leaf)){
      throw 'Remote OCR fixture needs an approved HTTPS origin and protected test token file.'
    }
    $env:LEXORA_OCR_PROVIDER='remote'
    $env:LEXORA_OCR_REMOTE_ORIGIN=$RemoteOcrOrigin
    $env:LEXORA_OCR_REMOTE_TOKEN=(Get-Content -LiteralPath $RemoteOcrTokenFile -Raw).Trim()
    $env:LEXORA_REAL_REMOTE_OCR_TEST='1'
  }
  $env:LEXORA_AUTH_MODE='developer'
  $env:POSTGRES_PASSWORD=$credential
  $env:POSTGRES_DB='lexora_ingestion_fixture'
  $container=(docker run --pull=never --rm -d --name $name --label 'purpose=lexora-blob-browser-synthetic-test' -p '127.0.0.1::5432' -e POSTGRES_PASSWORD -e POSTGRES_DB pgvector/pgvector:pg16)
  if($LASTEXITCODE -ne 0 -or !$container){throw 'Synthetic DB could not start; cache pgvector/pgvector:pg16 first.'}
  $container=$container.Trim()
  $portText=(docker port $container '5432/tcp' | Select-Object -First 1)
  if($portText -notmatch '^127\.0\.0\.1:(\d+)$'){throw 'Synthetic DB is not loopback-only'}
  $port=[int]$Matches[1]
  for($i=0;$i -lt 50;$i++){
    docker exec $container pg_isready -U postgres -d lexora_ingestion_fixture *> $null
    if($LASTEXITCODE -eq 0){break}
    Start-Sleep -Milliseconds 500
  }
  if($i -eq 50){throw 'Synthetic DB did not start'}
  $env:DATABASE_URL='postgresql://postgres:'+$credential+'@127.0.0.1:'+$port+'/lexora_ingestion_fixture'
  $env:DATABASE_MIGRATION_URL=$env:DATABASE_URL
  npm run db:migrate
  if($LASTEXITCODE -ne 0){throw 'Isolated migration failed'}
  npm run build
  if($LASTEXITCODE -ne 0){throw 'API build failed'}
  node --test tests/blob.browser.integration.test.mjs
  if($LASTEXITCODE -ne 0){throw 'Browser fixture failed'}
} finally {
  if($container){
    $meta=(docker inspect $container | Out-String | ConvertFrom-Json)[0]
    if($meta.Name -eq "/$name" -and $meta.Config.Labels.purpose -eq "lexora-blob-browser-synthetic-test" -and $meta.HostConfig.PortBindings.'5432/tcp'[0].HostIp -eq "127.0.0.1"){
      docker rm -f -v $container *> $null
      Write-Output 'Synthetic PostgreSQL fixture removed.'
    }
  }
  if(Test-Path -LiteralPath $temp){
    $checked=(Resolve-Path -LiteralPath $temp).Path
    if($checked -eq (Join-Path $tempRoot ($name+'-tooling'))){
      Remove-Item -LiteralPath $checked -Recurse -Force
    }
  }
}



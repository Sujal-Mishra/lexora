param()
$ErrorActionPreference='Stop'
Set-Location (Join-Path $PSScriptRoot '..')
$name='lexora-worker-receipt-fixture-'+[Guid]::NewGuid().ToString('N')
$credential=[Guid]::NewGuid().ToString('N')
$container=$null
try {
  $env:POSTGRES_PASSWORD=$credential
  $env:POSTGRES_DB='lexora_ingestion_fixture'
  $container=(docker run --pull=never --rm -d --name $name --label 'purpose=lexora-worker-receipt-fixture' -p '127.0.0.1::5432' -e POSTGRES_PASSWORD -e POSTGRES_DB pgvector/pgvector:pg16)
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
  $env:LEXORA_ISOLATED_INGESTION_TEST='1'
  npm run db:migrate
  if($LASTEXITCODE -ne 0){throw 'Isolated migration failed'}
  npm run build
  if($LASTEXITCODE -ne 0){throw 'API build failed'}
  node --test tests/job-receipt.integration.test.mjs
  if($LASTEXITCODE -ne 0){throw 'Receipt fixture failed'}
} finally {
  if($container){
    $meta=(docker inspect $container | Out-String | ConvertFrom-Json)[0]
    if($meta.Name -eq "/$name" -and $meta.Config.Labels.purpose -eq "lexora-worker-receipt-fixture" -and $meta.HostConfig.PortBindings.'5432/tcp'[0].HostIp -eq "127.0.0.1"){
      docker rm -f -v $container *> $null
      Write-Output 'Synthetic PostgreSQL receipt fixture removed.'
    }
  }
}


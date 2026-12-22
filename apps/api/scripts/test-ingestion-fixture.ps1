# Run inside apps/api or directly from any working directory.
$ErrorActionPreference='Stop'
Push-Location (Join-Path $PSScriptRoot '..')
$name='lexora-ingestion-fixture-'+[Guid]::NewGuid().ToString('N')
$credential=[Guid]::NewGuid().ToString('N')
$env:POSTGRES_PASSWORD=$credential
$env:POSTGRES_DB='lexora_ingestion_fixture'
$container=$null
try {
  $container=(docker run --pull=never --rm -d --name $name --label 'purpose=lexora-ingestion-synthetic-test' -p '127.0.0.1::5432' -e POSTGRES_PASSWORD -e POSTGRES_DB pgvector/pgvector:pg16)
  if($LASTEXITCODE -ne 0 -or !$container){throw 'Synthetic container could not start; cache the pgvector PG16 image independently.'}
  $container=$container.Trim()
  Write-Output 'Isolated local PostgreSQL fixture started (no Neon access)'
  $portText=(docker port $container '5432/tcp' | Select-Object -First 1)
  if($portText -notmatch '^127\.0\.0\.1:(\d+)$'){throw 'Synthetic database was not bound to loopback'}
  $port=[int]$Matches[1]
  for($i=0;$i -lt 50;$i++){
    docker exec $container pg_isready -U postgres -d lexora_ingestion_fixture *> $null
    if($LASTEXITCODE -eq 0){break}
    Start-Sleep -Milliseconds 500
  }
  if($i -eq 50){throw 'Synthetic fixture database did not start'}
  $env:DATABASE_URL='postgresql://postgres:'+$credential+'@127.0.0.1:'+$port+'/lexora_ingestion_fixture'
  $env:DATABASE_MIGRATION_URL=$env:DATABASE_URL
  $env:LEXORA_ISOLATED_INGESTION_TEST='1'
  $env:LEXORA_AUTH_MODE='public'
  $env:LEXORA_STORAGE_MODE='local'
  npm run db:migrate
  if($LASTEXITCODE -ne 0){throw 'Isolated migration failed'}
  npm run build
  if($LASTEXITCODE -ne 0){throw 'Build failed'}
  node --test --test-concurrency=1 tests/phase1.integration.test.mjs tests/developer-auth.policy.test.mjs tests/developer-auth.integration.test.mjs
  if($LASTEXITCODE -ne 0){throw 'One or more isolated test suites failed'}
} finally {
  if($container){
    $expected=(docker inspect --format '{{.Name}} {{index .Config.Labels "purpose"}}' $container 2>$null)
    if($expected -eq "/$name lexora-ingestion-synthetic-test"){
      docker rm -f -v $container *> $null
      Write-Output 'Synthetic fixture container removed.'
    }
  }
  Remove-Item Env:POSTGRES_PASSWORD,Env:POSTGRES_DB,Env:DATABASE_URL,Env:DATABASE_MIGRATION_URL,Env:LEXORA_ISOLATED_INGESTION_TEST -ErrorAction SilentlyContinue
  Pop-Location
}



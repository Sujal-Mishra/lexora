param([string]$ChromeExecutable='C:\Program Files\Google\Chrome\Application\chrome.exe')
$ErrorActionPreference='Stop'
Set-Location (Join-Path $PSScriptRoot '..')
if(!(Test-Path -LiteralPath $ChromeExecutable -PathType Leaf)){throw 'Chrome executable unavailable.'}
$name='lexora-draft-browser-fixture-'+[Guid]::NewGuid().ToString('N')
$tempRoot=(Resolve-Path -LiteralPath ([System.IO.Path]::GetTempPath())).Path.TrimEnd('\')
$temp=Join-Path $tempRoot ($name+'-tooling')
$credential=[Guid]::NewGuid().ToString('N')
$container=$null
try{
  New-Item -ItemType Directory -Path $temp|Out-Null
  Set-Content -LiteralPath (Join-Path $temp 'package.json') -Value '{"name":"lexora-draft-browser-fixture","private":true}'
  npm install --prefix $temp --save-exact playwright-core@1.66.1 --ignore-scripts --no-audit --no-fund
  if($LASTEXITCODE -ne 0){throw 'Browser fixture dependency failed'}
  $env:LEXORA_BROWSER_DRIVER=Join-Path $temp 'node_modules\playwright-core\index.mjs'
  $env:LEXORA_CHROME_EXECUTABLE=$ChromeExecutable
  $env:LEXORA_ISOLATED_DRAFT_TEST='1'
  $env:LEXORA_STORAGE_MODE='local'
  $env:UPLOADS_DIR=Join-Path $temp 'uploads'
  $env:LEXORA_AUTH_MODE='developer'
  $env:POSTGRES_PASSWORD=$credential;$env:POSTGRES_DB='lexora_draft_fixture'
  $container=(docker run --pull=never --rm -d --name $name --label 'purpose=lexora-draft-browser-synthetic-test' -p '127.0.0.1::5432' -e POSTGRES_PASSWORD -e POSTGRES_DB pgvector/pgvector:pg16)
  if($LASTEXITCODE -ne 0 -or !$container){throw 'Disposable DB could not start'}
  $container=$container.Trim()
  $portText=(docker port $container '5432/tcp'|Select-Object -First 1)
  if($portText -notmatch '^127\.0\.0\.1:(\d+)$'){throw 'Fixture database must bind only to loopback'}
  $port=[int]$Matches[1]
  for($i=0;$i -lt 50;$i++){docker exec $container pg_isready -U postgres -d lexora_draft_fixture *> $null;if($LASTEXITCODE -eq 0){break};Start-Sleep -Milliseconds 500}
  if($i -eq 50){throw 'Disposable DB could not start'}
  $env:DATABASE_URL='postgresql://postgres:'+$credential+'@127.0.0.1:'+$port+'/lexora_draft_fixture'
  $env:DATABASE_MIGRATION_URL=$env:DATABASE_URL
  npm run db:migrate;if($LASTEXITCODE -ne 0){throw 'Disposable migration failed'}
  npm run build;if($LASTEXITCODE -ne 0){throw 'API build failed'}
  node --test tests/drafts.browser.integration.test.mjs
  if($LASTEXITCODE -ne 0){throw 'Draft browser fixture failed'}
}finally{
  if($container){$meta=(docker inspect $container|Out-String|ConvertFrom-Json)[0];if($meta.Name -eq "/$name" -and $meta.Config.Labels.purpose -eq 'lexora-draft-browser-synthetic-test' -and $meta.HostConfig.PortBindings.'5432/tcp'[0].HostIp -eq '127.0.0.1'){docker rm -f -v $container *> $null;Write-Output 'Synthetic PostgreSQL fixture removed.'}}
  if(Test-Path -LiteralPath $temp){$checked=(Resolve-Path -LiteralPath $temp).Path;if($checked -eq (Join-Path $tempRoot ($name+'-tooling'))){Remove-Item -LiteralPath $checked -Recurse -Force;Write-Output 'Synthetic browser fixture files removed.'}}
}


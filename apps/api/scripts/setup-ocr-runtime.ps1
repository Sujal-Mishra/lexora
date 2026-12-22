# Reproduce the pinned local Windows development runtime without modifying PATH/registry.
$ErrorActionPreference='Stop'
$root=Join-Path (Split-Path $PSScriptRoot -Parent) '.ocr-runtime'
$downloads=Join-Path $root 'downloads';$unpack=Join-Path $root '7zip';$runtime=Join-Path $root 'tesseract';$data=Join-Path $root 'tessdata_best'
New-Item -ItemType Directory -Force -Path $downloads,$unpack,$runtime,$data | Out-Null
function FetchVerified([string]$url,[string]$path,[string]$sha){
  if(!(Test-Path -LiteralPath $path) -or (Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash.ToLowerInvariant() -ne $sha){
    curl.exe -fL --retry 2 --output "$path.part" $url
    if($LASTEXITCODE -ne 0){throw 'Pinned download failed'}
    if((Get-FileHash -LiteralPath "$path.part" -Algorithm SHA256).Hash.ToLowerInvariant() -ne $sha){throw 'Pinned file SHA-256 mismatch'}
    Move-Item -LiteralPath "$path.part" -Destination $path -Force
  }
}
$zr=Join-Path $downloads '7zr.exe';$z=Join-Path $downloads '7z2606-x64.exe';$t=Join-Path $downloads 'tesseract-5.5.6.exe'
FetchVerified 'https://github.com/ip7z/7zip/releases/download/26.06/7zr.exe' $zr 'e80db2dad715a6c5adabe292d31ed54e11f4e9b99ca349827b50573b175891bc'
FetchVerified 'https://github.com/ip7z/7zip/releases/download/26.06/7z2606-x64.exe' $z '9b697f65ecc2d9b0152f5ee96d72dde522a7827690349d9307935dacf40f42ec'
& $zr x $z "-o$unpack" -y | Out-Null;if($LASTEXITCODE -ne 0){throw 'Could not unpack verified 7-Zip utility'}
$seven=Join-Path $unpack '7z.exe';if(!(Test-Path -LiteralPath $seven -PathType Leaf)){throw 'Missing extracted 7-Zip utility'}
FetchVerified 'https://github.com/tesseract-ocr/tesseract/releases/download/5.5.6/tesseract-ocr-w64-setup-5.5.6.20261219.exe' $t '094084a2c183be3b2d834ae5e15a942ebb85695ea164b1364e50d650c931d7e8'
& $seven x $t "-o$runtime" -y | Out-Null;if($LASTEXITCODE -ne 0){throw 'Could not unpack verified Tesseract installer'}
$commit='e12c65a915945e4c28e237a9b52bc4a8f39a0cec'
$hashes=@{eng='8280aed0782fe27257a68ea10fe7ef324ca0f8d85bd2fd145d1c2b560bcb66ba';hin='bd2e65a2184af08a167b0be2439e91fa5edbc4394399ca2f692b843ae26e78d6'}
foreach($lang in @('eng','hin')){
  $model="$lang.traineddata"
  FetchVerified "https://raw.githubusercontent.com/tesseract-ocr/tessdata_best/$commit/$model" (Join-Path $data $model) $hashes[$lang]
}
& (Join-Path $runtime 'tesseract.exe') --version | Select-Object -First 2
if($LASTEXITCODE -ne 0){throw 'Native Tesseract runtime cannot start'}
Write-Output 'Pinned local native OCR runtime prepared. Run npm --prefix apps/api run ocr:check from repository root.'


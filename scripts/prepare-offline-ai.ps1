[CmdletBinding()]
param(
    [switch] $VerifyOnly,
    [ValidateSet('huggingface.co','hf-mirror.com')]
    [string] $ModelHost = 'huggingface.co',
    [string] $BuildPython = 'python'
)

$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot
$bundle = Join-Path $repo 'assets/ai-runtime'
$manifest = Get-Content -LiteralPath (Join-Path $bundle 'manifest.json') -Raw | ConvertFrom-Json
$modelDir = Join-Path $bundle 'models'
$pythonDir = Join-Path $bundle 'python'
$runtime = Join-Path $pythonDir 'python.exe'
$staging = Join-Path $repo 'target/offline-ai-staging'

function Test-Hash([string] $Path, [string] $Hash) {
    (Test-Path -LiteralPath $Path -PathType Leaf) -and
        ((Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash -eq $Hash)
}

function Install-VerifiedFile($Artifact, [string] $Destination) {
    if (Test-Hash $Destination $Artifact.sha256) { return }
    if ($VerifyOnly) { throw "Missing or mismatched asset $Destination" }
    $url = $Artifact.url.Replace('https://huggingface.co/', "https://$ModelHost/")
    $temporary = Join-Path $staging ([IO.Path]::GetRandomFileName())
    & curl.exe --fail --silent --show-error --location --connect-timeout 10 --retry 2 --output $temporary $url
    if ($LASTEXITCODE -ne 0 -or -not (Test-Hash $temporary $Artifact.sha256)) {
        throw "Unable to download a verified copy of $Destination"
    }
    New-Item -ItemType Directory -Force -Path (Split-Path -Parent $Destination) | Out-Null
    Move-Item -LiteralPath $temporary -Destination $Destination -Force
}

if (-not $VerifyOnly) {
    New-Item -ItemType Directory -Force -Path $staging | Out-Null
    $pythonZip = Join-Path $staging 'python-3.13.14-embed-amd64.zip'
    Install-VerifiedFile $manifest.python $pythonZip
    & $BuildPython -c 'import struct, sys; assert sys.version_info[:2] == (3, 13) and struct.calcsize("P") == 8'
    if ($LASTEXITCODE -ne 0) { throw 'Preparing the runtime requires Windows x64 Python 3.13 with pip.' }
    Expand-Archive -LiteralPath $pythonZip -DestinationPath $pythonDir -Force
    $packages = $manifest.packages
    & $BuildPython -m pip --disable-pip-version-check install --target $pythonDir --only-binary=:all: --no-compile --upgrade @packages
    if ($LASTEXITCODE -ne 0) { throw 'Could not stage the offline Python packages.' }
    Set-Content -LiteralPath (Join-Path $pythonDir 'python313._pth') -Encoding ascii -Value @('python313.zip', '.')
}
foreach ($entry in $manifest.models.PSObject.Properties) {
    Install-VerifiedFile $entry.Value (Join-Path $modelDir $entry.Name)
}

$status = '{"request":{"kind":"status"}}' | & $runtime -I -B -u (Join-Path $bundle 'worker.py') $modelDir | ConvertFrom-Json
if ($LASTEXITCODE -ne 0 -or -not ($status.object -and $status.semantic -and $status.depth)) {
    throw 'The staged runtime could not report all offline AI model groups.'
}
Write-Host "Verified offline AI runtime and model hashes in $bundle"

param(
    [int]$Port = 8765,
    [switch]$NoBrowser
)

$ErrorActionPreference = "Stop"
$ServerPy = Join-Path $PSScriptRoot "server.py"

$Candidates = @()
$Candidates += Join-Path $PSScriptRoot ".venv\Scripts\python.exe"
if ($env:APPDATA) {
    $Candidates += Join-Path $env:APPDATA "uv\tools\markitdown\Scripts\python.exe"
}
$PathPython = Get-Command python -ErrorAction SilentlyContinue
if ($PathPython) {
    $Candidates += $PathPython.Source
}

$PythonExe = $null
foreach ($Candidate in $Candidates) {
    if ($Candidate -and (Test-Path $Candidate)) {
        & $Candidate -c "import markitdown" 2>$null
        if ($LASTEXITCODE -eq 0) {
            $PythonExe = $Candidate
            break
        }
    }
}

if (-not $PythonExe) {
    Write-Error "Could not find a Python environment with 'markitdown' installed. See README.md for setup instructions."
    exit 1
}

$ArgsList = @($ServerPy, "--port", "$Port")
if ($NoBrowser) {
    $ArgsList += "--no-browser"
}

& $PythonExe @ArgsList

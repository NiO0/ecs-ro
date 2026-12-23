# Every check to run before committing:
#
#   powershell -ExecutionPolicy Bypass -File tools\check.ps1
#
# Formatting, clippy (warnings fail), the tests and the Blender add-on's tests. The tests include
# `validate::tests::assets_are_valid`, which checks the same content files as `--validate`.
# All steps run even if one fails; the exit code is 1 if any did. The add-on's tests need
# Python 3 and are reported as skipped without it.

Set-Location (Split-Path $PSScriptRoot -Parent)
$results = @()

function Invoke-Check($Name, $Exe, $Arguments) {
    Write-Host "`n== $Name" -ForegroundColor Cyan
    & $Exe @Arguments | Out-Host
    $passed = $LASTEXITCODE -eq 0
    [pscustomobject]@{ Name = $Name; Result = if ($passed) { 'ok' } else { 'FAILED' } }
}

# A real Python 3. (Windows' own `python` may be a shortcut to the Store, which can't run anything.)
function Find-Python {
    foreach ($name in 'py', 'python3', 'python') {
        if (Get-Command $name -ErrorAction SilentlyContinue) {
            $version = & $name -c 'import sys; print(sys.version_info[0])' 2>$null
            if ($LASTEXITCODE -eq 0 -and $version -eq '3') { return $name }
        }
    }
}

$results += Invoke-Check 'Formatting' 'cargo' @('fmt', '--', '--check')
$results += Invoke-Check 'Clippy' 'cargo' @('clippy', '--all-targets', '--', '-D', 'warnings')
$results += Invoke-Check 'Tests and content files' 'cargo' @('test')

$python = Find-Python
if ($python) {
    $results += Invoke-Check 'Blender add-on tests' $python @('-B', 'tools/blender/tests/test_pure.py')
} else {
    $results += [pscustomobject]@{ Name = 'Blender add-on tests'; Result = 'SKIPPED (no Python 3)' }
}

Write-Host "`n== Summary" -ForegroundColor Cyan
foreach ($r in $results) {
    $color = switch -Wildcard ($r.Result) { 'ok' { 'Green' } 'FAILED' { 'Red' } default { 'Yellow' } }
    Write-Host ('{0,-26}{1}' -f $r.Name, $r.Result) -ForegroundColor $color
}
if ($results.Result -contains 'FAILED') { exit 1 }
exit 0

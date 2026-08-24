[CmdletBinding()]
param(
    [string] $ToolsRoot = [Environment]::GetEnvironmentVariable('RBX_CONTROL_TOOLS_ROOT', 'Process')
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'lib\workspace-paths.ps1')

function Get-RepositoryRoot {
    $candidate = Join-Path -Path $PSScriptRoot -ChildPath '..'
    $resolved = (Resolve-Path -LiteralPath $candidate -ErrorAction Stop).Path
    if (-not (Test-Path -LiteralPath (Join-Path $resolved 'package.json') -PathType Leaf)) {
        throw "Repository root does not contain package.json: $resolved"
    }
    return $resolved
}

function Resolve-ToolsRoot {
    param(
        [Parameter(Mandatory = $true)][string] $RepositoryRoot,
        [string] $ConfiguredToolsRoot
    )

    if (-not [string]::IsNullOrWhiteSpace($ConfiguredToolsRoot)) {
        return Resolve-RbxControlAbsoluteLocalPath -Path $ConfiguredToolsRoot -DisplayName 'The tools-root override'
    }

    $configuredWorkspaceRoot = [Environment]::GetEnvironmentVariable('RBX_CONTROL_WORKSPACE_ROOT', 'Process')
    if ([string]::IsNullOrWhiteSpace($configuredWorkspaceRoot)) {
        $workspaceRoot = Split-Path -Parent $RepositoryRoot
    }
    else {
        $workspaceRoot = Resolve-RbxControlAbsoluteLocalPath -Path $configuredWorkspaceRoot -DisplayName 'RBX_CONTROL_WORKSPACE_ROOT'
    }
    return [IO.Path]::GetFullPath((Join-Path $workspaceRoot 'Tools'))
}

function Add-ProcessPathEntry {
    param([Parameter(Mandatory = $true)][string] $Path)

    if (-not (Test-Path -LiteralPath $Path -PathType Container)) {
        throw "Required tool directory is missing: $Path"
    }
    $separator = [string][IO.Path]::PathSeparator
    $entries = @($env:PATH -split [Regex]::Escape($separator))
    if ($entries -notcontains $Path) {
        $env:PATH = $Path + $separator + $env:PATH
    }
}

function Invoke-CheckedCommand {
    param(
        [Parameter(Mandatory = $true)][string] $FilePath,
        [Parameter(Mandatory = $true)][string[]] $Arguments,
        [Parameter(Mandatory = $true)][string] $Description
    )

    Write-Host "==> $Description"
    & $FilePath @Arguments
    $nativeExitCode = $LASTEXITCODE
    if ($nativeExitCode -ne 0) {
        throw "$Description failed with exit code $nativeExitCode."
    }
}

$repositoryRoot = Get-RepositoryRoot
$resolvedToolsRoot = Resolve-ToolsRoot -RepositoryRoot $repositoryRoot -ConfiguredToolsRoot $ToolsRoot
$nodeHome = Join-Path $resolvedToolsRoot 'node-v24.19.0-win-x64'
$cargoHome = Join-Path $resolvedToolsRoot 'cargo'
$rustupHome = Join-Path $resolvedToolsRoot 'rustup'
$npmPath = Join-Path $nodeHome 'npm.cmd'
$testScript = Join-Path $PSScriptRoot 'test-all.ps1'
$previousPath = [Environment]::GetEnvironmentVariable('PATH', 'Process')
$previousCargoHome = [Environment]::GetEnvironmentVariable('CARGO_HOME', 'Process')
$previousRustupHome = [Environment]::GetEnvironmentVariable('RUSTUP_HOME', 'Process')
$exitCode = 0

try {
    if (-not (Test-Path -LiteralPath $npmPath -PathType Leaf)) {
        throw "Verified project-local npm launcher is missing: $npmPath"
    }
    if (-not (Test-Path -LiteralPath $testScript -PathType Leaf)) {
        throw "Validation script is missing: $testScript"
    }

    $env:CARGO_HOME = $cargoHome
    $env:RUSTUP_HOME = $rustupHome
    Add-ProcessPathEntry -Path (Join-Path $cargoHome 'bin')
    Add-ProcessPathEntry -Path $nodeHome

    Push-Location -LiteralPath $repositoryRoot
    try {
        # npm audit returns nonzero for any known vulnerability at its default low threshold.
        # Network, registry, and malformed-report failures also stop packaging (fail closed).
        Invoke-CheckedCommand -FilePath $npmPath -Arguments @('audit', '--audit-level=low') -Description 'Audit every production and development npm dependency'

        Write-Host '==> Run the complete validation gate'
        & $testScript -ToolsRoot $resolvedToolsRoot
        $testExitCode = $LASTEXITCODE
        if ($testExitCode -ne 0) {
            throw "Complete validation gate failed with exit code $testExitCode."
        }

        Invoke-CheckedCommand -FilePath $npmPath -Arguments @('run', 'dist:win') -Description 'Build Windows NSIS and ZIP packages'
    }
    finally {
        Pop-Location
    }
}
catch {
    [Console]::Error.WriteLine("Windows packaging aborted: $($_.Exception.Message)")
    $exitCode = 1
}
finally {
    [Environment]::SetEnvironmentVariable('PATH', $previousPath, 'Process')
    [Environment]::SetEnvironmentVariable('CARGO_HOME', $previousCargoHome, 'Process')
    [Environment]::SetEnvironmentVariable('RUSTUP_HOME', $previousRustupHome, 'Process')
}

exit $exitCode

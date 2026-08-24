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
    $exitCode = $LASTEXITCODE
    if ($exitCode -ne 0) {
        throw "$Description failed with exit code $exitCode."
    }
}

$repositoryRoot = Get-RepositoryRoot
$resolvedToolsRoot = Resolve-ToolsRoot -RepositoryRoot $repositoryRoot -ConfiguredToolsRoot $ToolsRoot
$nodeHome = Join-Path $resolvedToolsRoot 'node-v24.19.0-win-x64'
$cargoHome = Join-Path $resolvedToolsRoot 'cargo'
$rustupHome = Join-Path $resolvedToolsRoot 'rustup'
$nodePath = Join-Path $nodeHome 'node.exe'
$npmPath = Join-Path $nodeHome 'npm.cmd'
$previousPath = [Environment]::GetEnvironmentVariable('PATH', 'Process')
$previousCargoHome = [Environment]::GetEnvironmentVariable('CARGO_HOME', 'Process')
$previousRustupHome = [Environment]::GetEnvironmentVariable('RUSTUP_HOME', 'Process')
$exitCode = 0

try {
    if (-not (Test-Path -LiteralPath $nodePath -PathType Leaf)) {
        throw "Verified project-local Node.js executable is missing: $nodePath"
    }
    if (-not (Test-Path -LiteralPath $npmPath -PathType Leaf)) {
        throw "Verified project-local npm launcher is missing: $npmPath"
    }

    $env:CARGO_HOME = $cargoHome
    $env:RUSTUP_HOME = $rustupHome
    Add-ProcessPathEntry -Path (Join-Path $cargoHome 'bin')
    Add-ProcessPathEntry -Path $nodeHome

    Push-Location -LiteralPath $repositoryRoot
    try {
        Invoke-CheckedCommand -FilePath $nodePath -Arguments @('--version') -Description 'Verify project-local Node.js'
        Invoke-CheckedCommand -FilePath $npmPath -Arguments @('--version') -Description 'Verify project-local npm'
        Invoke-CheckedCommand -FilePath $npmPath -Arguments @('ci', '--ignore-scripts', '--no-audit', '--no-fund') -Description 'Install lockfile-pinned npm dependencies without lifecycle scripts'

        $electronInstaller = Join-Path $repositoryRoot 'node_modules\electron\install.js'
        if (-not (Test-Path -LiteralPath $electronInstaller -PathType Leaf)) {
            throw "The lockfile install did not provide Electron's reviewed installer: $electronInstaller"
        }
        Invoke-CheckedCommand -FilePath $nodePath -Arguments @($electronInstaller) -Description 'Run Electron checksum-verifying artifact installer'

        $iconGenerator = Join-Path $repositoryRoot 'scripts\generate-icons.mjs'
        if (-not (Test-Path -LiteralPath $iconGenerator -PathType Leaf)) {
            throw "Reviewed icon generator is missing: $iconGenerator"
        }
        Invoke-CheckedCommand -FilePath $nodePath -Arguments @($iconGenerator) -Description 'Generate deterministic local product icons'

        Write-Host 'Setup completed. Run scripts\doctor.ps1 before development; setup does not claim that optional external tools or packaging are ready.'
    }
    finally {
        Pop-Location
    }
}
catch {
    [Console]::Error.WriteLine("Setup failed: $($_.Exception.Message)")
    $exitCode = 1
}
finally {
    [Environment]::SetEnvironmentVariable('PATH', $previousPath, 'Process')
    [Environment]::SetEnvironmentVariable('CARGO_HOME', $previousCargoHome, 'Process')
    [Environment]::SetEnvironmentVariable('RUSTUP_HOME', $previousRustupHome, 'Process')
}

exit $exitCode

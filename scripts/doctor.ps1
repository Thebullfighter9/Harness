[CmdletBinding()]
param(
    [switch] $Json,
    [string] $ToolsRoot = [Environment]::GetEnvironmentVariable('RBX_CONTROL_TOOLS_ROOT', 'Process')
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'lib\workspace-paths.ps1')

function Get-RepositoryRoot {
    $candidate = Join-Path -Path $PSScriptRoot -ChildPath '..'
    $resolved = (Resolve-Path -LiteralPath $candidate -ErrorAction Stop).Path
    if (-not (Test-Path -LiteralPath (Join-Path $resolved 'Cargo.toml') -PathType Leaf)) {
        throw "Repository root does not contain Cargo.toml: $resolved"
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

function Find-FirstFile {
    param([Parameter(Mandatory = $true)][string[]] $Candidates)

    foreach ($candidate in $Candidates) {
        if ([string]::IsNullOrWhiteSpace($candidate)) {
            continue
        }
        if (Test-Path -LiteralPath $candidate -PathType Leaf) {
            return (Resolve-Path -LiteralPath $candidate).Path
        }
    }
    return $null
}

function Get-CommandPath {
    param([Parameter(Mandatory = $true)][string[]] $Names)

    foreach ($name in $Names) {
        $command = Get-Command -Name $name -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
        if ($null -ne $command) {
            return $command.Source
        }
    }
    return $null
}

function Get-RustNativeToolReport {
    param(
        [Parameter(Mandatory = $true)][string] $RustcPath,
        [Parameter(Mandatory = $true)][string] $DllToolPath
    )

    $versionOutput = @(& $RustcPath '-vV' 2>&1)
    if ($LASTEXITCODE -ne 0) {
        throw "rustc -vV failed: $($versionOutput -join ' ')"
    }
    $hostLine = $versionOutput | Where-Object { $_ -match '^host:\s+' } | Select-Object -First 1
    if ($null -eq $hostLine) {
        throw 'rustc -vV did not report a host triple.'
    }
    $hostTriple = ([string]$hostLine -replace '^host:\s+', '').Trim()

    $sysrootOutput = @(& $RustcPath '--print' 'sysroot' 2>&1)
    if ($LASTEXITCODE -ne 0 -or $sysrootOutput.Count -eq 0) {
        throw "rustc --print sysroot failed: $($sysrootOutput -join ' ')"
    }
    $sysroot = ([string]$sysrootOutput[0]).Trim()
    $targetBin = Join-Path $sysroot "lib\rustlib\$hostTriple\bin"
    $selfContainedBin = Join-Path $targetBin 'self-contained'

    if ($hostTriple -like '*-windows-gnu') {
        $driver = Get-CommandPath -Names @('gcc.exe', 'cc.exe', 'clang.exe')
        if ($null -eq $driver -and (Test-Path -LiteralPath $selfContainedBin -PathType Container)) {
            $driver = Get-ChildItem -LiteralPath $selfContainedBin -Filter '*-gcc.exe' -File -ErrorAction SilentlyContinue |
                Select-Object -First 1 -ExpandProperty FullName
        }
        $linker = Get-CommandPath -Names @('ld.exe', 'rust-lld.exe')
        if ($null -eq $linker) {
            $linker = Find-FirstFile -Candidates @(
                (Join-Path $selfContainedBin 'ld.exe'),
                (Join-Path $targetBin 'rust-lld.exe')
            )
        }
        return [PSCustomObject]@{
            HostTriple = $hostTriple
            Driver = $driver
            Linker = $linker
            ImportLibraryTool = (Find-FirstFile -Candidates @($DllToolPath))
            ImportLibraryToolRequired = $true
        }
    }

    if ($hostTriple -like '*-windows-msvc') {
        return [PSCustomObject]@{
            HostTriple = $hostTriple
            Driver = $RustcPath
            Linker = (Get-CommandPath -Names @('link.exe', 'lld-link.exe'))
            ImportLibraryTool = $null
            ImportLibraryToolRequired = $false
        }
    }

    return [PSCustomObject]@{
        HostTriple = $hostTriple
        Driver = (Get-CommandPath -Names @('cc', 'gcc', 'clang'))
        Linker = (Get-CommandPath -Names @('ld', 'rust-lld'))
        ImportLibraryTool = $null
        ImportLibraryToolRequired = $false
    }
}

function Write-NativeToolReport {
    param([Parameter(Mandatory = $true)] $Report)

    [Console]::Error.WriteLine("Rust host: $($Report.HostTriple)")
    if ($null -ne $Report.Driver) {
        [Console]::Error.WriteLine("Rust compiler driver: ready ($($Report.Driver))")
    }
    else {
        [Console]::Error.WriteLine('Rust compiler driver: missing')
    }
    if ($null -ne $Report.Linker) {
        [Console]::Error.WriteLine("Rust linker: ready ($($Report.Linker))")
    }
    else {
        [Console]::Error.WriteLine('Rust linker: missing')
    }
    if ($Report.ImportLibraryToolRequired) {
        if ($null -ne $Report.ImportLibraryTool) {
            [Console]::Error.WriteLine("Rust import-library tool: ready ($($Report.ImportLibraryTool))")
        }
        else {
            [Console]::Error.WriteLine('Rust import-library tool: missing (the GNU host cannot link raw Windows DLL imports)')
        }
    }
    else {
        [Console]::Error.WriteLine('Rust import-library tool: not separately required for this host')
    }
}

$repositoryRoot = Get-RepositoryRoot
$resolvedToolsRoot = Resolve-ToolsRoot -RepositoryRoot $repositoryRoot -ConfiguredToolsRoot $ToolsRoot
$nodeHome = Join-Path $resolvedToolsRoot 'node-v24.19.0-win-x64'
$cargoHome = Join-Path $resolvedToolsRoot 'cargo'
$rustupHome = Join-Path $resolvedToolsRoot 'rustup'
$cargoPath = Join-Path $cargoHome 'bin\cargo.exe'
$rustcPath = Join-Path $cargoHome 'bin\rustc.exe'
$llvmDlltoolPath = Join-Path $resolvedToolsRoot 'llvm-dlltool-22.1.8\bin\llvm-dlltool.exe'
$previousPath = [Environment]::GetEnvironmentVariable('PATH', 'Process')
$previousCargoHome = [Environment]::GetEnvironmentVariable('CARGO_HOME', 'Process')
$previousRustupHome = [Environment]::GetEnvironmentVariable('RUSTUP_HOME', 'Process')
$previousGnuRustFlags = [Environment]::GetEnvironmentVariable('CARGO_TARGET_X86_64_PC_WINDOWS_GNU_RUSTFLAGS', 'Process')
$exitCode = 0

try {
    if (-not (Test-Path -LiteralPath $cargoPath -PathType Leaf)) {
        throw "Verified project-local Cargo executable is missing: $cargoPath"
    }
    if (-not (Test-Path -LiteralPath $rustcPath -PathType Leaf)) {
        throw "Verified project-local rustc executable is missing: $rustcPath"
    }
    if (-not (Test-Path -LiteralPath $llvmDlltoolPath -PathType Leaf)) {
        throw "Verified project-local LLVM dlltool is missing: $llvmDlltoolPath"
    }

    $env:CARGO_HOME = $cargoHome
    $env:RUSTUP_HOME = $rustupHome
    $env:CARGO_TARGET_X86_64_PC_WINDOWS_GNU_RUSTFLAGS = "-C dlltool=$llvmDlltoolPath"
    Add-ProcessPathEntry -Path (Join-Path $cargoHome 'bin')
    Add-ProcessPathEntry -Path $nodeHome

    Push-Location -LiteralPath $repositoryRoot
    try {
        $nativeTools = Get-RustNativeToolReport -RustcPath $rustcPath -DllToolPath $llvmDlltoolPath
        Write-NativeToolReport -Report $nativeTools
        $nativeToolsReady = $null -ne $nativeTools.Driver -and $null -ne $nativeTools.Linker
        if ($nativeTools.ImportLibraryToolRequired -and $null -eq $nativeTools.ImportLibraryTool) {
            $nativeToolsReady = $false
        }

        $doctorArguments = @('run', '--quiet', '--bin', 'roblox-control', '--', 'doctor')
        if ($Json) {
            $doctorArguments += '--json'
        }
        & $cargoPath @doctorArguments
        $doctorExitCode = $LASTEXITCODE
        if ($doctorExitCode -ne 0) {
            $exitCode = $doctorExitCode
        }
        elseif (-not $nativeToolsReady) {
            $exitCode = 1
        }
    }
    finally {
        Pop-Location
    }
}
catch {
    [Console]::Error.WriteLine("Doctor failed: $($_.Exception.Message)")
    $exitCode = 1
}
finally {
    [Environment]::SetEnvironmentVariable('PATH', $previousPath, 'Process')
    [Environment]::SetEnvironmentVariable('CARGO_HOME', $previousCargoHome, 'Process')
    [Environment]::SetEnvironmentVariable('RUSTUP_HOME', $previousRustupHome, 'Process')
    [Environment]::SetEnvironmentVariable('CARGO_TARGET_X86_64_PC_WINDOWS_GNU_RUSTFLAGS', $previousGnuRustFlags, 'Process')
}

exit $exitCode

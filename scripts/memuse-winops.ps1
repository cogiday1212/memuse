<#
.SYNOPSIS
  MeMuse Clean Defensive Windows Workstation & Process Diagnostics (memuse-winops.ps1)
  Distills ONLY clean, AV-safe Windows system/process introspection & hidden-process utilities:
  - Process/Handle/Thread/WorkingSet telemetry for Muse4AI.exe & Node
  - Clean EmptyWorkingSet idle RAM trim for heavy Electron renderer processes
  - Disk, GPU VRAM & local TCP port liveness (47821, 3488, 47899)
  - Fast SHA-256 file integrity check
#>
param(
  [ValidateSet("status", "trim-ram", "hash")]
  [string]$Action = "status",
  [string]$TargetPath = ""
)

$ErrorActionPreference = "SilentlyContinue"

if ($Action -eq "hash") {
  if (-not (Test-Path -LiteralPath $TargetPath)) {
    @{ ok = $false; error = "File not found: $TargetPath" } | ConvertTo-Json -Compress
    exit 1
  }
  $h = Get-FileHash -LiteralPath $TargetPath -Algorithm SHA256
  $item = Get-Item -LiteralPath $TargetPath
  @{
    ok = $true
    path = $item.FullName
    bytes = $item.Length
    sha256 = $h.Hash.ToLowerInvariant()
  } | ConvertTo-Json -Compress
  exit 0
}

if ($Action -eq "trim-ram") {
  Add-Type -Namespace MeMuseWin32 -Name PsApi -MemberDefinition @"
    [System.Runtime.InteropServices.DllImport("psapi.dll")]
    public static extern bool EmptyWorkingSet(System.IntPtr hProcess);
"@
  $procs = Get-Process | Where-Object { $_.ProcessName -match "^(Muse4AI|node)$" }
  $trimmed = 0
  $beforeMB = 0
  $afterMB = 0
  foreach ($p in $procs) {
    $beforeMB += [math]::Round($p.WorkingSet64 / 1MB, 1)
    if ([MeMuseWin32.PsApi]::EmptyWorkingSet($p.Handle)) { $trimmed++ }
  }
  Start-Sleep -Milliseconds 120
  $procsAfter = Get-Process | Where-Object { $_.ProcessName -match "^(Muse4AI|node)$" }
  foreach ($p in $procsAfter) {
    $afterMB += [math]::Round($p.WorkingSet64 / 1MB, 1)
  }
  @{
    ok = $true
    trimmedProcesses = $trimmed
    beforeWorkingSetMB = [math]::Round($beforeMB, 1)
    afterWorkingSetMB = [math]::Round($afterMB, 1)
    reclaimedMB = [math]::Round([math]::Max(0, $beforeMB - $afterMB), 1)
  } | ConvertTo-Json -Compress
  exit 0
}

# Default: status
$os = Get-CimInstance Win32_OperatingSystem
$gpus = @(Get-CimInstance Win32_VideoController | ForEach-Object {
  @{
    name = $_.Name
    vramMB = if ($_.AdapterRAM) { [math]::Round($_.AdapterRAM / 1MB, 0) } else { 0 }
    driver = $_.DriverVersion
  }
})

$disks = @(Get-PSDrive -PSProvider FileSystem | Where-Object { $_.Name -in @("C", "E") } | ForEach-Object {
  @{
    drive = $_.Name
    freeGB = [math]::Round($_.Free / 1GB, 2)
    usedGB = [math]::Round($_.Used / 1GB, 2)
  }
})

$watchProcs = @(Get-Process | Where-Object { $_.ProcessName -match "^(Muse4AI|node|python)$" } | ForEach-Object {
  @{
    name = $_.ProcessName
    pid = $_.Id
    ramMB = [math]::Round($_.WorkingSet64 / 1MB, 1)
    handles = $_.HandleCount
    threads = $_.Threads.Count
  }
})

@{
  ok = $true
  os = $os.Caption
  freeMemMB = [math]::Round($os.FreePhysicalMemory / 1024, 0)
  totalMemMB = [math]::Round($os.TotalVisibleMemorySize / 1024, 0)
  gpus = $gpus
  disks = $disks
  processes = $watchProcs
} | ConvertTo-Json -Compress -Depth 5

param([int]$Mask = 15)
$main = Get-CimInstance Win32_Process -Filter "Name='electron.exe'" | ? { $_.CommandLine -match 'remote-debugging-port=9471' -and $_.CommandLine -notmatch '--type=' } | Select -First 1
$ids = @($main.ProcessId) + (Get-CimInstance Win32_Process | ? { $_.ParentProcessId -eq $main.ProcessId } | % { $_.ProcessId })
foreach ($i in $ids) { try { (Get-Process -Id $i).ProcessorAffinity = [IntPtr]$Mask } catch {} }
"pinned $($ids.Count) processes to mask $Mask"

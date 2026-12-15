$dir = $PSScriptRoot
Write-Host ''
Write-Host '  Uninstalling LocalMaxxer...'
Get-Process LocalMaxxer, lmx-engine -ErrorAction SilentlyContinue | Where-Object { $_.Path -and $_.Path.StartsWith($dir, [StringComparison]::OrdinalIgnoreCase) } | Stop-Process -Force -ErrorAction SilentlyContinue
$shell = New-Object -ComObject WScript.Shell
foreach ($p in @([Environment]::GetFolderPath('Programs'), [Environment]::GetFolderPath('Desktop'))) {
  $lnk = Join-Path $p 'LocalMaxxer.lnk'
  if (Test-Path $lnk) {
    $target = $shell.CreateShortcut($lnk).TargetPath
    if ($target -and $target.StartsWith($dir, [StringComparison]::OrdinalIgnoreCase)) { Remove-Item $lnk -ErrorAction SilentlyContinue }
  }
}
Remove-Item 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\LocalMaxxer' -Recurse -ErrorAction SilentlyContinue

$data = Join-Path $env:APPDATA 'LocalMaxxer'
$models = Join-Path $env:LOCALAPPDATA 'LocalMaxxer'
$custom = $null
try { $custom = (Get-Content (Join-Path $data 'settings.json') -Raw -ErrorAction Stop | ConvertFrom-Json).modelsDir } catch { }
$targets = @($data, $models) + @($custom | Where-Object { $_ })
Write-Host ''
Write-Host '  Your downloaded models, chats and settings are still on this PC:'
$targets | Where-Object { Test-Path $_ } | ForEach-Object { Write-Host "    $_" }
$answer = Read-Host '  Delete them too? This cannot be undone. [y/N]'
if ($answer -match '^(y|yes)$') {
  $targets | Where-Object { Test-Path $_ } | ForEach-Object { Remove-Item $_ -Recurse -Force -ErrorAction SilentlyContinue }
  Write-Host '  Deleted models, chats and settings.'
} else {
  Write-Host '  Kept them. Reinstalling picks them up again.'
}
Set-Location $env:TEMP
Start-Process cmd.exe -ArgumentList "/c timeout /t 3 /nobreak >nul & rmdir /s /q `"$dir`"" -WindowStyle Hidden
Write-Host '  LocalMaxxer was removed.'
Write-Host ''

$ErrorActionPreference = 'Stop'
$root = 'D:\Program Files\CAXA\CAXA 3D\2024'
$cfgBin = Join-Path $root 'bin\Ironcad.Addin.config'
$cfgCfg = Join-Path $root 'Config\Ironcad.Addin.config'
$bakBin = Join-Path $root 'bin\Ironcad.Addin.config.dshbak'

Write-Host '[1] restore bin\Ironcad.Addin.config from backup'
if (Test-Path $bakBin) {
    Copy-Item $bakBin $cfgBin -Force
    Remove-Item $bakBin -Force
    Write-Host '    restored'
} else {
    Write-Host '    no backup, will strip entry'
    $t = [IO.File]::ReadAllText($cfgBin, [Text.Encoding]::UTF8)
    $t = $t -replace '(?s)\s*<AddIn><identify></identify><inprocserver>DshShim\.dll</inprocserver>.*?</AddIn>', ''
    [IO.File]::WriteAllText($cfgBin, $t, (New-Object Text.UTF8Encoding($true)))
}

Write-Host '[2] strip entry from Config\Ironcad.Addin.config'
$t = [IO.File]::ReadAllText($cfgCfg, [Text.Encoding]::UTF8)
$t = $t -replace '(?s)\s*<AddIn><identify></identify><inprocserver>DshShim\.dll</inprocserver>.*?</AddIn>', ''
[xml]$x = $t
$n = $x.IronCAD.AddIns.AddIn.Count
Write-Host "    addins after strip: $n"
if ($n -ne 20) { throw "unexpected addin count $n" }
[IO.File]::WriteAllText($cfgCfg, $t, (New-Object Text.UTF8Encoding($true)))
Write-Host '    written'

Write-Host '[3] remove plugin binaries'
foreach ($f in 'DshShim.dll', 'DshBridge.dll', 'DshNoop.dll', 'DshNoop2.dll') {
    $p = Join-Path $root "bin\$f"
    if (Test-Path $p) { Remove-Item $p -Force; Write-Host "    removed $f" }
}
# interop was copied in by us; the install does not ship it in bin
$ip = Join-Path $root 'bin\interop.ICApiIronCAD.dll'
if (Test-Path $ip) { Remove-Item $ip -Force; Write-Host '    removed interop.ICApiIronCAD.dll' }

Write-Host '[4] remove per-user registration'
$paths = @(
    'Registry::HKEY_CURRENT_USER\Software\Classes\CLSID\{7B1C2D3E-4F50-4A6B-8C7D-9E0F1A2B3C4D}',
    'Registry::HKEY_CURRENT_USER\SOFTWARE\CAXA\CAXA 3D 26.0\Applications\DSH Bridge',
    'Registry::HKEY_CURRENT_USER\SOFTWARE\IronCAD\IRONCAD 26.0'
)
foreach ($p in $paths) {
    if (Test-Path $p) { Remove-Item $p -Recurse -Force; Write-Host "    removed $p" }
}

Write-Host '[5] verify'
'    DshShim in Config: ' + ((Select-String -Path $cfgCfg -Pattern 'DshShim' -SimpleMatch -Quiet) -eq $true)
'    DshShim in bin   : ' + ((Select-String -Path $cfgBin -Pattern 'DshShim' -SimpleMatch -Quiet) -eq $true)

$ErrorActionPreference = 'Stop'

$bin    = 'D:\Program Files\CAXA\CAXA 3D\2024\bin'
$cfg    = 'D:\Program Files\CAXA\CAXA 3D\2024\Config\Ironcad.Addin.config'
$shim   = Join-Path $bin 'DshShim.dll'
$clsid  = '{7B1C2D3E-4F50-4A6B-8C7D-9E0F1A2B3C4D}'
$here   = $PSScriptRoot

Write-Host "[1] backup config"
Copy-Item $cfg "$cfg.dshbak" -Force

Write-Host "[2] copy artifacts to bin"
foreach ($f in @('DshShim.dll', 'DshBridge.dll')) {
    Copy-Item (Join-Path $here $f) (Join-Path $bin $f) -Force
}
Copy-Item 'D:\Program Files\CAXA\CAXA 3D\2024\ICAPI\Samples\C#\References\interop.ICApiIronCAD.dll' $bin -Force

Write-Host "[3] register COM class (per user)"
$base = "Registry::HKEY_CURRENT_USER\Software\Classes\CLSID\$clsid"
New-Item -Path $base -Force | Out-Null
Set-ItemProperty -Path $base -Name '(default)' -Value 'DSH CAXA Bridge'
$ips = Join-Path $base 'InprocServer32'
New-Item -Path $ips -Force | Out-Null
Set-ItemProperty -Path $ips -Name '(default)' -Value $shim
Set-ItemProperty -Path $ips -Name 'ThreadingModel' -Value 'Both'

Write-Host "[4] register in CAXA applications list"
$appKey = 'Registry::HKEY_CURRENT_USER\SOFTWARE\CAXA\CAXA 3D 26.0\Applications\DSH Bridge'
New-Item -Path $appKey -Force | Out-Null
Set-ItemProperty -Path $appKey -Name '(default)' -Value $clsid
Set-ItemProperty -Path $appKey -Name 'LoadOnStartup' -Value 1 -Type DWord
Set-ItemProperty -Path $appKey -Name 'ShowInList' -Value 1 -Type DWord

Write-Host "[5] add entry to bin\Ironcad.Addin.config"
$entry = @"
    <AddIn>
      <identify></identify>
      <inprocserver>DshShim.dll</inprocserver>
      <siteclsid>$clsid</siteclsid>
      <modulever></modulever>
      <platformver></platformver>
      <autoload></autoload>
      <system>true</system>
      <displayname>
        <default>DSH Bridge</default>
        <zh-cn>DSH Bridge</zh-cn>
      </displayname>
      <description>
        <default>Bridge for DeepSeek Harness</default>
        <zh-cn>Bridge for DeepSeek Harness</zh-cn>
      </description>
    </AddIn>
"@
$text = [IO.File]::ReadAllText($cfg, [Text.Encoding]::Default)
if ($text -notmatch 'DshShim\.dll') {
    $i = $text.LastIndexOf('</AddIns>')
    $new = $text.Substring(0, $i) + $entry + $text.Substring($i)
    [xml]$x = $new   # validate
    [IO.File]::WriteAllText($cfg, $new, [Text.Encoding]::Default)
    Write-Host "    entry added"
} else {
    Write-Host "    entry already present"
}

Write-Host "[5] done. restart CAXA 3D, then run: node mcp\caxa-mcp.js"
